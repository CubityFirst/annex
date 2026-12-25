import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { handleDocs } from "./docs";
import { applyDocUpdate, type DocUpdateRow } from "../lib/docOps";
import { createSqliteD1 } from "../test/sqliteD1";

// PUT /docs/:id on real SQLite with only R2 and the collab room faked: who may
// save, which error wins, what a save leaves behind, how many steps it waits
// for, and what happens when another save lands between two of those steps.

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";
const NOW = "2026-02-01T00:00:00.000Z";

type Env = Parameters<typeof handleDocs>[1];
type Session = Parameters<typeof handleDocs>[2];

let sqlite: DatabaseSync;
let env: Env;
let r2: Record<string, string>;
let collabEditors: { id: string; name: string }[];
// Everything the handler waited for: calls started together share one step.
let steps: string[][];
// Runs just before the calls of the given step (0-based) reach D1, R2 or the room.
let beforeStep: { step: number; run: () => void | Promise<void> } | null;

// Each fake call finishes on a later macrotask, so calls the handler starts
// without waiting in between land in the same step.
let open: string[] | null;
async function call<T>(label: string, run: () => T | Promise<T>): Promise<T> {
  if (!open) {
    const step = open = [] as string[];
    const index = steps.push(step) - 1;
    setTimeout(() => { if (open === step) open = null; }, 0);
    if (beforeStep?.step === index) {
      const hook = beforeStep.run;
      beforeStep = null;
      hookDone = Promise.resolve().then(hook);
    }
  }
  open.push(label);
  await hookDone;
  const result = await run();
  await new Promise(resolve => setTimeout(resolve, 0));
  return result;
}
let hookDone: Promise<void> = Promise.resolve();

const table = (sql: string) => /(?:FROM|INTO|UPDATE)\s+(\w+)/.exec(sql)![1];

function fakeD1(db: D1Database): D1Database {
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => new Proxy(stmt, {
    get(target, prop) {
      if (prop === "bind") return (...args: unknown[]) => wrap(target.bind(...args));
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function" || !["first", "all", "run", "raw"].includes(String(prop))) return value;
      return (...args: unknown[]) => call(`D1 ${table((target as unknown as { sql: string }).sql)}`, () => value.apply(target, args));
    },
  });
  return {
    prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: (stmts: (D1PreparedStatement & { sql: string })[]) =>
      call(/^\s*SELECT/.test(stmts[0].sql) ? `D1 read batch (${stmts.length})` : "D1 write batch", () => db.batch(stmts)),
  } as unknown as D1Database;
}

interface Membership { role: string; accepted?: 0 | 1 }
interface Caller { direct?: Membership; org?: Membership; share?: "view" | "edit" }

function seedCaller(userId: string, c: Caller) {
  const member = (tableName: "project_members" | "organization_members", parentCol: string, parent: string, m: Membership) =>
    sqlite.prepare(
      `INSERT INTO ${tableName} (id, ${parentCol}, user_id, email, name, role, invited_by, created_at, accepted)
       VALUES (?, ?, ?, 'c@example.com', ?, ?, 'author', ?, ?)`,
    ).run(`${parent}-${userId}`, parent, userId, `${parent} name`, m.role, T0, m.accepted ?? 1);
  if (c.direct) member("project_members", "project_id", "p1", c.direct);
  if (c.org) member("organization_members", "organization_id", "o1", c.org);
  if (c.share) share("d1", userId, c.share);
}

function share(docId: string, userId: string, permission: string) {
  sqlite.prepare(
    "INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at, permission) VALUES (?, ?, ?, 'p1', 'author', ?, ?)",
  ).run(`${docId}-${userId}`, docId, userId, T0, permission);
}

function put(docId: string, body: unknown, userId = "caller") {
  const url = new URL(`http://localhost/docs/${docId}`);
  const request = new Request(url, { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) });
  return handleDocs(request, env, { userId, email: "c@example.com" } as unknown as Session, url);
}

const rows = (sql: string) => sqlite.prepare(sql).all().map(r => ({ ...r }));

// Every row of every table, plus every R2 object.
function everything() {
  const tables = rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'docs_fts_%' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return JSON.stringify([tables.map(t => [t.name, rows(`SELECT * FROM "${t.name}"`)]), r2]);
}
const revisions = (docId = "d1") =>
  rows(`SELECT editor_id, editor_name, created_at, changelog, contributors, title, id FROM asset_revisions WHERE asset_id = '${docId}' ORDER BY created_at, id`);
const docRow = (docId = "d1") => rows(`SELECT * FROM docs WHERE id = '${docId}'`)[0];

const FORBIDDEN = [403, JSON.stringify({ ok: false, error: "Forbidden", status: 403 })];
const NOT_FOUND = [404, JSON.stringify({ ok: false, error: "Not found", status: 404 })];
const outcome = async (res: Response) => [res.status, await res.text()];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
  const d1 = createSqliteD1();
  sqlite = d1.sqlite;
  steps = [];
  open = null;
  beforeStep = null;
  hookDone = Promise.resolve();
  collabEditors = [];
  // The live body has moved on from the latest revision, as it does after a
  // realtime session, so a wrong baseline shows.
  r2 = { "p1/d1": "live body", "p1/d1/v/r1": "first body", "p1/d1/v/r2": "latest revision", "p1/d2": "never revised" };
  env = {
    DB: fakeD1(d1.db),
    ASSETS: {
      get: (key: string) => call(`R2 get ${key}`, () => {
        const body = r2[key];
        return body === undefined ? null : { text: async () => body };
      }),
      put: (key: string, body: string) => call(/\/v\//.test(key) ? "R2 put revision" : "R2 put body", () => { r2[key] = body; }),
    },
    DOC_COLLAB: {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (request: Request) => request.method === "PUT"
          ? call("collab room update", () => new Response(null))
          : call("collab contributors", () => Response.json({ editors: collabEditors.splice(0) })),
      }),
    },
  } as unknown as Env;
  sqlite.exec(`
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'author', '${T0}');
    INSERT INTO projects (id, name, owner_id, created_at, organization_id, graph_indexed_at, changelog_mode) VALUES
      ('p1', 'Site', 'author', '${T0}', 'o1', '${T0}', 'enforced'), ('p2', 'Other', 'author', '${T0}', NULL, NULL, 'off');
    INSERT INTO folders (id, name, project_id, parent_id, type, created_at) VALUES
      ('f1', 'Folder', 'p1', NULL, 'docs', '${T0}'), ('fx', 'Elsewhere', 'p2', NULL, 'docs', '${T0}');
    INSERT INTO docs (id, title, slug, project_id, author_id, published_at, created_at, updated_at) VALUES
      ('d1', 'Title', 'old-slug', 'p1', 'author', NULL, '${T0}', '${T1}'),
      ('d2', 'Fresh', NULL, 'p1', 'author', NULL, '${T0}', '${T0}');
    INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at, title) VALUES
      ('r1', 'doc', 'd1', 'p1', 'author', 'Author', '${T0}', 'Title'),
      ('r2', 'doc', 'd1', 'p1', 'author', 'Author', '${T1}', 'Title'),
      ('newer', 'doc', 'd9', 'p1', 'author', 'Author', '2026-01-03T00:00:00.000Z', 'Another doc');
  `);
  // Someone else's grants must never count for the caller.
  seedCaller("bystander", { direct: { role: "owner" }, org: { role: "owner" }, share: "edit" });
});

afterEach(() => { vi.useRealTimers(); });

const EDITORS: [name: string, caller: Caller, attributedTo: string][] = [
  ["owner", { direct: { role: "owner" } }, "p1 name"],
  ["admin", { direct: { role: "admin" } }, "p1 name"],
  ["editor", { direct: { role: "editor" } }, "p1 name"],
  ["editor with a leftover view share", { direct: { role: "editor" }, share: "view" }, "p1 name"],
  ["org-only editor", { org: { role: "editor" } }, "o1 name"],
  ["direct limited raised by an org admin role", { direct: { role: "limited" }, org: { role: "admin" } }, "o1 name"],
  ["direct editor above an org viewer role", { direct: { role: "editor" }, org: { role: "viewer" } }, "p1 name"],
];
const SHARED: [name: string, caller: Caller, attributedTo: string][] = [
  ["viewer with an edit share", { direct: { role: "viewer" }, share: "edit" }, "p1 name"],
  ["limited with an edit share", { direct: { role: "limited" }, share: "edit" }, "p1 name"],
  ["org-only viewer with an edit share", { org: { role: "viewer" }, share: "edit" }, "o1 name"],
];
const REFUSED: [name: string, caller: Caller][] = [
  ["non-member", {}],
  ["removed member with a leftover edit share", { share: "edit" }],
  ["viewer without a share", { direct: { role: "viewer" } }],
  ["viewer with a view share", { direct: { role: "viewer" }, share: "view" }],
  ["limited without a share", { direct: { role: "limited" } }],
  ["limited with a view share", { direct: { role: "limited" }, share: "view" }],
  ["org-only viewer", { org: { role: "viewer" } }],
  ["pending direct owner invite", { direct: { role: "owner", accepted: 0 } }],
  ["pending invite with an edit share", { direct: { role: "limited", accepted: 0 }, share: "edit" }],
  ["pending org owner invite", { org: { role: "owner", accepted: 0 } }],
  ["viewer with a pending org owner invite", { direct: { role: "viewer" }, org: { role: "owner", accepted: 0 } }],
];

// What a refused caller might send. All of it must be answered the same way.
const BODIES: [name: string, body: string][] = [
  ["content", JSON.stringify({ content: "new" })],
  ["a publish toggle", JSON.stringify({ publishedAt: NOW })],
  ["a move out of the site", JSON.stringify({ folderId: "fx" })],
  ["invalid JSON", "{nope"],
  ["an empty body", ""],
  ["null", "null"],
];

describe("PUT /docs/:id access matrix (real SQLite)", () => {
  it.each([...EDITORS, ...SHARED])("%s: content save goes through, credited to the caller", async (_name, caller, name) => {
    seedCaller("caller", caller);
    const before = docRow();
    const res = await put("d1", { content: "new", changelog: "why" });
    // The response is the row as read, plus this save's own fields.
    expect(await outcome(res)).toEqual([200, JSON.stringify({ ok: true, data: { ...before, updated_at: NOW, content: "new" } })]);
    expect(docRow()).toMatchObject({ title: "Title", updated_at: NOW });
    expect(revisions()).toHaveLength(3);
    const latest = revisions()[2];
    expect(latest).toMatchObject({ editor_id: "caller", editor_name: name, created_at: NOW, changelog: "why", contributors: null, title: "Title" });
    expect(r2).toEqual({ "p1/d1": "new", "p1/d1/v/r1": "first body", "p1/d1/v/r2": "latest revision", [`p1/d1/v/${latest.id}`]: "new", "p1/d2": "never revised" });
  });

  it.each(EDITORS)("%s: may publish and move", async (_name, caller) => {
    seedCaller("caller", caller);
    expect((await put("d1", { publishedAt: NOW, folderId: "f1" })).status).toBe(200);
    expect(docRow()).toMatchObject({ published_at: NOW, folder_id: "f1" });
  });

  it.each(SHARED)("%s: publish and move are ignored, even to a folder that is not allowed", async (_name, caller) => {
    seedCaller("caller", caller);
    expect((await put("d1", { content: "new", publishedAt: NOW, folderId: "fx" })).status).toBe(200);
    expect(docRow()).toMatchObject({ published_at: null, folder_id: null });
    expect(r2["p1/d1"]).toBe("new");
  });

  it.each(REFUSED)("%s: 403 whatever is sent, nothing written, R2 and the room untouched", async (_name, caller) => {
    seedCaller("caller", caller);
    collabEditors = [{ id: "typist", name: "Typist" }];
    const before = everything();
    for (const [what, body] of BODIES) {
      steps = [];
      expect(await outcome(await put("d1", body)), what).toEqual(FORBIDDEN);
      expect(steps.flat().filter(s => /^(R2|collab|D1 write)/.test(s)), what).toEqual([]);
    }
    expect(everything()).toBe(before);
    expect(collabEditors).toHaveLength(1);
  });

  it("an edit share on a different doc does not count", async () => {
    seedCaller("caller", { direct: { role: "limited" } });
    share("d2", "caller", "edit");
    expect(await outcome(await put("d1", { content: "new" }))).toEqual(FORBIDDEN);
  });

  it.each([["owner", { direct: { role: "owner" } }], ["non-member", {}]] as [string, Caller][])(
    "missing doc: 404 for %s whatever is sent", async (_name, caller) => {
      seedCaller("caller", caller);
      const before = everything();
      for (const [what, body] of BODIES) expect(await outcome(await put("nope", body)), what).toEqual(NOT_FOUND);
      expect(everything()).toBe(before);
    },
  );

  // The worker's top-level catch turns these into the usual 500.
  it.each([["{nope", SyntaxError], ["", SyntaxError], ["null", TypeError]])("allowed caller sending %j: the parse error surfaces, nothing written", async (body, error) => {
    seedCaller("caller", { direct: { role: "editor" } });
    const before = everything();
    await expect(put("d1", body)).rejects.toThrow(error);
    expect(everything()).toBe(before);
  });

  it("a move to another site's folder: 400, nothing written, even with new content", async () => {
    seedCaller("caller", { direct: { role: "editor" } });
    const before = everything();
    expect((await put("d1", { content: "new", folderId: "fx" })).status).toBe(400);
    expect(everything()).toBe(before);
  });
});

describe("PUT /docs/:id results", () => {
  beforeEach(() => seedCaller("caller", { direct: { role: "editor" } }));

  it("content equal to the latest revision: no revision and no R2 write, though the live body differs", async () => {
    collabEditors = [{ id: "typist", name: "Typist" }];
    const before = { ...r2 };
    const row = docRow();
    const res = await put("d1", { content: "latest revision" });
    expect(await outcome(res)).toEqual([200, JSON.stringify({ ok: true, data: { ...row, updated_at: NOW } })]);
    expect(revisions()).toHaveLength(2);
    expect(r2).toEqual(before);
    // Reading the room's editors clears them, so an unchanged save must not.
    expect(collabEditors).toHaveLength(1);
  });

  it("content equal to the live body but not to the latest revision: a new revision crediting the room", async () => {
    collabEditors = [{ id: "typist", name: "Typist" }];
    await put("d1", { content: "live body" });
    expect(revisions()).toHaveLength(3);
    expect(JSON.parse(String(revisions()[2].contributors))).toEqual([{ id: "caller", name: "p1 name" }, { id: "typist", name: "Typist" }]);
  });

  it("a doc with no revisions compares against the live body", async () => {
    await put("d2", { content: "never revised" });
    expect(revisions("d2")).toEqual([]);
    await put("d2", { content: "first edit" });
    expect(revisions("d2")).toHaveLength(1);
    expect(steps.flat().filter(s => s.startsWith("R2 get"))).toEqual(["R2 get p1/d2", "R2 get p1/d2"]);
  });

  it("a revision whose stored body is gone counts as empty", async () => {
    delete r2["p1/d1/v/r2"];
    await put("d1", { content: "" });
    expect(revisions()).toHaveLength(2);
    await put("d1", { content: "live body" });
    expect(revisions()).toHaveLength(3);
  });

  it("a missing changelog is accepted even on a site that enforces them (only the editor enforces it)", async () => {
    expect((await put("d1", { content: "new" })).status).toBe(200);
    expect(revisions()[2].changelog).toBeNull();
  });

  it("title and slug changes land with the content", async () => {
    await put("d1", { title: "Renamed", content: "---\nslug: New-Slug\n---\nbody" });
    expect(docRow()).toMatchObject({ title: "Renamed", slug: "new-slug" });
    expect(revisions()[2].title).toBe("Renamed");
    expect(rows("SELECT graph_indexed_at FROM projects WHERE id = 'p1'")).toEqual([{ graph_indexed_at: null }]);
  });
});

const READ_4 = "D1 read batch (4)";
const READ_3 = "D1 read batch (3)";
const WRITES = ["collab contributors", "R2 put body", "R2 put revision"];
const SAVE = ["D1 write batch", "collab room update"];

// One line per step the caller waits for, after the session check.
const STEPS: [name: string, caller: Caller, docId: string, body: object, expected: string[][]][] = [
  ["content", { direct: { role: "editor" } }, "d1", { content: "new" }, [[READ_4], ["R2 get p1/d1/v/r2"], WRITES, SAVE]],
  ["content with an edit share", { direct: { role: "limited" }, share: "edit" }, "d1", { content: "new" }, [[READ_4], ["R2 get p1/d1/v/r2"], WRITES, SAVE]],
  ["content with links", { direct: { role: "editor" } }, "d1", { content: "[[Fresh]]" }, [[READ_4], ["R2 get p1/d1/v/r2"], [WRITES[0], "D1 read batch (2)", WRITES[1], WRITES[2]], SAVE]],
  ["first revision", { direct: { role: "editor" } }, "d2", { content: "new" }, [[READ_4], ["R2 get p1/d2"], WRITES, SAVE]],
  ["identical content", { direct: { role: "editor" } }, "d1", { content: "latest revision" }, [[READ_4], ["R2 get p1/d1/v/r2"], ["D1 write batch"]]],
  ["publish toggle", { direct: { role: "editor" } }, "d1", { publishedAt: NOW }, [[READ_3], ["D1 write batch"]]],
  ["heading toggle", { direct: { role: "editor" } }, "d1", { showHeading: false }, [[READ_3], ["D1 write batch"]]],
  ["heading toggle with an edit share", { direct: { role: "viewer" }, share: "edit" }, "d1", { showHeading: false }, [[READ_3], ["D1 write batch"]]],
  ["title", { direct: { role: "editor" } }, "d1", { title: "Renamed" }, [[READ_3], ["R2 get p1/d1"], ["D1 write batch"]]],
  ["move", { direct: { role: "editor" } }, "d1", { folderId: "f1" }, [[READ_3], ["D1 folders"], ["D1 write batch"]]],
  ["move to the root with content", { direct: { role: "editor" } }, "d1", { folderId: null, content: "new" }, [[READ_4], ["R2 get p1/d1/v/r2"], WRITES, SAVE]],
  // The baseline is read after the folder check, so that check can't widen the
  // gap between the baseline and the write.
  ["move with content", { direct: { role: "editor" } }, "d1", { folderId: "f1", content: "new" }, [[READ_3], ["D1 folders"], ["D1 asset_revisions"], ["R2 get p1/d1/v/r2"], WRITES, SAVE]],
];

describe("PUT /docs/:id steps", () => {
  it.each(STEPS)("%s", async (_name, caller, docId, body, expected) => {
    seedCaller("caller", caller);
    expect((await put(docId, body)).status).toBe(200);
    expect(steps).toEqual(expected);
  });

  it.each(REFUSED)("%s: one batch", async (_name, caller) => {
    seedCaller("caller", caller);
    await put("d1", { content: "new" });
    expect(steps).toEqual([[READ_4]]);
  });

  it("a slow upload finishes before anything is read, so it can't sit between the baseline and the write", async () => {
    seedCaller("caller", { direct: { role: "editor" } });
    let upload!: ReadableStreamDefaultController<Uint8Array>;
    const url = new URL("http://localhost/docs/d1");
    const request = new Request(url, { method: "PUT", body: new ReadableStream({ start(c) { upload = c; } }), duplex: "half" } as RequestInit);
    const saving = handleDocs(request, env, { userId: "caller", email: "c@example.com" } as unknown as Session, url);
    upload.enqueue(new TextEncoder().encode('{"content":'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(steps).toEqual([]);
    upload.enqueue(new TextEncoder().encode('"new"}'));
    upload.close();
    expect((await saving).status).toBe(200);
    expect(steps).toHaveLength(4);
  });

  it("applyDocUpdate without a prefetched id (/v1 saves, restores) still looks the revision up itself", async () => {
    await applyDocUpdate(env, docRow() as unknown as DocUpdateRow, "caller", "Caller", { content: "latest revision" });
    expect(steps).toEqual([["D1 asset_revisions"], ["R2 get p1/d1/v/r2"], ["D1 write batch"]]);
  });
});

describe("PUT /docs/:id with another change landing between two steps", () => {
  // Commits a whole save by someone else at one instant, as its write batch would.
  const otherSave = (content: string) => () => {
    r2["p1/d1"] = content;
    r2["p1/d1/v/other"] = content;
    sqlite.exec(`
      INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at, title) VALUES ('other', 'doc', 'd1', 'p1', 'bystander', 'Bystander', '2026-01-31T00:00:00.000Z', 'Title');
      UPDATE docs SET updated_at = '2026-01-31T00:00:00.000Z' WHERE id = 'd1';
    `);
  };
  const editors = () => revisions().map(r => r.editor_id);

  beforeEach(() => seedCaller("caller", { direct: { role: "editor" } }));

  it.each([0, 1, 2, 3])("a different save before step %i: both stay in the history and the later one wins", async (step) => {
    beforeStep = { step, run: otherSave("theirs") };
    expect((await put("d1", { content: "mine" })).status).toBe(200);
    expect(steps).toHaveLength(4);
    expect(editors()).toEqual(["author", "author", "bystander", "caller"]);
    expect(docRow().updated_at).toBe(NOW);
    expect(r2[`p1/d1/v/${revisions()[3].id}`]).toBe("mine");
    // Between the R2 writes and the write batch the other save's body wins, as
    // it always has; the history keeps both.
    expect(r2["p1/d1"]).toBe(step === 3 ? "theirs" : "mine");
  });

  it.each([[0, 1], [1, 2], [2, 2], [3, 2]])("the same text saved before step %i: %i new revision(s)", async (step, added) => {
    beforeStep = { step, run: otherSave("same") };
    expect((await put("d1", { content: "same" })).status).toBe(200);
    expect(revisions()).toHaveLength(2 + added);
    expect(r2["p1/d1"]).toBe("same");
  });

  it("access removed before the first step: refused, nothing written", async () => {
    beforeStep = { step: 0, run: () => sqlite.exec("DELETE FROM project_members WHERE user_id = 'caller'") };
    expect(await outcome(await put("d1", { content: "new" }))).toEqual(FORBIDDEN);
    expect(revisions()).toHaveLength(2);
  });

  it("a rename landing after the read keeps the other title unless this save sets one", async () => {
    beforeStep = { step: 1, run: () => sqlite.exec("UPDATE docs SET title = 'Theirs' WHERE id = 'd1'") };
    await put("d1", { content: "new" });
    expect(docRow().title).toBe("Theirs");
  });
});
