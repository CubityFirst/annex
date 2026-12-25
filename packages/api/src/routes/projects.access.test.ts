import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { handleProjects } from "./projects";
import { createSqliteD1 } from "../test/sqliteD1";

// GET /projects/:id and GET /projects/:id/contents access matrix on real SQLite
// with nothing mocked. Both load their data in the same D1 batch as the access
// check, so this pins who gets which rows, that a refused caller gets nothing,
// and the exact response text.

const T0 = "2026-01-01T00:00:00.000Z";

type Env = Parameters<typeof handleProjects>[1];
type Session = Parameters<typeof handleProjects>[2];
interface Ran { sql: string; args: unknown[] }

let sqlite: DatabaseSync;
let env: Env;
// One entry per D1 round trip: a single first/all/run/raw, or a whole batch.
let trips: Ran[][];

function recordTrips(db: D1Database): D1Database {
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => new Proxy(stmt, {
    get(target, prop) {
      if (prop === "bind") return (...args: unknown[]) => wrap(target.bind(...args));
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (["first", "all", "run", "raw"].includes(String(prop))) trips.push([target as unknown as Ran]);
      return value.bind(target);
    },
  });
  return {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: (stmts: D1PreparedStatement[]) => {
      trips.push(stmts.map(s => ({ sql: (s as unknown as Ran).sql, args: (s as unknown as Ran).args })));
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
  shares?: string[];
}

function seedCaller(c: Caller) {
  const member = (table: "project_members" | "organization_members", parent: string, m: Membership) =>
    sqlite.prepare(
      `INSERT INTO ${table} (id, ${table === "project_members" ? "project_id" : "organization_id"}, user_id, email, name, role, invited_by, created_at, accepted)
       VALUES (?, ?, 'caller', 'c@example.com', 'Caller', ?, 'author', ?, ?)`,
    ).run(`${parent}-caller`, parent, m.role, T0, m.accepted ?? 1);
  if (c.direct) member("project_members", "p1", c.direct);
  if (c.otherSite) member("project_members", "p2", c.otherSite);
  if (c.org) member("organization_members", "o1", c.org);
  if (c.otherOrg) member("organization_members", "o2", c.otherOrg);
  for (const doc of c.shares ?? []) {
    sqlite.prepare(
      "INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at, permission) VALUES (?, ?, 'caller', 'p1', 'author', ?, 'view')",
    ).run(`${doc}-caller`, doc, T0);
  }
}

function get(path: string) {
  const url = new URL(`http://localhost/projects/${path}`);
  return handleProjects(new Request(url), env, { userId: "caller", email: "c@example.com" } as unknown as Session, url);
}

const NOT_FOUND = JSON.stringify({ ok: false, error: "Not found", status: 404 });

// site p1 (in org o1, home doc d-root):   site p2 (in org o2):
//   (root)  d-root, l-root                  px/  x1, lx
//   fa/     d-a, l-a                        (root) x-root, lx-root
//     fb/   d-b1, d-b2, l-b
//   fc/     (empty)
beforeEach(() => {
  const d1 = createSqliteD1();
  sqlite = d1.sqlite;
  trips = [];
  env = { DB: recordTrips(d1.db) } as unknown as Env;
  sqlite.exec(`
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'author', '${T0}'), ('o2', 'Other org', 'author', '${T0}');
    INSERT INTO projects (id, name, description, owner_id, created_at, organization_id) VALUES
      ('p1', 'Secret site', 'Secret description', 'author', '${T0}', 'o1'), ('p2', 'Other', NULL, 'author', '${T0}', 'o2');
    INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES
      ('m-author', 'p1', 'author', 'a@example.com', 'Author', 'owner', 'author', '${T0}', 1);
    INSERT INTO folders (id, name, project_id, parent_id, created_at) VALUES
      ('fa', 'Alpha', 'p1', NULL, '${T0}'), ('fc', 'Gamma', 'p1', NULL, '${T0}'), ('fb', 'Beta', 'p1', 'fa', '${T0}'), ('px', 'Px', 'p2', NULL, '${T0}');
    INSERT INTO docs (id, title, project_id, author_id, folder_id, sidebar_position, created_at, updated_at) VALUES
      ('d-root', 'Root doc', 'p1', 'author', NULL, 2, '${T0}', '${T0}'),
      ('d-a', 'Alpha doc', 'p1', 'author', 'fa', NULL, '${T0}', '${T0}'),
      ('d-b1', 'Beta one', 'p1', 'gone', 'fb', NULL, '${T0}', '${T0}'),
      ('d-b2', 'Beta two', 'p1', 'author', 'fb', 1, '${T0}', '${T0}'),
      ('x1', 'Other doc', 'p2', 'author', 'px', NULL, '${T0}', '${T0}'),
      ('x-root', 'Other root doc', 'p2', 'author', NULL, NULL, '${T0}', '${T0}');
    INSERT INTO files (id, name, mime_type, size, project_id, folder_id, uploaded_by, created_at, updated_at) VALUES
      ('l-root', 'root.png', 'image/png', 1, 'p1', NULL, 'author', '${T0}', '${T0}'),
      ('l-a', 'a.png', 'image/png', 2, 'p1', 'fa', 'author', '${T0}', '${T0}'),
      ('l-b', 'b.png', 'image/png', 3, 'p1', 'fb', 'gone', '${T0}', '${T0}'),
      ('lx', 'x.png', 'image/png', 4, 'p2', 'px', 'author', '${T0}', '${T0}'),
      ('lx-root', 'xr.png', 'image/png', 5, 'p2', NULL, 'author', '${T0}', '${T0}');
    UPDATE projects SET home_doc_id = 'd-root' WHERE id = 'p1';
    INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at, permission) VALUES ('s-other', 'd-a', 'someone-else', 'p1', 'author', '${T0}', 'view');
  `);
});

// ── Expected bodies, written out in response field order ────────────────────
const folder = (id: string, name: string, parent: string | null) =>
  ({ id, name, project_id: "p1", parent_id: parent, created_at: T0, type: "docs" });
// Limited members' folders come from different SQL with its own column order.
const limitedFolder = (id: string, name: string, parent: string | null) =>
  ({ id, name, type: "docs", project_id: "p1", parent_id: parent, created_at: T0 });
const doc = (id: string, title: string, folderId: string | null, position: number | null, author = "author") => ({
  id, title, folder_id: folderId, author_id: author, created_at: T0, updated_at: T0, sidebar_position: position, tags: null,
  author_name: author === "author" ? "Author" : author, author_role: author === "author" ? "owner" : null, is_home: id === "d-root" ? 1 : 0,
});
const file = (id: string, name: string, size: number, folderId: string | null, uploader = "author") => ({
  id, name, mime_type: "image/png", size, project_id: "p1", folder_id: folderId, uploaded_by: uploader, created_at: T0, updated_at: T0,
  uploader_name: uploader === "author" ? "Author" : uploader, uploader_role: uploader === "author" ? "owner" : null,
});
const body = (folders: object[], docs: object[], files: object[], folderCounts: object, ancestors: object[]) =>
  JSON.stringify({ ok: true, data: { folders, docs, files, folderCounts, ancestors } });

const FA = { id: "fa", name: "Alpha" };
const FB = { id: "fb", name: "Beta" };
const EMPTY = body([], [], [], {}, []);

const VIEWS: [view: string, path: string, full: string][] = [
  ["root", "p1/contents", body(
    [folder("fa", "Alpha", null), folder("fc", "Gamma", null)],
    [doc("d-root", "Root doc", null, 2)],
    [file("l-root", "root.png", 1, null)],
    { fa: { docs: 3, files: 2, folders: 1 }, fc: { docs: 0, files: 0, folders: 0 } }, [])],
  ["a folder", "p1/contents?folderId=fa", body(
    [folder("fb", "Beta", "fa")], [doc("d-a", "Alpha doc", "fa", null)], [file("l-a", "a.png", 2, "fa")],
    { fb: { docs: 2, files: 1, folders: 0 } }, [FA])],
  ["a nested folder", "p1/contents?folderId=fb", body(
    [], [doc("d-b2", "Beta two", "fb", 1), doc("d-b1", "Beta one", "fb", null, "gone")], [file("l-b", "b.png", 3, "fb", "gone")], {}, [FA, FB])],
  ["another site's folder", "p1/contents?folderId=px", EMPTY],
  ["a missing folder", "p1/contents?folderId=nope", EMPTY],
];

const FULL: [name: string, caller: Caller, role: string][] = [
  ["owner", { direct: { role: "owner" } }, "owner"],
  ["admin", { direct: { role: "admin" } }, "admin"],
  ["editor", { direct: { role: "editor" } }, "editor"],
  ["viewer", { direct: { role: "viewer" } }, "viewer"],
  ["viewer with a leftover share", { direct: { role: "viewer" }, shares: ["d-a"] }, "viewer"],
  ["org-only owner", { org: { role: "owner" } }, "owner"],
  ["org-only admin", { org: { role: "admin" } }, "admin"],
  ["org-only editor", { org: { role: "editor" } }, "editor"],
  ["org-only viewer", { org: { role: "viewer" } }, "viewer"],
  ["direct limited raised by an org viewer role", { direct: { role: "limited" }, org: { role: "viewer" }, shares: ["d-a"] }, "viewer"],
  ["direct viewer raised by an org admin role", { direct: { role: "viewer" }, org: { role: "admin" } }, "admin"],
  ["direct editor above an org viewer role", { direct: { role: "editor" }, org: { role: "viewer" } }, "editor"],
  ["direct viewer with a pending org owner invite", { direct: { role: "viewer" }, org: { role: "owner", accepted: 0 } }, "viewer"],
  ["org viewer with a pending direct owner invite", { direct: { role: "owner", accepted: 0 }, org: { role: "viewer" } }, "viewer"],
];

const LIMITED: [name: string, caller: Caller][] = [
  // x1 is a stray share row that claims p1 for a doc in p2.
  ["limited with shares", { direct: { role: "limited" }, shares: ["d-b1", "x1"] }],
  ["limited with shares and a pending org invite", { direct: { role: "limited" }, org: { role: "owner", accepted: 0 }, shares: ["d-b1"] }],
];
const LIMITED_NO_SHARES: Caller = { direct: { role: "limited" } };

const REFUSED: [name: string, caller: Caller][] = [
  ["non-member", {}],
  ["removed member with a leftover share", { shares: ["d-root", "d-a"] }],
  ["pending direct invitee", { direct: { role: "owner", accepted: 0 } }],
  ["pending limited invitee with a share", { direct: { role: "limited", accepted: 0 }, shares: ["d-root", "d-a"] }],
  ["pending org invitee", { org: { role: "owner", accepted: 0 } }],
  ["owner of another site and org", { otherSite: { role: "owner" }, otherOrg: { role: "owner" } }],
];

const siteBody = (role: string) => {
  const row = sqlite.prepare("SELECT * FROM projects WHERE id = 'p1'").get();
  return JSON.stringify({ ok: true, data: { ...row, organization_name: "Org", role } });
};

describe("GET /projects/:id/contents access matrix (real SQLite)", () => {
  describe.each(VIEWS)("%s", (_view, path, full) => {
    it.each(FULL)("%s: the whole listing in one round trip", async (_name, caller) => {
      seedCaller(caller);
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(full);
      expect(trips).toHaveLength(1);
    });

    it.each(REFUSED)("%s: 404 in one round trip", async (_name, caller) => {
      seedCaller(caller);
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe(NOT_FOUND);
      expect(trips).toHaveLength(1);
    });
  });

  it.each(LIMITED)("%s: only shared docs and the folders leading to them, in two round trips", async (_name, caller) => {
    seedCaller(caller);
    const expected: [string, string][] = [
      ["p1/contents", body([limitedFolder("fa", "Alpha", null)], [], [], {}, [])],
      ["p1/contents?folderId=fa", body([limitedFolder("fb", "Beta", "fa")], [], [], {}, [FA])],
      ["p1/contents?folderId=fb", body([], [doc("d-b1", "Beta one", "fb", null, "gone")], [], {}, [FA, FB])],
      ["p1/contents?folderId=fc", body([], [], [], {}, [{ id: "fc", name: "Gamma" }])],
      ["p1/contents?folderId=px", EMPTY],
      ["p1/contents?folderId=nope", EMPTY],
    ];
    for (const [path, text] of expected) {
      trips = [];
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(text);
      expect(trips).toHaveLength(2);
    }
  });

  it("limited without shares: 200 with nothing but the breadcrumb", async () => {
    seedCaller(LIMITED_NO_SHARES);
    expect(await (await get("p1/contents")).text()).toBe(EMPTY);
    expect(await (await get("p1/contents?folderId=fa")).text()).toBe(body([], [], [], {}, [FA]));
    expect(trips).toHaveLength(4);
  });
});

describe("GET /projects/:id access matrix (real SQLite)", () => {
  it.each([
    ...FULL,
    ...LIMITED.map(([name, caller]) => [name, caller, "limited"] as [string, Caller, string]),
    ["limited without shares", LIMITED_NO_SHARES, "limited"] as [string, Caller, string],
  ])("%s: the site and the caller's role in one round trip", async (_name, caller, role) => {
    seedCaller(caller);
    const res = await get("p1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(siteBody(role));
    expect(trips).toHaveLength(1);
  });

  it.each(REFUSED)("%s: 404 in one round trip", async (_name, caller) => {
    seedCaller(caller);
    const res = await get("p1");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(NOT_FOUND);
    expect(trips).toHaveLength(1);
  });
});

describe("a missing site answers exactly like a private one", () => {
  it.each(["", "/contents", "/contents?folderId=fa", "/contents?folderId=nope"])("GET /projects/:id%s", async (suffix) => {
    const [hidden, missing] = [await get(`p1${suffix}`), await get(`nope${suffix}`)];
    expect([missing.status, await missing.text()]).toEqual([404, NOT_FOUND]);
    expect([hidden.status, await hidden.text()]).toEqual([404, NOT_FOUND]);
    expect([...hidden.headers]).toEqual([...missing.headers]);
  });
});

describe("GET /projects/:id/contents statements batched with the access check", () => {
  // Rows of the listing statements (folders, docs, files, counts), re-run as sent.
  const listingRows = () => trips[0].slice(1, 5).map(s => sqlite.prepare(s.sql).all(...(s.args as string[])).length);

  // Otherwise one request from anyone who knows a site id costs D1 a read of
  // the whole site, and takes longer for a big private site than a missing one.
  it.each([...REFUSED, ...LIMITED])("%s: they match no rows", async (_name, caller) => {
    seedCaller(caller);
    for (const path of ["p1/contents", "p1/contents?folderId=fa"]) {
      trips = [];
      await get(path);
      expect(listingRows()).toEqual([0, 0, 0, 0]);
    }
  });

  // files has no (project_id, folder_id) index: at the root, folder_id alone
  // would walk every site's root files.
  it.each([
    ["root", "p1/contents", "SEARCH f USING INDEX idx_files_project (project_id=?)"],
    ["folder", "p1/contents?folderId=fa", "SEARCH f USING INDEX idx_files_folder (folder_id=?)"],
  ])("%s view looks files up by the narrower index", async (_view, path, index) => {
    seedCaller({ direct: { role: "viewer" } });
    await get(path);
    const files = trips[0][3];
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${files.sql}`).all(...(files.args as string[])).map(r => String(r.detail));
    expect(plan.filter(d => /^(SEARCH|SCAN) f\b/.test(d))).toEqual([index]);
  });
});
