import { ProjectFeatures } from "../lib";
import { parseFrontmatter } from "./frontmatter";
import type { Env } from "../index";

export interface DocRow {
  id: string;
  title: string;
  folder_id: string | null;
}

export interface FolderRow {
  id: string;
  name: string;
  parent_id: string | null;
}

const WIKILINK_RE = /\[\[([^\]#|]+?)(?:#[^\]|]+?)?(?:\|[^\]]+?)?\]\]/g;
const MD_DOC_LINK_RE = /\]\(doc:\/\/([^)\s#]+)(?:#[^)]*)?\)/g;
const MD_REL_LINK_RE = /\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/g;

export function extractRefs(content: string): string[] {
  const refs: string[] = [];
  let m: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((m = WIKILINK_RE.exec(content)) !== null) refs.push(m[1]);
  MD_DOC_LINK_RE.lastIndex = 0;
  while ((m = MD_DOC_LINK_RE.exec(content)) !== null) {
    try { refs.push(decodeURIComponent(m[1])); } catch { refs.push(m[1]); }
  }
  MD_REL_LINK_RE.lastIndex = 0;
  while ((m = MD_REL_LINK_RE.exec(content)) !== null) {
    let title = m[1];
    if (title.startsWith("./")) title = title.slice(2);
    if (title.endsWith(".md")) title = title.slice(0, -3);
    try { refs.push(decodeURIComponent(title)); } catch { refs.push(title); }
  }
  return refs;
}

export function buildFolderPaths(folders: FolderRow[]): Map<string, string> {
  const byId = new Map(folders.map(f => [f.id, f]));
  const cache = new Map<string, string>();
  function getPath(id: string): string {
    if (cache.has(id)) return cache.get(id)!;
    const folder = byId.get(id);
    if (!folder) return "";
    const path = folder.parent_id ? getPath(folder.parent_id) + "/" + folder.name : folder.name;
    cache.set(id, path);
    return path;
  }
  for (const f of folders) getPath(f.id);
  return cache;
}

interface DocPath {
  doc: DocRow;
  segments: string[];
}

export interface ResolutionContext {
  docs: DocRow[];
  byId: Map<string, DocRow>;
  byTitle: Map<string, DocRow>;
  fullPaths: DocPath[];
  // fullPaths grouped by last two segments, in the same order. Built by the
  // first folder-path link that needs it (see pathCandidates).
  byPathEnd?: Map<string, DocPath[]>;
}

export function buildResolutionContext(docs: DocRow[], folders: FolderRow[]): ResolutionContext {
  const folderPaths = buildFolderPaths(folders);
  const byId = new Map<string, DocRow>(docs.map(d => [d.id, d]));
  const byTitle = new Map<string, DocRow>();
  const fullPaths: DocPath[] = [];
  for (const d of docs) {
    const key = d.title.toLowerCase().trim();
    if (!byTitle.has(key)) byTitle.set(key, d);
    const folderPath = d.folder_id ? folderPaths.get(d.folder_id) ?? "" : "";
    const fullPath = folderPath ? folderPath + "/" + d.title : d.title;
    fullPaths.push({ doc: d, segments: fullPath.toLowerCase().split("/").map(s => s.trim()) });
  }
  return { docs, byId, byTitle, fullPaths };
}

// The docs a folder-path link could match, in site order: a path link has at
// least two segments, so any match must share its last two.
function pathCandidates(segments: string[], ctx: ResolutionContext): DocPath[] {
  const pathEnd = (s: string[]) => `${s[s.length - 2]}/${s[s.length - 1]}`;
  if (!ctx.byPathEnd) {
    ctx.byPathEnd = new Map();
    for (const path of ctx.fullPaths) {
      if (path.segments.length < 2) continue;
      const key = pathEnd(path.segments);
      const group = ctx.byPathEnd.get(key);
      if (group) group.push(path);
      else ctx.byPathEnd.set(key, [path]);
    }
  }
  return ctx.byPathEnd.get(pathEnd(segments)) ?? [];
}

export function resolveDoc(rawTitle: string, ctx: ResolutionContext): DocRow | undefined {
  const trimmed = rawTitle.trim();
  if (!trimmed) return undefined;

  if (/^id:/i.test(trimmed)) {
    return ctx.byId.get(trimmed.slice(3).trim());
  }

  const segments = trimmed.toLowerCase().split("/").map(s => s.trim());
  if (segments.length === 1) {
    return ctx.byTitle.get(segments[0]);
  }

  for (const { doc, segments: full } of pathCandidates(segments, ctx)) {
    if (segments.length > full.length) continue;
    const offset = full.length - segments.length;
    if (segments.every((seg, i) => seg === full[offset + i])) return doc;
  }
  return undefined;
}

export function computeLinksForDoc(
  sourceId: string,
  content: string,
  ctx: ResolutionContext,
): Set<string> {
  return resolveRefs(sourceId, extractRefs(content), ctx);
}

function resolveRefs(sourceId: string, refs: string[], ctx: ResolutionContext): Set<string> {
  const targets = new Set<string>();
  for (const ref of refs) {
    const target = resolveDoc(ref, ctx);
    if (target && target.id !== sourceId) targets.add(target.id);
  }
  return targets;
}

// One D1 round trip: both reads ride a single batch rather than two
// concurrent subrequests.
async function fetchProjectStructure(env: Env, projectId: string): Promise<{ docs: DocRow[]; folders: FolderRow[] }> {
  const [docsResult, foldersResult] = await env.DB.batch([
    env.DB.prepare("SELECT id, title, folder_id FROM docs WHERE project_id = ?").bind(projectId),
    env.DB.prepare("SELECT id, name, parent_id FROM folders WHERE project_id = ?").bind(projectId),
  ]);
  return {
    docs: (docsResult.results ?? []) as DocRow[],
    folders: (foldersResult.results ?? []) as FolderRow[],
  };
}

// Builds (without running) the statements that replace one doc's outgoing
// links, so callers can fold them into a larger atomic write batch. Content
// with no link syntax at all resolves to an empty target set no matter what
// the site contains, so the project-structure read is skipped and only the
// DELETE is returned.
export async function docLinkStatements(env: Env, projectId: string, sourceId: string, content: string): Promise<D1PreparedStatement[]> {
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare("DELETE FROM doc_links WHERE source_doc_id = ?").bind(sourceId),
  ];
  if (extractRefs(content).length === 0) return stmts;
  const { docs, folders } = await fetchProjectStructure(env, projectId);
  const ctx = buildResolutionContext(docs, folders);
  for (const t of computeLinksForDoc(sourceId, content, ctx)) {
    stmts.push(
      env.DB.prepare("INSERT OR IGNORE INTO doc_links (source_doc_id, target_doc_id, project_id) VALUES (?, ?, ?)")
        .bind(sourceId, t, projectId),
    );
  }
  return stmts;
}

export async function indexDocLinks(env: Env, projectId: string, sourceId: string, content: string): Promise<void> {
  await env.DB.batch(await docLinkStatements(env, projectId, sourceId, content));
}

// Statement form of invalidateProjectGraphIndex, for callers that fold the
// invalidation into a larger atomic write batch.
export function graphInvalidationStatement(env: Env, projectId: string): D1PreparedStatement {
  return env.DB.prepare("UPDATE projects SET graph_indexed_at = NULL WHERE id = ?").bind(projectId);
}

// A Worker has at most six connections open at once, so more parallel reads
// would only queue, and each one in flight holds a whole body in memory.
const REINDEX_R2_CONCURRENCY = 6;
const REINDEX_MAX_PASSES = 5;
// Characters per json_each parameter. D1 caps a bound value at 2 MB, and a
// character is at most three bytes.
const JSON_PARAM_CHARS = 500_000;
// A doc with a longer list of links than this is read from R2 every time, so
// the stored lists of a large site stay small enough to load at once.
const STORED_REFS_MAX_CHARS = 10_000;

interface StoredRefs {
  doc_id: string;
  version: string;
  refs_json: string;
}

// The site's doc_refs rows by doc id, or null while the table doesn't exist:
// a merge deploys the Worker at once, but migrations are applied by hand.
async function readStoredRefs(env: Env, projectId: string): Promise<Map<string, StoredRefs> | null> {
  try {
    const rows = await env.DB.prepare(
      "SELECT r.doc_id, r.version, r.refs_json FROM docs d JOIN doc_refs r ON r.doc_id = d.id WHERE d.project_id = ?",
    ).bind(projectId).all<StoredRefs>();
    return new Map(rows.results.map(r => [r.doc_id, r]));
  } catch (err) {
    if (/no such table: doc_refs/i.test(String(err))) return null;
    throw err;
  }
}

function jsonParams(rows: unknown[]): string[] {
  const params: string[] = [];
  let chunk: string[] = [];
  let length = 0;
  for (const row of rows) {
    const json = JSON.stringify(row);
    if (chunk.length > 0 && length + json.length > JSON_PARAM_CHARS) {
      params.push(`[${chunk.join(",")}]`);
      chunk = [];
      length = 0;
    }
    chunk.push(json);
    length += json.length + 1;
  }
  if (chunk.length > 0) params.push(`[${chunk.join(",")}]`);
  return params;
}

async function forEachLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch (err) {
        next = items.length; // stop the other lanes too
        throw err;
      }
    }
  }));
}

// Brings the project's doc_links (and any drifted docs.tags) in line with the
// live R2 bodies, writing only the rows that differ. A body is read only if it
// was saved since doc_refs last stored its links. Never sets
// projects.graph_indexed_at: callers own that (routes/graph.ts claims the job
// atomically before calling this, so concurrent viewers don't each repeat the
// work). `claimedAt` is the caller's claim: if a newer rebuild has
// claimed the site since, this one writes nothing over it.
//
// Docs can be saved while the bodies are being read. A save stores its own
// links and bumps docs.updated_at in one batch, so each write below applies
// only while its source doc still has the updated_at this rebuild read. Docs
// that moved on are then checked again, because the save may have been a
// settings change that left the doc's old links in place.
export async function reindexProject(env: Env, projectId: string, claimedAt: string): Promise<void> {
  const checked = new Map<string, string>(); // doc id -> updated_at last checked
  for (let pass = 0; pass < REINDEX_MAX_PASSES; pass++) {
    if (await reindexChangedDocs(env, projectId, claimedAt, checked)) return;
  }
  throw new Error("docs kept changing during the graph rebuild");
}

// One pass over the docs whose updated_at isn't in `checked` yet. Returns
// whether every doc was still unchanged once the pass had been written.
async function reindexChangedDocs(env: Env, projectId: string, claimedAt: string, checked: Map<string, string>): Promise<boolean> {
  // One batch, so the docs, folders and links are from the same moment. The
  // stored refs needn't be: each row says which version of its doc it is for.
  const [[docRows, folderRows, linkRows, projectRows], storedRefs] = await Promise.all([env.DB.batch([
    env.DB.prepare("SELECT id, title, folder_id, tags, updated_at FROM docs WHERE project_id = ?").bind(projectId),
    env.DB.prepare("SELECT id, name, parent_id FROM folders WHERE project_id = ?").bind(projectId),
    env.DB.prepare("SELECT source_doc_id, target_doc_id FROM doc_links WHERE project_id = ?").bind(projectId),
    env.DB.prepare("SELECT features FROM projects WHERE id = ?").bind(projectId),
  ]), readStoredRefs(env, projectId)]);
  // Realtime sessions write the live body without bumping docs.updated_at (see
  // DocCollabRoom.persist), so there a stored list can't be trusted.
  const features = (projectRows.results[0] as { features: number } | undefined)?.features ?? 0;
  const refCache = features & ProjectFeatures.REALTIME ? null : storedRefs;
  const docs = docRows.results as (DocRow & { tags: string | null; updated_at: string })[];
  const ctx = buildResolutionContext(docs, folderRows.results as FolderRow[]);
  const stored = new Map<string, Set<string>>();
  for (const l of linkRows.results as { source_doc_id: string; target_doc_id: string }[]) {
    const targets = stored.get(l.source_doc_id);
    if (targets) targets.add(l.target_doc_id);
    else stored.set(l.source_doc_id, new Set([l.target_doc_id]));
  }

  // [source doc, its updated_at, target doc or tags]
  const added: [string, string, string][] = [];
  const removed: [string, string, string][] = [];
  const retagged: [string, string, string | null][] = [];
  const newRefs: [string, string, string][] = [];
  const compareLinks = (doc: (typeof docs)[number], refs: string[]) => {
    const before = stored.get(doc.id);
    const after = resolveRefs(doc.id, refs, ctx);
    for (const t of after) if (!before?.has(t)) added.push([doc.id, doc.updated_at, t]);
    for (const t of before ?? []) if (!after.has(t)) removed.push([doc.id, doc.updated_at, t]);
    checked.set(doc.id, doc.updated_at);
  };

  const unread = docs.filter(doc => {
    if (checked.get(doc.id) === doc.updated_at) return false;
    const row = refCache?.get(doc.id);
    if (row?.version !== doc.updated_at) return true;
    compareLinks(doc, JSON.parse(row.refs_json) as string[]);
    return false;
  });
  await forEachLimited(unread, REINDEX_R2_CONCURRENCY, async (doc) => {
    const object = await env.ASSETS.get(`${projectId}/${doc.id}`);
    const content = object ? await object.text() : "";
    const refs = [...new Set(extractRefs(content))];
    compareLinks(doc, refs);
    const refsJson = JSON.stringify(refs);
    if (refCache && refsJson.length <= STORED_REFS_MAX_CHARS) newRefs.push([doc.id, doc.updated_at, refsJson]);
    // Every save path (createDoc, applyDocUpdate, snapshotDocRevision) keeps
    // docs.tags in step with the body, so this is the rare row that has
    // drifted (e.g. a body last saved before tags were tracked).
    const fmTags = parseFrontmatter(content).tags;
    const tags = fmTags ? JSON.stringify(fmTags) : null;
    if (tags !== doc.tags) retagged.push([doc.id, doc.updated_at, tags]);
  });

  const stillClaimed = "NOT EXISTS (SELECT 1 FROM projects WHERE id = ?2 AND graph_indexed_at <> ?3)";
  const write = (sql: string, rows: unknown[]) =>
    jsonParams(rows).map(json => env.DB.prepare(sql).bind(json, projectId, claimedAt));
  const results = await env.DB.batch<{ id: string; updated_at: string }>([
    ...write(
      `DELETE FROM doc_links WHERE (source_doc_id, target_doc_id) IN (
         SELECT s.id, j.value ->> 2 FROM json_each(?1) j
         JOIN docs s ON s.id = j.value ->> 0 AND s.updated_at = j.value ->> 1
       ) AND ${stillClaimed}`,
      removed,
    ),
    // The join on the target skips a doc binned since it was read.
    ...write(
      `INSERT OR IGNORE INTO doc_links (source_doc_id, target_doc_id, project_id)
       SELECT s.id, t.id, ?2 FROM json_each(?1) j
       JOIN docs s ON s.id = j.value ->> 0 AND s.updated_at = j.value ->> 1
       JOIN docs t ON t.id = j.value ->> 2
       WHERE ${stillClaimed}`,
      added,
    ),
    ...write(
      `UPDATE docs SET tags = j.value ->> 2 FROM json_each(?1) j
       WHERE docs.id = j.value ->> 0 AND docs.updated_at = j.value ->> 1 AND ${stillClaimed}`,
      retagged,
    ),
    // Under the same conditions as the tags: a stored list means the body
    // isn't read again, so the tags must have been repaired with it.
    ...write(
      `INSERT OR REPLACE INTO doc_refs (doc_id, version, refs_json)
       SELECT s.id, s.updated_at, j.value ->> 2 FROM json_each(?1) j
       JOIN docs s ON s.id = j.value ->> 0 AND s.updated_at = j.value ->> 1
       WHERE ${stillClaimed}`,
      newRefs,
    ),
    env.DB.prepare("SELECT id, updated_at FROM docs WHERE project_id = ?").bind(projectId),
  ]);
  return results[results.length - 1].results.every(d => checked.get(d.id) === d.updated_at);
}

export async function invalidateProjectGraphIndex(env: Env, projectId: string): Promise<void> {
  await env.DB.prepare("UPDATE projects SET graph_indexed_at = NULL WHERE id = ?").bind(projectId).run();
}
