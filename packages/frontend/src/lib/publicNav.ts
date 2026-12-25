// The published site's nav lists, indexed once per site instead of scanned for
// every folder. Pure, so the order rules can be tested without a DOM.

export interface NavDoc {
  id: string;
  // Custom URL segment from the doc's `slug:` frontmatter key; null/absent =
  // link by id.
  slug?: string | null;
  title: string;
  display_title?: string | null;
  folder_id: string | null;
  sidebar_position?: number | null;
  is_home?: number;
}

export interface NavFolder {
  id: string;
  name: string;
  parent_id: string | null;
}

export interface NavFile {
  id: string;
  name: string;
  mime_type: string;
  size: number;
  folder_id: string | null;
  content_stream_url?: string | null;
}

/** Children by parent id (null = the root), each in the order the API sent them. */
export interface NavIndex {
  folders: Map<string | null, NavFolder[]>;
  docs: Map<string | null, NavDoc[]>;
  files: Map<string | null, NavFile[]>;
  /** Folders the public nav shows: not hidden, not empty. */
  visibleFolders: Map<string | null, NavFolder[]>;
}

const HIDDEN_FOLDER_NAMES = ["hidden", "doc_assets"];

function groupBy<T>(items: T[], parentOf: (item: T) => string | null): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();
  for (const item of items) {
    const parent = parentOf(item);
    const group = groups.get(parent);
    if (group) group.push(item); else groups.set(parent, [item]);
  }
  return groups;
}

export function buildNavIndex(folders: NavFolder[], docs: NavDoc[], files: NavFile[]): NavIndex {
  const index: NavIndex = {
    folders: groupBy(folders, f => f.parent_id),
    docs: groupBy(docs, d => d.folder_id),
    files: groupBy(files, f => f.folder_id),
    visibleFolders: new Map(),
  };
  // Walks down from the root, so folders that can't be reached from it (a
  // missing parent, a loop) are never visited. Returns whether anything is
  // inside; a hidden folder still counts as content of the folder above it.
  const visit = (parentId: string | null): boolean => {
    let hasItems = index.docs.has(parentId) || index.files.has(parentId);
    const visible: NavFolder[] = [];
    for (const folder of index.folders.get(parentId) ?? []) {
      if (!visit(folder.id)) continue;
      hasItems = true;
      if (!HIDDEN_FOLDER_NAMES.includes(folder.name.toLowerCase())) visible.push(folder);
    }
    if (visible.length > 0) index.visibleFolders.set(parentId, visible);
    return hasItems;
  };
  visit(null);
  return index;
}

/** Docs in `parentId` and every folder below it, in nav (tree) order. */
export function docsInSubtree(index: NavIndex, parentId: string | null): NavDoc[] {
  const result: NavDoc[] = [];
  const walk = (id: string | null) => {
    for (const folder of index.folders.get(id) ?? []) walk(folder.id);
    for (const doc of index.docs.get(id) ?? []) result.push(doc);
  };
  walk(parentId);
  return result;
}

/** The first file in `folderId` or the folders below it, in nav (tree) order. */
export function firstFileInSubtree(index: NavIndex, folderId: string): NavFile | undefined {
  for (const folder of index.folders.get(folderId) ?? []) {
    const file = firstFileInSubtree(index, folder.id);
    if (file) return file;
  }
  return index.files.get(folderId)?.[0];
}

/**
 * `next`, or `prev` when both hold the same rows, so that what was built from
 * the old list can be kept. `content_stream_url` is freshly signed in every
 * response and the nav doesn't use it, so it doesn't count as a change.
 */
export function keepSameList<T extends object>(prev: T[] | null | undefined, next: T[] | null): T[] | null {
  if (!prev || !next || prev.length !== next.length) return next;
  const same = next.every((row, i) => {
    const old = prev[i] as Record<string, unknown>;
    return Object.entries(row).every(([key, value]) => key === "content_stream_url" || old[key] === value);
  });
  return same ? prev : next;
}

/** A folder and the folders above it, outermost first. */
export function folderChain(folders: Map<string, NavFolder>, folderId: string | null | undefined, max = Infinity): NavFolder[] {
  const chain = new Set<NavFolder>();
  let folder = folderId ? folders.get(folderId) : undefined;
  while (folder && !chain.has(folder) && chain.size < max) {
    chain.add(folder);
    folder = folder.parent_id ? folders.get(folder.parent_id) : undefined;
  }
  return [...chain].reverse();
}

export interface SiteNav {
  /** Pinned above the tree, and left out of it. */
  homeDoc: NavDoc | null;
  tree: NavIndex;
  /** Previous/next order: the home doc, then the whole tree, hidden folders included. */
  order: NavDoc[];
  folderById: Map<string, NavFolder>;
}

export function buildSiteNav(docs: NavDoc[], folders: NavFolder[], files: NavFile[]): SiteNav {
  const homeDoc = docs.find(d => d.is_home === 1) ?? null;
  const tree = buildNavIndex(folders, homeDoc ? docs.filter(d => d.id !== homeDoc.id) : docs, files);
  return {
    homeDoc,
    tree,
    order: [...(homeDoc ? [homeDoc] : []), ...docsInSubtree(tree, null)],
    folderById: new Map(folders.map(f => [f.id, f])),
  };
}
