import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { FileManager } from "./FileManager";
import { RecycleBin } from "./RecycleBin";
import { FilePage } from "@/pages/FilePage";
import { HandleProfilePage } from "@/pages/HandleProfilePage";
import { OrgPage } from "@/pages/OrgPage";
import { OrgSettingsPage } from "@/pages/OrgSettingsPage";
import { TooltipProvider } from "@/components/ui/tooltip";

// Runs the real apiFetchJson: only the browser's fetch is faked, so a dropped
// connection reaches each screen exactly as it does in the app.
const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));
vi.mock("@/components/UserProfileCard", () => ({
  UserProfileCard: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));

const OFFLINE = "Could not connect to the server.";
const drop = () => Promise.reject(new TypeError("Failed to fetch"));
const json = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify({ ok: status < 400, data }), { status }));
const failures: [string, () => Promise<Response>][] = [["a dropped connection", drop], ["a 500", () => json(null, 500)]];

type Handler = (url: string, method: string) => Promise<Response>;
let handler: Handler;

beforeEach(() => {
  toastSpy.mockReset();
  // Desktop width: only the table has rows to drag.
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => handler(String(url), init?.method ?? "GET"));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const doc = (id: string, title: string, folder_id: string | null = null) => ({ id, title, folder_id, updated_at: "2026-01-01T00:00:00Z", author_id: "u1", author_name: "Ann" });
const folder = (id: string, name: string) => ({ id, name, project_id: "p1", parent_id: null, created_at: "2026-01-01T00:00:00Z" });
const contents = (docs: unknown[], folders: unknown[] = []) => ({ folders, docs, files: [], folderCounts: {}, ancestors: [] });

function manager(folderId: string | null) {
  return (
    <MemoryRouter>
      <Routes>
        <Route element={<Outlet context={{ setBreadcrumbs: vi.fn(), headerActionSlot: null }} />}>
          <Route path="*" element={<FileManager projectId="p1" projectName="Site" folderId={folderId} myRole="owner" onDocCreated={vi.fn()} />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

function row(label: string) {
  const found = screen.getAllByLabelText(label).map(el => el.closest('[role="row"]')).find(Boolean);
  if (!found) throw new Error(`no table row for ${label}`);
  return found as HTMLElement;
}
const dataTransfer = () => ({ setData: vi.fn(), getData: vi.fn(), effectAllowed: "", types: ["text/plain"], files: [] });
function drag(from: string, to: string) {
  fireEvent.dragStart(row(from), { dataTransfer: dataTransfer() });
  fireEvent.dragOver(row(to), { dataTransfer: dataTransfer() });
  fireEvent.drop(row(to), { dataTransfer: dataTransfer() });
}

describe("folder listing on a dropped connection", () => {
  it("shows an error on the first load, and Retry loads the folder", async () => {
    handler = drop;
    render(manager(null));
    expect(await screen.findByText("Couldn't load this folder.")).toBeInTheDocument();
    expect(screen.getByText(OFFLINE)).toBeInTheDocument();

    handler = () => json(contents([doc("d1", "Doc A")]));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findAllByText("Doc A")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Couldn't load this folder.")).toBeNull();
  });

  it("shows the error when a reload fails, and Retry brings the rows back", async () => {
    const listing = () => json(contents([doc("d1", "Doc A")], [folder("f1", "Specs")]));
    handler = listing;
    render(manager(null));
    await screen.findAllByText("Doc A");

    // The server refuses the move, then the reload that follows is dropped.
    handler = (_url, method) => (method === "PUT" ? json(null, 500) : drop());
    drag("Open Doc A", "Open folder Specs");
    expect(await screen.findByText("Couldn't load this folder.")).toBeInTheDocument();

    handler = listing;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findAllByText("Doc A")).length).toBeGreaterThan(0);
  });

  it("says so and puts the row back when a drag move is dropped", async () => {
    handler = (_url, method) => (method === "PUT" ? drop() : json(contents([doc("d1", "Doc A")], [folder("f1", "Specs")])));
    render(manager(null));
    await screen.findAllByText("Doc A");
    drag("Open Doc A", "Open folder Specs");
    expect(screen.queryByText("Doc A")).toBeNull();

    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Failed to move document.", description: OFFLINE })));
    expect((await screen.findAllByText("Doc A")).length).toBeGreaterThan(0);
  });

  it("ignores a late failure of a folder the user has left", async () => {
    let failA!: (e: Error) => void;
    handler = url => (url.includes("folderId=A") ? new Promise((_, reject) => { failA = reject; }) : json(contents([doc("d2", "Doc B", "B")])));
    const { rerender } = render(manager("A"));
    rerender(manager("B"));
    await screen.findAllByText("Doc B");
    await act(async () => { failA(new TypeError("Failed to fetch")); });
    expect(screen.getAllByText("Doc B").length).toBeGreaterThan(0);
    expect(screen.queryByText("Couldn't load this folder.")).toBeNull();
  });

  it("doesn't load the old folder over the new one when a move fails late", async () => {
    let failMove!: (e: Error) => void;
    handler = (url, method) => {
      if (method === "PUT") return new Promise((_, reject) => { failMove = reject; });
      return json(url.includes("folderId=B") ? contents([doc("d2", "Doc B", "B")]) : contents([doc("d1", "Doc A")], [folder("f1", "Specs")]));
    };
    const { rerender } = render(manager(null));
    await screen.findAllByText("Doc A");
    drag("Open Doc A", "Open folder Specs");
    rerender(manager("B"));
    await screen.findAllByText("Doc B");
    await act(async () => { failMove(new TypeError("Failed to fetch")); });
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Failed to move document." })));
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
    expect(screen.getAllByText("Doc B").length).toBeGreaterThan(0);
    expect(screen.queryByText("Doc A")).toBeNull();
  });
});

describe("other screens on a dropped connection", () => {
  it("recycle bin shows the error, and Retry loads it", async () => {
    handler = drop;
    render(<MemoryRouter><RecycleBin projectId="p1" /></MemoryRouter>);
    expect(await screen.findByText(new RegExp(OFFLINE))).toBeInTheDocument();
    handler = () => json({ entries: [], retentionDays: 30, canPurge: true });
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("The recycle bin is empty")).toBeInTheDocument();
  });

  function renderPage(path: string, route: string, element: React.ReactElement) {
    const ctx = { setBreadcrumbs: vi.fn(), currentUser: { id: "me", name: "Me" }, projectName: "Site", myRole: "owner", headerActionSlot: null };
    render(
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Outlet context={ctx} />}>
              <Route path={route} element={element} />
            </Route>
          </Routes>
        </MemoryRouter>
      </TooltipProvider>,
    );
  }

  it.each(failures)("organization settings show the error screen on %s", async (_name, reply) => {
    handler = reply;
    renderPage("/orgs/o1/settings", "/orgs/:orgId/settings", <OrgSettingsPage />);
    expect(await screen.findByText(/Could not load this organization/)).toBeInTheDocument();
    expect(screen.queryByText(/Organization not found/)).toBeNull();
  });

  it("creating a site in an organization keeps the connection message", async () => {
    handler = (url, method) => (method === "POST" ? drop() : json(url.endsWith("/projects") ? [] : { id: "o1", name: "Acme", role: "owner" }));
    renderPage("/orgs/o1", "/orgs/:orgId", <OrgPage />);
    await userEvent.click(await screen.findByRole("button", { name: /new site/i }));
    await userEvent.type(await screen.findByLabelText("Name"), "Wiki");
    await userEvent.click(screen.getByRole("button", { name: /create site/i }));
    expect(await screen.findByText(OFFLINE)).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Wiki");
  });

  it.each(failures)("organization settings don't call lists empty on %s", async (_name, reply) => {
    handler = url => (url === "/api/organizations/o1" ? json({ id: "o1", name: "Acme", role: "owner" }) : reply());
    renderPage("/orgs/o1/settings", "/orgs/:orgId/settings", <OrgSettingsPage />);
    expect(await screen.findByText(/Couldn’t load the members/)).toBeInTheDocument();
    expect(await screen.findByText(/Couldn’t load the sites/)).toBeInTheDocument();
    expect(await screen.findByText("Couldn’t load your sites")).toBeInTheDocument();
    expect(screen.queryByText(/No sites attached yet|No eligible sites/)).toBeNull();
  });

  it.each(failures)("an organization's page doesn't say it has no sites on %s", async (_name, reply) => {
    handler = url => (url === "/api/organizations/o1" ? json({ id: "o1", name: "Acme", role: "owner" }) : reply());
    renderPage("/orgs/o1", "/orgs/:orgId", <OrgPage />);
    expect(await screen.findByText("Couldn’t load this organization")).toBeInTheDocument();
    expect(screen.queryByText(/No sites in this organization yet/)).toBeNull();
  });

  it.each(failures)("a profile link isn't called unused on %s", async (_name, reply) => {
    handler = reply;
    renderPage("/@ann", "/:atHandle", <HandleProfilePage />);
    expect(await screen.findByText(/Couldn’t load this profile/)).toBeInTheDocument();
    expect(screen.queryByText(/Nobody is using/)).toBeNull();
  });

  it("a profile link nobody uses still says so", async () => {
    handler = () => json(null, 404);
    renderPage("/@ann", "/:atHandle", <HandleProfilePage />);
    expect(await screen.findByText(/Nobody is using/)).toBeInTheDocument();
  });

  it.each(failures)("the file list keeps its rows when a search fails on %s", async (_name, reply) => {
    handler = url => (url.startsWith("/api/docs?") ? reply() : json(contents([doc("d1", "Doc A")])));
    render(manager(null));
    await screen.findAllByText("Doc A");
    fireEvent.change(screen.getByLabelText("Search files and documents"), { target: { value: "beta" } });
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Search failed." })));
    expect(screen.getAllByText("Doc A").length).toBeGreaterThan(0);
    expect(screen.queryByText("No results")).toBeNull();
  });

  it.each(failures)("a file page doesn't call the file missing on %s", async (_name, reply) => {
    handler = reply;
    renderPage("/projects/p1/files/f1", "/projects/:projectId/files/:fileId", <FilePage />);
    expect(await screen.findByText("Couldn't load this file")).toBeInTheDocument();
    expect(screen.queryByText("File not found")).toBeNull();
  });
});
