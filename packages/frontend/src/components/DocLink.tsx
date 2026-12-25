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

const effectiveTitle = (d: DocInfo) => d.display_title ?? d.title;
const pathSegments = (path: string) => path.toLowerCase().split("/").map(s => s.trim());

// When several docs share a key, the first in the list wins.
function addFirst(index: DocIndex, key: string, doc: DocInfo) {
  if (!index.has(key)) index.set(key, doc);
}

function indexIds(docs: DocInfo[]): DocIndex {
  const index: DocIndex = new Map();
  for (const doc of docs) addFirst(index, doc.id, doc);
  return index;
}

function indexTitles(docs: DocInfo[]): DocIndex {
  const index: DocIndex = new Map();
  for (const doc of docs) addFirst(index, effectiveTitle(doc).toLowerCase(), doc);
  return index;
}

// A link may give any tail of a doc's full path, so "a/b/title" is filed under
// "a/b/title" and "b/title" (a bare title is looked up in indexTitles).
function indexPaths(docs: DocInfo[], folders: FolderInfo[]): DocIndex {
  const folderPaths = buildFolderPaths(folders);
  const index: DocIndex = new Map();
  for (const doc of docs) {
    const folderPath = doc.folder_id ? (folderPaths.get(doc.folder_id) ?? "") : "";
    const segments = pathSegments(folderPath ? folderPath + "/" + effectiveTitle(doc) : effectiveTitle(doc));
    let tail = segments[segments.length - 1];
    for (let i = segments.length - 2; i >= 0; i--) {
      tail = segments[i] + "/" + tail;
      addFirst(index, tail, doc);
    }
  }
  return index;
}

// Every link on a page looks itself up in the same lists, so each index is
// built once per list, on first use. They are keyed by array identity: a
// changed list must be a new array, never one edited in place.
const idIndexes = new WeakMap<DocInfo[], DocIndex>();
const titleIndexes = new WeakMap<DocInfo[], DocIndex>();
const pathIndexes = new WeakMap<DocInfo[], WeakMap<FolderInfo[], DocIndex>>();

function cached<K extends object, V>(cache: WeakMap<K, V>, key: K, build: () => V): V {
  let value = cache.get(key);
  if (value === undefined) cache.set(key, value = build());
  return value;
}

/** Finds the doc a wikilink points at. `docs` and `folders` must not be mutated afterwards (see above). */
export function resolveDoc(
  rawTitle: string,
  docs: DocInfo[],
  folders: FolderInfo[],
): DocInfo | undefined {
  const trimmed = rawTitle.trim();

  // [[id:UUID]] - direct lookup by document ID
  if (/^id:/i.test(trimmed)) {
    return cached(idIndexes, docs, () => indexIds(docs)).get(trimmed.slice(3).trim());
  }

  const segments = pathSegments(trimmed);
  if (segments.length === 1) {
    return cached(titleIndexes, docs, () => indexTitles(docs)).get(segments[0]);
  }

  const byFolders = cached(pathIndexes, docs, () => new WeakMap<FolderInfo[], DocIndex>());
  return cached(byFolders, folders, () => indexPaths(docs, folders)).get(segments.join("/"));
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
