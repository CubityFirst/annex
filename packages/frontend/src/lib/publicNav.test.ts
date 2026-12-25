import { describe, it, expect } from "vitest";
import { buildNavIndex, buildSiteNav, docsInSubtree, firstFileInSubtree, folderChain, keepSameList, type NavDoc, type NavFile, type NavFolder, type NavIndex } from "./publicNav";

// The rules as the page first had them, one scan per folder: slow, but plainly
// right. The index has to agree with them on any site.
const childFolders = (id: string | null, folders: NavFolder[]) => folders.filter(f => f.parent_id === id);
function hasItems(id: string, folders: NavFolder[], docs: NavDoc[], files: NavFile[]): boolean {
  return docs.some(d => d.folder_id === id) || files.some(f => f.folder_id === id)
    || childFolders(id, folders).some(f => hasItems(f.id, folders, docs, files));
}
const visible = (id: string | null, folders: NavFolder[], docs: NavDoc[], files: NavFile[]) => childFolders(id, folders)
  .filter(f => !["hidden", "doc_assets"].includes(f.name.toLowerCase()) && hasItems(f.id, folders, docs, files));
const flatten = <T extends NavDoc | NavFile>(id: string | null, folders: NavFolder[], items: T[]): T[] => [
  ...childFolders(id, folders).flatMap(f => flatten(f.id, folders, items)),
  ...items.filter(i => i.folder_id === id),
];
function scannedRows(id: string | null, folders: NavFolder[], docs: NavDoc[], files: NavFile[]): unknown[] {
  return [
    ...visible(id, folders, docs, files).map(f => [f.id, scannedRows(f.id, folders, docs, files)]),
    ...docs.filter(d => d.folder_id === id).map(d => d.id),
    ...files.filter(f => f.folder_id === id).map(f => f.id),
  ];
}
function indexedRows(id: string | null, index: NavIndex): unknown[] {
  return [
    ...(index.visibleFolders.get(id) ?? []).map(f => [f.id, indexedRows(f.id, index)]),
    ...(index.docs.get(id) ?? []).map(d => d.id),
    ...(index.files.get(id) ?? []).map(f => f.id),
  ];
}

/** Nested, hidden, empty, file-only and orphaned folders, with or without a home doc. */
function randomSite(seed: number) {
  let state = seed;
  const rand = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * n); };
  const folders: NavFolder[] = Array.from({ length: rand(25) }, (_, i) => ({
    id: `f${i}`,
    name: rand(6) === 0 ? ["hidden", "Hidden", "DOC_ASSETS"][rand(3)] : `Folder ${rand(50)}`,
    parent_id: rand(12) === 0 ? "gone" : i === 0 || rand(3) === 0 ? null : `f${rand(i)}`,
  }));
  const place = () => (rand(15) === 0 ? "gone" : folders.length === 0 || rand(4) === 0 ? null : `f${rand(folders.length)}`);
  const docs: NavDoc[] = Array.from({ length: rand(30) }, (_, i) => ({ id: `d${i}`, title: `Doc ${i}`, folder_id: place(), is_home: 0 }));
  const files: NavFile[] = Array.from({ length: rand(12) }, (_, i) => ({ id: `x${i}`, name: `x${i}.txt`, mime_type: "text/plain", size: 1, folder_id: place() }));
  if (docs.length > 0 && rand(2) === 0) docs[rand(docs.length)].is_home = 1;
  return { folders, docs, files };
}

describe("public nav index", () => {
  it("matches a plain scan of every folder on random sites", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { folders, docs, files } = randomSite(seed);
      const index = buildNavIndex(folders, docs, files);
      expect(indexedRows(null, index)).toEqual(scannedRows(null, folders, docs, files));
      for (const f of visible(null, folders, docs, files)) {
        expect(docsInSubtree(index, f.id)).toEqual(flatten(f.id, folders, docs));
        expect(firstFileInSubtree(index, f.id)).toBe(flatten(f.id, folders, files)[0]);
      }
      const home = docs.find(d => d.is_home === 1);
      const rest = docs.filter(d => d !== home);
      const nav = buildSiteNav(docs, folders, files);
      expect(nav.homeDoc).toBe(home ?? null);
      expect(indexedRows(null, nav.tree)).toEqual(scannedRows(null, folders, rest, files));
      expect(nav.order).toEqual([...(home ? [home] : []), ...flatten(null, folders, rest)]);
    }
  });

  it("copes with folders that contain each other", () => {
    const folders = [{ id: "a", name: "A", parent_id: "b" }, { id: "b", name: "B", parent_id: "a" }];
    const nav = buildSiteNav([{ id: "d", title: "D", folder_id: "a" }], folders, []);
    expect(nav.order).toEqual([]);
    expect(folderChain(nav.folderById, "a").map(f => f.id)).toEqual(["b", "a"]);
  });

  it("lists a folder's parents outermost first, up to a limit", () => {
    const byId = new Map(["a", "b", "c"].map((id, i, all) => [id, { id, name: id, parent_id: all[i - 1] ?? null }]));
    expect(folderChain(byId, "c").map(f => f.id)).toEqual(["a", "b", "c"]);
    expect(folderChain(byId, "c", 2).map(f => f.id)).toEqual(["b", "c"]);
    expect(folderChain(byId, null)).toEqual([]);
  });
});

describe("keepSameList", () => {
  const file = { id: "x", name: "a.mp4", mime_type: "video/mp4", size: 1, folder_id: null, content_stream_url: "one" };
  it("keeps the old list only when nothing the nav shows changed", () => {
    const prev = [file];
    expect(keepSameList(prev, [{ ...file, content_stream_url: "two" }])).toBe(prev);
    for (const next of [[{ ...file, name: "b.mp4" }], [{ ...file, folder_id: "f" }], [], [file, { ...file, id: "y" }], null]) {
      expect(keepSameList(prev, next)).toBe(next);
    }
    expect(keepSameList(null, prev)).toBe(prev);
  });
});
