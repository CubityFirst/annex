import type { ComponentPropsWithoutRef } from "react";
import { Link } from "react-router-dom";

interface DocInfo {
  id: string;
  title: string;
  display_title?: string | null;
  folder_id?: string | null;
}

interface FolderInfo {
  id: string;
  name: string;
  parent_id: string | null;
}

interface MakeDocLinkOptions {
  docs: DocInfo[];
  folders?: FolderInfo[];
  buildUrl: (docId: string, anchor?: string) => string;
}

function buildFolderPaths(folders: FolderInfo[]): Map<string, string> {
  const byId = new Map<string, FolderInfo>();
  for (const f of folders) if (!byId.has(f.id)) byId.set(f.id, f);
  const cache = new Map<string, string>();
  function getPath(id: string): string {
    if (cache.has(id)) return cache.get(id)!;
    const folder = byId.get(id);
    if (!folder) return "";
    cache.set(id, ""); // ends the walk if the folders form a loop
    const path = folder.parent_id ? getPath(folder.parent_id) + "/" + folder.name : folder.name;
    cache.set(id, path);
    return path;
  }
  for (const f of folders) getPath(f.id);
  return cache;
}

type DocIndex = Map<string, DocInfo>;

interface DocPath {
  doc: DocInfo;
  segments: string[];
}

const effectiveTitle = (d: DocInfo) => d.display_title ?? d.title;
const pathSegments = (path: string) => path.toLowerCase().split("/").map(s => s.trim());

// When several docs share a key, the first in the list wins.
function indexBy(docs: DocInfo[], keyOf: (doc: DocInfo) => string): DocIndex {
  const index: DocIndex = new Map();
  for (const doc of docs) {
    const key = keyOf(doc);
    if (!index.has(key)) index.set(key, doc);
  }
  return index;
}

// The last two segments of a path. Every path link has at least two, so only
// docs filed under the same key can match it.
const pathKey = (segments: string[]) => segments.slice(-2).join("/");

function indexPaths(docs: DocInfo[], folders: FolderInfo[]): Map<string, DocPath[]> {
  const folderSegments = new Map<string, string[]>();
  for (const [id, path] of buildFolderPaths(folders)) if (path) folderSegments.set(id, pathSegments(path));
  const index = new Map<string, DocPath[]>();
  for (const doc of docs) {
    const inFolder = doc.folder_id ? folderSegments.get(doc.folder_id) : undefined;
    const segments = [...(inFolder ?? []), ...pathSegments(effectiveTitle(doc))];
    if (segments.length < 2) continue;
    const key = pathKey(segments);
    const group = index.get(key);
    if (group) group.push({ doc, segments });
    else index.set(key, [{ doc, segments }]);
  }
  return index;
}

// Every link on a page looks itself up in the same lists, so each index is
// built once per list, on first use. They are keyed by array identity: a
// changed list must be a new array, never one edited in place.
const idIndexes = new WeakMap<DocInfo[], DocIndex>();
const titleIndexes = new WeakMap<DocInfo[], DocIndex>();
const pathIndexes = new WeakMap<DocInfo[], WeakMap<FolderInfo[], Map<string, DocPath[]>>>();

function cached<K extends object, V>(cache: WeakMap<K, V>, key: K, build: () => V): V {
  let value = cache.get(key);
  if (value === undefined) cache.set(key, value = build());
  return value;
}

/** Finds the doc a wikilink points at. Don't edit `docs` or `folders` in place afterwards: replace them. */
export function resolveDoc(
  rawTitle: string,
  docs: DocInfo[],
  folders: FolderInfo[],
): DocInfo | undefined {
  const trimmed = rawTitle.trim();

  // [[id:UUID]] - direct lookup by document ID
  if (/^id:/i.test(trimmed)) {
    return cached(idIndexes, docs, () => indexBy(docs, d => d.id)).get(trimmed.slice(3).trim());
  }

  const segments = pathSegments(trimmed);
  if (segments.length === 1) {
    return cached(titleIndexes, docs, () => indexBy(docs, d => effectiveTitle(d).toLowerCase())).get(segments[0]);
  }

  // Path match: check if doc's full folder path ends with the written path segments
  const byFolders = cached(pathIndexes, docs, () => new WeakMap());
  const candidates = cached(byFolders, folders, () => indexPaths(docs, folders)).get(pathKey(segments));
  return candidates?.find(({ segments: full }) => {
    const offset = full.length - segments.length;
    return offset >= 0 && segments.every((seg, i) => seg === full[offset + i]);
  })?.doc;
}

export function makeDocLink({ docs, folders = [], buildUrl }: MakeDocLinkOptions) {
  return function DocLink({
    href,
    children,
    node: _node,
    ...props
  }: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
    if (!href?.startsWith("doc://")) {
      return <a href={href} {...props}>{children}</a>;
    }

    const withoutScheme = href.slice("doc://".length);
    const hashIdx = withoutScheme.indexOf("#");
    const encodedTitle = hashIdx === -1 ? withoutScheme : withoutScheme.slice(0, hashIdx);
    const anchor = hashIdx === -1 ? undefined : withoutScheme.slice(hashIdx + 1);
    const rawTitle = decodeURIComponent(encodedTitle);

    const match = resolveDoc(rawTitle, docs, folders);

    if (!match) {
      return (
        <span
          className="line-through text-muted-foreground/60 cursor-not-allowed"
          title={`Document not found: "${rawTitle}"`}
        >
          {children}
        </span>
      );
    }

    return <Link to={buildUrl(match.id, anchor)} {...props}>{children}</Link>;
  };
}
