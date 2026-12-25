import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route, Outlet, useLocation } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BreadcrumbItem } from "@/layouts/DocsLayout";

// The editor needs real layout; a marker is enough for the page around it.
vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div data-testid="doc">{value}</div>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

import { toast } from "sonner";
import { TestRouter } from "@/test/TestRouter";
import { DocPage } from "./DocPage";

const doc = {
  id: "d2", title: "Beta", content: "body", folder_id: "f2", updated_at: "2026-01-02T00:00:00Z", published_at: null,
  show_heading: 1, show_last_updated: 1, myRole: "editor", myPermission: null, tags: null,
};
const folders = [
  { id: "f1", name: "Guides", parent_id: null },
  { id: "f2", name: "Setup", parent_id: "f1" },
];
const docs = [{ id: "d1", title: "Alpha" }, { id: "d2", title: "Beta" }, { id: "d3", title: "Gamma" }];
const revision = {
  id: "r1", title: null, editor_id: "u1", editor_name: "Ana", created_at: "2026-01-01T00:00:00Z", changelog: null,
  contributors: JSON.stringify([{ id: "u1", name: "Ana" }, { id: "u2", name: "Ben" }]),
};

let requests: { key: string; body: unknown }[];
let crumbs: BreadcrumbItem[];
let path: string;
let slot: HTMLElement;

beforeEach(() => {
  requests = [];
  crumbs = [];
  slot = document.body.appendChild(document.createElement("div"));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ key, body });
    const data = key === "GET /api/docs/d2" ? doc
      : key === "GET /api/docs/d3" ? { ...doc, id: "d3", title: "Gamma" }
      : key.startsWith("GET /api/folders") ? folders
      : key === "PUT /api/docs/d2" && body.showHeading !== undefined ? { show_heading: Number(body.showHeading) }
      : key === "PUT /api/docs/d2" && body.showLastUpdated !== undefined ? { show_last_updated: Number(body.showLastUpdated) }
      : key.startsWith("GET /api/docs/d2/revisions?") ? [revision]
      : key === "GET /api/docs/d2/revisions/r1" ? { ...revision, content: "old body" }
      : {};
    return Response.json({ ok: true, data });
  }));
});
afterEach(() => {
  slot.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function Probe() {
  path = useLocation().pathname;
  return null;
}

async function renderDoc() {
  const context = {
    updateDocTitle: vi.fn(), addDoc: vi.fn(), headerActionSlot: slot, projectName: "Site", projectPublishedAt: null,
    setBreadcrumbs: (items: BreadcrumbItem[]) => { crumbs = items; },
    changelogMode: "off", docs, folders, aiEnabled: false, aiSummarizationType: "manual", projectFeatures: 0,
    currentUser: { id: "u1", name: "Ana" },
  };
  render(
    <TestRouter initialEntries={["/projects/p1/docs/d2"]}>
      <TooltipProvider>
        <Routes>
          <Route element={<Outlet context={context} />}>
            <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
          </Route>
        </Routes>
        <Probe />
      </TooltipProvider>
    </TestRouter>,
  );
  await screen.findByTestId("doc");
  return userEvent.setup();
}

async function openMenuItem(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name }));
}

describe("DocPage", () => {
  it("builds the folder breadcrumbs from the doc's own folder", async () => {
    await renderDoc();
    await waitFor(() => expect(crumbs.map(c => c.name)).toEqual(["Site", "Guides", "Setup", "Beta"]));
  });

  it("links the previous and next documents", async () => {
    const user = await renderDoc();
    expect(screen.getByRole("button", { name: /Previous\s*Alpha/ })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Next\s*Gamma/ }));
    expect(path).toBe("/projects/p1/docs/d3");
  });

  it("moves the doc to another folder and rebuilds the breadcrumbs", async () => {
    const user = await renderDoc();
    await openMenuItem(user, "Move to folder…");
    const dialog = await screen.findByRole("dialog", { name: 'Move "Beta"' });
    expect(await within(dialog).findByRole("button", { name: /Guides \/ Setup/ })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Site (home)" })).toBeEnabled();
    await user.click(within(dialog).getByRole("button", { name: "Guides" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(requests).toContainEqual({ key: "PUT /api/docs/d2", body: { folderId: "f1" } });
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe('Moved to "Guides".');
    await waitFor(() => expect(crumbs.map(c => c.name)).toEqual(["Site", "Guides", "Beta"]));
  });

  it("saves the display switches one at a time", async () => {
    const user = await renderDoc();
    await openMenuItem(user, "Document settings");
    const heading = await screen.findByRole("switch", { name: "Show page heading" });
    await user.click(heading);
    await waitFor(() => expect(heading).not.toBeChecked());
    const updated = screen.getByRole("switch", { name: "Show last updated" });
    await user.click(updated);
    await waitFor(() => expect(updated).not.toBeChecked());
    expect(requests.filter(r => r.key.startsWith("PUT")).map(r => r.body)).toEqual([{ showHeading: false }, { showLastUpdated: false }]);
  });

  it("names every contributor when viewing an old version", async () => {
    const user = await renderDoc();
    await user.click(screen.getByRole("button", { name: /history/i }));
    await user.click(await screen.findByRole("button", { name: /Ana, Ben/ }));
    await waitFor(() => expect(screen.getByTestId("doc")).toHaveTextContent("old body"));
    expect(screen.getAllByText(/Ana, Ben/).length).toBeGreaterThan(0);
  });

  it("asks before discarding edits", async () => {
    const user = await renderDoc();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type((await screen.findAllByDisplayValue("Beta"))[0], "!");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Discard changes to “Beta!”?" });
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.getAllByDisplayValue("Beta!")[0]).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(await screen.findByRole("button", { name: "Edit" })).toBeInTheDocument();
  });
});
