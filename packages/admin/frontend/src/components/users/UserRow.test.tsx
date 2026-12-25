import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/lib/api", () => ({
  cancelUserDeletion: vi.fn(async () => undefined),
  cancelUserSubscription: vi.fn(async () => undefined),
  deleteUserAvatar: vi.fn(async () => undefined),
  exportUserData: vi.fn(),
  getUserDetails: vi.fn(),
  giftFreeMonth: vi.fn(async () => ({ amount: 500, currency: "usd" })),
  grantInk: vi.fn(async () => ({})),
  resyncUserName: vi.fn(async () => ({ project_members: 1, organization_members: 0 })),
  revokeGrantedInk: vi.fn(async () => undefined),
  updateUserBadges: vi.fn(async () => undefined),
  updateUserHandle: vi.fn(async () => ({ handle: null, handle_locked: true })),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { toast } from "sonner";
import { UserRow } from "./UserRow";
import * as api from "@/lib/api";

const USER = {
  id: "u-1", email: "ada@x.com", name: "Ada", created_at: "2026-01-01 00:00:00", moderation: 0, email_verified: 1,
  latest_moderation_action: null, latest_moderation_reason: null, latest_moderation_created_at: null,
} as api.AdminUser;

const DETAILS = {
  profile: {
    id: "u-1", email: "ada@x.com", display_name: "Ada", account_created_at: "2026-01-01 00:00:00", account_status: "active",
    email_verified: true, badges: 1, handle: "ada", handle_locked: false,
  },
  moderation: { current_status: "active", current_moderation_value: 0, current_reason: null, history: [] },
  identity: { manage_url: "https://auth.test/u-1", live: true, is_admin: false },
  projects: { owned_projects: [], project_memberships: [] },
  billing: {
    resolved_plan: "ink", via: "paid", status: "active", started_at: 1_750_000_000_000, cancel_at: null, granted: null,
    stripe: { customer_id: "cus_1", subscription_id: "sub_1" },
  },
} as unknown as api.AdminUserDetails;

function renderRow(user: Partial<api.AdminUser> = {}) {
  const onModerated = vi.fn();
  render(
    <table><tbody>
      <UserRow user={{ ...USER, ...user }} selected={false} onSelectedChange={() => {}} onModerated={onModerated} />
    </tbody></table>,
  );
  return onModerated;
}

const click = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const expand = () => userEvent.click(screen.getByText("ada@x.com"));

async function openDetails(details = DETAILS) {
  vi.mocked(api.getUserDetails).mockResolvedValue(details);
  renderRow();
  await expand();
  await click("User details");
  await screen.findByText("Profile Badges");
}

// Opens a confirm dialog, checks its copy, and returns queries scoped to it.
async function openConfirm(trigger: string, title: string, description: RegExp) {
  await click(trigger);
  const dialog = await screen.findByRole("alertdialog", { name: title });
  expect(dialog).toHaveTextContent(description);
  return within(dialog);
}

beforeEach(() => vi.clearAllMocks());

describe("UserRow", () => {
  it.each([[0, "Active"], [-1, "Disabled"], [9_999_999_999, "Suspended"]])("moderation %s shows %s", (moderation, label) => {
    renderRow({ moderation });
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it("cancels a scheduled deletion only after confirming", async () => {
    const onModerated = renderRow({ deletion_execute_after: 1_800_000_000 });
    await expand();
    const copy = /ada@x\.com's Annex data will not be deleted, and they can use Annex again\./;
    let dialog = await openConfirm("Cancel deletion", "Cancel scheduled deletion?", copy);
    await userEvent.click(dialog.getByRole("button", { name: "Keep scheduled" }));
    expect(api.cancelUserDeletion).not.toHaveBeenCalled();
    dialog = await openConfirm("Cancel deletion", "Cancel scheduled deletion?", copy);
    await userEvent.click(dialog.getByRole("button", { name: "Cancel deletion" }));
    await waitFor(() => expect(onModerated).toHaveBeenCalledTimes(1));
    expect(api.cancelUserDeletion).toHaveBeenCalledWith("u-1");
    expect(toast.success).toHaveBeenCalledWith("Scheduled deletion cancelled");
  });

  it("offers no cancel once the deletion has started", async () => {
    renderRow({ deletion_execute_after: 1_800_000_000, deletion_started_at: 1_800_000_001 });
    await expand();
    expect(screen.queryByRole("button", { name: "Cancel deletion" })).toBeNull();
    expect(screen.getByText("Deletion in progress - can't be cancelled")).toBeInTheDocument();
  });

  it("shows the server's error, or the fallback for a non-Error, and re-enables the button", async () => {
    renderRow();
    await expand();
    vi.mocked(api.resyncUserName).mockRejectedValueOnce(new Error("nope"));
    await click("Resync display name");
    expect(toast.error).toHaveBeenLastCalledWith("nope");
    vi.mocked(api.resyncUserName).mockRejectedValueOnce("weird");
    await click("Resync display name");
    expect(toast.error).toHaveBeenLastCalledWith("Failed to resync display name");
    await click("Resync display name");
    expect(toast.success).toHaveBeenCalledWith("Display name fixed on 1 membership row");
    expect(api.getUserDetails).not.toHaveBeenCalled();
  });

  it("silences a failed background refresh but reports a failed manual one", async () => {
    await openDetails();
    vi.mocked(api.getUserDetails).mockRejectedValue(new Error("offline"));
    await click("Clear & lock");
    await waitFor(() => expect(api.getUserDetails).toHaveBeenCalledTimes(2));
    expect(api.updateUserHandle).toHaveBeenCalledWith("u-1", { handle: null, locked: true });
    expect(toast.error).not.toHaveBeenCalled();
    await click("Refresh details");
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("offline"));
  });
});

describe("user details actions", () => {
  it("deletes the avatar after confirming", async () => {
    await openDetails();
    const dialog = await openConfirm("Delete avatar", "Delete avatar?", /This will permanently remove the avatar for Ada\./);
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
    expect(api.deleteUserAvatar).toHaveBeenCalledWith("u-1");
    expect(toast.success).toHaveBeenCalledWith("Avatar removed");
  });

  it("gifts a month after confirming", async () => {
    await openDetails();
    const dialog = await openConfirm("Gift free month", "Gift a free month?", /This credits Ada's Stripe balance .*taken back from here\./);
    await userEvent.click(dialog.getByRole("button", { name: "Gift month" }));
    expect(api.giftFreeMonth).toHaveBeenCalledWith("u-1");
    expect(toast.success).toHaveBeenCalledWith("Credited Ada USD 5.00 - applied to their next invoice");
  });

  it("revokes a grant after confirming, closing the dialog and refetching", async () => {
    await openDetails({ ...DETAILS, billing: { ...DETAILS.billing, via: "granted", granted: { plan: "ink", expires_at: null, reason: "comp" } } });
    const dialog = await openConfirm("Revoke grant", "Revoke Ink grant?", /This clears the manual grant for Ada\. .*they revert to free\./);
    await userEvent.click(dialog.getByRole("button", { name: "Revoke" }));
    expect(api.revokeGrantedInk).toHaveBeenCalledWith("u-1");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(api.getUserDetails).toHaveBeenCalledTimes(2));
  });

  it("requires a reason to grant Ink", async () => {
    await openDetails();
    await click("Grant Ink");
    expect(screen.getByRole("button", { name: "Grant" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Reason"), "  contest ");
    await click("Grant");
    expect(api.grantInk).toHaveBeenCalledWith("u-1", { reason: "contest", expiresAt: null, cancelExistingPaidSub: false });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Grant Annex Ink" })).toBeNull());
  });

  it("saves toggled badges", async () => {
    await openDetails();
    await click("Edit badges");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /Beta Tester/ }));
    await click("Apply");
    expect(api.updateUserBadges).toHaveBeenCalledWith("u-1", 3);
    expect(toast.success).toHaveBeenCalledWith("Badges saved");
  });
});
