import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { handleDocs } from "./docs";
import { createSqliteD1 } from "../test/sqliteD1";

// GET /docs/:id access matrix on real SQLite with nothing mocked but R2: who
// gets the doc, who is refused, and exactly what the response says. The access
// rules live in SQL (accepted = 1, the org join, the share lookup), so a queued
// mock can't prove them.

const T0 = "2026-01-01T00:00:00.000Z";
const BODY = "---\ntitle: Shown title\nhide_title: true\ndescription: Secret description\nimage: https://example.com/i.png\n---\nSecret body";

type Env = Parameters<typeof handleDocs>[1];
type Session = Parameters<typeof handleDocs>[2];

let sqlite: DatabaseSync;
let env: Env;
let r2Get: ReturnType<typeof vi.fn>;
let roundTrips: number;

// Counts D1 round trips: each first/all/run/raw is one, a whole batch is one.
function countRoundTrips(db: D1Database): D1Database {
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => new Proxy(stmt, {
    get(target, prop) {
      if (prop === "bind") return (...args: unknown[]) => wrap(target.bind(...args));
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (["first", "all", "run", "raw"].includes(String(prop))) roundTrips++;
      return value.bind(target);
    },
  });
  return {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: (stmts: D1PreparedStatement[]) => { roundTrips++; return db.batch(stmts); },
  } as unknown as D1Database;
}

interface Membership { role: string; accepted?: 0 | 1 }
interface Caller {
  direct?: Membership;
  org?: Membership;
  otherOrg?: Membership;
  otherSite?: Membership;
  share?: "view" | "edit";
}

function seedCaller(userId: string, c: Caller) {
  const member = (table: "project_members" | "organization_members", parent: string, m: Membership) =>
    sqlite.prepare(
      `INSERT INTO ${table} (id, ${table === "project_members" ? "project_id" : "organization_id"}, user_id, email, name, role, invited_by, created_at, accepted)
       VALUES (?, ?, ?, 'c@example.com', 'Caller', ?, 'author', ?, ?)`,
    ).run(`${parent}-${userId}`, parent, userId, m.role, T0, m.accepted ?? 1);
  if (c.direct) member("project_members", "p1", c.direct);
  if (c.otherSite) member("project_members", "p2", c.otherSite);
  if (c.org) member("organization_members", "o1", c.org);
  if (c.otherOrg) member("organization_members", "o2", c.otherOrg);
  if (c.share) share("d1", userId, c.share);
}

function share(docId: string, userId: string, permission: string) {
  sqlite.prepare(
    "INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at, permission) VALUES (?, ?, ?, 'p1', 'author', ?, ?)",
  ).run(`${docId}-${userId}`, docId, userId, T0, permission);
}

function get(docId: string, userId = "caller") {
  const url = new URL(`http://localhost/docs/${docId}`);
  return handleDocs(new Request(url), env, { userId, email: "c@example.com" } as unknown as Session, url);
}

// The complete response text, so field order and nulls are pinned too.
const okBody = (myRole: string, myPermission: string | null) => JSON.stringify({
  ok: true,
  data: {
    id: "d1", slug: "secret-slug", title: "Secret title", project_id: "p1", author_id: "author",
    published_at: null, show_heading: 1, show_last_updated: 1, folder_id: null,
    sidebar_position: 3, tags: null, created_at: T0, updated_at: T0,
    ai_summary: "Secret summary", ai_summary_version: "v1",
    content: BODY, myRole, myPermission,
    display_title: "Shown title", hide_title: true, description: "Secret description", image: "https://example.com/i.png",
  },
});
const FORBIDDEN = JSON.stringify({ ok: false, error: "Forbidden", status: 403 });
const NOT_FOUND = JSON.stringify({ ok: false, error: "Not found", status: 404 });

beforeEach(() => {
  const d1 = createSqliteD1();
  sqlite = d1.sqlite;
  roundTrips = 0;
  r2Get = vi.fn(async (key: string) => (key === "p1/d1" ? { text: async () => BODY } : null));
  env = { DB: countRoundTrips(d1.db), ASSETS: { get: r2Get } } as unknown as Env;
  sqlite.exec(`
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'author', '${T0}'), ('o2', 'Other org', 'author', '${T0}');
    INSERT INTO projects (id, name, owner_id, created_at, organization_id) VALUES ('p1', 'Site', 'author', '${T0}', 'o1'), ('p2', 'Other', 'author', '${T0}', 'o2');
    INSERT INTO docs (id, title, slug, project_id, author_id, sidebar_position, created_at, updated_at) VALUES
      ('d1', 'Secret title', 'secret-slug', 'p1', 'author', 3, '${T0}', '${T0}'),
      ('d2', 'Bare', NULL, 'p1', 'author', NULL, '${T0}', '${T0}');
    INSERT INTO doc_ai_summaries (doc_id, summary, version) VALUES ('d1', 'Secret summary', 'v1');
  `);
  // Someone else's grants on the same doc and site must never count for the caller.
  seedCaller("bystander", { direct: { role: "owner" }, org: { role: "owner" }, share: "edit" });
});

const ALLOWED: [name: string, caller: Caller, myRole: string, myPermission: string | null][] = [
  ["owner", { direct: { role: "owner" } }, "owner", null],
  ["admin", { direct: { role: "admin" } }, "admin", null],
  ["editor", { direct: { role: "editor" } }, "editor", null],
  ["owner with a leftover share", { direct: { role: "owner" }, share: "edit" }, "owner", null],
  ["admin with a leftover share", { direct: { role: "admin" }, share: "edit" }, "admin", null],
  ["editor with a leftover share", { direct: { role: "editor" }, share: "view" }, "editor", null],
  ["viewer without a share", { direct: { role: "viewer" } }, "viewer", null],
  ["viewer with a view share", { direct: { role: "viewer" }, share: "view" }, "viewer", "view"],
  ["viewer with an edit share", { direct: { role: "viewer" }, share: "edit" }, "viewer", "edit"],
  ["limited with a view share", { direct: { role: "limited" }, share: "view" }, "limited", "view"],
  ["limited with an edit share", { direct: { role: "limited" }, share: "edit" }, "limited", "edit"],
  ["org-only owner", { org: { role: "owner" } }, "owner", null],
  ["org-only admin", { org: { role: "admin" } }, "admin", null],
  ["org-only editor", { org: { role: "editor" } }, "editor", null],
  ["org-only viewer", { org: { role: "viewer" } }, "viewer", null],
  ["org-only viewer with an edit share", { org: { role: "viewer" }, share: "edit" }, "viewer", "edit"],
  ["direct limited raised by an org viewer role, no share", { direct: { role: "limited" }, org: { role: "viewer" } }, "viewer", null],
  ["direct viewer raised by an org admin role", { direct: { role: "viewer" }, org: { role: "admin" }, share: "edit" }, "admin", null],
  ["direct editor above an org viewer role", { direct: { role: "editor" }, org: { role: "viewer" } }, "editor", null],
  ["direct viewer with a pending org owner invite", { direct: { role: "viewer" }, org: { role: "owner", accepted: 0 } }, "viewer", null],
  ["org viewer with a pending direct owner invite", { direct: { role: "owner", accepted: 0 }, org: { role: "viewer" } }, "viewer", null],
];

const REFUSED: [name: string, caller: Caller][] = [
  ["non-member", {}],
  ["removed member with a leftover view share", { share: "view" }],
  ["removed member with a leftover edit share", { share: "edit" }],
  ["limited without a share", { direct: { role: "limited" } }],
  ["pending direct invitee", { direct: { role: "owner", accepted: 0 } }],
  ["pending direct invitee with a share", { direct: { role: "limited", accepted: 0 }, share: "edit" }],
  ["pending org invitee", { org: { role: "owner", accepted: 0 } }],
  ["pending org invitee with a share", { org: { role: "viewer", accepted: 0 }, share: "edit" }],
  ["owner of another site and org", { otherSite: { role: "owner" }, otherOrg: { role: "owner" } }],
  ["limited with a pending org invite", { direct: { role: "limited" }, org: { role: "owner", accepted: 0 } }],
];

describe("GET /docs/:id access matrix (real SQLite)", () => {
  it.each(ALLOWED)("%s: 200 with the full doc", async (_name, caller, myRole, myPermission) => {
    seedCaller("caller", caller);
    const res = await get("d1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(okBody(myRole, myPermission));
    expect(r2Get.mock.calls).toEqual([["p1/d1"]]);
  });

  it.each(REFUSED)("%s: 403, nothing about the doc, R2 never read", async (_name, caller) => {
    seedCaller("caller", caller);
    const res = await get("d1");
    expect(res.status).toBe(403);
    expect(await res.text()).toBe(FORBIDDEN);
    expect(r2Get).not.toHaveBeenCalled();
  });

  it("limited with a share on a different doc: 403", async () => {
    seedCaller("caller", { direct: { role: "limited" } });
    share("d2", "caller", "edit");
    const res = await get("d1");
    expect(res.status).toBe(403);
    expect(await res.text()).toBe(FORBIDDEN);
    expect(r2Get).not.toHaveBeenCalled();
  });

  it.each([["owner", { direct: { role: "owner" } }], ["non-member", {}]] as [string, Caller][])(
    "missing doc: 404 for %s", async (_name, caller) => {
      seedCaller("caller", caller);
      const res = await get("nope");
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
      expect(r2Get).not.toHaveBeenCalled();
    },
  );

  it("a doc with no AI summary and no stored body comes back with nulls and empty content", async () => {
    seedCaller("caller", { direct: { role: "editor" } });
    const res = await get("d2");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(JSON.stringify({
      ok: true,
      data: {
        id: "d2", slug: null, title: "Bare", project_id: "p1", author_id: "author",
        published_at: null, show_heading: 1, show_last_updated: 1, folder_id: null,
        sidebar_position: null, tags: null, created_at: T0, updated_at: T0,
        ai_summary: null, ai_summary_version: null,
        content: "", myRole: "editor", myPermission: null,
        display_title: null, hide_title: null, description: null, image: null,
      },
    }));
  });
});

describe("GET /docs/:id D1 round trips", () => {
  it.each([
    ...ALLOWED.map(([name, caller]) => [name, caller] as [string, Caller]),
    ...REFUSED,
  ])("%s: one batch", async (_name, caller) => {
    seedCaller("caller", caller);
    await get("d1");
    expect(roundTrips).toBe(1);
  });

  it("missing doc: one batch", async () => {
    await get("nope");
    expect(roundTrips).toBe(1);
  });
});
