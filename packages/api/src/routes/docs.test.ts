import { describe, it, expect, vi, beforeEach } from "vitest";
import { handleDocs } from "./docs";
import { createSqliteD1 } from "../test/sqliteD1";
import { seedContentFixture, ALL_P1_DOCS, SHARED_WITH_LIMITED, T0 } from "../test/contentFixture";

vi.mock("../lib/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/access")>()),
  resolveAccess: vi.fn(),
}));
vi.mock("../lib", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib")>()),
  folderInProject: vi.fn(),
}));
vi.mock("../lib/docOps", () => ({
  createDoc: vi.fn(),
  applyDocUpdate: vi.fn(),
  snapshotDocRevision: vi.fn(),
  latestDocRevisionStatement: vi.fn(),
}));
vi.mock("../lib/trash", () => ({ moveToTrash: vi.fn() }));

import { resolveAccess } from "../lib/access";
import { folderInProject } from "../lib";
import { createDoc, applyDocUpdate, snapshotDocRevision } from "../lib/docOps";
import { moveToTrash } from "../lib/trash";

const user = { userId: "user-1", email: "a@example.com" } as unknown as Parameters<typeof handleDocs>[2];

// EffectiveAccess factory - resolveAccess is always mocked, so tests pick the role.
// (GET and PUT /docs/:id and the revision reads batch their access row instead - see queueBatch there.)
function access(role: string) {
  return { role, name: "Caller", projectRole: role, orgRole: null, source: "project" } as unknown as Awaited<ReturnType<typeof resolveAccess>>;
}

function makeEnv() {
  const firsts: unknown[] = [];
  const alls: unknown[] = [];
  const runs: unknown[] = [];
  const batches: unknown[][] = [];
  const bindCalls: unknown[][] = [];
  const first = vi.fn(() => Promise.resolve(firsts.shift() ?? null));
  const all = vi.fn(() => Promise.resolve(alls.shift() ?? { results: [] }));
  const run = vi.fn(() => Promise.resolve(runs.shift() ?? { meta: { changes: 1 } }));
  const bind = vi.fn((...args: unknown[]) => { bindCalls.push(args); return { first, all, run }; });
  const prepare = vi.fn((_sql: string) => ({ bind }));
  const batch = vi.fn((stmts: unknown[]) => {
    const rows = batches.shift() ?? [];
    return Promise.resolve(stmts.map((_, i) => ({ results: rows[i] ? [rows[i]] : [] })));
  });
  const assetsGet = vi.fn(async () => ({ text: async () => "" }));
  return {
    env: {
      DB: { prepare, batch },
      ASSETS: { get: assetsGet, put: vi.fn(), delete: vi.fn() },
      // DOC_COLLAB intentionally undefined - the DO branches are skipped.
    } as unknown as Parameters<typeof handleDocs>[1],
    run,
    assetsGet,
    prepare,
    bindCalls,
    queueFirst: (v: unknown) => firsts.push(v),
    queueAll: (v: unknown) => alls.push(v),
    // One row (or null) per statement of the next DB.batch().
    queueBatch: (...rows: unknown[]) => batches.push(rows),
  };
}

function call(env: Parameters<typeof handleDocs>[1], method: string, path: string, body?: unknown) {
  const url = new URL(`http://localhost${path}`);
  return handleDocs(
    new Request(url.toString(), {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
    env, user, url,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveAccess).mockResolvedValue(access("editor"));
  vi.mocked(folderInProject).mockResolvedValue(true);
  vi.mocked(createDoc).mockResolvedValue({ id: "new-doc", title: "T", content: "", projectId: "p1", authorId: "user-1", folderId: null, publishedAt: null, createdAt: "2026", updatedAt: "2026" });
  vi.mocked(applyDocUpdate).mockResolvedValue({ updated: { id: "d1", title: "T", project_id: "p1", author_id: "user-1", published_at: null, show_heading: 1, show_last_updated: 1, folder_id: null, created_at: "2026", updated_at: "2026" }, savedContent: undefined });
  vi.mocked(moveToTrash).mockResolvedValue({ entryId: "t1", homeDocMoved: false });
  vi.mocked(snapshotDocRevision).mockResolvedValue("rev-new");
});

describe("handleDocs GET list", () => {
  it("400s without projectId", async () => {
    const { env } = makeEnv();
    const res = await call(env, "GET", "/docs");
    expect(res.status).toBe(400);
  });

  it("403s for a non-member (resolveAccess null)", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(null);
    const { env } = makeEnv();
    const res = await call(env, "GET", "/docs?projectId=p1");
    expect(res.status).toBe(403);
  });

  // Real SQLite from here: the binds, the doc_shares-driven limited query and
  // the home-doc subquery only prove themselves by running the SQL.
  function sqliteEnv() {
    const { db, sqlite } = createSqliteD1();
    seedContentFixture(sqlite);
    const { env } = makeEnv();
    return Object.assign({ ...env, DB: db } as typeof env, { sqlite });
  }
  async function ids(env: Parameters<typeof handleDocs>[1], path: string) {
    const res = await call(env, "GET", path);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { id: string; is_home: number }[] };
    return json.data;
  }

  it("lists every site doc for a full member, flagging only the home doc", async () => {
    const env = sqliteEnv();
    const rows = await ids(env, "/docs?projectId=p1");
    expect(rows.map(r => r.id).sort()).toEqual([...ALL_P1_DOCS].sort());
    expect(rows.filter(r => r.is_home === 1).map(r => r.id)).toEqual(["d-home"]);
  });

  it("supports a search query (q) for a full member", async () => {
    const env = sqliteEnv();
    expect((await ids(env, "/docs?projectId=p1&q=title d1")).map(r => r.id)).toEqual(["d1"]);
    // Subtree-scoped search: fa holds d1, fb (child) d2, fg (grandchild) d6.
    expect((await ids(env, "/docs?projectId=p1&q=title&rootFolderId=fa")).map(r => r.id).sort()).toEqual(["d1", "d2", "d6"]);
  });

  it("finds a doc by a search over D1's 50-byte LIKE limit, reading % and _ as plain characters", async () => {
    const env = sqliteEnv();
    const title = "Quarterly planning notes for the whole northern region: 100%_done";
    env.sqlite.prepare("UPDATE docs SET title = ? WHERE id = 'd1'").run(title);
    const search = async (q: string) => (await ids(env, `/docs?projectId=p1&q=${encodeURIComponent(q)}`)).map(r => r.id);
    expect(await search(title.toUpperCase())).toEqual(["d1"]);
    expect(await search("quarterly%region")).toEqual([]);
    expect((await ids(env, `/docs?projectId=p1&rootFolderId=fa&q=${encodeURIComponent(title)}`)).map(r => r.id)).toEqual(["d1"]);
  });

  it("limits a limited member to their own in-site shares on every list shape", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(access("limited"));
    const env = sqliteEnv();
    // All docs: d1/d2/d4 only - not user-2's d3, not the stray p2 share (x1).
    expect((await ids(env, "/docs?projectId=p1")).map(r => r.id).sort()).toEqual(SHARED_WITH_LIMITED);
    expect((await ids(env, "/docs?projectId=p1&q=title")).map(r => r.id).sort()).toEqual(SHARED_WITH_LIMITED);
    // Subtree search binds the CTE's rootFolderId ahead of the share filter
    // (it used to bind the userId into the folder slot and match nothing).
    expect((await ids(env, "/docs?projectId=p1&q=title&rootFolderId=fa")).map(r => r.id).sort()).toEqual(["d1", "d2"]);
    expect((await ids(env, "/docs?projectId=p1&q=title&rootFolderId=px")).map(r => r.id)).toEqual([]);
  });

  it("flags the home doc for a limited member who holds a share on it", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(access("limited"));
    const env = sqliteEnv();
    env.sqlite.prepare("INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at) VALUES ('sh', 'd-home', 'user-1', 'p1', 'owner', ?)").run(T0);
    const rows = await ids(env, "/docs?projectId=p1");
    expect(rows.map(r => [r.id, r.is_home]).sort()).toEqual([["d-home", 1], ["d1", 0], ["d2", 0], ["d4", 0]]);
  });
});

describe("handleDocs POST", () => {
  it("400s without title/projectId", async () => {
    const { env } = makeEnv();
    const res = await call(env, "POST", "/docs", { title: "T" });
    expect(res.status).toBe(400);
  });

  it("403s for a non-member", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(null);
    const { env } = makeEnv();
    const res = await call(env, "POST", "/docs", { title: "T", projectId: "p1" });
    expect(res.status).toBe(403);
  });

  it("403s for a viewer (below editor)", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(access("viewer"));
    const { env } = makeEnv();
    const res = await call(env, "POST", "/docs", { title: "T", projectId: "p1" });
    expect(res.status).toBe(403);
  });

  it("400s when the target folder isn't in the project", async () => {
    vi.mocked(folderInProject).mockResolvedValue(false);
    const { env } = makeEnv();
    const res = await call(env, "POST", "/docs", { title: "T", projectId: "p1", folderId: "bad" });
    expect(res.status).toBe(400);
  });

  it("creates a doc (201) for an editor", async () => {
    const { env } = makeEnv();
    const res = await call(env, "POST", "/docs", { title: "T", projectId: "p1", content: "hi" });
    expect(res.status).toBe(201);
    expect(createDoc).toHaveBeenCalled();
    const json = (await res.json()) as { data: { id: string } };
    expect(json.data.id).toBe("new-doc");
  });
});

describe("handleDocs POST /docs/:id/collab/reset", () => {
  it("404s when the doc is missing", async () => {
    const { env } = makeEnv(); // meta first() → null
    const res = await call(env, "POST", "/docs/d1/collab/reset");
    expect(res.status).toBe(404);
  });

  it("404s when the project is missing", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" }); // meta
    queueFirst(null); // project
    const res = await call(env, "POST", "/docs/d1/collab/reset");
    expect(res.status).toBe(404);
  });

  it("403s when realtime isn't enabled", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" });
    queueFirst({ features: 0 }); // no REALTIME bit
    const res = await call(env, "POST", "/docs/d1/collab/reset");
    expect(res.status).toBe(403);
  });

  it("403s for a viewer when realtime is enabled", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(access("viewer"));
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" });
    queueFirst({ features: 4 }); // REALTIME
    const res = await call(env, "POST", "/docs/d1/collab/reset");
    expect(res.status).toBe(403);
  });

  it("resets the room (200) for an editor", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" });
    queueFirst({ features: 4 });
    const res = await call(env, "POST", "/docs/d1/collab/reset");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { ok: boolean } };
    expect(json.data.ok).toBe(true);
  });
});

// The full role matrix runs on real SQLite in docs.access.test.ts.
describe("handleDocs GET /docs/:id/revisions", () => {
  // Batch order: doc, access row, share, data.
  const meta = { project_id: "p1" };
  const member = (role: string) => ({ project_role: role, project_name: "Caller", org_role: null, org_name: null });

  it("404s the list when the doc is missing", async () => {
    const { env } = makeEnv();
    const res = await call(env, "GET", "/docs/d1/revisions");
    expect(res.status).toBe(404);
  });

  it("403s a limited member with no doc_share", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch(meta, member("limited"), null, { id: "r1" });
    const res = await call(env, "GET", "/docs/d1/revisions");
    expect(res.status).toBe(403);
  });

  it("lists revisions for a member with the default limit of 50 and title in the rows", async () => {
    const { env, queueBatch, prepare, bindCalls } = makeEnv();
    queueBatch(meta, member("editor"), null, { id: "r1", editor_id: "user-1", title: "Old Title" });
    const res = await call(env, "GET", "/docs/d1/revisions");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { title: string }[] };
    expect(json.data).toHaveLength(1);
    expect(json.data[0].title).toBe("Old Title");
    const listSql = prepare.mock.calls.map(c => c[0] as string).find(s => s.includes("FROM asset_revisions"));
    expect(listSql).toContain("title");
    expect(listSql).toContain("ORDER BY created_at DESC, id DESC LIMIT ?3");
    expect(bindCalls).toContainEqual(["d1", "user-1", 50]);
  });

  it("clamps limit to 1..200", async () => {
    for (const [raw, clamped] of [["999", 200], ["0", 1], ["-5", 1], ["25", 25]] as const) {
      const { env, queueBatch, bindCalls } = makeEnv();
      queueBatch(meta, member("editor"));
      const res = await call(env, "GET", `/docs/d1/revisions?limit=${raw}`);
      expect(res.status).toBe(200);
      expect(bindCalls).toContainEqual(["d1", "user-1", clamped]);
    }
  });

  it("applies the before/beforeId keyset cursor as a strict (created_at, id) < comparison", async () => {
    const { env, queueBatch, prepare, bindCalls } = makeEnv();
    queueBatch(meta, member("editor"));
    const res = await call(env, "GET", "/docs/d1/revisions?limit=10&before=2026-01-02T00:00:00.000Z&beforeId=r5");
    expect(res.status).toBe(200);
    const listSql = prepare.mock.calls.map(c => c[0] as string).find(s => s.includes("FROM asset_revisions"));
    expect(listSql).toContain("(created_at < ?4 OR (created_at = ?4 AND id < ?5))");
    expect(bindCalls).toContainEqual(["d1", "user-1", 10, "2026-01-02T00:00:00.000Z", "r5"]);
  });

  it("ignores an incomplete cursor (before without beforeId)", async () => {
    const { env, queueBatch, bindCalls } = makeEnv();
    queueBatch(meta, member("editor"));
    const res = await call(env, "GET", "/docs/d1/revisions?before=2026-01-02T00:00:00.000Z");
    expect(res.status).toBe(200);
    expect(bindCalls).toContainEqual(["d1", "user-1", 50]);
  });

  it("404s a single revision that doesn't exist", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch(meta, member("editor"), null, null);
    const res = await call(env, "GET", "/docs/d1/revisions/r9");
    expect(res.status).toBe(404);
  });

  it("returns a single revision with content and title", async () => {
    const { env, queueBatch, assetsGet } = makeEnv();
    queueBatch(meta, member("editor"), null, { id: "r1", editor_id: "user-1", editor_name: "X", created_at: "2026", changelog: null, contributors: null, title: "Rev Title" });
    assetsGet.mockResolvedValueOnce({ text: async () => "body text" });
    const res = await call(env, "GET", "/docs/d1/revisions/r1");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { content: string; title: string } };
    expect(json.data.content).toBe("body text");
    expect(json.data.title).toBe("Rev Title");
  });
});

describe("handleDocs POST /docs/:id/revisions/:revisionId/restore", () => {
  const revision = { id: "r1", title: "Rev Title", created_at: "2026-01-01T00:00:00.000Z" };

  it("404s when the doc is missing", async () => {
    const { env } = makeEnv(); // doc first() → null
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(404);
  });

  it("403s for a non-member", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(null);
    const { env, queueFirst } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" }); // doc
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(403);
    expect(applyDocUpdate).not.toHaveBeenCalled();
  });

  it("403s a viewer without an edit doc_share", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(access("viewer"));
    const { env, queueFirst } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" }); // doc
    queueFirst(null); // share lookup
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(403);
    expect(applyDocUpdate).not.toHaveBeenCalled();
  });

  it("404s an unknown revision", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" }); // doc
    queueFirst(null); // revision
    const res = await call(env, "POST", "/docs/d1/revisions/r9/restore");
    expect(res.status).toBe(404);
    expect(applyDocUpdate).not.toHaveBeenCalled();
  });

  it("restores content + title with an auto changelog for an editor", async () => {
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" }); // doc
    queueFirst(revision);
    assetsGet.mockResolvedValueOnce({ text: async () => "old body" });
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(200);
    expect(applyDocUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "d1" }),
      "user-1",
      "Caller",
      { content: "old body", changelog: "Restored version from 2026-01-01T00:00:00.000Z", title: "Rev Title" },
      expect.objectContaining({ gatherContributors: expect.any(Function) }),
    );
  });

  it("restores for a viewer uplifted by an edit doc_share", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(access("viewer"));
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" }); // doc
    queueFirst({ permission: "edit" }); // share lookup
    queueFirst(revision);
    assetsGet.mockResolvedValueOnce({ text: async () => "old body" });
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(200);
    expect(applyDocUpdate).toHaveBeenCalled();
  });

  it("uses a provided changelog instead of the auto one", async () => {
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" });
    queueFirst(revision);
    assetsGet.mockResolvedValueOnce({ text: async () => "old body" });
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore", { changelog: "roll back vandalism" });
    expect(res.status).toBe(200);
    const patch = vi.mocked(applyDocUpdate).mock.calls[0][4];
    expect(patch.changelog).toBe("roll back vandalism");
  });

  it("omits title from the patch for a pre-title (NULL) revision", async () => {
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" });
    queueFirst({ ...revision, title: null });
    assetsGet.mockResolvedValueOnce({ text: async () => "old body" });
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(200);
    const patch = vi.mocked(applyDocUpdate).mock.calls[0][4];
    expect("title" in patch).toBe(false);
  });

  it("echoes content when the restore actually changed the body", async () => {
    vi.mocked(applyDocUpdate).mockResolvedValue({ updated: { id: "d1", title: "Rev Title", project_id: "p1", author_id: "user-1", published_at: null, show_heading: 1, show_last_updated: 1, folder_id: null, created_at: "2026", updated_at: "2026" }, savedContent: "old body" });
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" });
    queueFirst(revision);
    assetsGet.mockResolvedValueOnce({ text: async () => "old body" });
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { content: string } };
    expect(json.data.content).toBe("old body");
  });

  it("returns the doc without content and writes nothing when content AND title are already current (true no-op)", async () => {
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Rev Title", project_id: "p1" }); // title already matches the revision
    queueFirst(revision);
    assetsGet.mockResolvedValueOnce({ text: async () => "old body" });
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { content?: string } };
    expect(json.data.content).toBeUndefined();
    expect(snapshotDocRevision).not.toHaveBeenCalled();
  });

  it("records a revision for a title-only restore (content unchanged, title differs)", async () => {
    // applyDocUpdate's default mock returns savedContent: undefined - the
    // content-equal case. The title still changed, so the restore must leave
    // a history entry carrying the changelog.
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" });
    queueFirst(revision);
    assetsGet.mockResolvedValueOnce({ text: async () => "old body" });
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(200);
    expect(snapshotDocRevision).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        docId: "d1",
        projectId: "p1",
        content: "old body",
        title: "Rev Title",
        changelog: "Restored version from 2026-01-01T00:00:00.000Z",
      }),
    );
  });

  it("404s instead of restoring empty content when the revision's R2 snapshot is missing", async () => {
    const { env, queueFirst, assetsGet } = makeEnv();
    queueFirst({ id: "d1", title: "Now", project_id: "p1" });
    queueFirst(revision);
    assetsGet.mockResolvedValueOnce(null as never); // orphaned row - object gone
    const res = await call(env, "POST", "/docs/d1/revisions/r1/restore");
    expect(res.status).toBe(404);
    expect(applyDocUpdate).not.toHaveBeenCalled();
  });
});

// The full role matrix runs on real SQLite in docs.access.test.ts.
describe("handleDocs GET /docs/:id", () => {
  const member = (role: string) => ({ project_role: role, project_name: "Caller", org_role: null, org_name: null });
  const doc = { id: "d1", title: "Doc", project_id: "p1" };

  it("404s when the doc is missing", async () => {
    const { env } = makeEnv(); // every statement in the batch → no row
    const res = await call(env, "GET", "/docs/d1");
    expect(res.status).toBe(404);
  });

  it("403s for a non-member", async () => {
    const { env, queueBatch, assetsGet } = makeEnv();
    queueBatch({ project_role: null, project_name: null, org_role: null, org_name: null }, null, doc);
    const res = await call(env, "GET", "/docs/d1");
    expect(res.status).toBe(403);
    expect(assetsGet).not.toHaveBeenCalled();
  });

  it("403s a limited member with no doc_share", async () => {
    const { env, queueBatch, assetsGet } = makeEnv();
    queueBatch(member("limited"), null, doc);
    const res = await call(env, "GET", "/docs/d1");
    expect(res.status).toBe(403);
    expect(assetsGet).not.toHaveBeenCalled();
  });

  it("returns the doc with content for an editor", async () => {
    const { env, queueBatch, assetsGet } = makeEnv();
    queueBatch(member("editor"), null, doc);
    assetsGet.mockResolvedValueOnce({ text: async () => "hello" });
    const res = await call(env, "GET", "/docs/d1");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { content: string; myRole: string } };
    expect(json.data.content).toBe("hello");
    expect(json.data.myRole).toBe("editor");
  });
});

describe("handleDocs PUT /docs/:id", () => {
  // Queue order matches the batch: doc row, access row, share, latest revision.
  const doc = { id: "d1", title: "Old", project_id: "p1" };

  it("404s when the doc is missing", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PUT", "/docs/d1", { title: "New" });
    expect(res.status).toBe(404);
  });

  it("403s for a non-member", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch(doc, null);
    const res = await call(env, "PUT", "/docs/d1", { title: "New" });
    expect(res.status).toBe(403);
    expect(applyDocUpdate).not.toHaveBeenCalled();
  });

  it("403s an uplifted viewer without an edit doc_share", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch(doc, { project_role: "viewer" }, null);
    const res = await call(env, "PUT", "/docs/d1", { content: "x" });
    expect(res.status).toBe(403);
    expect(applyDocUpdate).not.toHaveBeenCalled();
  });

  it("400s when moving to a folder outside the project", async () => {
    vi.mocked(folderInProject).mockResolvedValue(false);
    const { env, queueBatch } = makeEnv();
    queueBatch(doc, { project_role: "editor" });
    const res = await call(env, "PUT", "/docs/d1", { folderId: "bad" });
    expect(res.status).toBe(400);
    expect(applyDocUpdate).not.toHaveBeenCalled();
  });

  const latestRevisionId = () => vi.mocked(applyDocUpdate).mock.calls[0][5]?.latestRevisionId;

  it("updates the doc for an editor", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch(doc, { project_role: "editor" });
    const res = await call(env, "PUT", "/docs/d1", { title: "New" });
    expect(res.status).toBe(200);
    expect(applyDocUpdate).toHaveBeenCalled();
    expect(latestRevisionId()).toBeUndefined();
  });

  it("echoes content when the body changed", async () => {
    vi.mocked(applyDocUpdate).mockResolvedValue({ updated: { id: "d1", title: "T", project_id: "p1", author_id: "user-1", published_at: null, show_heading: 1, show_last_updated: 1, folder_id: null, created_at: "2026", updated_at: "2026" }, savedContent: "fresh" });
    const { env, queueBatch } = makeEnv();
    queueBatch(doc, { project_role: "editor" }, null, { id: "rev-9" });
    const res = await call(env, "PUT", "/docs/d1", { content: "fresh" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { content: string } };
    expect(json.data.content).toBe("fresh");
    expect(latestRevisionId()).toBe("rev-9");
  });

  it("tells applyDocUpdate that a doc has no revisions yet", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch(doc, { project_role: "editor" });
    await call(env, "PUT", "/docs/d1", { content: "fresh" });
    expect(latestRevisionId()).toBeNull();
  });

  // The folder check would otherwise sit between the baseline read and the write.
  it("leaves the baseline lookup to applyDocUpdate when the save also moves the doc", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch(doc, { project_role: "editor" });
    await call(env, "PUT", "/docs/d1", { content: "fresh", folderId: "f1" });
    expect(latestRevisionId()).toBeUndefined();
  });
});

describe("handleDocs DELETE /docs/:id", () => {
  it("404s when the doc is missing", async () => {
    const { env } = makeEnv();
    const res = await call(env, "DELETE", "/docs/d1");
    expect(res.status).toBe(404);
  });

  it("403s for a non-member", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(null);
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" });
    const res = await call(env, "DELETE", "/docs/d1");
    expect(res.status).toBe(403);
  });

  it("403s for a viewer (below editor)", async () => {
    vi.mocked(resolveAccess).mockResolvedValue(access("viewer"));
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" });
    const res = await call(env, "DELETE", "/docs/d1");
    expect(res.status).toBe(403);
  });

  it("403s when the doc is the project's home doc", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" }); // doc
    queueFirst({ home_doc_id: "d1" }); // project
    const res = await call(env, "DELETE", "/docs/d1");
    expect(res.status).toBe(403);
  });

  it("moves the doc to the recycle bin for an editor", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ project_id: "p1" }); // doc
    queueFirst({ home_doc_id: null }); // project
    const res = await call(env, "DELETE", "/docs/d1");
    expect(res.status).toBe(200);
    expect(moveToTrash).toHaveBeenCalledWith(env, { projectId: "p1", type: "doc", id: "d1", deletedBy: "user-1" });
    expect(((await res.json()) as { data: { trashEntryId: string } }).data.trashEntryId).toBe("t1");
  });
});

describe("handleDocs fallthrough", () => {
  it("404s an unknown method/path", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/docs/d1");
    expect(res.status).toBe(404);
  });
});

describe("unknown paths under a doc", () => {
  it.each(["PUT", "DELETE"])("%s is a 404 and leaves the doc alone", async (method) => {
    const { env, prepare } = makeEnv();
    vi.mocked(applyDocUpdate).mockClear();
    vi.mocked(moveToTrash).mockClear();
    const res = await call(env, method, "/docs/d1/revisions/r1", method === "PUT" ? { content: "x" } : undefined);
    expect(res.status).toBe(404);
    expect(prepare).not.toHaveBeenCalled();
    expect(applyDocUpdate).not.toHaveBeenCalled();
    expect(moveToTrash).not.toHaveBeenCalled();
  });
});
