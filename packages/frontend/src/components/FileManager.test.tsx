import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route, Outlet } from "react-router-dom";
import { FileManager } from "./FileManager";
import { apiFetchJson } from "@/lib/apiFetch";

vi.mock("@/lib/apiFetch", () => ({
  apiFetchJson: vi.fn(),
  apiFetch: vi.fn(),
}));

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));

// react-resizable-panels (inside ResizableTable) does `new ResizeObserver()`;
// the global setup mock is a plain vi.fn and not constructible.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

// The profile hovercard and avatar fetch on mount - irrelevant here.
vi.mock("@/components/UserProfileCard", () => ({
  UserProfileCard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: () => <span data-testid="avatar" />,
}));

// Every file row draws one of these in both layouts, so its renders count how
// often the list is redrawn.
const fileIconRender = vi.hoisted(() => vi.fn());
vi.mock("@/components/FileTypeIcon", () => ({
  FileTypeIcon: ({ name }: { name: string }) => { fileIconRender(name); return null; },
}));

// jsdom has no matchMedia. This one evaluates the real `min-width` query against
// a width each test sets, so the breakpoint itself is under test too. As in a
// browser, rem in a media query follows the browser's font size setting.
type Layout = "desktop" | "phone";
const LAYOUTS: Layout[] = ["desktop", "phone"];
const LAYOUT_WIDTH: Record<Layout, number> = { desktop: 1280, phone: 390 };
let viewport = { width: LAYOUT_WIDTH.desktop, fontSize: 16 };
const mediaListeners = new Set<() => void>();
function setViewport(width: number, fontSize = 16) {
  act(() => {
    viewport = { width, fontSize };
    mediaListeners.forEach(notify => notify());
  });
}
const setLayout = (layout: Layout) => setViewport(LAYOUT_WIDTH[layout]);
vi.stubGlobal("matchMedia", (query: string) => ({
  get matches() {
    const min = /^\(min-width: ([\d.]+)(px|rem)\)$/.exec(query);
    if (!min) throw new Error(`unexpected media query ${query}`);
    return viewport.width >= Number(min[1]) * (min[2] === "rem" ? viewport.fontSize : 1);
  },
  addEventListener: (_: string, notify: () => void) => mediaListeners.add(notify),
  removeEventListener: (_: string, notify: () => void) => mediaListeners.delete(notify),
}));

interface ContentsShape {
  folders: unknown[];
  docs: unknown[];
  files: unknown[];
  folderCounts: Record<string, unknown>;
  ancestors: unknown[];
}

const emptyContents: ContentsShape = { folders: [], docs: [], files: [], folderCounts: {}, ancestors: [] };

function doc(id: string, title: string) {
  return { id, title, folder_id: null, updated_at: "2026-01-01T00:00:00Z", author_id: "u1", author_name: "Ann" };
}

function folder(id: string, name: string) {
  return { id, name, project_id: "p1", parent_id: null, created_at: "2026-01-01T00:00:00Z" };
}

// The desktop table row (role="row") that contains the element labelled `label`.
function desktopRow(label: string) {
  const row = screen.getAllByLabelText(label).map(el => el.closest('[role="row"]')).find(Boolean);
  if (!row) throw new Error(`no table row for ${label}`);
  return row as HTMLElement;
}

// Pick an item from a row's kebab menu - the same menu in both layouts, under a
// per-row name in the table and a generic one ("Document actions") on the cards.
async function pickFromKebab(kebabLabel: string, item: string) {
  fireEvent.keyDown((await screen.findAllByLabelText(kebabLabel))[0], { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

// Each layout's own way in: the table has a pencil and checkboxes on every row,
// the cards have only the kebab until a selection starts.
async function openDocRename(layout: Layout, title: string) {
  if (layout === "desktop") fireEvent.click((await screen.findAllByLabelText(`Rename ${title}`))[0]);
  else await pickFromKebab("Document actions", "Rename");
}
async function selectFirstDoc(layout: Layout, title: string) {
  if (layout === "desktop") fireEvent.click((await screen.findAllByLabelText(`Select ${title}`))[0]);
  else await pickFromKebab("Document actions", "Select");
}

function renderManager(folderId: string | null = null, myRole = "owner", headerActionSlot: HTMLElement | null = null) {
  const ctx = { setBreadcrumbs: vi.fn(), headerActionSlot };
  const utils = render(
    <MemoryRouter>
      <Routes>
        <Route element={<Outlet context={ctx} />}>
          <Route
            path="*"
            element={
              <FileManager
                projectId="p1"
                projectName="Site"
                folderId={folderId}
                myRole={myRole}
                onDocCreated={vi.fn()}
              />
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  const rerenderWith = (nextFolderId: string | null) =>
    utils.rerender(
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={ctx} />}>
            <Route
              path="*"
              element={
                <FileManager
                  projectId="p1"
                  projectName="Site"
                  folderId={nextFolderId}
                  myRole={myRole}
                  onDocCreated={vi.fn()}
                />
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  return { ...utils, rerenderWith };
}

beforeEach(() => {
  vi.mocked(apiFetchJson).mockReset();
  setLayout("desktop");
});

describe("FileManager", () => {
  // FM-H2 regression: items checked in folder A must not stay silently
  // selected (and bulk-deletable) after navigating to folder B.
  it.each(LAYOUTS)("clears selections when navigating to another folder (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockImplementation(async (url: string) => {
      if (String(url).includes("/contents")) {
        const inFolderB = String(url).includes("folderId=B");
        return {
          ok: true,
          status: 200,
          data: inFolderB ? emptyContents : { ...emptyContents, docs: [doc("d1", "Doc A")] },
        };
      }
      return { ok: true, status: 200, data: emptyContents };
    });

    const { rerenderWith } = renderManager(null);
    await selectFirstDoc(layout, "Doc A");
    expect(screen.getByLabelText("Move 1 selected to the recycle bin")).toBeTruthy();

    rerenderWith("B");
    await waitFor(() => expect(screen.queryByLabelText(/Move \d+ selected to the recycle bin/)).toBeNull());
  });

  // FM-H4 regression: a rejected rename must not apply locally or close the
  // dialog as if it had succeeded.
  it.each(LAYOUTS)("keeps the old title and the dialog open when a rename fails (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockImplementation(async (url: string, opts?: RequestInit) => {
      if (String(url).includes("/contents")) {
        return { ok: true, status: 200, data: { ...emptyContents, docs: [doc("d1", "Doc A")] } };
      }
      if (String(url) === "/api/docs/d1" && opts?.method === "PUT") {
        return { ok: false, status: 403, error: "Forbidden" };
      }
      return { ok: true, status: 200 };
    });

    renderManager(null);
    await openDocRename(layout, "Doc A");
    const input = await screen.findByLabelText("Name");
    fireEvent.change(input, { target: { value: "Doc A renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() =>
      expect(vi.mocked(apiFetchJson).mock.calls.some(([u, o]) => u === "/api/docs/d1" && (o as RequestInit)?.method === "PUT")).toBe(true),
    );
    // Old title still listed, no optimistic apply...
    expect(screen.getAllByText("Doc A").length).toBeGreaterThan(0);
    expect(screen.queryByText("Doc A renamed")).toBeNull();
    // ...and the dialog stayed open for a retry.
    expect(screen.getByLabelText("Name")).toBeTruthy();
  });

  it.each([
    { kind: "folder", label: "Rename folder Specs", url: "/api/folders/f1", oldName: "Specs" },
    { kind: "file", label: "Rename plan.pdf", url: "/api/files/x1", oldName: "plan.pdf" },
  ])("renames a $kind", async ({ label, url, oldName }) => {
    vi.mocked(apiFetchJson).mockImplementation(async (u: string) => String(u).includes("/contents")
      ? {
          ok: true, status: 200,
          data: {
            ...emptyContents,
            folders: [folder("f1", "Specs")],
            files: [{ id: "x1", name: "plan.pdf", mime_type: "application/pdf", size: 10, folder_id: null, created_at: "2026-01-01T00:00:00Z" }],
          },
        }
      : { ok: true, status: 200 });
    renderManager(null);
    fireEvent.click((await screen.findAllByLabelText(label))[0]);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(screen.getAllByText("Renamed").length).toBeGreaterThan(0));
    expect(screen.queryByText(oldName)).toBeNull();
    expect(apiFetchJson).toHaveBeenCalledWith(url, expect.objectContaining({ method: "PUT", body: JSON.stringify({ name: "Renamed" }) }));
  });

  // FM-M4 regression: mutations made from search results must be reflected in
  // the visible (search) list, not just the hidden folder list.
  it.each(LAYOUTS)("updates the visible search results after a successful rename (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockImplementation(async (url: string, opts?: RequestInit) => {
      const u = String(url);
      if (u.includes("/contents")) {
        return { ok: true, status: 200, data: { ...emptyContents, docs: [doc("d1", "Alpha")] } };
      }
      if (u.startsWith("/api/docs?") && u.includes("q=alp")) {
        return { ok: true, status: 200, data: [doc("d1", "Alpha")] };
      }
      if (u === "/api/docs/d1" && opts?.method === "PUT") {
        return { ok: true, status: 200 };
      }
      return { ok: true, status: 200, data: [] };
    });

    renderManager(null);
    await screen.findAllByText("Alpha");
    fireEvent.change(screen.getByLabelText("Search files and documents"), { target: { value: "alp" } });
    // Debounced search (250ms) - wait for the search-mode list.
    await waitFor(() => expect(vi.mocked(apiFetchJson).mock.calls.some(([u]) => String(u).startsWith("/api/docs?"))).toBe(true));

    await openDocRename(layout, "Alpha");
    const input = await screen.findByLabelText("Name");
    fireEvent.change(input, { target: { value: "Alpha II" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));

    await waitFor(() => expect(screen.getAllByText("Alpha II").length).toBeGreaterThan(0));
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  // Folder rows must reserve the checkbox spacer the header reserves for
  // editors, or every folder cell sits one column (40px) to the left.
  it("aligns folder cells with the checkbox column for editors", async () => {
    vi.mocked(apiFetchJson).mockResolvedValue({
      ok: true, status: 200,
      data: { ...emptyContents, folders: [folder("f1", "Specs")], docs: [doc("d1", "Doc A")] },
    });
    renderManager(null);
    await screen.findAllByLabelText("Open folder Specs");
    const nameCol = (label: string) => desktopRow(label).querySelector('[data-col="0"]')!.getAttribute("aria-colindex");
    expect(nameCol("Open folder Specs")).toBe("2");
    expect(nameCol("Open Doc A")).toBe("2");
  });

  // A single-item delete must also leave the bulk selection, or the toolbar
  // keeps offering "Delete (1)" for a row that no longer exists.
  it.each(LAYOUTS)("drops a doc deleted from its menu out of the bulk selection (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockImplementation(async (url: string) => {
      if (String(url).includes("/contents")) {
        return { ok: true, status: 200, data: { ...emptyContents, docs: [doc("d1", "Doc A"), doc("d2", "Doc B")] } };
      }
      return { ok: true, status: 200 };
    });
    renderManager(null);
    await selectFirstDoc(layout, "Doc A");
    expect(screen.getByLabelText("Move 1 selected to the recycle bin")).toBeTruthy();

    await pickFromKebab(layout === "desktop" ? "Actions for Doc A" : "Document actions", "Move to recycle bin");
    fireEvent.click(await screen.findByRole("button", { name: "Move to recycle bin" }));

    await waitFor(() =>
      expect(vi.mocked(apiFetchJson).mock.calls.some(([u, o]) => u === "/api/docs/d1" && (o as RequestInit)?.method === "DELETE")).toBe(true),
    );
    await waitFor(() => expect(screen.queryByLabelText(/Move \d+ selected to the recycle bin/)).toBeNull());
  });

  const dataTransfer = () => ({ setData: vi.fn(), getData: vi.fn(), effectAllowed: "", types: ["text/plain"], files: [] });
  const putCalls = () => vi.mocked(apiFetchJson).mock.calls.filter(([, o]) => (o as RequestInit)?.method === "PUT");

  // Viewers can't move items - a drag would 403 after an optimistic removal
  // (or, for a doc-share editor, silently not move and vanish until reload).
  it("doesn't let viewers drag rows onto folders", async () => {
    vi.mocked(apiFetchJson).mockResolvedValue({
      ok: true, status: 200,
      data: { ...emptyContents, folders: [folder("f1", "Specs")], docs: [doc("d1", "Doc A")] },
    });
    renderManager(null, "viewer");
    await screen.findAllByLabelText("Open folder Specs");
    const docRow = desktopRow("Open Doc A");
    const folderRow = desktopRow("Open folder Specs");
    expect(docRow.getAttribute("draggable")).toBe("false");
    expect(folderRow.getAttribute("draggable")).toBe("false");

    fireEvent.dragStart(docRow, { dataTransfer: dataTransfer() });
    fireEvent.dragOver(folderRow, { dataTransfer: dataTransfer() });
    fireEvent.drop(folderRow, { dataTransfer: dataTransfer() });
    expect(putCalls()).toHaveLength(0);
    expect(screen.getAllByText("Doc A").length).toBeGreaterThan(0);
  });

  // The home doc is pinned to the site root - no drag, and a drag that
  // somehow starts must not move it.
  it("never moves the home doc by drag", async () => {
    vi.mocked(apiFetchJson).mockResolvedValue({
      ok: true, status: 200,
      data: { ...emptyContents, folders: [folder("f1", "Specs")], docs: [{ ...doc("h1", "Home"), is_home: 1 }] },
    });
    renderManager(null);
    await screen.findAllByLabelText("Open folder Specs");
    const homeRow = desktopRow("Open Home");
    expect(homeRow.getAttribute("draggable")).toBe("false");

    fireEvent.dragStart(homeRow, { dataTransfer: dataTransfer() });
    fireEvent.drop(desktopRow("Open folder Specs"), { dataTransfer: dataTransfer() });
    expect(putCalls()).toHaveLength(0);
    expect(screen.getAllByText("Home").length).toBeGreaterThan(0);
  });

  // Folder badges are subtree totals - a successful move into a listed folder
  // must show up there without a refetch.
  it("bumps the destination folder's badge after a drag move", async () => {
    vi.mocked(apiFetchJson).mockImplementation(async (url: string) => {
      if (String(url).includes("/contents")) {
        return {
          ok: true, status: 200,
          data: {
            ...emptyContents,
            folders: [folder("f1", "Specs"), folder("f2", "Drafts")],
            docs: [doc("d1", "Doc A")],
            folderCounts: { f1: { docs: 1, files: 0, folders: 0 }, f2: { docs: 2, files: 1, folders: 1 } },
          },
        };
      }
      return { ok: true, status: 200 };
    });
    renderManager(null);
    await screen.findAllByText("1 item");

    // Doc into Specs.
    fireEvent.dragStart(desktopRow("Open Doc A"), { dataTransfer: dataTransfer() });
    fireEvent.dragOver(desktopRow("Open folder Specs"), { dataTransfer: dataTransfer() });
    fireEvent.drop(desktopRow("Open folder Specs"), { dataTransfer: dataTransfer() });
    // Specs badge - desktop row and mobile card show the same total, with the
    // breakdown in the tooltip.
    await waitFor(() => expect(screen.getAllByText("2 items").length).toBe(1));
    expect(screen.getAllByTitle("2 docs").length).toBe(1);
    setLayout("phone");
    expect(screen.getAllByText("2 items").length).toBe(1);
    expect(screen.getAllByTitle("2 docs").length).toBe(1);
    setLayout("desktop");
    fireEvent.dragEnd(desktopRow("Open folder Specs"));

    // Drafts (with its whole subtree) into Specs.
    fireEvent.dragStart(desktopRow("Open folder Drafts"), { dataTransfer: dataTransfer() });
    fireEvent.drop(desktopRow("Open folder Specs"), { dataTransfer: dataTransfer() });
    await waitFor(() => expect(screen.getAllByTitle("4 docs, 1 file, 2 folders").length).toBe(1));
    expect(screen.getAllByText("7 items").length).toBe(1);
    setLayout("phone");
    expect(screen.getAllByTitle("4 docs, 1 file, 2 folders").length).toBe(1);
    expect(screen.getAllByText("7 items").length).toBe(1);
    expect(putCalls().map(([u]) => u)).toEqual(["/api/docs/d1", "/api/folders/f2"]);
  });

  // Deletes go to the recycle bin: the dialog says so (and what a folder takes
  // with it), and the toast's Undo restores the entry and refetches.
  it.each(LAYOUTS)("bins a folder with an Undo that restores it (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockImplementation(async (url: string, opts?: RequestInit) => {
      if (String(url).includes("/contents")) {
        return { ok: true, status: 200, data: { ...emptyContents, folders: [folder("f1", "Specs")], folderCounts: { f1: { docs: 2, files: 1, folders: 0 } } } };
      }
      if (url === "/api/folders/f1" && opts?.method === "DELETE") {
        return { ok: true, status: 200, data: { deleted: true, trashEntryId: "t1", homeDocMoved: false } };
      }
      return { ok: true, status: 200, data: {} };
    });
    renderManager(null);
    await pickFromKebab(layout === "desktop" ? "Actions for folder Specs" : "Folder actions", "Move to recycle bin");
    expect(await screen.findByText(/everything in it \(2 docs, 1 file\) will be moved to the recycle bin/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move to recycle bin" }));

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: 'Moved "Specs" to the recycle bin.' })));
    const contentLoads = () => vi.mocked(apiFetchJson).mock.calls.filter(([u]) => String(u).includes("/contents")).length;
    const loadsBefore = contentLoads();
    const { action } = toastSpy.mock.calls.at(-1)![0] as { action: { label: string; onClick: () => void } };
    expect(action.label).toBe("Undo");
    action.onClick();

    await waitFor(() =>
      expect(vi.mocked(apiFetchJson).mock.calls.some(([u, o]) => u === "/api/projects/p1/trash/t1/restore" && (o as RequestInit)?.method === "POST")).toBe(true),
    );
    await waitFor(() => expect(contentLoads()).toBeGreaterThan(loadsBefore));
  });

  // Touch widths: the card list hides row checkboxes until a selection starts
  // (from a row's "Select" menu item), and choosing a menu item must not also
  // trigger the row's own open action.
  it("shows mobile row checkboxes only once a selection starts", async () => {
    vi.mocked(apiFetchJson).mockImplementation(async (url: string) => {
      if (String(url).includes("/contents")) {
        return { ok: true, status: 200, data: { ...emptyContents, docs: [doc("d1", "Doc A"), doc("d2", "Doc B")] } };
      }
      return { ok: true, status: 200, data: emptyContents };
    });
    renderManager(null);
    // Desktop table only - the mobile card list renders no checkboxes yet.
    expect(await screen.findAllByLabelText("Select Doc A")).toHaveLength(1);
    setLayout("phone");
    expect(screen.queryAllByLabelText("Select Doc A")).toHaveLength(0);

    await pickFromKebab("Document actions", "Select");

    await waitFor(() => expect(screen.getAllByLabelText("Select Doc A")).toHaveLength(1));
    expect(screen.getAllByLabelText("Select Doc B")).toHaveLength(1);
    expect(screen.getByLabelText("Move 1 selected to the recycle bin")).toBeTruthy();
    // The table picks up the same selection.
    setLayout("desktop");
    expect(screen.getAllByLabelText("Select Doc A")).toHaveLength(1);
    expect(screen.getAllByLabelText("Select Doc B")).toHaveLength(1);
  });

  it.each(LAYOUTS)("cancels the new-folder dialog without creating anything (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockResolvedValue({ ok: true, status: 200, data: emptyContents });
    renderManager(null);
    // Secondary create actions sit behind the split button's chevron.
    fireEvent.keyDown(await screen.findByRole("button", { name: "More create options" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New folder" }));
    expect(await screen.findByText("Folders group docs, files and drawings.")).toBeTruthy();
    // Create stays disabled until the name has a non-whitespace character.
    const create = () => screen.getByRole("button", { name: "Create" }) as HTMLButtonElement;
    expect(create().disabled).toBe(true);
    fireEvent.change(await screen.findByLabelText("Folder name"), { target: { value: "   " } });
    expect(create().disabled).toBe(true);
    fireEvent.change(await screen.findByLabelText("Folder name"), { target: { value: "Specs" } });
    expect(create().disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByLabelText("Folder name")).toBeNull());
    expect(vi.mocked(apiFetchJson).mock.calls.some(([u]) => u === "/api/folders")).toBe(false);
  });

  // Folder rows take part in bulk selection like docs/files: checking one
  // counts toward "Delete (N)" and the bulk delete bins it via the folder route.
  it.each(LAYOUTS)("bulk-deletes a checked folder alongside docs (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockImplementation(async (url: string, opts?: RequestInit) => {
      if (String(url).includes("/contents")) {
        return { ok: true, status: 200, data: { ...emptyContents, folders: [folder("f1", "Specs")], docs: [doc("d1", "Doc A")] } };
      }
      if (url === "/api/folders/f1" && opts?.method === "DELETE") {
        return { ok: true, status: 200, data: { deleted: true, trashEntryId: "t1", homeDocMoved: false } };
      }
      return { ok: true, status: 200, data: {} };
    });
    const { apiFetch } = await import("@/lib/apiFetch");
    vi.mocked(apiFetch).mockResolvedValue(new Response(null, { status: 200 }));
    renderManager(null);
    if (layout === "desktop") fireEvent.click((await screen.findAllByLabelText("Select folder Specs"))[0]);
    else await pickFromKebab("Folder actions", "Select");
    fireEvent.click(screen.getAllByLabelText("Select Doc A")[0]);
    fireEvent.click(screen.getByLabelText("Move 2 selected to the recycle bin"));
    expect(await screen.findByText(/Folders go with everything in them/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move to recycle bin" }));

    await waitFor(() =>
      expect(vi.mocked(apiFetchJson).mock.calls.some(([u, o]) => u === "/api/folders/f1" && (o as RequestInit)?.method === "DELETE")).toBe(true),
    );
    expect(vi.mocked(apiFetch).mock.calls.some(([u, o]) => u === "/api/docs/d1" && (o as RequestInit)?.method === "DELETE")).toBe(true);
    await waitFor(() => expect(screen.queryAllByLabelText("Open folder Specs")).toHaveLength(0));
    expect(screen.queryByLabelText(/Move \d+ selected to the recycle bin/)).toBeNull();
  });

  // Folder rows: the item count is the folder's Size (breakdown in the
  // tooltip) rather than sitting beside the name; the cells that aren't known
  // (creator, last updated before the folder is opened) get the same muted
  // dash as a doc's Size.
  it("shows the folder count as its size and dashes unknown folder cells", async () => {
    vi.mocked(apiFetchJson).mockResolvedValue({
      ok: true, status: 200,
      data: {
        ...emptyContents,
        folders: [folder("fc1", "Specs"), folder("fc2", "Blank")],
        docs: [doc("d1", "Doc A")],
        folderCounts: { fc1: { docs: 1, files: 0, folders: 0 } },
      },
    });
    renderManager(null);
    await screen.findAllByLabelText("Open folder Specs");
    const cell = (label: string, col: number) => desktopRow(label).querySelector(`[data-col="${col}"]`)!;
    // Name is just the name.
    expect(cell("Open folder Specs", 0).textContent).toBe("Specs");
    expect(cell("Open folder Blank", 0).textContent).toBe("Blank");
    // Size carries the count, with the breakdown tooltip.
    expect(cell("Open folder Specs", 2).textContent).toBe("1 item");
    expect(cell("Open folder Specs", 2).querySelector('[title="1 doc"]')?.textContent).toBe("1 item");
    expect(cell("Open folder Blank", 2).textContent).toBe("Empty");
    // Created by / Last updated (never opened): a muted dash with a
    // screen-reader label.
    for (const col of [1, 3]) {
      expect(cell("Open folder Specs", col).querySelector('[aria-hidden="true"]')?.textContent).toBe("—");
      expect(cell("Open folder Specs", col).querySelector(".sr-only")?.textContent).toBeTruthy();
    }
    // A doc's size: a muted dash with a screen-reader label.
    expect(cell("Open Doc A", 2).querySelector('[aria-hidden="true"]')?.textContent).toBe("—");
    expect(cell("Open Doc A", 2).querySelector(".sr-only")).toBeTruthy();
  });

  // A folder row shows its newest child's edit time once that folder's
  // contents have been loaded (e.g. the user opened it and came back up).
  it("shows a visited folder's newest child date in Last updated", async () => {
    const recent = new Date(Date.now() - 2 * 3_600_000).toISOString();
    vi.mocked(apiFetchJson).mockImplementation(async (url: string) => {
      if (String(url).includes("/contents?folderId=fv1")) {
        return {
          ok: true, status: 200,
          data: { ...emptyContents, docs: [{ ...doc("d1", "Old"), folder_id: "fv1" }, { ...doc("d2", "New"), folder_id: "fv1", updated_at: recent }] },
        };
      }
      return { ok: true, status: 200, data: { ...emptyContents, folders: [folder("fv1", "Guides")], folderCounts: { fv1: { docs: 2, files: 0, folders: 0 } } } };
    });
    const { rerenderWith } = renderManager("fv1");
    await screen.findAllByLabelText("Open New");
    rerenderWith(null);
    await screen.findAllByLabelText("Open folder Guides");
    expect(desktopRow("Open folder Guides").querySelector('[data-col="3"]')!.textContent).toBe("2h ago");
  });

  // Creation is one split button: "New document" plus a chevron menu holding
  // the secondary creates and Upload.
  it.each(LAYOUTS)("offers folder, drawing and upload from the create menu (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockResolvedValue({ ok: true, status: 200, data: emptyContents });
    renderManager(null);
    expect(await screen.findByRole("button", { name: "New document" })).toBeTruthy();
    // Outside the empty-folder state, Upload lives only behind the chevron;
    // the empty state repeats it as its next step.
    const emptyState = screen.getByText("This folder is empty").parentElement!;
    const uploads = screen.queryAllByRole("button", { name: "Upload files" });
    expect(uploads.filter((b) => !emptyState.contains(b))).toHaveLength(0);
    expect(uploads).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "More create options" }), { key: "Enter" });
    for (const name of ["New folder", "New drawing", "Upload files"]) {
      expect(await screen.findByRole("menuitem", { name })).toBeTruthy();
    }
  });

  // md+: the split button moves into the app top bar's action slot and is
  // rendered only there, so its accessible names stay unique.
  it("renders the create split button once, in the top bar on desktop", async () => {
    const original = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
    try {
      vi.mocked(apiFetchJson).mockResolvedValue({ ok: true, status: 200, data: emptyContents });
      const slot = document.createElement("div");
      document.body.appendChild(slot);
      renderManager(null, "owner", slot);
      const newDoc = await screen.findByRole("button", { name: "New document" });
      expect(slot.contains(newDoc)).toBe(true);
      expect(screen.getAllByRole("button", { name: "New document" })).toHaveLength(1);
      expect(slot.contains(screen.getByRole("button", { name: "More create options" }))).toBe(true);
      slot.remove();
    } finally {
      window.matchMedia = original;
    }
  });

  // Row download buttons fade in on hover/focus but stay in the DOM (and tab
  // order); the kebab is always visible.
  it("keeps row download buttons reachable while visually hover-only", async () => {
    vi.mocked(apiFetchJson).mockResolvedValue({ ok: true, status: 200, data: { ...emptyContents, docs: [doc("d1", "Doc A")] } });
    renderManager(null);
    const download = await screen.findByRole("button", { name: "Download Doc A as markdown" });
    expect(download.className).toContain("opacity-0");
    expect(download.className).toContain("group-focus-within/row:opacity-100");
    expect(download.getAttribute("tabindex")).not.toBe("-1");
    expect(screen.getAllByLabelText("Actions for Doc A")[0].className).not.toContain("opacity-0");
  });

  // Desktop row checkboxes fade in on row hover/focus (opacity only, so they
  // stay clickable and tabbable) and stay shown while anything is selected.
  it("reveals desktop row checkboxes on hover/focus and in selection mode", async () => {
    vi.mocked(apiFetchJson).mockResolvedValue({
      ok: true, status: 200,
      data: { ...emptyContents, folders: [folder("f1", "Specs")], docs: [doc("d1", "Doc A"), doc("d2", "Doc B")] },
    });
    renderManager(null);
    const box = (await screen.findAllByLabelText("Select Doc A"))[0];
    const reveal = box.parentElement!;
    expect(reveal.className).toContain("opacity-0");
    expect(reveal.className).toContain("group-hover/row:opacity-100");
    expect(reveal.className).toContain("group-focus-within/row:opacity-100");
    expect(reveal.className).toContain("group-data-[selecting]/fm:opacity-100");
    expect(reveal.className).not.toMatch(/(hidden|invisible)/);
    // The header select-all box is always visible.
    expect(screen.getByRole("checkbox", { name: "Select all" }).closest(".opacity-0")).toBeNull();

    const listing = reveal.closest('[class~="group/fm"]')!;
    expect(listing.hasAttribute("data-selecting")).toBe(false);
    fireEvent.click(box);
    expect(listing.hasAttribute("data-selecting")).toBe(true);
    fireEvent.click(box);
    expect(listing.hasAttribute("data-selecting")).toBe(false);
  });

  // Header select-all is tri-state and covers every visible row except the
  // (unselectable) home doc.
  it("selects all visible rows from the header checkbox", async () => {
    vi.mocked(apiFetchJson).mockResolvedValue({
      ok: true, status: 200,
      data: {
        ...emptyContents,
        folders: [folder("f1", "Specs")],
        docs: [{ ...doc("h1", "Home"), is_home: 1 }, doc("d1", "Doc A"), doc("d2", "Doc B")],
      },
    });
    renderManager(null);
    const header = await screen.findByRole("checkbox", { name: "Select all" });
    expect(header.getAttribute("data-state")).toBe("unchecked");

    fireEvent.click(screen.getAllByLabelText("Select Doc A")[0]);
    expect(header.getAttribute("data-state")).toBe("indeterminate");

    fireEvent.click(header);
    expect(screen.getByLabelText("Move 3 selected to the recycle bin")).toBeTruthy();
    const deselect = screen.getByRole("checkbox", { name: "Deselect all" });
    expect(deselect.getAttribute("data-state")).toBe("checked");

    fireEvent.click(deselect);
    expect(screen.queryByLabelText(/Move \d+ selected to the recycle bin/)).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Select all" }).getAttribute("data-state")).toBe("unchecked");
  });

  // The search box also matches this folder's own folders and files by name
  // (the server search covers docs only).
  it.each(LAYOUTS)("includes name-matching files in search results (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.includes("/contents")) {
        return {
          ok: true, status: 200,
          data: {
            ...emptyContents,
            files: [
              { id: "x1", name: "alpha-notes.txt", mime_type: "text/plain", size: 10, folder_id: null, uploaded_by: "u1", created_at: "2026-01-01T00:00:00Z" },
              { id: "x2", name: "beta.png", mime_type: "image/png", size: 10, folder_id: null, uploaded_by: "u1", created_at: "2026-01-01T00:00:00Z" },
            ],
          },
        };
      }
      if (u.startsWith("/api/docs?")) return { ok: true, status: 200, data: [] };
      return { ok: true, status: 200, data: emptyContents };
    });
    renderManager(null);
    await screen.findAllByText("beta.png");
    fireEvent.change(screen.getByLabelText("Search files and documents"), { target: { value: "ALPHA" } });
    await waitFor(() => expect(screen.queryByText("beta.png")).toBeNull());
    expect(screen.getAllByText("alpha-notes.txt").length).toBeGreaterThan(0);
    expect(screen.queryByText("No results")).toBeNull();
  });

  const onePerKind = {
    ...emptyContents,
    folders: [folder("f1", "Specs")],
    docs: [doc("d1", "Doc A")],
    files: [{ id: "x1", name: "notes.txt", mime_type: "text/plain", size: 10, folder_id: null, uploaded_by: "u1", uploader_name: "Ann", created_at: "2026-01-01T00:00:00Z" }],
  };
  const rows = () => screen.queryAllByRole("row").length;
  const cardKebabs = () => screen.queryAllByLabelText(/^(Folder|Document|File) actions$/).length;

  // The hidden copy used to double every render, and phones fetched the
  // table's avatars without ever showing them.
  it.each(LAYOUTS)("puts only the layout in use in the page (%s)", async (layout) => {
    setLayout(layout);
    vi.mocked(apiFetchJson).mockResolvedValue({ ok: true, status: 200, data: onePerKind });
    renderManager(null);
    for (const label of ["Open folder Specs", "Open Doc A", "Open notes.txt"]) {
      expect(await screen.findAllByLabelText(label)).toHaveLength(1);
    }
    const desktop = layout === "desktop";
    expect(rows()).toBe(desktop ? 4 : 0); // header + one row each
    expect(cardKebabs()).toBe(desktop ? 0 : 3);
    expect(screen.queryAllByTestId("avatar")).toHaveLength(desktop ? 2 : 0);
  });

  // The switch has to happen exactly where Tailwind's `md` (48rem) does, or the
  // listing and the md: styles around it disagree.
  it.each([
    { width: 767.98, fontSize: 16, layout: "phone" },
    { width: 768, fontSize: 16, layout: "desktop" },
    { width: 959.5, fontSize: 20, layout: "phone" },
    { width: 960, fontSize: 20, layout: "desktop" },
  ])("uses the $layout layout at $width px with a $fontSize px browser font", async ({ width, fontSize, layout }) => {
    setViewport(width, fontSize);
    vi.mocked(apiFetchJson).mockResolvedValue({ ok: true, status: 200, data: onePerKind });
    renderManager(null);
    await screen.findByLabelText("Open Doc A");
    expect(rows() > 0).toBe(layout === "desktop");
    expect(cardKebabs() > 0).toBe(layout === "phone");
  });

  // Turning a tablet or phone sideways swaps the listing. Everything the user
  // had going lives above it and must carry over.
  it.each([
    { from: "desktop", to: "phone" },
    { from: "phone", to: "desktop" },
  ] as { from: Layout; to: Layout }[])("keeps work in progress when going from $from to $to", async ({ from, to }) => {
    setLayout(from);
    vi.mocked(apiFetchJson).mockResolvedValue({ ok: true, status: 200, data: { ...onePerKind, docs: [doc("d1", "Doc A"), doc("d2", "Doc B")] } });
    renderManager(null);
    const isTable = (layout: Layout) => {
      expect(rows() > 0).toBe(layout === "desktop");
      expect(cardKebabs() > 0).toBe(layout === "phone");
    };
    const checked = (label: string) => screen.getByLabelText(label).getAttribute("data-state");

    // Selection.
    await selectFirstDoc(from, "Doc A");
    const loads = vi.mocked(apiFetchJson).mock.calls.length;
    setLayout(to);
    isTable(to);
    expect(checked("Select Doc A")).toBe("checked");
    expect(checked("Select Doc B")).toBe("unchecked");
    expect(screen.getByLabelText("Move 1 selected to the recycle bin")).toBeTruthy();

    // A dialog opened from the new layout, with its half-typed text and the
    // very same input, on the way back.
    await openDocRename(to, "Doc A");
    const name = await screen.findByLabelText("Name");
    fireEvent.change(name, { target: { value: "Doc A dra" } });
    setLayout(from);
    expect(screen.getByLabelText("Name")).toBe(name);
    expect((name as HTMLInputElement).value).toBe("Doc A dra");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
    isTable(from);

    // New-folder text.
    fireEvent.keyDown(screen.getByRole("button", { name: "More create options" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New folder" }));
    fireEvent.change(await screen.findByLabelText("Folder name"), { target: { value: "Spe" } });
    setLayout(to);
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("Spe");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByLabelText("Folder name")).toBeNull());

    // An open row menu goes away with its row, and leaves the page clickable.
    fireEvent.keyDown(screen.getByLabelText(to === "desktop" ? "Actions for Doc A" : /^File actions$/), { key: "Enter" });
    expect(await screen.findByRole("menu")).toBeTruthy();
    setLayout(from);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.body.style.pointerEvents).not.toBe("none");
    isTable(from);

    // Swapping layouts never refetches the listing.
    expect(vi.mocked(apiFetchJson).mock.calls.length).toBe(loads);
  });

  // --- typing: the list must neither redraw nor go out of date ---

  const file = (id: string, name: string) =>
    ({ id, name, mime_type: "text/plain", size: 10, folder_id: null, uploaded_by: "u1", created_at: "2026-01-01T00:00:00Z" });
  const searchBox = () => screen.getByLabelText("Search files and documents") as HTMLInputElement;
  const searchCalls = () => vi.mocked(apiFetchJson).mock.calls.map(([u]) => String(u)).filter(u => u.startsWith("/api/docs?"));
  const requests = (method: string) =>
    vi.mocked(apiFetchJson).mock.calls.filter(([, o]) => (o as RequestInit)?.method === method).map(([u, o]) => [u, (o as RequestInit).body]);
  // One change event per character, like real typing. Returns the row renders it cost.
  function type(input: HTMLElement, text: string) {
    fileIconRender.mockClear();
    for (let i = 1; i <= text.length; i++) fireEvent.change(input, { target: { value: text.slice(0, i) } });
    expect((input as HTMLInputElement).value).toBe(text);
    return fileIconRender.mock.calls.length;
  }
  async function openNewFolder() {
    fireEvent.keyDown(screen.getByRole("button", { name: "More create options" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New folder" }));
    return (await screen.findByLabelText("Folder name")) as HTMLInputElement;
  }
  // The listing from `contents`, and doc search hits from `search`.
  function serve(contents: () => ContentsShape, search: (url: string) => unknown = () => []) {
    vi.mocked(apiFetchJson).mockImplementation((async (url: string) => {
      const u = String(url);
      if (u.includes("/contents")) return { ok: true, status: 200, data: contents() };
      if (u.startsWith("/api/docs?")) return { ok: true, status: 200, data: await search(u) };
      if (u.startsWith("/api/folders?")) return { ok: true, status: 200, data: [folder("f1", "Specs")] };
      return { ok: true, status: 200, data: {} };
    }) as typeof apiFetchJson);
  }

  it.each(LAYOUTS)("doesn't redraw rows while typing in the search box (%s)", async (layout) => {
    setLayout(layout);
    serve(() => onePerKind);
    renderManager(null);
    await screen.findByLabelText("Open notes.txt");
    expect(type(searchBox(), "note")).toBe(0);

    // Once results are in, only a keystroke that changes the matches redraws.
    await waitFor(() => expect(screen.queryByLabelText("Open Doc A")).toBeNull());
    expect(type(searchBox(), "notes.t")).toBe(0);
    expect(screen.getByLabelText("Open notes.txt")).toBeTruthy();
    fireEvent.change(searchBox(), { target: { value: "notes.x" } });
    expect(screen.queryByLabelText("Open notes.txt")).toBeNull();
  });

  it.each(LAYOUTS)("doesn't redraw rows while typing in the rename dialog (%s)", async (layout) => {
    setLayout(layout);
    serve(() => onePerKind);
    renderManager(null);
    await openDocRename(layout, "Doc A");
    expect(type(await screen.findByLabelText("Name"), "Doc A renamed")).toBe(0);
  });

  it.each(LAYOUTS)("doesn't redraw rows while typing in the new-folder dialog (%s)", async (layout) => {
    setLayout(layout);
    serve(() => onePerKind);
    renderManager(null);
    await screen.findByLabelText("Open notes.txt");
    expect(type(await openNewFolder(), "Meeting notes")).toBe(0);
  });

  // The actions on a row must see the data as it is now, not as it was when the
  // user started typing.
  it.each(LAYOUTS)("acts on current data after typing (%s)", async (layout) => {
    setLayout(layout);
    serve(() => ({ ...emptyContents, folders: [folder("f1", "Specs")], docs: [doc("d1", "Doc A"), doc("d2", "Doc B")] }));
    const { rerenderWith } = renderManager(null);
    await screen.findByLabelText("Open Doc A");
    type(searchBox(), "zz");
    const kebab = (title: string) => (layout === "desktop" ? `Actions for ${title}` : "Document actions");

    // Another folder's rows replace these while the text is still in the box.
    serve(() => ({ ...emptyContents, docs: [doc("e1", "Eins"), doc("e2", "Zwei")] }));
    rerenderWith("B");
    await screen.findByLabelText("Open Eins");
    expect(screen.queryByLabelText("Open Doc A")).toBeNull();
    expect(searchBox().value).toBe("zz");
    fireEvent.change(searchBox(), { target: { value: "" } });

    // Rename the first row, then use the renamed row's own menu.
    await openDocRename(layout, "Eins");
    type(await screen.findByLabelText("Name"), " Acht ");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await screen.findByLabelText("Open Acht");
    expect(requests("PUT")).toEqual([["/api/docs/e1", JSON.stringify({ title: "Acht" })]]);
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
    await openDocRename(layout, "Acht");
    expect((await screen.findByLabelText("Name") as HTMLInputElement).value).toBe("Acht");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());

    // Move it: the folder it leaves is the one on screen now.
    type(searchBox(), "q");
    fireEvent.change(searchBox(), { target: { value: "" } });
    await pickFromKebab(kebab("Acht"), "Move to folder…");
    expect(await screen.findByText('Move "Acht"')).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Specs" }));
    await waitFor(() => expect(screen.queryByLabelText("Open Acht")).toBeNull());
    expect(requests("PUT").at(-1)).toEqual(["/api/docs/e1", JSON.stringify({ folderId: "f1" })]);
    await waitFor(() => expect(screen.queryByText('Move "Acht"')).toBeNull());

    // Delete what is now the first row.
    type(searchBox(), "q");
    fireEvent.change(searchBox(), { target: { value: "" } });
    await pickFromKebab(kebab("Zwei"), "Move to recycle bin");
    expect(await screen.findByText('Move "Zwei" to the recycle bin?')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move to recycle bin" }));
    await waitFor(() => expect(screen.queryByLabelText("Open Zwei")).toBeNull());
    expect(requests("DELETE").map(([u]) => u)).toEqual(["/api/docs/e2"]);
  });

  it("updates the list at once for sort, selection and data changes made with text in the box", async () => {
    serve(() => ({ ...emptyContents, docs: [doc("d1", "Doc A"), doc("d2", "Doc B")], files: [file("x1", "a.txt")] }));
    renderManager(null);
    await screen.findByLabelText("Open Doc A");
    type(searchBox(), "d");
    const order = () => screen.getAllByLabelText(/^Open Doc/).map(el => el.getAttribute("aria-label"));
    expect(order()).toEqual(["Open Doc A", "Open Doc B"]);
    fireEvent.click(screen.getByRole("columnheader", { name: /Name/ }).querySelector("button") ?? screen.getByRole("columnheader", { name: /Name/ }));
    expect(order()).toEqual(["Open Doc B", "Open Doc A"]);

    // Ticking a row swaps the box for the selection bar; the text comes back with it.
    fireEvent.click(screen.getByLabelText("Select Doc A"));
    expect(screen.getByLabelText("Select Doc A").getAttribute("data-state")).toBe("checked");
    expect(screen.queryByLabelText("Search files and documents")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByLabelText("Select Doc A").getAttribute("data-state")).toBe("unchecked");
    expect(searchBox().value).toBe("d");
  });

  // --- the search box's timing, unchanged by where its text lives ---

  it("filters names and the no-results text with each key, but asks the server once typing stops", async () => {
    serve(() => ({ ...emptyContents, files: [file("x1", "alpha.txt"), file("x2", "alps.txt")] }));
    renderManager(null);
    await screen.findByLabelText("Open alpha.txt");
    type(searchBox(), "alp");
    expect(searchCalls()).toHaveLength(0);
    await waitFor(() => expect(searchCalls()).toHaveLength(1));
    expect(searchCalls()[0]).toContain("q=alp");

    // In search mode the name filter doesn't wait for the server.
    await act(async () => {});
    fireEvent.change(searchBox(), { target: { value: "alph" } });
    expect(screen.queryByLabelText("Open alps.txt")).toBeNull();
    expect(screen.getByLabelText("Open alpha.txt")).toBeTruthy();
    fireEvent.change(searchBox(), { target: { value: "alphx " } });
    expect(screen.getByText(/^Nothing matches/).textContent).toBe("Nothing matches “alphx”. Try a different search.");
    fireEvent.change(searchBox(), { target: { value: "alphxy" } });
    expect(screen.getByText(/^Nothing matches/).textContent).toBe("Nothing matches “alphxy”. Try a different search.");
    expect(searchCalls()).toHaveLength(1);

    // Both clear buttons empty the box and bring the folder back at once.
    fireEvent.click(screen.getAllByRole("button", { name: "Clear search" }).at(-1)!);
    expect(searchBox().value).toBe("");
    expect(screen.getByLabelText("Open alps.txt")).toBeTruthy();
    expect(screen.queryByLabelText("Clear search")).toBeNull();
    fireEvent.change(searchBox(), { target: { value: "x" } });
    fireEvent.click(screen.getByLabelText("Clear search"));
    expect(searchBox().value).toBe("");
  });

  it("ignores a search result that arrives after the box was cleared", async () => {
    let answer!: (hits: unknown[]) => void;
    serve(() => onePerKind, () => new Promise(resolve => { answer = resolve; }));
    renderManager(null);
    await screen.findByLabelText("Open Doc A");
    type(searchBox(), "late");
    await waitFor(() => expect(searchCalls()).toHaveLength(1));
    fireEvent.change(searchBox(), { target: { value: "" } });
    await act(async () => answer([doc("d9", "Late hit")]));
    expect(screen.queryByLabelText("Open Late hit")).toBeNull();
    expect(screen.getByLabelText("Open Doc A")).toBeTruthy();
  });

  it("searches the new folder when the folder changes mid-search", async () => {
    serve(() => onePerKind);
    const { rerenderWith } = renderManager(null);
    await screen.findByLabelText("Open Doc A");
    type(searchBox(), "doc");
    rerenderWith("B");
    await waitFor(() => expect(searchCalls()).toHaveLength(1));
    expect(searchCalls()[0]).toContain("q=doc&rootFolderId=B");
    expect(searchBox().value).toBe("doc");
    // Same text, next folder: asked again.
    rerenderWith("C");
    await waitFor(() => expect(searchCalls()).toHaveLength(2));
    expect(searchCalls()[1]).toContain("q=doc&rootFolderId=C");
  });

  it("keeps a cancelled new-folder name and clears it once the folder exists", async () => {
    serve(() => onePerKind);
    renderManager(null);
    await screen.findByLabelText("Open Doc A");
    type(await openNewFolder(), "Spe");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByLabelText("Folder name")).toBeNull());
    const again = await openNewFolder();
    expect(again.value).toBe("Spe");
    vi.mocked(apiFetchJson).mockImplementation((async () => ({ ok: true, status: 200, data: folder("f9", "Spec sheets") })) as typeof apiFetchJson);
    fireEvent.change(again, { target: { value: " Spec sheets " } });
    fireEvent.submit(again.closest("form")!);
    expect(await screen.findByLabelText("Open folder Spec sheets")).toBeTruthy();
    expect(JSON.parse(String(requests("POST")[0][1])).name).toBe("Spec sheets");
    await waitFor(() => expect(screen.queryByLabelText("Folder name")).toBeNull());
    expect((await openNewFolder()).value).toBe("");
  });
});
