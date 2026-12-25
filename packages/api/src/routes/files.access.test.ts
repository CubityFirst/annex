import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { handleFiles } from "./files";
import { signContentToken } from "../lib/contentToken";
import { createSqliteD1 } from "../test/sqliteD1";

// GET /files/:id and GET /files/:id/content access matrix on real SQLite with
// nothing mocked but R2. Both load the file row in the same D1 batch as the
// access check, so this pins who gets the file, that a refused caller gets
// nothing (and R2 is never read for them), and the exact response.

const T0 = "2026-01-01T00:00:00.000Z";
const NOW = Date.parse("2026-02-01T00:00:00.000Z");
const SECRET = "test-secret";

type Env = Parameters<typeof handleFiles>[1];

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
  /** Site of the doc the caller has a share on. */
  share?: "p1" | "p2";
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
  if (c.share) {
    sqlite.prepare(
      "INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at, permission) VALUES (?, ?, ?, ?, 'author', ?, 'view')",
    ).run(`share-${userId}`, c.share === "p1" ? "d1" : "x1", userId, c.share, T0);
  }
}

function get(path: string, { signedIn = true, headers = {} }: { signedIn?: boolean; headers?: Record<string, string> } = {}) {
  const url = new URL(`http://localhost/files/${path}`);
  return handleFiles(new Request(url, { headers }), env, signedIn ? { userId: "caller" } : null, url);
}

const publish = () => sqlite.exec(`UPDATE projects SET published_at = '${T0}' WHERE id = 'p1'`);

const error = (message: string, status: number) => JSON.stringify({ ok: false, error: message, status });
const NOT_FOUND = error("Not found", 404);
const FORBIDDEN = error("Forbidden", 403);
const UNAUTHORIZED = error("Unauthorized", 401);

async function expectRefused(res: Response, status: number, text: string) {
  expect(res.status).toBe(status);
  expect(await res.text()).toBe(text);
  // Nothing about the file in the headers either.
  expect([...res.headers]).toEqual([["content-type", "application/json"]]);
  expect(r2Get).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  const d1 = createSqliteD1();
  sqlite = d1.sqlite;
  roundTrips = 0;
  r2Get = vi.fn(async (key: string, opts?: { range: { offset: number; length: number } }) => {
    if (key !== "files/f1" && key !== "files/draw") return null;
    const bytes = "secret bytes";
    return { body: opts ? bytes.slice(opts.range.offset, opts.range.offset + opts.range.length) : bytes };
  });
  env = { DB: countRoundTrips(d1.db), ASSETS: { get: r2Get }, JWT_SECRET: SECRET } as unknown as Env;
  sqlite.exec(`
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'author', '${T0}'), ('o2', 'Other org', 'author', '${T0}');
    INSERT INTO projects (id, name, owner_id, created_at, organization_id) VALUES ('p1', 'Site', 'author', '${T0}', 'o1'), ('p2', 'Other', 'author', '${T0}', 'o2');
    INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES
      ('d1', 'Doc', 'p1', 'author', '${T0}', '${T0}'), ('x1', 'Other doc', 'p2', 'author', '${T0}', '${T0}');
    INSERT INTO files (id, name, mime_type, size, project_id, folder_id, uploaded_by, created_at, updated_at) VALUES
      ('f1', 'secret.png', 'image/png', 12, 'p1', NULL, 'author', '${T0}', '${T0}'),
      ('draw', 'secret.excalidraw', 'application/vnd.excalidraw+json', 12, 'p1', NULL, 'author', '${T0}', '${T0}');
  `);
  // Someone else's grants on the same site must never count for the caller.
  seedCaller("bystander", { direct: { role: "owner" }, org: { role: "owner" }, share: "p1" });
});

afterEach(() => { vi.useRealTimers(); });

const FULL: [name: string, caller: Caller][] = [
  ["owner", { direct: { role: "owner" } }],
  ["admin", { direct: { role: "admin" } }],
  ["editor", { direct: { role: "editor" } }],
  ["viewer", { direct: { role: "viewer" } }],
  ["org-only owner", { org: { role: "owner" } }],
  ["org-only admin", { org: { role: "admin" } }],
  ["org-only editor", { org: { role: "editor" } }],
  ["org-only viewer", { org: { role: "viewer" } }],
  ["direct limited raised by an org viewer role", { direct: { role: "limited" }, org: { role: "viewer" } }],
  ["direct viewer raised by an org admin role", { direct: { role: "viewer" }, org: { role: "admin" } }],
  ["direct editor above an org viewer role", { direct: { role: "editor" }, org: { role: "viewer" } }],
  ["direct viewer with a pending org owner invite", { direct: { role: "viewer" }, org: { role: "owner", accepted: 0 } }],
  ["org viewer with a pending direct owner invite", { direct: { role: "owner", accepted: 0 }, org: { role: "viewer" } }],
];

// May read the bytes (images in the docs shared with them) but not the details.
const LIMITED_WITH_SHARE: [name: string, caller: Caller][] = [
  ["limited with a share", { direct: { role: "limited" }, share: "p1" }],
  ["limited with a share and a pending org invite", { direct: { role: "limited" }, org: { role: "owner", accepted: 0 }, share: "p1" }],
];

const REFUSED: [name: string, caller: Caller][] = [
  ["non-member", {}],
  ["removed member with a leftover share", { share: "p1" }],
  ["limited without a share", { direct: { role: "limited" } }],
  ["limited with a share on another site only", { direct: { role: "limited" }, share: "p2" }],
  ["pending direct invitee", { direct: { role: "owner", accepted: 0 } }],
  ["pending limited invitee with a share", { direct: { role: "limited", accepted: 0 }, share: "p1" }],
  ["pending org invitee", { org: { role: "owner", accepted: 0 } }],
  ["pending org invitee with a share", { org: { role: "viewer", accepted: 0 }, share: "p1" }],
  ["owner of another site and org", { otherSite: { role: "owner" }, otherOrg: { role: "owner" } }],
];

describe("GET /files/:id access matrix (real SQLite)", () => {
  it.each(FULL)("%s: the whole record in one round trip", async (_name, caller) => {
    seedCaller("caller", caller);
    const res = await get("f1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(JSON.stringify({
      ok: true,
      data: {
        id: "f1", name: "secret.png", mime_type: "image/png", size: 12, project_id: "p1", folder_id: null,
        uploaded_by: "author", created_at: T0, updated_at: T0,
        content_token: await signContentToken(SECRET, "f1", NOW / 1000), content_stream_url: null,
      },
    }));
    expect(roundTrips).toBe(1);
  });

  // Publishing a site opens its file bytes, never the file details.
  describe.each([["unpublished", false], ["published", true]])("%s site", (_state, published) => {
    it.each([...LIMITED_WITH_SHARE, ...REFUSED])("%s: 403 in one round trip", async (_name, caller) => {
      if (published) publish();
      seedCaller("caller", caller);
      await expectRefused(await get("f1"), 403, FORBIDDEN);
      expect(roundTrips).toBe(1);
    });

    it("signed out: 401 without touching D1", async () => {
      if (published) publish();
      await expectRefused(await get("f1", { signedIn: false }), 401, UNAUTHORIZED);
      expect(roundTrips).toBe(0);
    });
  });

  it.each([["owner", { direct: { role: "owner" } }], ["non-member", {}]] as [string, Caller][])(
    "missing file: 404 for %s", async (_name, caller) => {
      seedCaller("caller", caller);
      await expectRefused(await get("nope"), 404, NOT_FOUND);
      expect(roundTrips).toBe(1);
    },
  );
});

async function expectBytes(res: Response, cacheControl: string) {
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("secret bytes");
  expect(Object.fromEntries(res.headers)).toMatchObject({
    "content-type": "image/png", "content-length": "12", "accept-ranges": "bytes", "cache-control": cacheControl,
  });
  expect(r2Get.mock.calls).toEqual([["files/f1", undefined]]);
}
const PRIVATE = "private, max-age=300, must-revalidate";
const PUBLIC = "public, max-age=3600";

describe("GET /files/:id/content access matrix (real SQLite)", () => {
  it.each([...FULL, ...LIMITED_WITH_SHARE])("%s: the bytes in one round trip", async (_name, caller) => {
    seedCaller("caller", caller);
    await expectBytes(await get("f1/content"), PRIVATE);
    expect(roundTrips).toBe(1);
  });

  it.each(REFUSED)("%s: 403 in one round trip, R2 never read", async (_name, caller) => {
    seedCaller("caller", caller);
    await expectRefused(await get("f1/content"), 403, FORBIDDEN);
    expect(roundTrips).toBe(1);
  });

  it("signed out: 401 in one round trip, R2 never read", async () => {
    await expectRefused(await get("f1/content", { signedIn: false }), 401, UNAUTHORIZED);
    expect(roundTrips).toBe(1);
  });

  it.each([...FULL.slice(0, 1), ...LIMITED_WITH_SHARE.slice(0, 1), ...REFUSED])(
    "published site, %s: the bytes in one round trip", async (_name, caller) => {
      publish();
      seedCaller("caller", caller);
      await expectBytes(await get("f1/content"), PUBLIC);
      expect(roundTrips).toBe(1);
    },
  );

  it("published site, signed out: the bytes in one round trip", async () => {
    publish();
    await expectBytes(await get("f1/content", { signedIn: false }), PUBLIC);
    expect(roundTrips).toBe(1);
  });

  it.each([true, false])("a valid token opens the file, signed in: %s", async (signedIn) => {
    const token = await signContentToken(SECRET, "f1", NOW / 1000);
    await expectBytes(await get(`f1/content?token=${token}`, { signedIn }), PRIVATE);
    expect(roundTrips).toBe(1);
  });

  it.each([
    ["expired", () => signContentToken(SECRET, "f1", NOW / 1000 - 10, 5)],
    ["for another file", () => signContentToken(SECRET, "draw", NOW / 1000)],
  ])("a token that is %s: 401 signed out, 403 for a non-member, ignored for a member", async (_name, sign) => {
    const path = `f1/content?token=${await sign()}`;
    await expectRefused(await get(path, { signedIn: false }), 401, UNAUTHORIZED);
    await expectRefused(await get(path), 403, FORBIDDEN);
    seedCaller("caller", { direct: { role: "viewer" } });
    await expectBytes(await get(path), PRIVATE);
  });

  it.each([true, false])("missing file, or one asked for under another site: 404, signed in: %s", async (signedIn) => {
    seedCaller("caller", { direct: { role: "owner" } });
    await expectRefused(await get("nope/content", { signedIn }), 404, NOT_FOUND);
    await expectRefused(await get("f1/content?projectId=p2", { signedIn }), 404, NOT_FOUND);
    expect(roundTrips).toBe(2);
  });

  it("?projectId for the file's own site does not change the access rules", async () => {
    await expectRefused(await get("f1/content?projectId=p1"), 403, FORBIDDEN);
    seedCaller("caller", { direct: { role: "viewer" } });
    await expectBytes(await get("f1/content?projectId=p1"), PRIVATE);
  });

  it("a refused caller can't learn anything from Range or If-None-Match", async () => {
    await expectRefused(await get("f1/content", { headers: { Range: "bytes=0-1" } }), 403, FORBIDDEN);
    await expectRefused(await get("f1/content", { headers: { Range: "bytes=99-" } }), 403, FORBIDDEN);
    await expectRefused(await get("draw/content", { headers: { "If-None-Match": `"draw-${Date.parse(T0)}"` } }), 403, FORBIDDEN);
  });

  it("a member's Range and a drawing's no-cache revalidation still work", async () => {
    seedCaller("caller", { direct: { role: "viewer" } });
    const part = await get("f1/content", { headers: { Range: "bytes=0-5" } });
    expect([part.status, await part.text(), part.headers.get("Content-Range")]).toEqual([206, "secret", "bytes 0-5/12"]);
    const drawing = await get("draw/content");
    expect([drawing.status, drawing.headers.get("Cache-Control")]).toEqual([200, "private, no-cache"]);
    const again = await get("draw/content", { headers: { "If-None-Match": drawing.headers.get("ETag")! } });
    expect(again.status).toBe(304);
  });
});
