import { describe, it, expect, vi, beforeEach } from "vitest";
import { handleProjects } from "./projects";
import { createSqliteD1 } from "../test/sqliteD1";
import { seedContentFixture } from "../test/contentFixture";

vi.mock("../lib/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/access")>()),
  resolveRole: vi.fn(),
}));
vi.mock("../lib/fts", async (importOriginal) => ({
  // The real statement builder for site delete (lib/projectDelete.ts).
  ftsDeleteProjectStatements: (await importOriginal<typeof import("../lib/fts")>()).ftsDeleteProjectStatements,
  ftsUpsertStatements: vi.fn((_db: unknown, docId: string) => [`upsert:${docId}`]),
  ftsPruneProjectStatements: vi.fn(() => ["prune"]),
}));
vi.mock("../lib/customDomains", () => ({ releaseCustomDomain: vi.fn() }));

import { resolveRole } from "../lib/access";
import { releaseCustomDomain } from "../lib/customDomains";
import { ftsUpsertStatements } from "../lib/fts";

const user = { userId: "user-1", email: "a@example.com", name: "Owner Name" } as unknown as Parameters<typeof handleProjects>[2];

function makeEnv() {
  const firsts: unknown[] = [];
  const alls: unknown[] = [];
  const runs: unknown[] = [];
  const batches: unknown[] = [];
  const bindCalls: unknown[][] = [];
  const first = vi.fn(() => Promise.resolve(firsts.shift() ?? null));
  const all = vi.fn(() => Promise.resolve(alls.shift() ?? { results: [] }));
  const run = vi.fn(() => Promise.resolve(runs.shift() ?? { meta: { changes: 1 } }));
  const bind = vi.fn((...args: unknown[]) => { bindCalls.push(args); return { first, all, run }; });
  const prepare = vi.fn((_sql: string) => ({ bind }));
  const batch = vi.fn(() => Promise.resolve(batches.shift() ?? []));
  const assetsGet = vi.fn(async () => null as unknown);
  const assetsList = vi.fn(async () => ({ objects: [] as { key: string }[], truncated: false as const, delimitedPrefixes: [] as string[] }));
  const assetsDelete = vi.fn(async (_keys: string | string[]) => undefined);
  return {
    env: {
      DB: { prepare, batch },
      ASSETS: { get: assetsGet, put: vi.fn(), delete: assetsDelete, list: assetsList },
    } as unknown as Parameters<typeof handleProjects>[1],
    first,
    run,
    batch,
    prepare,
    bindCalls,
    assetsGet,
    assetsList,
    assetsDelete,
    queueFirst: (v: unknown) => firsts.push(v),
    queueAll: (v: unknown) => alls.push(v),
    queueBatch: (v: unknown) => batches.push(v),
  };
}

function call(env: Parameters<typeof handleProjects>[1], method: string, path: string, body?: unknown) {
  const url = new URL(`http://localhost${path}`);
  return handleProjects(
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
  vi.mocked(resolveRole).mockResolvedValue("owner");
});

describe("handleProjects logo routes", () => {
  it("404s an unknown variant", async () => {
    // Make the R2 object exist so the 404 pins the variant validation: without
    // it the handler would fetch the object and 200.
    const { env, assetsGet } = makeEnv();
    assetsGet.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(4), httpMetadata: { contentType: "image/png" } });
    const res = await call(env, "GET", "/projects/p1/logo/bogus");
    expect(res.status).toBe(404);
  });

  it("404s GET for a non-member", async () => {
    vi.mocked(resolveRole).mockResolvedValue(null);
    // Make the R2 object exist so the 404 pins the membership gate: removing the
    // `role === null` check would let the bytes through with a 200.
    const { env, assetsGet } = makeEnv();
    assetsGet.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(4), httpMetadata: { contentType: "image/png" } });
    const res = await call(env, "GET", "/projects/p1/logo/square");
    expect(res.status).toBe(404);
  });

  it("404s GET when the object is missing", async () => {
    const { env } = makeEnv(); // assetsGet → null
    const res = await call(env, "GET", "/projects/p1/logo/square");
    expect(res.status).toBe(404);
  });

  it("returns the logo bytes on GET", async () => {
    const { env, assetsGet } = makeEnv();
    assetsGet.mockResolvedValueOnce({ arrayBuffer: async () => new ArrayBuffer(4), httpMetadata: { contentType: "image/png" } });
    const res = await call(env, "GET", "/projects/p1/logo/wide");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
  });

  it("403s POST for a member below admin", async () => {
    vi.mocked(resolveRole).mockResolvedValue("editor");
    const { env } = makeEnv();
    const res = await call(env, "POST", "/projects/p1/logo/square");
    expect(res.status).toBe(403);
  });

  it("400s POST without multipart content-type", async () => {
    const { env } = makeEnv();
    const url = new URL("http://localhost/projects/p1/logo/square");
    const res = await handleProjects(new Request(url.toString(), { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), env, user, url);
    expect(res.status).toBe(400);
  });

  it("400s POST with an invalid file type", async () => {
    const { env } = makeEnv();
    const form = new FormData();
    form.set("file", new File(["x"], "f.txt", { type: "text/plain" }));
    const url = new URL("http://localhost/projects/p1/logo/square");
    const res = await handleProjects(new Request(url.toString(), { method: "POST", body: form }), env, user, url);
    expect(res.status).toBe(400);
  });

  it("uploads the logo on POST for an admin", async () => {
    const { env, queueFirst } = makeEnv();
    const form = new FormData();
    form.set("file", new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" }));
    queueFirst({ id: "p1", name: "Site" }); // UPDATE ... RETURNING *
    const url = new URL("http://localhost/projects/p1/logo/square");
    const res = await handleProjects(new Request(url.toString(), { method: "POST", body: form }), env, user, url);
    expect(res.status).toBe(200);
    expect(env.ASSETS.put).toHaveBeenCalled();
  });

  it("403s DELETE for a member below admin", async () => {
    vi.mocked(resolveRole).mockResolvedValue("editor");
    const { env, assetsDelete } = makeEnv();
    const res = await call(env, "DELETE", "/projects/p1/logo/square");
    expect(res.status).toBe(403);
    expect(assetsDelete).not.toHaveBeenCalled();
  });

  it("clears the logo on DELETE for an admin", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ id: "p1", name: "Site" });
    const res = await call(env, "DELETE", "/projects/p1/logo/wide");
    expect(res.status).toBe(200);
    expect(env.ASSETS.delete).toHaveBeenCalled();
  });
});

describe("handleProjects GET list / POST create", () => {
  it("only computes doc/member counts when asked with ?counts=1", async () => {
    // Real SQLite so the conditional SQL actually runs against the schema.
    const { db, sqlite } = createSqliteD1();
    const T0 = "2026-01-01T00:00:00.000Z";
    const exec = (sql: string, ...args: (string | number)[]) => sqlite.prepare(sql).run(...args);
    exec("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p1', 'Site', 'user-1', ?)", T0);
    exec("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p2', 'Not mine', 'user-2', ?)", T0);
    const member = (id: string, projectId: string, userId: string, role: string, accepted: number) =>
      exec("INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, ?, ?, 'e', 'n', ?, 'user-1', ?, ?)",
        id, projectId, userId, role, T0, accepted);
    member("m1", "p1", "user-1", "owner", 1);
    member("m2", "p1", "user-3", "viewer", 1);
    member("m3", "p1", "user-4", "viewer", 0); // pending - not counted
    member("m4", "p2", "user-2", "owner", 1);
    for (const id of ["d1", "d2"]) {
      exec("INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES (?, 'D', 'p1', 'user-1', ?, ?)", id, T0, T0);
    }
    const { env: mockEnv } = makeEnv();
    const env = { ...mockEnv, DB: db } as typeof mockEnv;

    const plain = await call(env, "GET", "/projects");
    const plainRows = ((await plain.json()) as { data: Record<string, unknown>[] }).data;
    expect(plainRows.map(r => r.id)).toEqual(["p1"]);
    expect(plainRows[0]).toMatchObject({ id: "p1", name: "Site", role: "owner" });
    expect(plainRows[0]).not.toHaveProperty("doc_count");
    expect(plainRows[0]).not.toHaveProperty("member_count");

    const counted = await call(env, "GET", "/projects?counts=1");
    const countedRows = ((await counted.json()) as { data: Record<string, unknown>[] }).data;
    expect(countedRows).toHaveLength(1);
    expect(countedRows[0]).toMatchObject({ id: "p1", role: "owner", doc_count: 2, member_count: 2 });
  });

  it("400s POST without a name", async () => {
    const { env } = makeEnv();
    const res = await call(env, "POST", "/projects", { description: "x" });
    expect(res.status).toBe(400);
  });

  it("403s POST into an org the caller can't admin", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ role: "editor" }); // org role below admin
    const res = await call(env, "POST", "/projects", { name: "New", organizationId: "o1" });
    expect(res.status).toBe(403);
  });

  it("creates a project (201)", async () => {
    const { env, run, batch } = makeEnv();
    const res = await call(env, "POST", "/projects", { name: "New Site" });
    expect(res.status).toBe(201);
    // projects + project_members inserts go in one batch, never as two runs.
    expect(run).not.toHaveBeenCalled();
    expect(batch).toHaveBeenCalledTimes(1);
    expect((batch.mock.calls[0] as unknown[][])[0]).toHaveLength(2);
    // The SPA puts this row in its site list as is; no role = no create buttons.
    const json = (await res.json()) as { data: { name: string; role: string } };
    expect(json.data).toMatchObject({ name: "New Site", role: "owner" });
  });

  // Real SQLite: the site row and its owner membership land together or not at
  // all, so a failed member insert can't leave an ownerless site.
  describe("atomicity (real SQLite)", () => {
    function sqliteEnv() {
      const { db, sqlite } = createSqliteD1();
      const env = { DB: db } as unknown as Parameters<typeof handleProjects>[1];
      return { env, sqlite };
    }
    const count = (sqlite: ReturnType<typeof createSqliteD1>["sqlite"], sql: string) =>
      (sqlite.prepare(sql).get() as { n: number }).n;

    it("writes the site and its owner membership", async () => {
      const { env, sqlite } = sqliteEnv();
      const res = await call(env, "POST", "/projects", { name: "New Site" });
      expect(res.status).toBe(201);
      const { data } = (await res.json()) as { data: { id: string } };
      expect(sqlite.prepare("SELECT role, name FROM project_members WHERE project_id = ? AND user_id = 'user-1'").get(data.id))
        .toEqual({ role: "owner", name: "Owner Name" });
    });

    it("leaves no site row behind when the owner-member insert fails", async () => {
      const { env, sqlite } = sqliteEnv();
      sqlite.exec("CREATE TRIGGER fail_member BEFORE INSERT ON project_members BEGIN SELECT RAISE(ABORT, 'boom'); END");
      await expect(call(env, "POST", "/projects", { name: "New Site" })).rejects.toThrow(/boom/);
      expect(count(sqlite, "SELECT COUNT(*) AS n FROM projects")).toBe(0);
    });
  });

  // Member-insert bind order: (id, project_id, user_id, email, name, role, invited_by, created_at)
  it("snapshots the owner's display name (not email) into project_members", async () => {
    const { env, bindCalls } = makeEnv();
    const res = await call(env, "POST", "/projects", { name: "New Site" });
    expect(res.status).toBe(201);
    const memberBind = bindCalls.find(args => args.includes("owner"));
    expect(memberBind?.[4]).toBe("Owner Name");
  });

  it("falls back to the email when the session carries no name", async () => {
    const { env, bindCalls } = makeEnv();
    const url = new URL("http://localhost/projects");
    const res = await handleProjects(
      new Request(url.toString(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "New Site" }) }),
      env, { ...user, name: undefined }, url,
    );
    expect(res.status).toBe(201);
    const memberBind = bindCalls.find(args => args.includes("owner"));
    expect(memberBind?.[4]).toBe("a@example.com");
  });

  it("creates a project inside an org for an org admin", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ role: "admin" }); // org role
    const res = await call(env, "POST", "/projects", { name: "Org Site", organizationId: "o1" });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { data: { organizationId: string | null } };
    expect(json.data.organizationId).toBe("o1");
  });
});

// The membership row that leads the batch of GET /projects/:id and /contents.
// Who may read what is covered on real SQLite in projects.access.test.ts.
const accessRow = (role: string | null) => ({
  results: [{ project_role: role, project_name: null, org_role: null, org_name: null }],
});

describe("handleProjects GET /projects/:id/contents", () => {
  it("404s for a non-member", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch([accessRow(null), { results: [{ id: "f1" }] }, { results: [{ id: "d1" }] }, { results: [] }, { results: [] }]);
    const res = await call(env, "GET", "/projects/p1/contents");
    expect(res.status).toBe(404);
  });

  it("returns per-subtree folder counts including files, and file updated_at (FM-M1, FM-L1)", async () => {
    // Real SQLite: the counts are a recursive CTE whose docs/files joins must be
    // pre-aggregated - a raw join fans out to docs×files rows per folder and
    // inflates both counts. Only running the SQL can catch that.
    const { db, sqlite } = createSqliteD1();
    const T0 = "2026-01-01T00:00:00.000Z";
    const exec = (sql: string, ...args: (string | null)[]) => sqlite.prepare(sql).run(...args);
    exec("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p1', 'Site', 'user-1', ?)", T0);
    exec("INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES ('m1', 'p1', 'user-1', 'a@example.com', 'A', 'editor', 'user-1', ?, 1)", T0);
    exec("INSERT INTO folders (id, name, project_id, parent_id, created_at) VALUES ('fl1', 'Top', 'p1', NULL, ?), ('fl2', 'Sub', 'p1', 'fl1', ?)", T0, T0);
    for (const [id, folder] of [["d1", "fl1"], ["d2", "fl1"], ["d3", "fl2"]]) {
      exec("INSERT INTO docs (id, title, project_id, author_id, folder_id, created_at, updated_at) VALUES (?, ?, 'p1', 'user-1', ?, ?, ?)", id, id, folder, T0, T0);
    }
    for (const [id, folder] of [["f1", "fl1"], ["f2", "fl1"], ["f3", "fl1"], ["f4", "fl2"], ["root", null]]) {
      exec("INSERT INTO files (id, name, mime_type, size, project_id, folder_id, uploaded_by, created_at, updated_at) VALUES (?, ?, 'image/png', 1, 'p1', ?, 'user-1', ?, ?)", id, id, folder, T0, "2026-02-02T00:00:00.000Z");
    }
    const { env } = makeEnv();
    const res = await call({ ...env, DB: db }, "GET", "/projects/p1/contents");
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      data: { folderCounts: Record<string, { docs: number; files: number; folders: number }>; files: { id: string; updated_at: string }[] };
    };
    expect(json.data.folderCounts).toEqual({ fl1: { docs: 3, files: 4, folders: 1 } });
    // FM-L1: the file listing carries updated_at.
    expect(json.data.files).toEqual([expect.objectContaining({ id: "root", updated_at: "2026-02-02T00:00:00.000Z" })]);
  });
});

describe("handleProjects GET /projects/:id/contents (real SQLite, nested + limited)", () => {
  type Contents = {
    folders: { id: string }[];
    docs: { id: string; is_home: number }[];
    files: unknown[];
    folderCounts: Record<string, { docs: number; files: number; folders: number }>;
    ancestors: { id: string }[];
  };
  async function contents(role: "editor" | "limited", path: string): Promise<Contents> {
    const { db, sqlite } = createSqliteD1();
    seedContentFixture(sqlite);
    sqlite.prepare("UPDATE project_members SET role = ? WHERE project_id = 'p1' AND user_id = 'user-1'").run(role);
    const { env } = makeEnv();
    const res = await call({ ...env, DB: db }, "GET", path);
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: Contents }).data;
  }

  it("counts whole subtrees (grandchildren included) and flags the home doc", async () => {
    const root = await contents("editor", "/projects/p1/contents");
    // fa holds d1, fa/fb d2, fa/fb/fg d6: 3 docs and 2 descendant folders.
    expect(root.folderCounts).toEqual({
      fa: { docs: 3, files: 0, folders: 2 },
      fc: { docs: 1, files: 0, folders: 0 },
    });
    expect(root.docs.map(d => [d.id, d.is_home]).sort()).toEqual([["d-home", 1], ["d4", 0], ["d5", 0]]);
    const inFa = await contents("editor", "/projects/p1/contents?folderId=fa");
    expect(inFa.folderCounts).toEqual({ fb: { docs: 2, files: 0, folders: 1 } });
    expect(inFa.ancestors.map(a => a.id)).toEqual(["fa"]);
  });

  it("gives a limited member only their in-site shares and the folders leading to them", async () => {
    const root = await contents("limited", "/projects/p1/contents");
    expect(root.folders.map(f => f.id)).toEqual(["fa"]);
    expect(root.docs.map(d => d.id)).toEqual(["d4"]);
    expect(root.files).toEqual([]);
    expect(root.folderCounts).toEqual({});
    const inFa = await contents("limited", "/projects/p1/contents?folderId=fa");
    expect(inFa.folders.map(f => f.id)).toEqual(["fb"]);
    expect(inFa.docs.map(d => d.id)).toEqual(["d1"]);
    const inFc = await contents("limited", "/projects/p1/contents?folderId=fc");
    expect(inFc.docs).toEqual([]);
    expect(inFc.folders).toEqual([]);
  });
});

describe("handleProjects GET /projects/:id", () => {
  it("404s for a non-member", async () => {
    // Queue the project row so the 404 pins the `role === null` gate: without it
    // the handler would find the row and 200.
    const { env, queueBatch } = makeEnv();
    queueBatch([accessRow(null), { results: [{ id: "p1", name: "Site" }] }]);
    const res = await call(env, "GET", "/projects/p1");
    expect(res.status).toBe(404);
  });

  it("404s when the row is missing", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch([{ results: [] }, { results: [] }]);
    const res = await call(env, "GET", "/projects/p1");
    expect(res.status).toBe(404);
  });

  it("returns the project with the caller's role", async () => {
    const { env, queueBatch } = makeEnv();
    queueBatch([accessRow("owner"), { results: [{ id: "p1", name: "Site" }] }]);
    const res = await call(env, "GET", "/projects/p1");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { role: string } };
    expect(json.data.role).toBe("owner");
  });
});

describe("handleProjects favourite/hidden toggles", () => {
  it("404s favourite when the caller has no membership row", async () => {
    const { env } = makeEnv(); // first() → null
    const res = await call(env, "PATCH", "/projects/p1/favourite");
    expect(res.status).toBe(404);
  });

  it("toggles favourite on", async () => {
    const { env, queueFirst, run } = makeEnv();
    queueFirst({ is_favourite: 0 });
    const res = await call(env, "PATCH", "/projects/p1/favourite");
    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalled();
    const json = (await res.json()) as { data: { is_favourite: number } };
    expect(json.data.is_favourite).toBe(1);
  });

  it("toggles hidden on", async () => {
    const { env, queueFirst, run } = makeEnv();
    queueFirst({ is_hidden: 0 });
    const res = await call(env, "PATCH", "/projects/p1/hidden");
    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalled();
    const json = (await res.json()) as { data: { is_hidden: number } };
    expect(json.data.is_hidden).toBe(1);
  });
});

describe("handleProjects PATCH /projects/:id", () => {
  it("404s for a non-member", async () => {
    vi.mocked(resolveRole).mockResolvedValue(null);
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/projects/p1", { name: "New" });
    expect(res.status).toBe(404);
  });

  it("403s for a member below admin", async () => {
    vi.mocked(resolveRole).mockResolvedValue("editor");
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/projects/p1", { name: "New" });
    expect(res.status).toBe(403);
  });

  it("400s on a blank name", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/projects/p1", { name: "   " });
    expect(res.status).toBe(400);
  });

  it("400s on an invalid changelogMode", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/projects/p1", { changelogMode: "weird" });
    expect(res.status).toBe(400);
  });

  it("400s on an invalid aiSummarizationType", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/projects/p1", { aiSummarizationType: "sometimes" });
    expect(res.status).toBe(400);
  });

  it("400s on an invalid vanity slug", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/projects/p1", { vanitySlug: "A b" });
    expect(res.status).toBe(400);
  });

  it("403s a vanity slug when the CUSTOM_LINK feature is off", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ features: 0 }); // feature lookup
    const res = await call(env, "PATCH", "/projects/p1", { vanitySlug: "my-site" });
    expect(res.status).toBe(403);
  });

  it("403s aiEnabled when the AI feature is off", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ features: 0 });
    const res = await call(env, "PATCH", "/projects/p1", { aiEnabled: true });
    expect(res.status).toBe(403);
  });

  it("400s when no updatable fields are supplied", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PATCH", "/projects/p1", {});
    expect(res.status).toBe(400);
  });

  it("409s on a UNIQUE constraint violation", async () => {
    const { env, first } = makeEnv();
    first.mockRejectedValueOnce(new Error("UNIQUE constraint failed: projects.vanity_slug"));
    const res = await call(env, "PATCH", "/projects/p1", { name: "Dup" });
    expect(res.status).toBe(409);
  });

  it("updates the project (200)", async () => {
    const { env, queueFirst, prepare } = makeEnv();
    queueFirst({ id: "p1", name: "New" }); // UPDATE ... RETURNING *
    const res = await call(env, "PATCH", "/projects/p1", { name: "New" });
    expect(res.status).toBe(200);
    expect(prepare).toHaveBeenCalledWith("UPDATE projects SET name = ? WHERE id = ? RETURNING *");
  });
});

describe("handleProjects POST /projects/:id/reindex", () => {
  it("403s for a non-owner", async () => {
    vi.mocked(resolveRole).mockResolvedValue("admin");
    const { env } = makeEnv();
    const res = await call(env, "POST", "/projects/p1/reindex");
    expect(res.status).toBe(403);
  });

  it("returns indexed:0 for an empty project", async () => {
    const { env, queueAll } = makeEnv();
    queueAll({ results: [] }); // docs
    const res = await call(env, "POST", "/projects/p1/reindex");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { indexed: number } };
    expect(json.data.indexed).toBe(0);
  });

  it("reindexes every doc and counts them", async () => {
    const { env, queueAll, assetsGet, batch } = makeEnv();
    queueAll({ results: [{ id: "d1", title: "A" }, { id: "d2", title: "B" }, { id: "d3", title: "C" }] }); // docs
    assetsGet.mockResolvedValue({ text: async () => "# body" }); // R2 content per doc
    const res = await call(env, "POST", "/projects/p1/reindex");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { indexed: number } };
    expect(json.data.indexed).toBe(3);
    // One FTS upsert per doc - a dropped loop body would not satisfy this -
    // written as one batch per chunk, then one prune of stale site rows.
    expect(ftsUpsertStatements).toHaveBeenCalledTimes(3);
    expect(ftsUpsertStatements).toHaveBeenCalledWith(expect.anything(), "d1", "p1", "A", "# body");
    expect(batch).toHaveBeenCalledTimes(2);
    expect(batch).toHaveBeenNthCalledWith(1, ["upsert:d1", "upsert:d2", "upsert:d3"]);
    expect(batch).toHaveBeenNthCalledWith(2, ["prune"]);
  });
});

describe("handleProjects DELETE /projects/:id", () => {
  it("404s for a non-owner", async () => {
    vi.mocked(resolveRole).mockResolvedValue("admin");
    const { env } = makeEnv();
    const res = await call(env, "DELETE", "/projects/p1");
    expect(res.status).toBe(404);
  });

  it("deletes the project for the owner", async () => {
    const { env, queueAll, batch, prepare } = makeEnv();
    queueAll({ results: [] }); // files
    const res = await call(env, "DELETE", "/projects/p1");
    expect(res.status).toBe(200);
    expect(releaseCustomDomain).toHaveBeenCalled();
    // Revisions, FTS and the project row go in one batch.
    expect(batch).toHaveBeenCalledTimes(1);
    const sqls = prepare.mock.calls.map(c => c[0] as string);
    expect(sqls).toContain("DELETE FROM projects WHERE id = ?");
    // FTS rows + their rowid map, found through the indexed site token.
    expect(sqls).toContain("DELETE FROM docs_fts WHERE docs_fts MATCH ?");
    expect(sqls).toContain("DELETE FROM docs_fts_map WHERE rid IN (SELECT rowid FROM docs_fts WHERE docs_fts MATCH ?)");
    expect(sqls).not.toContain("DELETE FROM docs_fts WHERE project_id = ?");
    const json = (await res.json()) as { data: { deleted: boolean } };
    expect(json.data.deleted).toBe(true);
  });

  it("deletes doc/revision R2 objects via a paged prefix sweep, not per-D1-row", async () => {
    const { env, queueAll, assetsList, assetsDelete } = makeEnv();
    queueAll({ results: [{ id: "f1" }, { id: "f2" }] }); // files
    // Two list pages under the project prefix - the second must be fetched via the cursor.
    assetsList
      .mockResolvedValueOnce({ objects: [{ key: "p1/d1" }, { key: "p1/d1/v/r1" }], truncated: true, cursor: "cur-1", delimitedPrefixes: [] } as never)
      .mockResolvedValueOnce({ objects: [{ key: "p1/d1/v/r2" }], truncated: false, delimitedPrefixes: [] } as never);

    const res = await call(env, "DELETE", "/projects/p1");
    expect(res.status).toBe(200);

    expect(assetsList).toHaveBeenNthCalledWith(1, { prefix: "p1/", cursor: undefined });
    expect(assetsList).toHaveBeenNthCalledWith(2, { prefix: "p1/", cursor: "cur-1" });
    // Batched array deletes: one per list page, plus one for files + logos.
    expect(assetsDelete.mock.calls.map(c => c[0])).toEqual([
      ["p1/d1", "p1/d1/v/r1"],
      ["p1/d1/v/r2"],
      ["files/f1", "files/f2", "site-logos/p1-square", "site-logos/p1-wide"],
    ]);
  });

  it("deletes asset_revisions by project_id in one statement, however many docs", async () => {
    const { env, queueAll, prepare, bindCalls } = makeEnv();
    queueAll({ results: [] }); // files
    const res = await call(env, "DELETE", "/projects/p1");
    expect(res.status).toBe(200);
    const revisionDeletes = prepare.mock.calls
      .map(c => c[0] as string)
      .filter(sql => sql.includes("DELETE FROM asset_revisions"));
    expect(revisionDeletes).toEqual(["DELETE FROM asset_revisions WHERE project_id = ?"]);
    expect(bindCalls).toContainEqual(["p1"]);
  });
});

describe("handleProjects fallthrough", () => {
  it("404s an unknown method", async () => {
    const { env } = makeEnv();
    const res = await call(env, "PUT", "/projects/p1");
    expect(res.status).toBe(404);
  });
});

describe("unknown paths under a site", () => {
  it.each(["/projects/p1/logo", "/projects/p1/domain/", "/projects/p1/contents", "/projects/p1/favourite", "/projects/p1/docs/d1"])(
    "DELETE %s is a 404 and deletes nothing", async (path) => {
      const { env, batch, assetsDelete, prepare } = makeEnv();
      expect((await call(env, "DELETE", path)).status).toBe(404);
      expect(prepare).not.toHaveBeenCalled();
      expect(batch).not.toHaveBeenCalled();
      expect(assetsDelete).not.toHaveBeenCalled();
    });

  it("PATCH doesn't change the site either", async () => {
    const { env, prepare } = makeEnv();
    expect((await call(env, "PATCH", "/projects/p1/nope", { name: "x" })).status).toBe(404);
    expect(prepare).not.toHaveBeenCalled();
  });
});
