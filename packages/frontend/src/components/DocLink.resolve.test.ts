import { describe, it, expect } from "vitest";
import { resolveDoc } from "./DocLink";

const folders = [
  { id: "guide", name: "Guide", parent_id: null },
  { id: "setup", name: " Setup ", parent_id: "guide" },
  { id: "orphan", name: "Orphan", parent_id: "gone" },
];
const docs = [
  { id: "d1", title: "Intro", folder_id: null },
  { id: "d2", title: "Install", folder_id: "setup" },
  { id: "d3", title: "Old name", display_title: "Shown name", folder_id: "guide" },
  { id: "d4", title: "intro", folder_id: "guide" },
  { id: "d5", title: "Either/Or", folder_id: "guide" },
  { id: "d6", title: " Padded ", folder_id: "guide" },
  { id: "d7", title: "Lost", folder_id: "orphan" },
  { id: "d8", title: "Adrift", folder_id: "gone" },
  { id: "d9", title: "Install", folder_id: "setup" },
];
const find = (link: string) => resolveDoc(link, docs, folders)?.id;

describe("resolveDoc", () => {
  it.each([
    ["Intro", "d1"], // the first of two docs with this title
    ["  iNTRO ", "d1"],
    ["Guide/Intro", "d4"],
    ["Install", "d2"],
    ["setup/install", "d2"],
    ["GUIDE / Setup / Install", "d2"],
    ["Shown name", "d3"],
    ["Guide/Shown name", "d3"],
    ["id:d3", "d3"],
    ["ID: d3 ", "d3"],
    ["Either/Or", "d5"], // a "/" in the title reads as a path
    ["Or", undefined],
    ["Guide/Either/Or", "d5"],
    ["Padded", undefined], // only path links ignore spaces around a doc's title
    ["Guide/Padded", "d6"],
    ["Orphan/Lost", "d7"],
    ["/Orphan/Lost", "d7"], // a missing parent folder counts as an unnamed one
    ["Adrift", "d8"],
    ["Guide/Adrift", undefined],
  ])("resolves [[%s]] to %s", (link, id) => {
    expect(find(link)).toBe(id);
  });

  it.each(["", "  ", "/", "Old name", "Guide/Old name", "uide/Intro", "Other/Guide/Intro", "id:", "id:D3", "constructor", "Gone"])(
    "finds nothing for [[%s]]",
    link => expect(find(link)).toBeUndefined(),
  );

  it("finds nothing in an empty site", () => {
    for (const link of ["", "Intro", "Guide/Intro", "id:d1"]) expect(resolveDoc(link, [], [])).toBeUndefined();
  });

  it("follows a list that was replaced", () => {
    const links = ["Intro", "Guide/Intro", "id:d1"];
    expect(links.map(find)).toEqual(["d1", "d4", "d1"]);

    const renamed = docs.map(d => (d.id === "d1" ? { ...d, title: "Welcome" } : d));
    expect(links.map(l => resolveDoc(l, renamed, folders)?.id)).toEqual(["d4", "d4", "d1"]);
    expect(resolveDoc("Welcome", renamed, folders)?.id).toBe("d1");

    const moved = folders.map(f => (f.id === "guide" ? { ...f, name: "Manual" } : f));
    expect(resolveDoc("Guide/Intro", docs, moved)).toBeUndefined();
    expect(resolveDoc("Manual/Intro", docs, moved)?.id).toBe("d4");

    expect(links.map(find)).toEqual(["d1", "d4", "d1"]);
  });

  it("reads the lists once, however many links look themselves up", () => {
    let reads = 0;
    const counted = <T extends object>(items: T[]) => items.map(item => new Proxy(item, {
      get(target, key) { reads++; return Reflect.get(target, key); },
    }));
    const countedDocs = counted(docs);
    const countedFolders = counted(folders);
    const lookUpAll = () => ["Install", "Guide/Intro", "id:d1", "Gone", "Guide/Gone"].forEach(l => resolveDoc(l, countedDocs, countedFolders));

    lookUpAll();
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    for (let i = 0; i < 50; i++) lookUpAll();
    expect(reads).toBe(0);
  });

  it("survives folders that form a loop", () => {
    const loop = [{ id: "a", name: "A", parent_id: "b" }, { id: "b", name: "B", parent_id: "a" }];
    const inLoop = [{ id: "x", title: "Inside", folder_id: "a" }, { id: "y", title: "Outside", folder_id: null }];
    expect(resolveDoc("A/Inside", inLoop, loop)?.id).toBe("x");
    expect(resolveDoc("A/Outside", inLoop, loop)).toBeUndefined();
  });
});
