import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Outlet, useLocation } from "react-router-dom";
import type { BreadcrumbItem } from "@/layouts/DocsLayout";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

import { toast } from "sonner";
import { FilePage } from "./FilePage";

const file = {
  id: "x1", name: "notes.zip", mime_type: "application/zip", size: 2048, project_id: "p1", folder_id: null,
  uploaded_by: "u1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
};
const folders = [
  { id: "f1", name: "Guides", parent_id: null },
  { id: "f2", name: "Setup", parent_id: "f1" },
];

let requests: { key: string; body: unknown }[];
let folderList: unknown[];
let crumbs: BreadcrumbItem[];
let slot: HTMLElement;

beforeEach(() => {
  requests = [];
  folderList = folders;
  slot = document.body.appendChild(document.createElement("div"));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    requests.push({ key, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    return Response.json({ ok: true, data: key === "GET /api/files/x1" ? file : key.startsWith("GET /api/folders") ? folderList : {} });
  }));
});
afterEach(() => {
  slot.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function Probe() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

async function renderFile({ desktop = false, role = "editor" } = {}) {
  vi.stubGlobal("matchMedia", () => ({ matches: desktop, addEventListener: () => {}, removeEventListener: () => {} }));
  const context = {
    setBreadcrumbs: (items: BreadcrumbItem[]) => { crumbs = items; },
    projectName: "Site", myRole: role, theme: "dark", customColor: null, headerActionSlot: slot,
  };
  render(
    <MemoryRouter initialEntries={["/projects/p1/files/x1"]}>
      <Routes>
        <Route element={<Outlet context={context} />}>
          <Route path="/projects/:projectId/files/:fileId" element={<FilePage />} />
          <Route path="*" element={null} />
        </Route>
      </Routes>
      <Probe />
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: "notes.zip" });
  return userEvent.setup();
}

async function openMenuItem(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "More file actions" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

describe("FilePage", () => {
  it.each([
    { place: "the top bar on desktop", desktop: true },
    { place: "the page on phones", desktop: false },
  ])("shows one set of actions in $place", async ({ desktop }) => {
    const user = await renderFile({ desktop });
    for (const name of ["Copy embed", "Download", "More file actions"]) {
      expect(slot.contains(screen.getByRole("button", { name }))).toBe(desktop);
    }
    await user.click(screen.getByRole("button", { name: "Copy embed" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toHaveTextContent("Copied!");
    expect(screen.getByText("Embed markdown copied to clipboard")).toHaveAttribute("role", "status");
  });

  it("offers viewers no edit menu", async () => {
    await renderFile({ role: "viewer" });
    expect(screen.queryByRole("button", { name: "More file actions" })).not.toBeInTheDocument();
  });

  it("moves the file and rebuilds the breadcrumbs", async () => {
    const user = await renderFile();
    await openMenuItem(user, "Move to folder…");
    const dialog = await screen.findByRole("dialog", { name: 'Move "notes.zip"' });
    const home = await within(dialog).findByRole("button", { name: /Site \(home\)/ });
    expect(home).toBeDisabled();
    expect(home).toHaveAttribute("aria-current", "location");
    expect(home).toHaveTextContent("Current location");
    await user.click(within(dialog).getByRole("button", { name: "Guides / Setup" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(requests).toContainEqual({ key: "PUT /api/files/x1", body: { folderId: "f2" } });
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe('Moved to "Setup".');
    await waitFor(() => expect(crumbs.map(c => c.name)).toEqual(["Site", "Guides", "Setup", "notes.zip"]));
  });

  it("says when there are no folders to move to", async () => {
    folderList = [];
    const user = await renderFile();
    await openMenuItem(user, "Move to folder…");
    expect(await screen.findByText("No folders yet.")).toBeInTheDocument();
  });

  it("bins the file and returns to its folder", async () => {
    const user = await renderFile();
    await openMenuItem(user, "Move to recycle bin");
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Move to recycle bin" }));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent("/projects/p1"));
    expect(requests.map(r => r.key)).toContain("DELETE /api/files/x1");
  });
});
