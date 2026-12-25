import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { FakeR2 } from "../test/fakeR2";
import { createSqliteD1 } from "../test/sqliteD1";
import {
  moveToTrash, restoreFromTrash, purgeTrashEntry, emptyTrash, purgeExpiredTrash, listTrash, TRASH_RETENTION_DAYS,
} from "./trash";
import type { Env } from "../index";
import { siteFtsMatch } from "./fts";
import { ProjectFeatures } from "../lib";
import { instrument, type D1Call } from "../test/instrumentD1";
import { seedSession, TEST_JWT_SECRET } from "../test/session";
import { hashApiKey } from "./apiKeys";
import worker from "../index";

// Runs against real SQLite with every migration applied (see test/sqliteD1.ts):
// the bin is mostly SQL - FK cascades, recursive subtree CTEs, batch
// atomicity - which a queue mock would only echo back.

const T0 = "2026-10-01T00:00:00.000Z";

let sqlite: DatabaseSync;
let env: Env;
let r2: FakeR2;

function exec(sql: string, ...args: (string | number | null)[]) {
  sqlite.prepare(sql).run(...args);
}
function rows(sql: string, ...args: (string | number | null)[]) {
  return sqlite.prepare(sql).all(...args).map(r => ({ ...r }));
}
const count = (table: string, where = "1=1", ...args: string[]) =>
  Number(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args)!.n);

function folder(id: string, parentId: string | null, name = id) {
  exec("INSERT INTO folders (id, name, project_id, parent_id, created_at) VALUES (?, ?, 'p1', ?, ?)", id, name, parentId, T0);
}
function doc(id: string, folderId: string | null, extra: { slug?: string } = {}) {
  exec(
    "INSERT INTO docs (id, title, project_id, author_id, folder_id, slug, created_at, updated_at) VALUES (?, ?, 'p1', 'u1', ?, ?, ?, ?)",
    id, `Title ${id}`, folderId, extra.slug ?? null, T0, T0,
  );
  exec("INSERT INTO docs_fts (doc_id, project_id, pid, title, body) VALUES (?, 'p1', hex('p1'), ?, ?)", id, `Title ${id}`, `body of ${id}`);
  exec("INSERT INTO docs_fts_map (rid, doc_id) VALUES (last_insert_rowid(), ?)", id);
  r2.keys.add(`p1/${id}`);
}
function file(id: string, folderId: string | null, size = 100) {
  exec(
    "INSERT INTO files (id, name, mime_type, size, project_id, folder_id, uploaded_by, created_at) VALUES (?, ?, 'image/png', ?, 'p1', ?, 'u1', ?)",
    id, `${id}.png`, size, folderId, T0,
  );
  r2.keys.add(`files/${id}`);
}

beforeEach(() => {
  const d1 = createSqliteD1();
  sqlite = d1.sqlite;
  r2 = new FakeR2();
  env = { DB: d1.db, ASSETS: r2 } as unknown as Env;
  exec("INSERT INTO projects (id, name, owner_id, created_at, graph_indexed_at) VALUES ('p1', 'Site', 'u1', ?, ?)", T0, T0);
  exec("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p2', 'Other', 'u1', ?)", T0);
  exec("INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at) VALUES ('m1', 'p1', 'u1', 'a@x', 'Alice', 'owner', 'u1', ?)", T0);
});

describe("moveToTrash", () => {
  it("bins a folder subtree as ONE entry and removes every row from the live tables", async () => {
    folder("A", null, "Alpha");
    folder("B", "A", "Beta");
    folder("C", "B");
    doc("d1", "A");
    doc("d2", "C");
    doc("outside", null);
    file("f1", "B", 300);
    file("f2", "C", 200);

    const res = await moveToTrash(env, { projectId: "p1", type: "folder", id: "A", deletedBy: "u1" });

    expect(res).toEqual({ entryId: expect.any(String), homeDocMoved: false });
    // Nothing from the subtree leaks to the root (the old SET NULL behaviour).
    expect(count("folders")).toBe(0);
    expect(rows("SELECT id FROM docs")).toEqual([{ id: "outside" }]);
    expect(count("files")).toBe(0);
    expect(rows("SELECT doc_id FROM docs_fts")).toEqual([{ doc_id: "outside" }]);
    // The FTS rowid map loses the binned docs' rows with them.
    expect(rows("SELECT doc_id FROM docs_fts_map")).toEqual([{ doc_id: "outside" }]);

    const [entry] = await listTrash(env.DB, "p1");
    expect(entry).toMatchObject({
      item_type: "folder", item_id: "A", name: "Alpha", folder_id: null,
      doc_count: 2, file_count: 2, folder_count: 2, size: 500, deleted_by_name: "Alice",
    });
    expect(count("trash_items", "entry_id = ?", entry.id)).toBe(7);
    // Binary objects are kept until purge.
    expect(r2.keys.has("files/f1")).toBe(true);
    // Graph index invalidated (a binned title may have resolved wikilinks).
    expect(rows("SELECT graph_indexed_at FROM projects WHERE id = 'p1'")).toEqual([{ graph_indexed_at: null }]);
  });

  it("records the parent folder path for display", async () => {
    folder("A", null, "Alpha");
    folder("B", "A", "Beta");
    doc("d1", "B");
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" });
    const [entry] = await listTrash(env.DB, "p1");
    expect(entry).toMatchObject({ name: "Title d1", folder_id: "B", folder_path: "Alpha / Beta", doc_count: 1 });
  });

  it("keeps the site's home doc out of a binned folder by moving it to the root", async () => {
    folder("A", null);
    doc("home", "A");
    doc("d1", "A");
    exec("UPDATE projects SET home_doc_id = 'home' WHERE id = 'p1'");

    const res = await moveToTrash(env, { projectId: "p1", type: "folder", id: "A", deletedBy: "u1" });

    expect(res?.homeDocMoved).toBe(true);
    expect(rows("SELECT id, folder_id FROM docs")).toEqual([{ id: "home", folder_id: null }]);
  });

  it("returns null for an item in another project (no cross-site binning)", async () => {
    doc("d1", null);
    expect(await moveToTrash(env, { projectId: "p2", type: "doc", id: "d1", deletedBy: "u1" })).toBeNull();
    expect(count("docs")).toBe(1);
    expect(count("trash_entries")).toBe(0);
  });
});

// Everything moveToTrash can touch, as it was before a delete.
const LIVE_TABLES = ["docs", "files", "folders", "doc_shares", "site_reports", "asset_revisions"] as const;
function liveState() {
  return {
    ...(Object.fromEntries(LIVE_TABLES.map(t => [t, rows(`SELECT * FROM ${t} ORDER BY id`)])) as Record<(typeof LIVE_TABLES)[number], Record<string, unknown>[]>),
    // Through the map, so an FTS row without its map entry (or the reverse) shows.
    fts: rows("SELECT f.doc_id, f.project_id, f.pid, f.title, f.body FROM docs_fts_map m JOIN docs_fts f ON f.rowid = m.rid AND f.doc_id = m.doc_id ORDER BY f.doc_id"),
    ftsCount: count("docs_fts"),
    ftsMapCount: count("docs_fts_map"),
    projects: rows("SELECT id, home_doc_id, features FROM projects ORDER BY id"),
  };
}
function share(id: string, docId: string, userId: string) {
  exec("INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at) VALUES (?, ?, ?, 'p1', 'u1', ?)", id, docId, userId, T0);
}
// A doc with one of everything that hangs off a doc.
function richDoc(id: string, folderId: string | null) {
  doc(id, folderId, { slug: `slug-${id}` });
  exec("UPDATE docs SET tags = '[\"a\"]', sidebar_position = 3, published_at = ? WHERE id = ?", T0, id);
  share(`${id}-s1`, id, "u2");
  share(`${id}-s2`, id, "u3");
  exec("INSERT INTO site_reports (id, project_id, doc_id, note) VALUES (?, 'p1', ?, 'spam')", `${id}-r1`, id);
  exec("INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at) VALUES (?, 'doc', ?, 'p1', 'u1', 'A', ?)", `${id}-v1`, id, T0);
  exec("INSERT INTO doc_ai_summaries (doc_id, summary, version) VALUES (?, 's', 'v')", id);
}
function link(from: string, to: string) {
  exec("INSERT INTO doc_links (source_doc_id, target_doc_id, project_id) VALUES (?, ?, 'p1')", from, to);
}

interface Scenario {
  type: "doc" | "file" | "folder";
  id: string;
  seed: () => void;
  docs?: string[];
  files?: string[];
  // Folder id -> depth below the binned folder.
  folders?: Record<string, number>;
  homeDocMoved?: boolean;
  path?: string;
  // D1 round trips made by moveToTrash itself, without a collab binding.
  trips: number;
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const BIG_DOCS = range(120).map(i => `big-d${String(i).padStart(3, "0")}`);
const BIG_FILES = range(60).map(i => `big-f${String(i).padStart(2, "0")}`);

const SCENARIOS: Record<string, Scenario> = {
  "a root doc": { type: "doc", id: "d1", seed: () => doc("d1", null), docs: ["d1"], trips: 3 },
  "a doc in a folder": {
    type: "doc", id: "d1", docs: ["d1"], path: "Alpha / Beta", trips: 3,
    seed: () => { folder("A", null, "Alpha"); folder("B", "A", "Beta"); doc("d1", "B"); },
  },
  "a doc with shares, links, revisions, reports and a search row": {
    type: "doc", id: "d1", docs: ["d1"], trips: 3,
    seed: () => { richDoc("d1", null); link("d1", "other"); link("other", "d1"); },
  },
  "a file": { type: "file", id: "f1", seed: () => file("f1", null), files: ["f1"], trips: 2 },
  "a file in a folder": {
    type: "file", id: "f1", files: ["f1"], path: "Alpha", trips: 3,
    seed: () => { folder("A", null, "Alpha"); file("f1", "A"); },
  },
  "an empty folder": { type: "folder", id: "A", seed: () => folder("A", null), folders: { A: 0 }, trips: 3 },
  "a nested folder of 180+ items": {
    type: "folder", id: "A", docs: BIG_DOCS, files: BIG_FILES, folders: { A: 0, B: 1, C: 2, D: 1 }, path: "Top", trips: 6,
    seed: () => {
      folder("top", null, "Top"); folder("A", "top"); folder("B", "A"); folder("C", "B"); folder("D", "A");
      const parents = ["A", "B", "C", "D"];
      BIG_DOCS.forEach((id, i) => (i % 7 === 0 ? richDoc : doc)(id, parents[i % 4]));
      BIG_FILES.forEach((id, i) => file(id, parents[i % 4], i));
      link(BIG_DOCS[0], BIG_DOCS[119]);
    },
  },
  "a folder holding the home doc": {
    type: "folder", id: "A", docs: ["d1"], folders: { A: 0, B: 1 }, homeDocMoved: true, trips: 4,
    seed: () => {
      folder("A", null); folder("B", "A"); richDoc("home", "B"); richDoc("d1", "B");
      exec("UPDATE projects SET home_doc_id = 'home' WHERE id = 'p1'");
    },
  },
};

describe("moveToTrash contents", () => {
  beforeEach(() => {
    // Neighbours that must never be touched.
    folder("keep-folder", null);
    richDoc("other", "keep-folder");
    file("keep-file", "keep-folder");
  });

  for (const [name, sc] of Object.entries(SCENARIOS)) {
    const docIds = sc.docs ?? [];
    const fileIds = sc.files ?? [];
    const folderDepths = sc.folders ?? {};
    const bin = (e = env) => moveToTrash(e, { projectId: "p1", type: sc.type, id: sc.id, deletedBy: "u1", now: new Date(T0) });

    it(`snapshots exactly what leaves the live tables: ${name}`, async () => {
      sc.seed();
      const before = liveState();
      const find = (table: "docs" | "files" | "folders", id: string) => before[table].find(r => r.id === id)!;

      const res = (await bin())!;
      expect(res.homeDocMoved).toBe(sc.homeDocMoved ?? false);

      // The bin: one entry, one item per row, snapshots byte-for-byte.
      const root = find(({ doc: "docs", file: "files", folder: "folders" } as const)[sc.type], sc.id);
      expect(rows("SELECT * FROM trash_entries")).toEqual([{
        id: res.entryId, project_id: "p1", item_type: sc.type, item_id: sc.id,
        name: sc.type === "doc" ? root.title : root.name,
        folder_id: root[sc.type === "folder" ? "parent_id" : "folder_id"], folder_path: sc.path ?? null,
        doc_count: docIds.length, file_count: fileIds.length,
        folder_count: Math.max(0, Object.keys(folderDepths).length - 1),
        size: fileIds.reduce((n, id) => n + Number(find("files", id).size), 0),
        deleted_by: "u1", deleted_at: T0,
      }]);
      const item = (type: string, id: string, depth: number, row: unknown, extra: string | null) =>
        ({ entry_id: res.entryId, project_id: "p1", item_type: type, item_id: id, depth, row_json: JSON.stringify(row), extra_json: extra });
      const expected = [
        ...docIds.map(id => {
          const shares = before.doc_shares.filter(s => s.doc_id === id);
          const fts = before.fts.find(f => f.doc_id === id)!;
          const reportIds = before.site_reports.filter(r => r.doc_id === id).map(r => r.id);
          return item("doc", id, 0, find("docs", id), JSON.stringify({
            ...(shares.length ? { shares } : {}), fts: { title: fts.title, body: fts.body }, ...(reportIds.length ? { reportIds } : {}),
          }));
        }),
        ...fileIds.map(id => item("file", id, 0, find("files", id), null)),
        ...Object.entries(folderDepths).map(([id, depth]) => item("folder", id, depth, find("folders", id), null)),
      ];
      expect(rows("SELECT * FROM trash_items ORDER BY item_type, item_id")).toEqual(
        expected.sort((a, b) => (a.item_type + a.item_id < b.item_type + b.item_id ? -1 : 1)));

      // The live tables: everything else is untouched.
      const gone = new Set([...docIds, ...fileIds, ...Object.keys(folderDepths)]);
      expect(liveState()).toEqual({
        ...before,
        docs: before.docs.filter(d => !gone.has(d.id as string)).map(d => (sc.homeDocMoved && d.id === "home" ? { ...d, folder_id: null } : d)),
        files: before.files.filter(f => !gone.has(f.id as string)),
        folders: before.folders.filter(f => !gone.has(f.id as string)),
        doc_shares: before.doc_shares.filter(s => !gone.has(s.doc_id as string)),
        site_reports: before.site_reports.map(r => (gone.has(r.doc_id as string) ? { ...r, doc_id: null } : r)),
        fts: before.fts.filter(f => !gone.has(f.doc_id as string)),
        ftsCount: before.ftsCount - docIds.length,
        ftsMapCount: before.ftsMapCount - docIds.length,
      });
      expect(count("doc_links")).toBe(0);
      // Only a missing doc can change what a link resolves to.
      expect(rows("SELECT graph_indexed_at FROM projects WHERE id = 'p1'")).toEqual([{ graph_indexed_at: docIds.length ? null : T0 }]);
    });

    it(`restores to the original state: ${name}`, async () => {
      sc.seed();
      const before = liveState();
      const { entryId } = (await bin())!;
      await restoreFromTrash(env, "p1", entryId);
      expect(liveState()).toEqual(sc.homeDocMoved
        ? { ...before, docs: before.docs.map(d => (d.id === "home" ? { ...d, folder_id: null } : d)) }
        : before);
      expect(count("trash_entries") + count("trash_items")).toBe(0);
    });

    it(`makes ${sc.trips} D1 round trips, one of them the write: ${name}`, async () => {
      sc.seed();
      const calls: D1Call[] = [];
      await bin({ ...env, DB: instrument(env.DB, calls) });
      expect(calls).toHaveLength(sc.trips);
      const writes = calls.filter(c => c.sql.some(q => /^\s*(INSERT|UPDATE|DELETE)/i.test(q)));
      expect(writes).toEqual([calls[calls.length - 1]]);
      // D1 allows 100 bound parameters per statement.
      for (const q of calls.flatMap(c => c.sql)) expect((q.match(/\?/g) ?? []).length).toBeLessThanOrEqual(50);
    });
  }

  it("returns null and changes nothing for an id that is already gone", async () => {
    doc("d1", null);
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" });
    const before = { live: liveState(), entries: rows("SELECT * FROM trash_entries"), items: rows("SELECT * FROM trash_items") };
    for (const type of ["doc", "file", "folder"] as const) {
      expect(await moveToTrash(env, { projectId: "p1", type, id: "d1", deletedBy: "u1" })).toBeNull();
    }
    expect({ live: liveState(), entries: rows("SELECT * FROM trash_entries"), items: rows("SELECT * FROM trash_items") }).toEqual(before);
  });

  it("changes nothing at all when the graph invalidation fails", async () => {
    folder("A", null);
    richDoc("d1", "A");
    exec("CREATE TRIGGER fail_graph BEFORE UPDATE OF graph_indexed_at ON projects BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const before = liveState();
    await expect(moveToTrash(env, { projectId: "p1", type: "folder", id: "A", deletedBy: "u1" })).rejects.toThrow("boom");
    expect(liveState()).toEqual(before);
    expect(count("trash_entries") + count("trash_items")).toBe(0);
  });

  it("changes nothing at all, graph included, when the delete fails", async () => {
    richDoc("d1", null);
    exec("CREATE TRIGGER fail_delete BEFORE DELETE ON docs BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const before = liveState();
    await expect(moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" })).rejects.toThrow("boom");
    expect(liveState()).toEqual(before);
    expect(count("trash_entries") + count("trash_items")).toBe(0);
    expect(rows("SELECT graph_indexed_at FROM projects WHERE id = 'p1'")).toEqual([{ graph_indexed_at: T0 }]);
  });
});

// Runs `change` just before round trip number `trip` (1-based) reaches the DB.
function changeBeforeTrip(db: D1Database, trip: number, change: () => void): D1Database {
  const calls: D1Call[] = [];
  const push = calls.push.bind(calls);
  calls.push = (...c) => { const n = push(...c); if (n === trip) change(); return n; };
  return instrument(db, calls);
}

describe("moveToTrash while something else changes the item", () => {
  // Trips for a doc: 1 = its row, 2 = shares/search/reports, 3 = the write.
  const binDoc = (db: D1Database) => moveToTrash({ ...env, DB: db }, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" });

  it("keeps a share, search text and report added after the doc's row was read", async () => {
    doc("d1", null);
    const { entryId } = (await binDoc(changeBeforeTrip(env.DB, 2, () => {
      share("late", "d1", "u9");
      exec("UPDATE docs_fts SET body = 'late text' WHERE doc_id = 'd1'");
      exec("INSERT INTO site_reports (id, project_id, doc_id, note) VALUES ('late', 'p1', 'd1', 'spam')");
    })))!;
    await restoreFromTrash(env, "p1", entryId);
    expect(rows("SELECT id FROM doc_shares")).toEqual([{ id: "late" }]);
    expect(rows("SELECT body FROM docs_fts")).toEqual([{ body: "late text" }]);
    expect(rows("SELECT doc_id FROM site_reports")).toEqual([{ doc_id: "d1" }]);
  });

  it("fails without losing anything when someone else bins the doc first", async () => {
    richDoc("d1", null);
    const before = liveState();
    // The other delete lands just before the first batch (the reads), then just
    // before the second (the write).
    for (const target of [1, 2]) {
      let batches = 0;
      const db = {
        prepare: (sql: string) => env.DB.prepare(sql),
        batch: async (stmts: D1PreparedStatement[]) => {
          if (++batches === target) await binDoc(env.DB);
          return env.DB.batch(stmts);
        },
      } as unknown as D1Database;
      await expect(binDoc(db)).rejects.toThrow(/UNIQUE/);
      const entries = await listTrash(env.DB, "p1");
      expect(entries).toHaveLength(1);
      await restoreFromTrash(env, "p1", entries[0].id);
      expect(liveState()).toEqual(before);
    }
  });
});

describe("moveToTrash and live collab rooms", () => {
  function withRooms(calls: D1Call[], fail = false) {
    const resets: { name: string; docStillLive: boolean; tripsBefore: number }[] = [];
    const DOC_COLLAB = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (req: Request) => {
          expect(req.method).toBe("DELETE");
          resets.push({ name, docStillLive: count("docs", "id = ?", name.split(":")[1]) > 0, tripsBefore: calls.length });
          if (fail) throw new Error("room down");
          return new Response(null, { status: 204 });
        },
      }),
    };
    return { resets, env: { ...env, DB: instrument(env.DB, calls), DOC_COLLAB } as unknown as Env };
  }
  const realtime = () => exec("UPDATE projects SET features = ? WHERE id = 'p1'", ProjectFeatures.REALTIME);

  it("resets the room after the write, and a failing room doesn't fail the delete", async () => {
    realtime();
    doc("d1", null);
    const calls: D1Call[] = [];
    const rooms = withRooms(calls, true);
    expect(await moveToTrash(rooms.env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" })).not.toBeNull();
    // Trip 4 is the realtime check, made once the doc is gone.
    expect(rooms.resets).toEqual([{ name: "p1:d1", docStillLive: false, tripsBefore: 4 }]);
  });

  it("caps resets at 50 rooms", async () => {
    realtime();
    folder("A", null);
    range(60).forEach(i => doc(`d${i}`, "A"));
    const rooms = withRooms([]);
    await moveToTrash(rooms.env, { projectId: "p1", type: "folder", id: "A", deletedBy: "u1" });
    expect(rooms.resets).toHaveLength(50);
  });

  it("resets nothing when realtime is off, the write failed, or only a file was binned", async () => {
    doc("d1", null);
    file("f1", null);
    const rooms = withRooms([]);
    await moveToTrash(rooms.env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" });
    realtime();
    await moveToTrash(rooms.env, { projectId: "p1", type: "file", id: "f1", deletedBy: "u1" });
    doc("d2", null);
    exec("CREATE TRIGGER fail_delete BEFORE DELETE ON docs BEGIN SELECT RAISE(ABORT, 'boom'); END");
    await expect(moveToTrash(rooms.env, { projectId: "p1", type: "doc", id: "d2", deletedBy: "u1" })).rejects.toThrow("boom");
    expect(rooms.resets).toEqual([]);
  });
});

// Whole requests through the worker, collab bound as in production.
describe("D1 round trips per delete request", () => {
  const cases: [string, string, () => void, number][] = [
    ["doc at the root", "/docs/d1", () => doc("d1", null), 8],
    ["doc in a folder", "/docs/d1", () => { folder("A", null); doc("d1", "A"); }, 8],
    ["file at the root", "/files/f1", () => file("f1", null), 5],
    ["file in a folder", "/files/f1", () => { folder("A", null); file("f1", "A"); }, 6],
    ["folder with 3 docs", "/folders/A", () => { folder("A", null); range(3).forEach(i => doc(`d${i}`, "A")); }, 8],
    ["nested folder with 120 docs", "/folders/A", () => { folder("top", null); folder("A", "top"); BIG_DOCS.forEach(id => doc(id, "A")); }, 10],
    ["doc through /v1", "/v1/docs/d1", () => doc("d1", null), 10],
  ];
  for (const [name, path, seed, trips] of cases) {
    it(`${name}: ${trips}`, async () => {
      seed();
      const calls: D1Call[] = [];
      let token = await seedSession(sqlite, { userId: "u1" });
      if (path.startsWith("/v1")) {
        token = "annx_trashTripsTestSecret_0123456789abcdefghijkl";
        exec(
          `INSERT INTO api_keys (id, user_id, project_id, name, key_hash, key_prefix, scope, can_invite, created_at, expires_at)
           VALUES ('k1', 'u1', 'p1', 'k', ?, 'annx_trashT', 'readwrite', 0, ?, NULL)`, await hashApiKey(token), T0);
      }
      const res = await worker.fetch(
        new Request(`http://localhost${path}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }),
        { ...env, DB: instrument(env.DB, calls), JWT_SECRET: TEST_JWT_SECRET, OIDC_ISSUER: "https://auth.example", DOC_COLLAB: { idFromName: (n: string) => n } } as unknown as Env,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, data: { deleted: true } });
      expect(calls).toHaveLength(trips);
    });
  }
});

describe("restoreFromTrash", () => {
  it("round-trips a folder subtree, including shares, the FTS row and report pointers", async () => {
    folder("A", null);
    folder("B", "A");
    doc("d1", "B");
    file("f1", "A");
    exec("INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at) VALUES ('s1', 'd1', 'u2', 'p1', 'u1', ?)", T0);
    exec("INSERT INTO site_reports (id, project_id, doc_id, note) VALUES ('r1', 'p1', 'd1', 'spam')");
    const before = {
      folders: rows("SELECT * FROM folders ORDER BY id"),
      docs: rows("SELECT * FROM docs"),
      files: rows("SELECT * FROM files"),
      fts: rows("SELECT title, body, pid, doc_id, project_id FROM docs_fts"),
    };

    const { entryId } = (await moveToTrash(env, { projectId: "p1", type: "folder", id: "A", deletedBy: "u1" }))!;
    // The delete cascades took these - the snapshot is what brings them back.
    expect(count("doc_shares")).toBe(0);
    expect(rows("SELECT doc_id FROM site_reports")).toEqual([{ doc_id: null }]);

    const res = await restoreFromTrash(env, "p1", entryId);

    expect(res).toEqual({ type: "folder", itemId: "A", folderId: null });
    expect(rows("SELECT * FROM folders ORDER BY id")).toEqual(before.folders);
    expect(rows("SELECT * FROM docs")).toEqual(before.docs);
    expect(rows("SELECT * FROM files")).toEqual(before.files);
    expect(rows("SELECT id, user_id FROM doc_shares")).toEqual([{ id: "s1", user_id: "u2" }]);
    // The FTS row comes back exactly (title, body, site token), with a map row
    // pointing at it, and is findable by a site-scoped search again.
    expect(rows("SELECT title, body, pid, doc_id, project_id FROM docs_fts")).toEqual(before.fts);
    expect(rows("SELECT m.doc_id FROM docs_fts_map m JOIN docs_fts f ON f.rowid = m.rid AND f.doc_id = m.doc_id"))
      .toEqual([{ doc_id: "d1" }]);
    expect(count("docs_fts_map")).toBe(1);
    expect(rows("SELECT doc_id FROM docs_fts WHERE docs_fts MATCH ?", siteFtsMatch("p1", "body"))).toEqual([{ doc_id: "d1" }]);
    expect(rows("SELECT doc_id FROM site_reports")).toEqual([{ doc_id: "d1" }]);
    expect(count("trash_entries")).toBe(0);
    expect(count("trash_items")).toBe(0);
  });

  it("restores into the original folder when it still exists", async () => {
    folder("A", null);
    doc("d1", "A");
    const { entryId } = (await moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" }))!;
    expect(await restoreFromTrash(env, "p1", entryId)).toMatchObject({ folderId: "A" });
    expect(rows("SELECT folder_id FROM docs")).toEqual([{ folder_id: "A" }]);
  });

  it("falls back to the site root when the original folder is gone", async () => {
    folder("A", null);
    file("f1", "A");
    const fileEntry = (await moveToTrash(env, { projectId: "p1", type: "file", id: "f1", deletedBy: "u1" }))!;
    await moveToTrash(env, { projectId: "p1", type: "folder", id: "A", deletedBy: "u1" });

    expect(await restoreFromTrash(env, "p1", fileEntry.entryId)).toMatchObject({ folderId: null });
    expect(rows("SELECT folder_id FROM files")).toEqual([{ folder_id: null }]);
  });

  it("drops a custom slug another doc claimed while this one was binned", async () => {
    doc("d1", null, { slug: "intro" });
    const { entryId } = (await moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" }))!;
    doc("d2", null, { slug: "intro" });

    await restoreFromTrash(env, "p1", entryId);

    expect(rows("SELECT id, slug FROM docs ORDER BY id")).toEqual([{ id: "d1", slug: null }, { id: "d2", slug: "intro" }]);
  });

  it("is scoped to the project", async () => {
    doc("d1", null);
    const { entryId } = (await moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" }))!;
    expect(await restoreFromTrash(env, "p2", entryId)).toBeNull();
    expect(count("docs")).toBe(0);
  });
});

describe("purging", () => {
  it("purgeTrashEntry deletes R2 bodies, revisions and file bytes, then the rows", async () => {
    folder("A", null);
    doc("d1", "A");
    file("f1", "A");
    doc("keep", null);
    exec("INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at) VALUES ('rev1', 'doc', 'd1', 'p1', 'u1', 'A', ?)", T0);
    r2.keys.add("p1/d1/v/rev1");
    const { entryId } = (await moveToTrash(env, { projectId: "p1", type: "folder", id: "A", deletedBy: "u1" }))!;

    await purgeTrashEntry(env, { id: entryId, project_id: "p1" });

    expect([...r2.keys]).toEqual(["p1/keep"]);
    expect(count("asset_revisions")).toBe(0);
    expect(count("trash_entries")).toBe(0);
    expect(count("trash_items")).toBe(0);
  });

  it("purgeExpiredTrash only removes entries past the retention window", async () => {
    doc("old", null);
    doc("new", null);
    const now = new Date("2026-11-15T00:00:00.000Z");
    const day = 24 * 60 * 60 * 1000;
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "old", deletedBy: "u1", now: new Date(now.getTime() - (TRASH_RETENTION_DAYS + 1) * day) });
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "new", deletedBy: "u1", now: new Date(now.getTime() - (TRASH_RETENTION_DAYS - 1) * day) });

    expect(await purgeExpiredTrash(env, { now })).toBe(1);
    expect(rows("SELECT item_id FROM trash_entries")).toEqual([{ item_id: "new" }]);
  });

  it("emptyTrash purges only the given project's entries", async () => {
    doc("d1", null);
    doc("d2", null);
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" });
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "d2", deletedBy: "u1" });
    exec("INSERT INTO trash_entries (id, project_id, item_type, item_id, name, deleted_by, deleted_at) VALUES ('other', 'p2', 'doc', 'x', 'x', 'u1', ?)", T0);

    expect(await emptyTrash(env, "p1")).toEqual({ purged: 2, remaining: 0 });
    expect(rows("SELECT id FROM trash_entries")).toEqual([{ id: "other" }]);
  });

  const revision = (id: string, docId: string) => {
    exec("INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at) VALUES (?, 'doc', ?, 'p1', 'u1', 'A', ?)", id, docId, T0);
    r2.keys.add(`p1/${docId}/v/${id}`);
  };

  it("empties a bin full of single items in a few round trips", async () => {
    doc("keep", null);
    revision("keep-rev", "keep");
    for (let i = 0; i < 120; i++) {
      const [type, id] = i % 6 === 0 ? ["file" as const, `f${i}`] : ["doc" as const, `d${i}`];
      if (type === "file") file(id, null);
      else { doc(id, null); revision(`rev${i}`, id); }
      await moveToTrash(env, { projectId: "p1", type, id, deletedBy: "u1" });
    }
    const calls: D1Call[] = [];
    expect(await emptyTrash({ ...env, DB: instrument(env.DB, calls) }, "p1")).toEqual({ purged: 120, remaining: 0 });
    expect(calls).toHaveLength(6); // entries, items, revisions, the mark, the deletes, what is left
    expect([...r2.keys].sort()).toEqual(["p1/keep", "p1/keep/v/keep-rev"]);
    expect(rows("SELECT id FROM asset_revisions")).toEqual([{ id: "keep-rev" }]);
    expect(count("trash_items")).toBe(0);
  });

  it("purges a folder too big for one group, and entries of two sites, by the right keys", async () => {
    folder("A", null);
    for (let i = 0; i < 450; i++) doc(`d${i}`, "A");
    revision("rev449", "d449");
    doc("single", null);
    const old = { deletedBy: "u1", now: new Date(T0) };
    await moveToTrash(env, { projectId: "p1", type: "folder", id: "A", ...old });
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "single", ...old });
    exec("INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES ('o', 'O', 'p2', 'u1', ?, ?)", T0, T0);
    exec("INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at) VALUES ('rev-o', 'doc', 'o', 'p2', 'u1', 'A', ?)", T0);
    r2.keys.add("p2/o").add("p2/o/v/rev-o");
    await moveToTrash(env, { projectId: "p2", type: "doc", id: "o", ...old });
    expect(await purgeExpiredTrash(env, { now: new Date("2027-01-01T00:00:00.000Z") })).toBe(3);
    expect([...r2.keys]).toEqual([]);
    expect(count("asset_revisions")).toBe(0);
    expect(count("trash_entries")).toBe(0);
  });

  it("leaves the groups after a failed one restorable", async () => {
    folder("A", null);
    for (let i = 0; i < 150; i++) doc(`a${i}`, "A");
    folder("B", null);
    for (let i = 0; i < 60; i++) file(`b${i}`, "B");
    for (const [id, at] of [["A", 1], ["B", 2]] as const) {
      await moveToTrash(env, { projectId: "p1", type: "folder", id, deletedBy: "u1", now: new Date(at * 1000) });
    }
    const failing = { ...env, ASSETS: { delete: () => Promise.reject(new Error("R2 down")) } } as unknown as Env;
    await expect(emptyTrash(failing, "p1")).rejects.toThrow("R2 down");
    const [b, ...others] = await listTrash(env.DB, "p1");
    expect(others).toEqual([]);
    expect(await restoreFromTrash(env, "p1", b.id)).toMatchObject({ itemId: "B" });
    expect(count("files")).toBe(60);
  });

  it("keeps the entries when R2 fails, so the purge can be retried", async () => {
    doc("d1", null);
    revision("rev1", "d1");
    await moveToTrash(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "u1" });
    const failing = { ...env, ASSETS: { delete: () => Promise.reject(new Error("R2 down")) } } as unknown as Env;
    await expect(emptyTrash(failing, "p1")).rejects.toThrow("R2 down");
    expect(count("trash_items")).toBe(1);
    expect(count("asset_revisions")).toBe(1);
    expect(await emptyTrash(env, "p1")).toEqual({ purged: 1, remaining: 0 });
    expect([...r2.keys]).toEqual([]);
  });
});

describe("restoring an entry while it is being deleted for good", () => {
  const bin = async (id: string, at = Date.now()) => {
    doc(id, null);
    return (await moveToTrash(env, { projectId: "p1", type: "doc", id, deletedBy: "u1", now: new Date(at) }))!.entryId;
  };
  // A restored doc must still have its text: never one without the other.
  const expectNoneWithoutText = () => {
    for (const { id } of rows("SELECT id FROM docs")) expect([...r2.keys]).toContain(`p1/${id}`);
  };
  /** An env whose R2 deletes, or whose D1 batches (or just the one with `sql`), wait for `during` first. */
  const withR2 = (during: () => Promise<unknown>): Env => ({
    ...env, ASSETS: { delete: async (keys: string[]) => { await during(); return r2.delete(keys); } },
  }) as unknown as Env;
  const beforeBatch = (during: () => Promise<unknown>, sql = ""): Env => ({
    ...env, DB: {
      prepare: (s: string) => env.DB.prepare(s),
      batch: async (stmts: (D1PreparedStatement & { sql?: string })[]) => {
        if (stmts.some(s => s.sql?.includes(sql))) await during();
        return env.DB.batch(stmts);
      },
    },
  }) as unknown as Env;
  const history = (id: string) => {
    exec("INSERT INTO asset_revisions (id, asset_type, asset_id, project_id, editor_id, editor_name, created_at) VALUES (?, 'doc', ?, 'p1', 'u1', 'A', ?)", `${id}-rev`, id, T0);
    r2.keys.add(`p1/${id}/v/${id}-rev`);
  };

  it("keeps the text and history of a doc restored just before its group is deleted", async () => {
    for (const id of ["d1", "d2", "d3"]) history(id);
    await bin("d1");
    const second = await bin("d2");
    await bin("d3");
    let restored: unknown;
    const res = await emptyTrash(beforeBatch(async () => { restored = await restoreFromTrash(env, "p1", second); }, "UPDATE trash_entries"), "p1");
    expect(restored).toMatchObject({ itemId: "d2" });
    expect(res).toEqual({ purged: 2, remaining: 0 });
    expect(rows("SELECT id FROM docs")).toEqual([{ id: "d2" }]);
    expect(rows("SELECT id FROM asset_revisions")).toEqual([{ id: "d2-rev" }]);
    expect([...r2.keys].sort()).toEqual(["p1/d2", "p1/d2/v/d2-rev"]);
  });

  it("refuses to restore any entry of a group once deleting it has begun", async () => {
    await bin("d1");
    const second = await bin("d2");
    let restored: unknown = "not tried";
    const res = await emptyTrash(withR2(async () => { restored = await restoreFromTrash(env, "p1", second); }), "p1");
    expect(restored).toBeNull();
    expect(res).toEqual({ purged: 2, remaining: 0 });
    expect(count("docs")).toBe(0);
    expect(r2.keys.size).toBe(0);
  });

  it("deletes nothing when every entry of the group was restored first", async () => {
    const id = await bin("d1");
    expect(await emptyTrash(beforeBatch(() => restoreFromTrash(env, "p1", id), "UPDATE trash_entries"), "p1")).toEqual({ purged: 0, remaining: 0 });
    expect(rows("SELECT id FROM docs")).toEqual([{ id: "d1" }]);
    expectNoneWithoutText();
  });

  it("refuses to restore once deleting has begun", async () => {
    const id = await bin("d1");
    let restored: unknown = "not tried";
    await purgeTrashEntry(withR2(async () => { restored = await restoreFromTrash(env, "p1", id); }), { id, project_id: "p1" });
    expect(restored).toBeNull();
    expect(count("docs")).toBe(0);
    expect(r2.keys.size).toBe(0);
  });

  it("restores nothing when the entry is deleted between reading it and writing it back", async () => {
    const id = await bin("d1");
    expect(await restoreFromTrash(beforeBatch(() => purgeTrashEntry(env, { id, project_id: "p1" })), "p1", id)).toBeNull();
    expect(count("docs")).toBe(0);
    expect(count("docs_fts_map")).toBe(0);
  });

  it("restores nothing when deleting has begun between reading the entry and writing it back", async () => {
    const id = await bin("d1");
    const failing = withR2(() => Promise.reject(new Error("R2 down")));
    expect(await restoreFromTrash(beforeBatch(() => purgeTrashEntry(failing, { id, project_id: "p1" }).catch(() => {})), "p1", id)).toBeNull();
    expect(count("docs")).toBe(0);
  });

  it("restores once when two people restore the same entry", async () => {
    const id = await bin("d1");
    expect(await restoreFromTrash(beforeBatch(() => restoreFromTrash(env, "p1", id)), "p1", id))
      .toEqual({ type: "doc", itemId: "d1", folderId: null });
    expect(count("docs")).toBe(1);
    expectNoneWithoutText();
  });

  it("still reports a restore that fails for another reason", async () => {
    const id = await bin("d1");
    doc("d1", null);
    await expect(restoreFromTrash(env, "p1", id)).rejects.toThrow();
    expect(await listTrash(env.DB, "p1")).toHaveLength(1);
  });

  it("can still restore an entry whose deletion failed before any of its text was removed", async () => {
    const id = await bin("d1");
    const failing = beforeBatch(() => Promise.reject(new Error("D1 down")), "asset_revisions");
    await expect(purgeTrashEntry(failing, { id, project_id: "p1" })).rejects.toThrow("D1 down");
    expect(await restoreFromTrash(env, "p1", id)).toMatchObject({ itemId: "d1" });
    expectNoneWithoutText();
  });

  it("hides an entry whose deletion failed part-way, and finishes it on the next daily run", async () => {
    const id = await bin("d1");
    await expect(emptyTrash(withR2(() => Promise.reject(new Error("R2 down"))), "p1")).rejects.toThrow("R2 down");
    // Some of it may be gone already, so it can't be offered for restoring.
    expect(await listTrash(env.DB, "p1")).toEqual([]);
    expect(await restoreFromTrash(env, "p1", id)).toBeNull();
    expect(await purgeExpiredTrash(env)).toBe(1);
    expect(r2.keys.size).toBe(0);
    expect(count("trash_entries")).toBe(0);
  });
});
