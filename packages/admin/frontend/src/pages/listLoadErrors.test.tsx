import { it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/api", () => ({
  listSiteReports: vi.fn(),
  listUserReports: vi.fn(),
  listProjects: vi.fn(),
  listOrphanedOwnership: vi.fn(async () => ({ sites: [], orgs: [], pending_deletions: [] })),
  searchUsers: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ProjectReportsPanel } from "@/components/reports/SiteReportsList";
import { listProjects, listSiteReports, searchUsers } from "@/lib/api";
import { ProjectsPage } from "./ProjectsPage";
import { ReportsPage } from "./ReportsPage";
import { UsersPage } from "./UsersPage";

beforeEach(() => vi.clearAllMocks());

it.each([
  ["the reports queue", <ReportsPage />, listSiteReports, { reports: [] }, "No open site reports - all clear."],
  ["one site's reports", <ProjectReportsPanel projectId="p-1" />, listSiteReports, { reports: [] }, "No reports have been filed against this site."],
  ["the projects list", <ProjectsPage />, listProjects, { projects: [] }, "No projects found."],
  ["the users list", <UsersPage />, searchUsers, { users: [] }, "No users found."],
])("says %s failed to load rather than that it is empty", async (_name, page, load, empty, emptyText) => {
  vi.mocked(load as () => Promise<unknown>).mockRejectedValueOnce(new Error("Could not load.")).mockResolvedValue({ ...empty, nextCursor: null });
  render(page);
  expect(await screen.findByText("Could not load.")).toBeInTheDocument();
  expect(screen.queryByText(emptyText)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText(emptyText)).toBeInTheDocument();
  expect(screen.queryByText("Could not load.")).toBeNull();
});
