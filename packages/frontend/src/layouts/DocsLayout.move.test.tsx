import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";

vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div>{value}</div>,
}));

import { notifySiteTreeChanged } from "@/components/SidebarPageTree";
import { DocPage } from "@/pages/DocPage";
import { FilePage } from "@/pages/FilePage";
import { ProjectPage } from "@/pages/ProjectPage";
import { TestRouter } from "@/test/TestRouter";
import { DocsLayout } from "./DocsLayout";

// The real layout and pages over a small in-memory site, so the sidebar can
// only learn about a move by asking the server again.
let folders: { id: string; name: string; parent_id: string | null }[];
let doc: { id: string; title: string; folder_id: string | null };
let file: { id: string; name: string; mime_type: string; size: number; folder_id: string | null };
let refuse: boolean;
let treeRequests: number;
let saved: Promise<void>;

beforeEach(() => {
  folders = [{ id: "f1", name: "Guides", parent_id: null }, { id: "f2", name: "Deep", parent_id: "f1" }];
  doc = { id: "d1", title: "Plan", folder_id: null };
  file = { id: "x1", name: "data.bin", mime_type: "application/octet-stream", size: 3, folder_id: null };
  refuse = false;
  treeRequests = 0;
  saved = Promise.resolve();
  window.localStorage.setItem("token", "jwt");
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const { pathname } = new URL(input, "http://localhost");
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: status < 400, data }), { status });
    if (init?.method === "PUT") {
      await saved;
      if (refuse) return reply(undefined, 500);
      const { folderId, name } = JSON.parse(String(init.body)) as { folderId?: string | null; name?: string };
      const parentId = (JSON.parse(String(init.body)) as { parentId?: string }).parentId;
      if (parentId) folders[1].parent_id = parentId;
      const item = pathname === "/api/docs/d1" ? doc : file;
      if (folderId !== undefined) item.folder_id = folderId;
      if (name !== undefined) file.name = name;
      return reply(item);
    }
    switch (pathname) {
      case "/api/projects": return reply([{ id: "p1", name: "Site", role: "editor" }]);
      case "/api/docs": treeRequests++; return reply([doc]);
      case "/api/folders": return reply(folders);
      case "/api/files": return reply([file]);
      case "/api/projects/p1/contents": return reply({
        folders: folders.filter(f => f.parent_id === null), docs: [doc], files: [file], folderCounts: {}, ancestors: [],
      });
      case "/api/docs/d1": return reply({ ...doc, content: "text", updated_at: "2026-01-01T00:00:00Z", published_at: null, show_heading: 1, show_last_updated: 1, myRole: "editor" });
      case "/api/files/x1": return reply({ ...file, created_at: "2026-01-01T00:00:00Z", uploaded_by: "u1" });
      default: return reply(undefined, 404);
    }
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

// `hidden`: an open dialog hides the rest of the page from screen readers.
const sidebar = () => screen.getByRole("navigation", { name: "Site contents", hidden: true });
const folder = (name: string) => within(sidebar()).getByRole("button", { name });
/** The sidebar folder an item is listed in, "top level", or "hidden". */
function placeOf(name: string): string {
  const row = within(sidebar()).queryByRole("link", { name, hidden: true });
  if (!row) return "hidden";
  const group = row.closest("[role=group]");
  return group ? sidebar().querySelector(`[aria-controls="${group.id}"]`)!.textContent! : "top level";
}

async function open(path: string, name: string) {
  render(
    <TestRouter initialEntries={[path]}>
      <Routes>
        <Route element={<DocsLayout />}>
          <Route path="/projects/:projectId" element={<ProjectPage />} />
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
          <Route path="/projects/:projectId/files/:fileId" element={<FilePage />} />
        </Route>
      </Routes>
    </TestRouter>,
  );
  await waitFor(() => expect(placeOf(name)).toBe("top level"));
}
async function pick(menu: string, item: string) {
  fireEvent.keyDown(await screen.findByRole("button", { name: menu }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}
async function moveTo(menu: string, label: string) {
  await pick(menu, "Move to folder…");
  fireEvent.click(await within(await screen.findByRole("dialog")).findByRole("button", { name: label }));
}

describe("the sidebar after a move", () => {
  it.each([
    ["document", "/projects/p1/docs/d1", "Plan", "More actions"],
    ["file", "/projects/p1/files/x1", "data.bin", "More file actions"],
  ])("shows a %s in its new folder, even one that was collapsed", async (_kind, path, name, menu) => {
    await open(path, name);
    await moveTo(menu, "Guides / Deep");
    await waitFor(() => expect(placeOf(name)).toBe("Deep"));
  });

  it.each([["Document", "Plan"], ["File", "data.bin"]])("%s: a move in the file manager shows once it is saved", async (kind, name) => {
    await open("/projects/p1", name);
    fireEvent.click(folder("Guides"));
    let save = () => {};
    saved = new Promise(resolve => { save = resolve; });
    const before = treeRequests;
    await moveTo(`${kind} actions`, "Guides");
    // Taking the row out already refreshed the sidebar, too early to see the move.
    await waitFor(() => expect(treeRequests).toBeGreaterThan(before));
    expect(placeOf(name)).toBe("top level");
    await act(async () => save());
    await waitFor(() => expect(placeOf(name)).toBe("Guides"));
  });

  it("asks for the lists once per move, and not at all when the move fails", async () => {
    await open("/projects/p1/docs/d1", "Plan");
    const before = treeRequests;
    refuse = true;
    await moveTo("More actions", "Guides");
    const guides = within(screen.getByRole("dialog")).getByRole<HTMLButtonElement>("button", { name: "Guides" });
    expect(guides.disabled).toBe(true);
    await waitFor(() => expect(guides.disabled).toBe(false));
    expect(treeRequests).toBe(before);
    refuse = false;
    fireEvent.click(guides);
    await waitFor(() => expect(placeOf("Plan")).toBe("Guides"));
    expect(treeRequests).toBe(before + 1);
  });

  it("keeps a folder the user collapsed closed when nothing moved", async () => {
    await open("/projects/p1/docs/d1", "Plan");
    await moveTo("More actions", "Guides");
    await waitFor(() => expect(placeOf("Plan")).toBe("Guides"));
    fireEvent.click(folder("Guides"));
    expect(placeOf("Plan")).toBe("hidden");
    const before = treeRequests;
    act(() => notifySiteTreeChanged());
    await waitFor(() => expect(treeRequests).toBe(before + 1));
    await act(async () => {});
    expect(placeOf("Plan")).toBe("hidden");
  });
});

it("shows a file's new name in the sidebar after a rename", async () => {
  await open("/projects/p1/files/x1", "data.bin");
  await pick("More file actions", "Rename");
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "new.bin" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  await waitFor(() => expect(placeOf("new.bin")).toBe("top level"));
});
