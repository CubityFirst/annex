import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Outlet } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ProjectListItem } from "@/layouts/DocsLayout";
import { DashboardPage } from "./DashboardPage";

vi.mock("@/lib/auth", () => ({ getToken: () => "tok" }));

function site(overrides: Partial<ProjectListItem>): ProjectListItem {
  return {
    id: "s1",
    name: "Handbook",
    description: null,
    role: "owner",
    published_at: null,
    changelog_mode: "off",
    ai_enabled: 0,
    ai_summarization_type: "manual",
    graph_enabled: 0,
    is_favourite: 0,
    is_hidden: 0,
    features: 0,
    logo_square_updated_at: null,
    organization_id: null,
    organization_name: null,
    ...overrides,
  };
}

// Stands in for DocsLayout: owns the site list and hands it to the page via
// the outlet context, exactly as the real layout does.
function Layout({ initial, projectsFailed }: { initial: ProjectListItem[]; projectsFailed: boolean }) {
  const [projects, setProjects] = useState(initial);
  return <Outlet context={{ openCreateSite: () => {}, openCreateOrg: () => {}, projects, setProjects, projectsFailed }} />;
}

function renderDashboard(projects: ProjectListItem[], projectsFailed = false) {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={["/dashboard"]}>
        <Routes>
          <Route element={<Layout initial={projects} projectsFailed={projectsFailed} />}>
            <Route path="/dashboard" element={<DashboardPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </TooltipProvider>,
  );
}

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => Response.json({ ok: true, data: [] }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("DashboardPage", () => {
  it.each([true, false])("tells a list that failed to load (%s) from having no sites", async failed => {
    renderDashboard([], failed);
    expect(!!screen.queryByText(/Couldn’t load your sites/)).toBe(failed);
    expect(!!screen.queryByText("Create a new documentation site")).toBe(!failed);
  });

  it("renders the layout's site list without fetching /api/projects itself", async () => {
    renderDashboard([site({ id: "s1", name: "Handbook", doc_count: 3, member_count: 2 })]);
    expect(await screen.findByText("Handbook")).toBeInTheDocument();
    // Counts share one meta line under the title.
    expect(screen.getByText("3 docs · 2 members")).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const urls = fetchMock.mock.calls.map(c => String(c[0]));
    expect(urls.some(u => u.startsWith("/api/projects"))).toBe(false);
  });

  it("omits the count badges until the counted list has loaded", async () => {
    renderDashboard([site({ id: "s1", name: "Handbook" })]);
    expect(await screen.findByText("Handbook")).toBeInTheDocument();
    expect(screen.queryByText(/\bdocs?\b/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bmembers?\b/)).not.toBeInTheDocument();
  });

  it("favouriting updates the shared list (and so the sidebar)", async () => {
    renderDashboard([
      site({ id: "s1", name: "Alpha", doc_count: 1, member_count: 1 }),
      site({ id: "s2", name: "Beta", doc_count: 1, member_count: 1 }),
    ]);
    await screen.findByText("Beta");
    await userEvent.click(screen.getAllByRole("button", { name: "Pin to top" })[1]);
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/s2/favourite", expect.objectContaining({ method: "PATCH" }));
    // Pinned sites sort first.
    const titles = screen.getAllByRole("heading", { level: 3 }).map(h => h.textContent);
    expect(titles).toEqual(["Beta", "Alpha"]);
  });

  it("unhides a site when it is pinned, and undoes both when the save is refused", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "PATCH" ? Response.json({ ok: false }, { status: 500 }) : Response.json({ ok: true, data: [] }));
    renderDashboard([site({ id: "s1", name: "Alpha", is_hidden: 1 })]);
    await userEvent.click(await screen.findByRole("button", { name: /Hidden sites/ }));
    await userEvent.click(screen.getByRole("button", { name: "Pin to top" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/s1/favourite", expect.objectContaining({ method: "PATCH" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Hidden sites/ })).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Pin to top" })).toBeInTheDocument();
  });

  it("hides a pinned site, and pins it again when the save fails", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") throw new TypeError("Failed to fetch");
      return Response.json({ ok: true, data: [] });
    });
    renderDashboard([site({ id: "s1", name: "Alpha", is_favourite: 1 })]);
    await userEvent.click(await screen.findByRole("button", { name: "Site actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Hide site" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/projects/s1/hidden", expect.objectContaining({ method: "PATCH" }));
    expect(await screen.findByRole("button", { name: "Unpin" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Hidden sites/ })).not.toBeInTheDocument();
  });
});
