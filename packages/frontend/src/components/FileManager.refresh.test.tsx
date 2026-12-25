import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";

vi.mock("@/components/UserProfileCard", () => ({ UserProfileCard: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { FileManager } from "./FileManager";
import { onSiteTreeChanged } from "./SidebarPageTree";
import { apiFetchJson } from "@/lib/apiFetch";
import { MAX_FOLDER_COPIES, folderCopy, saveFolderCopy } from "@/lib/folderCopies";

// Going back to a folder: its last contents show at once, then the reply to a
// fresh request takes over. Only fetch is faked, over a tiny site.
interface Row { id: string; name: string; in: string | null }
let docs: Row[];
let folders: Row[];
/** Requests held back by the test, by "METHOD path". Each runs when released. */
let held: Map<string, ((r?: "offline" | number) => Promise<void>)[]>;
let hold: Set<string>;
let requests: string[];
let treeChanges: number;
let stopListening: () => void;

const json = (data: unknown, status = 200) => Response.json({ ok: status < 400, data, error: status < 400 ? undefined : "no" }, { status });
const listing = (id: string | null) => ({
  folders: folders.filter(f => f.in === id).map(f => ({ id: f.id, name: f.name, project_id: "p1", parent_id: id, created_at: "2026-01-01T00:00:00Z" })),
  docs: docs.filter(d => d.in === id).map(d => ({ id: d.id, title: d.name, folder_id: id, updated_at: "2026-01-01T00:00:00Z" })),
  files: [], folderCounts: {}, ancestors: id ? [{ id, name: folders.find(f => f.id === id)?.name ?? "?" }] : [],
});

/** What the server does with a request, at the moment it handles it. */
function serve(method: string, url: URL, body: Record<string, unknown>): Response {
  const id = url.pathname.split("/").pop()!;
  if (url.pathname.endsWith("/contents")) return json(listing(url.searchParams.get("folderId")));
  if (method === "DELETE") { docs = docs.filter(d => d.id !== id); return json({}); }
  if (method === "POST") {
    folders.push({ id: "G", name: body.name as string, in: body.parentId as string | null });
    return json(listing(null).folders.at(-1));
  }
  if (method === "PUT") {
    const row = docs.find(d => d.id === id)!;
    if ("folderId" in body) row.in = body.folderId as string | null;
    if ("title" in body) row.name = body.title as string;
    return json({});
  }
  return json(folders.map(f => ({ id: f.id, name: f.name, parent_id: f.in })));
}

/** Let the oldest held request through, or fail it. */
const release = async (key: string, outcome?: "offline" | number) => {
  await waitFor(() => expect(held.get(key)?.length ?? 0).toBeGreaterThan(0));
  await act(async () => { await held.get(key)!.shift()!(outcome); });
};

const LIST_A = "GET /api/projects/p1/contents?folderId=A";

beforeEach(() => {
  folders = [{ id: "A", name: "Alpha", in: null }, { id: "B", name: "Beta", in: null }];
  docs = [{ id: "d1", name: "One", in: "A" }, { id: "d2", name: "Two", in: "A" }, { id: "d3", name: "Three", in: "A" }, { id: "t", name: "Top", in: null }];
  held = new Map(); hold = new Set(); requests = []; treeChanges = 0;
  localStorage.setItem("token", "ann");
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost");
    const method = init?.method ?? "GET";
    const key = `${method} ${url.pathname}${url.search}`;
    requests.push(key);
    const run = () => serve(method, url, init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {});
    if (!hold.has(key)) return Promise.resolve(run());
    // A listing is read when it is asked for; a change happens when released.
    const early = method === "GET" ? run() : null;
    return new Promise<Response>((resolve, reject) => {
      held.set(key, [...(held.get(key) ?? []), async outcome => {
        if (outcome === "offline") reject(new TypeError("Failed to fetch"));
        else if (outcome) resolve(json(undefined, outcome));
        else resolve(early ?? run());
      }]);
    });
  }));
  stopListening = onSiteTreeChanged(() => { treeChanges++; });
});
afterEach(() => { stopListening(); vi.unstubAllGlobals(); localStorage.clear(); });

const manager = (folderId: string | null) => (
  <MemoryRouter>
    <Routes>
      <Route element={<Outlet context={{ setBreadcrumbs: vi.fn(), headerActionSlot: null }} />}>
        <Route path="*" element={<FileManager projectId="p1" projectName="Site" folderId={folderId} myRole="owner" onDocCreated={vi.fn()} />} />
      </Route>
    </Routes>
  </MemoryRouter>
);
// `hidden`: a dialog can be open over the rows.
const rows = () => screen.queryAllByRole("button", { name: /^Open /, hidden: true }).map(el => el.getAttribute("aria-label")!.replace(/^Open (folder )?/, "")).sort();
const expectRows = (...names: string[]) => waitFor(() => expect(rows()).toEqual([...names].sort()));
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 200)); });

/** Look in folder A, go up to the top, then return to A with its refresh held. */
async function returnToA() {
  const view = render(manager("A"));
  await expectRows("One", "Two", "Three");
  view.rerender(manager(null));
  await expectRows("Alpha", "Beta", "Top");
  hold.add(LIST_A);
  view.rerender(manager("A"));
  return view;
}
async function menu(row: string, item: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: `Actions for ${row}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}
async function remove(row: string) {
  await menu(row, "Move to recycle bin");
  fireEvent.click(await screen.findByRole("button", { name: "Move to recycle bin" }));
}
async function moveToBeta(row: string) {
  await menu(row, "Move to folder…");
  fireEvent.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: "Beta" }));
}

describe("going back to a folder", () => {
  it("shows its last contents at once, then what the server says now", async () => {
    const view = await returnToA();
    expect(rows()).toEqual(["One", "Three", "Two"]);
    await release(LIST_A);
    docs.find(d => d.id === "d1")!.name = "Renamed elsewhere";
    docs = docs.filter(d => d.id !== "d2");
    view.rerender(manager(null));
    await expectRows("Alpha", "Beta", "Top");
    view.rerender(manager("A"));
    expect(rows()).toEqual(["One", "Three", "Two"]);
    await release(LIST_A);
    await expectRows("Renamed elsewhere", "Three");
  });

  it("also does so after leaving the file manager", async () => {
    const first = render(manager("A"));
    await expectRows("One", "Two", "Three");
    first.unmount();
    hold.add(LIST_A);
    render(manager("A"));
    expect(rows()).toEqual(["One", "Three", "Two"]);
  });

  it("doesn't refresh the sidebar for a reply, only for edits", async () => {
    docs.push({ id: "d4", name: "Four", in: "A" });
    const view = render(manager("A"));
    await expectRows("One", "Two", "Three", "Four");
    docs.pop();
    view.rerender(manager(null));
    await expectRows("Alpha", "Beta", "Top");
    view.rerender(manager("A"));
    await expectRows("One", "Two", "Three");
    await settle();
    expect(treeChanges).toBe(0);
    await remove("One");
    await expectRows("Two", "Three");
    expect(treeChanges).toBe(1);
  });
});

describe("an edit during the refresh", () => {
  it("keeps a deleted row away when the reply is from before the delete", async () => {
    await returnToA();
    await remove("One");
    await expectRows("Three", "Two");
    await release(LIST_A);
    expect(rows()).toEqual(["Three", "Two"]);
    await release(LIST_A); // asked again
    await settle();
    expect(rows()).toEqual(["Three", "Two"]);
    expect(held.get(LIST_A)).toEqual([]);
  });

  it("keeps a moved row away while the move is still being saved", async () => {
    hold.add("PUT /api/docs/d1");
    await returnToA();
    await moveToBeta("One");
    await expectRows("Three", "Two");
    await release(LIST_A);
    await settle();
    expect(rows()).toEqual(["Three", "Two"]);
    // It waits for the move, rather than asking for a list from before it.
    const asked = () => requests.filter(r => r === LIST_A).length;
    expect(asked()).toBe(2);
    await release("PUT /api/docs/d1");
    await release(LIST_A);
    expect(asked()).toBe(3);
    expect(rows()).toEqual(["Three", "Two"]);
  });

  it("puts the row back when the move is refused", async () => {
    hold.add("PUT /api/docs/d1");
    await returnToA();
    await moveToBeta("One");
    hold.delete(LIST_A);
    await release("PUT /api/docs/d1", 500);
    await expectRows("One", "Three", "Two");
  });

  it("stops asking again after three replies if edits keep coming", async () => {
    await returnToA();
    for (const [name, i] of [["One", 1], ["Two", 2], ["Three", 3]] as const) {
      await remove(name);
      await waitFor(() => expect(rows()).toHaveLength(3 - i));
      await release(LIST_A);
    }
    await settle();
    expect(held.get(LIST_A)).toEqual([]);
    expect(rows()).toEqual([]);
  });
});

describe("a selection when the refresh changes the rows", () => {
  it("drops ticks for rows that are gone and forgets where a shift-click started", async () => {
    const view = render(manager("A"));
    await expectRows("One", "Two", "Three");
    view.rerender(manager(null));
    await expectRows("Alpha", "Beta", "Top");
    // Someone else deletes One and adds two rows that sort first.
    docs = docs.filter(d => d.id !== "d1");
    docs.push({ id: "d4", name: "Aaa", in: "A" }, { id: "d5", name: "Bbb", in: "A" });
    hold.add(LIST_A);
    view.rerender(manager("A"));
    const tick = (name: string, shiftKey = false) => fireEvent.click(screen.getByRole("checkbox", { name: `Select ${name}` }), { shiftKey });
    tick("Two");
    tick("One");
    expect(screen.getByLabelText("Move 2 selected to the recycle bin")).toBeTruthy();
    await release(LIST_A);
    await expectRows("Aaa", "Bbb", "Two", "Three");
    expect(screen.getByLabelText("Move 1 selected to the recycle bin")).toBeTruthy();
    // "One" was the first row; a range from there would now take in Aaa and Bbb.
    tick("Three", true);
    expect(screen.getByLabelText("Move 2 selected to the recycle bin")).toBeTruthy();
  });
});

describe("when the refresh fails", () => {
  it.each([["the folder is gone", 404], ["access was taken away", 403], ["the server fails", 500], ["the connection drops", "offline"]] as const)(
    "%s: an error replaces the old rows, and they aren't shown again", async (_why, outcome) => {
      const view = await returnToA();
      await release(LIST_A, outcome);
      expect(await screen.findByText("Couldn't load this folder.")).toBeInTheDocument();
      expect(rows()).toEqual([]);
      view.rerender(manager(null));
      await expectRows("Alpha", "Beta", "Top");
      view.rerender(manager("A"));
      await settle();
      expect(rows()).toEqual([]);
    });
});

describe("what is remembered", () => {
  it("is not shown to another account signed in from another tab", async () => {
    const view = render(manager("A"));
    await expectRows("One", "Two", "Three");
    view.unmount();
    localStorage.setItem("token", "bob");
    hold.add(LIST_A);
    render(manager("A"));
    expect(rows()).toEqual([]);
  });

  it("is dropped once the user changes something, so they never miss their own edit", async () => {
    const view = render(manager("A"));
    await expectRows("One", "Two", "Three");
    view.unmount();
    // E.g. a rename from the document's own page.
    await apiFetchJson("/api/docs/d1", { method: "PUT", body: JSON.stringify({ title: "Uno" }) });
    hold.add(LIST_A);
    render(manager("A"));
    expect(rows()).toEqual([]);
    await release(LIST_A);
    await expectRows("Uno", "Two", "Three");
  });

  it("includes edits made in the folder itself", async () => {
    const view = render(manager("A"));
    await expectRows("One", "Two", "Three");
    await remove("One");
    await expectRows("Two", "Three");
    view.rerender(manager(null));
    await expectRows("Alpha", "Beta", "Top");
    hold.add(LIST_A);
    view.rerender(manager("A"));
    expect(rows()).toEqual(["Three", "Two"]);
  });

  it(`is the last ${MAX_FOLDER_COPIES} folders`, () => {
    const copy = (n: number) => ({ key: `k${n}`, folders: [], docs: [], files: [], folderCounts: new Map(), ancestors: [] });
    for (let n = 0; n < MAX_FOLDER_COPIES; n++) saveFolderCopy(copy(n));
    saveFolderCopy(copy(0)); // seen again, so 1 is now the oldest
    saveFolderCopy(copy(99));
    expect(["k0", "k1", "k2", "k99"].map(k => !!folderCopy(k))).toEqual([true, false, true, true]);
  });
});

it("a folder created just before leaving doesn't turn up in the next folder", async () => {
  const view = render(manager(null));
  await expectRows("Alpha", "Beta", "Top");
  hold.add("POST /api/folders");
  fireEvent.keyDown(screen.getByRole("button", { name: "More create options" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "New folder" }));
  const name = await screen.findByLabelText("Folder name");
  fireEvent.change(name, { target: { value: "Gamma" } });
  fireEvent.submit(name.closest("form")!);
  view.rerender(manager("A"));
  await expectRows("One", "Two", "Three");
  await release("POST /api/folders");
  await settle();
  expect(rows()).toEqual(["One", "Three", "Two"]);
  view.rerender(manager(null));
  await expectRows("Alpha", "Beta", "Gamma", "Top");
});
