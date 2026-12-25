import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { handleDocs } from "./docs";
import { createSqliteD1 } from "../test/sqliteD1";

// GET /docs/:id and GET /docs/:id/revisions[/:revisionId] access matrix on real
// SQLite with nothing mocked but R2: who gets the doc or its history, who is
// refused, and exactly what the response says. The access
// rules live in SQL (accepted = 1, the org join, the share lookup), so a queued
// mock can't prove them.

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";
const BODY = "---\ntitle: Shown title\nhide_title: true\ndescription: Secret description\nimage: https://example.com/i.png\n---\nSecret body";

type Env = Parameters<typeof handleDocs>[1];
type Session = Parameters<typeof handleDocs>[2];

let sqlite: DatabaseSync;
let env: Env;
let r2Get: ReturnType<typeof vi.fn>;
let roundTrips: number;
let lastBatch: { sql: string; args: unknown[] }[];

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
    batch: (stmts: D1PreparedStatement[]) => {
      roundTrips++;
      lastBatch = stmts.map(st => ({ sql: (st as unknown as { sql: string }).sql, args: (st as unknown as { args: unknown[] }).args }));
      return db.batch(stmts);
    },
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
  const stored: Record<string, string> = { "p1/d1": BODY, "p1/d1/v/r2": "Old secret body" };
  r2Get = vi.fn(async (key: string) => (key in stored ? { text: async () => stored[key] } : null));
  env = { DB: countRoundTrips(d1.db), ASSETS: { get: r2Get } } as unknown as Env;
  sqlite.exec(`
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'author', '${T0}'), ('o2', 'Other org', 'author', '${T0}');
    INSERT INTO projects (id, name, owner_id, created_at, organization_id) VALUES ('p1', 'Site', 'author', '${T0}', 'o1'), ('p2', 'Other', 'author', '${T0}', 'o2');
    INSERT INTO docs (id, title, slug, project_id, author_id, sidebar_position, created_at, updated_at) VALUES
      ('d1', 'Secret title', 'secret-slug', 'p1', 'author', 3, '${T0}', '${T0}'),
      ('d2', 'Bare', NULL, 'p1', 'author', NULL, '${T0}', '${T0}');
    INSERT INTO doc_ai_summaries (doc_id, summary, version) VALUES ('d1', 'Secret summary', 'v1');
    INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at, changelog, contributors, title) VALUES
      ('r1', 'doc', 'd1', 'p1', 'author', 'Author', '${T0}', NULL, NULL, NULL),
      ('r2', 'doc', 'd1', 'p1', 'author', 'Author', '${T1}', 'Secret changelog', '[{"id":"author","name":"Author"}]', 'Old secret title'),
      ('r3', 'doc', 'd1', 'p1', 'gone', 'Gone', '${T1}', NULL, NULL, 'Secret title'),
      ('s1', 'doc', 'd2', 'p1', 'author', 'Author', '${T1}', NULL, NULL, 'Bare');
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

// ── Revision history ────────────────────────────────────────────────────────
const R1 = { id: "r1", editor_id: "author", editor_name: "Author", created_at: T0, changelog: null, contributors: null, title: null };
const R2 = { id: "r2", editor_id: "author", editor_name: "Author", created_at: T1, changelog: "Secret changelog", contributors: '[{"id":"author","name":"Author"}]', title: "Old secret title" };
const R3 = { id: "r3", editor_id: "gone", editor_name: "Gone", created_at: T1, changelog: null, contributors: null, title: "Secret title" };
const data = (d: unknown) => JSON.stringify({ ok: true, data: d });

const HISTORY: [view: string, path: string, body: string, r2Keys: string[]][] = [
  ["the list", "d1/revisions", data([R3, R2, R1]), []],
  ["a page of the list", "d1/revisions?limit=1", data([R3]), []],
  ["the next page", `d1/revisions?limit=1&before=${T1}&beforeId=r3`, data([R2]), []],
  ["the page past the end", `d1/revisions?before=${T0}&beforeId=r1`, data([]), []],
  ["one revision", "d1/revisions/r2", data({ ...R2, content: "Old secret body" }), ["p1/d1/v/r2"]],
  ["one revision with no stored body", "d1/revisions/r1", data({ ...R1, content: "" }), ["p1/d1/v/r1"]],
];

describe("GET /docs/:id/revisions access matrix (real SQLite)", () => {
  it.each(ALLOWED)("%s: every view in one round trip each", async (_name, caller) => {
    seedCaller("caller", caller);
    for (const [view, path, body, r2Keys] of HISTORY) {
      roundTrips = 0;
      r2Get.mockClear();
      const res = await get(path);
      expect(res.status, view).toBe(200);
      expect(await res.text(), view).toBe(body);
      expect(r2Get.mock.calls, view).toEqual(r2Keys.map(key => [key]));
      expect(roundTrips, view).toBe(1);
    }
  });

  it.each([
    ...REFUSED,
    ["limited with a share on a different doc", { direct: { role: "limited" }, shareOnD2: true }] as [string, Caller & { shareOnD2?: boolean }],
  ])("%s: 403 for every view in one round trip each, R2 never read", async (_name, caller: Caller & { shareOnD2?: boolean }) => {
    seedCaller("caller", caller);
    if (caller.shareOnD2) share("d2", "caller", "edit");
    for (const [view, path] of HISTORY) {
      roundTrips = 0;
      const res = await get(path);
      expect(res.status, view).toBe(403);
      expect(await res.text(), view).toBe(FORBIDDEN);
      expect(roundTrips, view).toBe(1);
    }
    expect(r2Get).not.toHaveBeenCalled();
  });

  // A refused caller must not learn whether a revision exists: 403 either way.
  it.each(["nope", "s1"])("missing revision or one of another doc (%s): 404 only once access is granted", async (id) => {
    const refused = await get(`d1/revisions/${id}`);
    expect([refused.status, await refused.text()]).toEqual([403, FORBIDDEN]);
    seedCaller("caller", { direct: { role: "viewer" } });
    const res = await get(`d1/revisions/${id}`);
    expect([res.status, await res.text()]).toEqual([404, NOT_FOUND]);
    expect(r2Get).not.toHaveBeenCalled();
  });

  // A deleted doc leaves its revision rows behind (recycle bin).
  it.each(["nope/revisions", "nope/revisions/r2", "binned/revisions", "binned/revisions/b1"])("missing doc: 404 for %s", async (path) => {
    sqlite.exec(`INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at) VALUES ('b1', 'doc', 'binned', 'p1', 'author', 'Author', '${T0}')`);
    seedCaller("caller", { direct: { role: "owner" } });
    const res = await get(path);
    expect([res.status, await res.text()]).toEqual([404, NOT_FOUND]);
    expect(r2Get).not.toHaveBeenCalled();
    expect(roundTrips).toBe(1);
  });
});

describe("GET /docs/:id/revisions statement batched with the access check", () => {
  const historyStatement = () => lastBatch.find(s => s.sql.includes("FROM asset_revisions"))!;

  // Otherwise a refused request still makes D1 read up to 200 revisions.
  it.each(REFUSED)("%s: it matches no rows", async (_name, caller) => {
    seedCaller("caller", caller);
    for (const path of ["d1/revisions?limit=200", `d1/revisions?before=${T1}&beforeId=r3`]) {
      await get(path);
      const { sql, args } = historyStatement();
      expect(sqlite.prepare(sql).all(...(args as string[]))).toEqual([]);
    }
  });

  it.each(["d1/revisions", `d1/revisions?before=${T1}&beforeId=r3`])("%s reads in index order, without a sort", async (path) => {
    seedCaller("caller", { direct: { role: "viewer" } });
    await get(path);
    const { sql, args } = historyStatement();
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(args as string[])).map(r => String(r.detail)).join("\n");
    expect(plan).toContain("SEARCH asset_revisions USING INDEX idx_asset_revisions_asset_created_id (asset_type=? AND asset_id=?");
    expect(plan).not.toMatch(/SCAN|TEMP B-TREE/);
  });
});
