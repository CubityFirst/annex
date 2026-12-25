import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/api", () => ({
  listProjects: vi.fn(),
  listOrphanedOwnership: vi.fn(async () => ({ sites: [], orgs: [], pending_deletions: [] })),
  getProjectDetails: vi.fn(),
  fetchProjectLogo: vi.fn(async () => null),
  updateProjectFeatures: vi.fn(async () => undefined),
  deleteProject: vi.fn(async () => undefined),
  reindexProjectFts: vi.fn(async () => ({ indexed: 2 })),
  removeProjectDomain: vi.fn(async () => ({ hostname: "docs.acme.com" })),
  listSiteReports: vi.fn(),
  updateReportStatus: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { ProjectsPage } from "./ProjectsPage";
import * as api from "@/lib/api";

const PROJECT: api.AdminProject = {
  id: "p-1", name: "Acme", owner_id: "u-1", features: 1, created_at: "2026-01-01 00:00:00",
  custom_domain: "docs.acme.com", custom_domain_status: "active",
};
const click = (name: string) => userEvent.click(screen.getByRole("button", { name }));

async function renderExpanded() {
  render(<ProjectsPage />);
  await userEvent.click(await screen.findByText("Acme"));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listProjects).mockResolvedValue({ projects: [PROJECT], nextCursor: null });
});

describe("ProjectsPage row actions", () => {
  it("saves feature flags, then treats the saved value as the baseline", async () => {
    await renderExpanded();
    await click("Feature flags");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: "AI Features" }));
    await click("Apply");
    expect(api.updateProjectFeatures).toHaveBeenCalledWith("p-1", 3);
    expect(toast.success).toHaveBeenCalledWith("Feature flags saved");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await click("Feature flags");
    expect(screen.getByRole("checkbox", { name: "AI Features" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    expect(api.listProjects).toHaveBeenCalledTimes(1);
  });

  it("drops unsaved flag edits when the sheet is reopened", async () => {
    await renderExpanded();
    await click("Feature flags");
    await userEvent.click(screen.getByRole("checkbox", { name: "AI Features" }));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await click("Feature flags");
    expect(screen.getByRole("checkbox", { name: "AI Features" })).not.toBeChecked();
  });

  it("removes a custom domain after confirming and refetches the list", async () => {
    await renderExpanded();
    await click("Remove custom domain");
    const dialog = await screen.findByRole("alertdialog", { name: "Remove custom domain?" });
    expect(dialog).toHaveTextContent(/This unmaps docs\.acme\.com from Acme: .*cannot be undone\./);
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: "Remove" });
    expect(confirm).toHaveClass("bg-destructive");
    await userEvent.click(confirm);
    expect(api.removeProjectDomain).toHaveBeenCalledWith("p-1");
    await waitFor(() => expect(api.listProjects).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenCalledWith("Removed custom domain docs.acme.com");
  });

  it("deletes a project only once its name is typed, and reports failures", async () => {
    await renderExpanded();
    await click("Delete project");
    const dialog = within(await screen.findByRole("dialog", { name: "Delete project?" }));
    expect(dialog.getByRole("button", { name: "Delete project" })).toBeDisabled();
    await userEvent.type(dialog.getByRole("textbox"), "Acme");
    vi.mocked(api.deleteProject).mockRejectedValueOnce(new Error("R2 down"));
    await userEvent.click(dialog.getByRole("button", { name: "Delete project" }));
    expect(toast.error).toHaveBeenCalledWith("R2 down");
    expect(api.listProjects).toHaveBeenCalledTimes(1);
    await userEvent.click(dialog.getByRole("button", { name: "Delete project" }));
    await waitFor(() => expect(api.listProjects).toHaveBeenCalledTimes(2));
    expect(toast.success).toHaveBeenCalledWith("Project deleted");
  });
});
