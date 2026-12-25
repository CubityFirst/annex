import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/api", () => ({
  listSiteReports: vi.fn(),
  listUserReports: vi.fn(),
  updateReportStatus: vi.fn(async () => undefined),
}));

import { ReportsPage } from "./ReportsPage";
import { ProjectReportsPanel } from "@/components/reports/SiteReportsList";
import { type AdminSiteReport, type AdminUserReport, listSiteReports, listUserReports, updateReportStatus } from "@/lib/api";

const base = {
  reporter_ip: "203.0.113.9", note: "spam", status: "open" as const,
  created_at: "2026-07-01 00:00:00", status_changed_at: null, status_changed_by: null,
};
const siteReport = (over: Partial<AdminSiteReport>): AdminSiteReport => ({
  ...base, id: "s-1", project_id: "p-1", project_name: "Acme", reporter_user_id: null, doc_id: null, doc_title: null, reporter: null, ...over,
});
const userReport = (over: Partial<AdminUserReport>): AdminUserReport => ({
  ...base, id: "u-1", reported_user_id: "bad", reporter_user_id: "good",
  reported: { email: "bad@x.com", name: "Bad Actor" }, reporter: { email: "good@x.com", name: "Good Citizen" }, ...over,
});

// jsdom has no layout; Radix Select scrolls the chosen option into view.
Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listSiteReports).mockResolvedValue({ reports: [], nextCursor: null });
  vi.mocked(listUserReports).mockResolvedValue({ reports: [], nextCursor: null });
});

describe("ReportsPage", () => {
  it("shows who filed each site report", async () => {
    vi.mocked(listSiteReports).mockResolvedValue({
      reports: [
        siteReport({ id: "s-1", note: "anonymous one" }),
        siteReport({ id: "s-2", note: "known one", reporter_user_id: "good", reporter: { email: "good@x.com", name: "Good Citizen" }, status_changed_at: "2026-07-02 00:00:00" }),
        siteReport({ id: "s-3", note: "deleted one", reporter_user_id: "gone", reporter_ip: null }),
      ],
      nextCursor: null,
    });
    render(<ReportsPage />);
    const card = async (note: string) => within((await screen.findByText(note)).parentElement!);
    expect((await card("anonymous one")).getByText("Reported anonymously")).toBeInTheDocument();
    expect((await card("anonymous one")).getByText("IP 203.0.113.9")).toBeInTheDocument();
    expect((await card("anonymous one")).getByText("Acme")).toBeInTheDocument();
    expect((await card("known one")).getByText("Reported by Good Citizen")).toBeInTheDocument();
    expect((await card("known one")).getByText("good@x.com")).toBeInTheDocument();
    expect((await card("known one")).getByText(/^Status changed /)).toBeInTheDocument();
    expect((await card("deleted one")).getByText("Reported by gone (account deleted)")).toBeInTheDocument();
    expect((await card("deleted one")).queryByText(/^IP /)).toBeNull();
  });

  it("moves a user report through triage and refetches the queue", async () => {
    vi.mocked(listUserReports).mockResolvedValue({ reports: [userReport({})], nextCursor: null });
    render(<ReportsPage />);
    expect(await screen.findByText("No open site reports - all clear.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Users" }));
    expect(await screen.findByText("Bad Actor")).toBeInTheDocument();
    expect(screen.getByText("bad@x.com")).toBeInTheDocument();
    expect(screen.getByText("Reported by Good Citizen")).toBeInTheDocument();
    expect(screen.getByText("good@x.com")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Filter user reports by status" })).toBeInTheDocument();
    vi.mocked(listUserReports).mockResolvedValue({ reports: [], nextCursor: null });
    await userEvent.click(screen.getByRole("button", { name: "Resolve" }));
    expect(updateReportStatus).toHaveBeenCalledWith("user", "u-1", "resolved");
    expect(await screen.findByText("No open user reports - all clear.")).toBeInTheDocument();
  });

  it("refetches with the chosen status", async () => {
    render(<ReportsPage />);
    await screen.findByText("No open site reports - all clear.");
    expect(vi.mocked(listSiteReports).mock.calls[0][0]).toEqual({ status: "current", cursor: undefined });
    screen.getByRole("combobox", { name: "Filter site reports by status" }).focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("option", { name: "Resolved" }));
    expect(await screen.findByText("No reports match this filter.")).toBeInTheDocument();
    expect(vi.mocked(listSiteReports).mock.lastCall![0]).toEqual({ status: "resolved", cursor: undefined });
  });
});

describe("ProjectReportsPanel", () => {
  it("lists one site's full history without naming the site", async () => {
    vi.mocked(listSiteReports).mockResolvedValue({ reports: [siteReport({})], nextCursor: null });
    render(<ProjectReportsPanel projectId="p-1" />);
    expect(await screen.findByText("spam")).toBeInTheDocument();
    expect(screen.queryByText("Acme")).toBeNull();
    expect(vi.mocked(listSiteReports).mock.calls[0][0]).toEqual({ status: "all", projectId: "p-1", cursor: undefined });
  });
});
