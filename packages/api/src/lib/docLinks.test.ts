import { describe, it, expect } from "vitest";
import {
  extractRefs,
  buildFolderPaths,
  buildResolutionContext,
  resolveDoc,
  computeLinksForDoc,
  reindexProject,
  type DocRow,
  type FolderRow,
} from "./docLinks";
import { applyDocUpdate, type DocUpdatePatch, type DocUpdateRow } from "./docOps";
import { createSqliteD1 } from "../test/sqliteD1";

// ── extractRefs ──────────────────────────────────────────────────────────────

describe("extractRefs", () => {
  it("extracts a [[wikilink]]", () => {
    expect(extractRefs("See [[My Page]] for details")).toEqual(["My Page"]);
  });

  it("extracts the title from [[Title|Display]]", () => {
    expect(extractRefs("[[My Page|Click here]]")).toEqual(["My Page"]);
  });

  it("extracts the title from [[Title#anchor]]", () => {
    expect(extractRefs("[[My Page#section]]")).toEqual(["My Page"]);
  });

  it("extracts multiple wikilinks", () => {
    expect(extractRefs("[[A]] and [[B]] and [[C]]")).toEqual(["A", "B", "C"]);
  });

  it("extracts a doc:// link and decodes it", () => {
    expect(extractRefs("[link](doc://My%20Page)")).toEqual(["My Page"]);
  });

  it("extracts a relative .md link, stripping .md extension", () => {
    expect(extractRefs("[link](./guide.md)")).toEqual(["guide"]);
  });

  it("strips leading ./ from relative links", () => {
    expect(extractRefs("[link](./sub/page.md)")).toEqual(["sub/page"]);
  });

  it("returns empty array for content with no links", () => {
    expect(extractRefs("No links here.")).toEqual([]);
  });

  it("combines refs from all three link styles", () => {
    const content = "[[Wiki]] and [d](doc://Direct) and [r](./rel.md)";
    expect(extractRefs(content)).toEqual(["Wiki", "Direct", "rel"]);
  });
});

// ── buildFolderPaths ─────────────────────────────────────────────────────────

describe("buildFolderPaths", () => {
  it("returns empty map for empty input", () => {
    expect(buildFolderPaths([])).toEqual(new Map());
  });

  it("maps a top-level folder to its name", () => {
    const folders: FolderRow[] = [{ id: "f1", name: "Docs", parent_id: null }];
    expect(buildFolderPaths(folders).get("f1")).toBe("Docs");
  });

  it("builds a two-level path", () => {
    const folders: FolderRow[] = [
      { id: "f1", name: "Docs", parent_id: null },
      { id: "f2", name: "Guide", parent_id: "f1" },
    ];
    const paths = buildFolderPaths(folders);
    expect(paths.get("f1")).toBe("Docs");
    expect(paths.get("f2")).toBe("Docs/Guide");
  });

  it("builds a three-level path", () => {
    const folders: FolderRow[] = [
      { id: "f1", name: "A", parent_id: null },
      { id: "f2", name: "B", parent_id: "f1" },
      { id: "f3", name: "C", parent_id: "f2" },
    ];
    expect(buildFolderPaths(folders).get("f3")).toBe("A/B/C");
  });

  it("handles siblings independently", () => {
    const folders: FolderRow[] = [
      { id: "root", name: "Root", parent_id: null },
      { id: "a", name: "A", parent_id: "root" },
      { id: "b", name: "B", parent_id: "root" },
    ];
    const paths = buildFolderPaths(folders);
    expect(paths.get("a")).toBe("Root/A");
    expect(paths.get("b")).toBe("Root/B");
  });
});

// ── buildResolutionContext ───────────────────────────────────────────────────

describe("buildResolutionContext", () => {
  const docs: DocRow[] = [{ id: "d1", title: "My Doc", folder_id: null }];

  it("indexes docs by id", () => {
    const ctx = buildResolutionContext(docs, []);
    expect(ctx.byId.get("d1")).toBe(docs[0]);
  });

  it("indexes docs by lowercase title", () => {
    const ctx = buildResolutionContext(docs, []);
    expect(ctx.byTitle.get("my doc")).toBe(docs[0]);
  });

  it("does not overwrite first title match with a duplicate", () => {
    const d1: DocRow = { id: "d1", title: "Page", folder_id: null };
    const d2: DocRow = { id: "d2", title: "Page", folder_id: null };
    const ctx = buildResolutionContext([d1, d2], []);
    expect(ctx.byTitle.get("page")).toBe(d1);
  });

  it("builds fullPaths for docs in folders", () => {
    const folders: FolderRow[] = [{ id: "f1", name: "Guide", parent_id: null }];
    const inFolder: DocRow[] = [{ id: "d1", title: "Intro", folder_id: "f1" }];
    const ctx = buildResolutionContext(inFolder, folders);
    const entry = ctx.fullPaths[0];
    expect(entry.segments).toEqual(["guide", "intro"]);
  });
});

// ── resolveDoc ───────────────────────────────────────────────────────────────

describe("resolveDoc", () => {
  const docs: DocRow[] = [
    { id: "d1", title: "Getting Started", folder_id: null },
    { id: "d2", title: "API Reference",   folder_id: "f1" },
  ];
  const folders: FolderRow[] = [{ id: "f1", name: "Reference", parent_id: null }];
  const ctx = buildResolutionContext(docs, folders);

  it("resolves by exact title (case-insensitive)", () => {
    expect(resolveDoc("Getting Started", ctx)).toBe(docs[0]);
    expect(resolveDoc("getting started", ctx)).toBe(docs[0]);
  });

  it("resolves by id: prefix", () => {
    expect(resolveDoc("id:d1", ctx)).toBe(docs[0]);
    expect(resolveDoc("id:d2", ctx)).toBe(docs[1]);
  });

  it("returns undefined for an unknown title", () => {
    expect(resolveDoc("Nonexistent", ctx)).toBeUndefined();
  });

  it("returns undefined for empty string", () => {
    expect(resolveDoc("", ctx)).toBeUndefined();
  });

  it("resolves a doc by partial folder path", () => {
    // "Reference/API Reference" - two-segment match
    expect(resolveDoc("Reference/API Reference", ctx)).toBe(docs[1]);
  });

  it("resolves a doc by title-only even when it is nested in a folder", () => {
    expect(resolveDoc("API Reference", ctx)).toBe(docs[1]);
  });

  it("gives a path several docs share to the first of them, however deep it is", () => {
    const nested: FolderRow[] = [
      { id: "a", name: "A", parent_id: null },
      { id: "ab", name: "B", parent_id: "a" },
      { id: "b", name: " b ", parent_id: null },
      { id: "x", name: "X/B", parent_id: null },
    ];
    const pages: DocRow[] = [
      { id: "root", title: "Page", folder_id: null },
      { id: "in-ab", title: "Page", folder_id: "ab" },
      { id: "in-b", title: "page ", folder_id: "b" },
      { id: "in-x", title: "Page", folder_id: "x" },
      { id: "slash", title: "A/B/Page", folder_id: null },
    ];
    const id = (ref: string, order = pages) => resolveDoc(ref, buildResolutionContext(order, nested))?.id;
    expect(id("B/Page")).toBe("in-ab");
    expect(id("B / PAGE")).toBe("in-ab");
    expect(id("b/page", [...pages].reverse())).toBe("slash");
    expect(id("X/B/Page")).toBe("in-x");
    expect(id("A/B/Page", [...pages].reverse())).toBe("slash");
    expect(id("C/B/Page")).toBeUndefined();
  });

  it("does not match when path segments exceed the doc's full path length", () => {
    expect(resolveDoc("Extra/Reference/API Reference", ctx)).toBeUndefined();
  });
});

// ── computeLinksForDoc ───────────────────────────────────────────────────────

describe("computeLinksForDoc", () => {
  const docs: DocRow[] = [
    { id: "src", title: "Source", folder_id: null },
    { id: "tgt", title: "Target", folder_id: null },
    { id: "other", title: "Other", folder_id: null },
  ];
  const ctx = buildResolutionContext(docs, []);

  it("returns a set of target doc IDs for wikilinks found in content", () => {
    const links = computeLinksForDoc("src", "See [[Target]]", ctx);
    expect(links).toEqual(new Set(["tgt"]));
  });

  it("excludes self-links", () => {
    const links = computeLinksForDoc("src", "[[Source]]", ctx);
    expect(links.has("src")).toBe(false);
  });

  it("returns empty set when content has no known links", () => {
    const links = computeLinksForDoc("src", "No links here.", ctx);
    expect(links.size).toBe(0);
  });

  it("collects multiple distinct targets", () => {
    const links = computeLinksForDoc("src", "[[Target]] and [[Other]]", ctx);
    expect(links).toEqual(new Set(["tgt", "other"]));
  });

  it("deduplicates multiple references to the same target", () => {
    const links = computeLinksForDoc("src", "[[Target]] and [[Target]] again", ctx);
    expect(links.size).toBe(1);
  });
});

// ── reindexProject (real SQLite) ────────────────────────────────────────────

describe("reindexProject", () => {
  const T = "2026-01-01T00:00:00.000Z";
  async function setup(bodies: Record<string, string>, storedTags: Record<string, string | null>) {
    const { db, sqlite } = createSqliteD1();
    sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at, graph_indexed_at) VALUES ('p1', 'Site', 'u1', ?, NULL)").run(T);
    for (const id of Object.keys(bodies)) {
      sqlite.prepare("INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at, tags) VALUES (?, ?, 'p1', 'u1', ?, ?, ?)")
        .run(id, id.toUpperCase(), T, T, storedTags[id] ?? null);
    }
    // `onRead` runs after a live body has been read but before the rebuild
    // sees it: the moment for something else to happen mid-rebuild.
    const hooks: { onRead?: (id: string) => Promise<void> | void } = {};
    const stored: Record<string, string> = Object.fromEntries(Object.entries(bodies).map(([id, b]) => [`p1/${id}`, b]));
    const env = {
      DB: db,
      ASSETS: {
        get: async (key: string) => {
          const b = stored[key];
          if (!key.includes("/v/")) await hooks.onRead?.(key.split("/")[1]);
          return b === undefined ? null : { text: async () => b };
        },
        put: async (key: string, b: string) => { stored[key] = b; },
      },
    } as unknown as Parameters<typeof reindexProject>[0];
    const links = () => sqlite.prepare("SELECT source_doc_id || '>' || target_doc_id AS l FROM doc_links ORDER BY l").all().map(r => r.l);
    const link = (s: string, t: string) => sqlite.prepare("INSERT INTO doc_links (source_doc_id, target_doc_id, project_id) VALUES (?, ?, 'p1')").run(s, t);
    const rowsWritten = () => (sqlite.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const save = async (id: string, patch: DocUpdatePatch) => {
      const doc = sqlite.prepare("SELECT * FROM docs WHERE id = ?").get(id) as unknown as DocUpdateRow;
      await applyDocUpdate(env, doc, "u1", "User", patch);
    };
    return { env, sqlite, hooks, links, link, rowsWritten, save };
  }

  it("rebuilds the links and leaves graph_indexed_at to the caller", async () => {
    const { env, sqlite } = await setup({ a: "see [[B]]", b: "back to [[A]]", c: "" }, {});
    sqlite.prepare("INSERT INTO doc_links (source_doc_id, target_doc_id, project_id) VALUES ('c', 'a', 'p1')").run();
    await reindexProject(env, "p1", T);
    const links = sqlite.prepare("SELECT source_doc_id AS s, target_doc_id AS t FROM doc_links ORDER BY s").all();
    expect(links).toEqual([{ s: "a", t: "b" }, { s: "b", t: "a" }]);
    const proj = sqlite.prepare("SELECT graph_indexed_at FROM projects WHERE id = 'p1'").get() as { graph_indexed_at: string | null };
    expect(proj.graph_indexed_at).toBeNull();
  });

  it("writes docs.tags only for rows that drifted from the body", async () => {
    const { env, sqlite, rowsWritten } = await setup(
      { a: "---\ntags: [x, y]\n---\nbody", b: "---\ntags: [z]\n---\n", c: "no frontmatter" },
      { a: JSON.stringify(["x", "y"]), b: null, c: JSON.stringify(["stale"]) },
    );
    const before = rowsWritten();
    await reindexProject(env, "p1", T);
    // In sync (a) costs no write: only b and c were updated.
    expect(rowsWritten() - before).toBe(2);
    const tags = Object.fromEntries(
      (sqlite.prepare("SELECT id, tags FROM docs ORDER BY id").all() as { id: string; tags: string | null }[]).map(r => [r.id, r.tags]),
    );
    expect(tags).toEqual({ a: JSON.stringify(["x", "y"]), b: JSON.stringify(["z"]), c: null });
  });

  it("writes only the links that changed", async () => {
    const { env, links, link, rowsWritten } = await setup({ a: "[[B]] [[C]] [[Gone]]", b: "[[A]] [[B]]", c: "[[X/A]]" }, {});
    link("a", "b");
    link("b", "a");
    link("c", "a");
    const before = rowsWritten();
    await reindexProject(env, "p1", T);
    expect(links()).toEqual(["a>b", "a>c", "b>a"]);
    expect(rowsWritten() - before).toBe(2); // + a>c, - c>a
    await reindexProject(env, "p1", T);
    expect(rowsWritten() - before).toBe(2);
  });

  it("splits a large set of changes into parameters D1 accepts", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `doc-${i}-${"x".repeat(60)}`);
    const all = ids.map(id => `[[id:${id}]]`).join(" ");
    const { env, sqlite } = await setup(Object.fromEntries(ids.map(id => [id, all])), {});
    const longest = { chars: 0 };
    const prepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = (sql: string) => {
      const stmt = prepare(sql);
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...args: unknown[]) => {
        for (const a of args) longest.chars = Math.max(longest.chars, String(a).length);
        return bind(...args);
      };
      return stmt;
    };
    await reindexProject(env, "p1", T);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM doc_links").get()).toEqual({ n: 120 * 119 });
    expect(longest.chars).toBeGreaterThan(400_000);
    expect(longest.chars).toBeLessThan(600_000);
  });

  it("holds only a few bodies in memory at a time", async () => {
    const { env, hooks } = await setup(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`d${i}`, "x"])), {});
    let open = 0;
    let most = 0;
    hooks.onRead = async () => {
      most = Math.max(most, ++open);
      await new Promise(r => setTimeout(r, 1));
      open--;
    };
    await reindexProject(env, "p1", T);
    expect(most).toBe(6);
  });

  it("keeps the links of a save that lands mid-rebuild", async () => {
    const { env, hooks, links, link, save } = await setup({ a: "[[B]]", b: "", c: "" }, {});
    link("a", "b");
    link("a", "c"); // stale: the rebuild wants it gone
    hooks.onRead = async (id) => {
      if (id !== "a") return;
      hooks.onRead = undefined;
      await save("a", { content: "[[C]]" });
    };
    await reindexProject(env, "p1", T);
    expect(links()).toEqual(["a>c"]);
  });

  it("undoes nothing of a mid-rebuild save, even if the rebuild then fails", async () => {
    // From the old body the rebuild would add a>b, remove a>c and set the old tag.
    const { env, sqlite, hooks, links, link, save } = await setup({ a: "---\ntags: [old]\n---\n[[B]]", b: "", c: "" }, {});
    link("a", "c");
    hooks.onRead = async (id) => {
      if (id !== "a") return;
      hooks.onRead = undefined; // the save reads the live body too
      await save("a", { content: "---\ntags: [new]\n---\n[[C]]" });
      hooks.onRead = () => { throw new Error("r2 down"); };
    };
    await expect(reindexProject(env, "p1", T)).rejects.toThrow("r2 down");
    expect(links()).toEqual(["a>c"]);
    expect(sqlite.prepare("SELECT tags FROM docs WHERE id = 'a'").get()).toEqual({ tags: '["new"]' });
  });

  it("still fixes a doc whose settings were saved mid-rebuild", async () => {
    const { env, hooks, links, link, save } = await setup({ a: "[[B]]", b: "", c: "" }, {});
    link("a", "c"); // from before b took the title B
    hooks.onRead = async (id) => {
      if (id !== "a") return;
      hooks.onRead = undefined;
      await save("a", { showHeading: false });
    };
    await reindexProject(env, "p1", T);
    expect(links()).toEqual(["a>b"]);
  });

  it("gives up, for the caller to retry, when a doc never stops changing", async () => {
    const { env, sqlite, hooks } = await setup({ a: "[[B]]", b: "" }, {});
    let n = 0;
    hooks.onRead = () => { sqlite.prepare("UPDATE docs SET updated_at = ? WHERE id = 'a'").run(`v${n++}`); };
    await expect(reindexProject(env, "p1", T)).rejects.toThrow("kept changing");
  });

  it("copes with a linked doc being binned mid-rebuild", async () => {
    const { env, sqlite, hooks, links } = await setup({ a: "[[B]] [[C]]", b: "", c: "" }, {});
    hooks.onRead = () => { sqlite.prepare("DELETE FROM docs WHERE id = 'b'").run(); };
    await reindexProject(env, "p1", T);
    expect(links()).toEqual(["a>c"]);
  });

  it("leaves the links alone once a newer rebuild has claimed the site", async () => {
    const { env, sqlite, links, link } = await setup({ a: "---\ntags: [t]\n---\n[[B]]", b: "", c: "" }, {});
    link("a", "c");
    const claim = (at: string | null) => sqlite.prepare("UPDATE projects SET graph_indexed_at = ? WHERE id = 'p1'").run(at);
    claim("2026-01-02T00:00:00.000Z");
    await reindexProject(env, "p1", T);
    expect(links()).toEqual(["a>c"]);
    expect(sqlite.prepare("SELECT tags FROM docs WHERE id = 'a'").get()).toEqual({ tags: null });
    claim(T);
    await reindexProject(env, "p1", T);
    expect(links()).toEqual(["a>b"]);
  });

  it("writes nothing and stops reading when a body can't be read", async () => {
    const { env, hooks, links, link } = await setup(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`d${i}`, "[[D1]]"])), {});
    link("d0", "d2");
    let reads = 0;
    hooks.onRead = () => { if (++reads === 8) throw new Error("r2 down"); };
    await expect(reindexProject(env, "p1", T)).rejects.toThrow("r2 down");
    await new Promise(r => setTimeout(r, 5));
    expect(links()).toEqual(["d0>d2"]);
    expect(reads).toBeLessThan(20);
  });
});
