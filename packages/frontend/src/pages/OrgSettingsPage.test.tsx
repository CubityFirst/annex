import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Outlet, useNavigate } from "react-router-dom";
import { apiFetchJson } from "@/lib/apiFetch";
import { OrgSettingsPage } from "./OrgSettingsPage";

vi.mock("@/lib/apiFetch", () => ({ apiFetchJson: vi.fn() }));
const mockApi = vi.mocked(apiFetchJson);

// Quiet the toast hook (renders into a portal store; not needed for assertions).
const { toast, drawn } = vi.hoisted(() => ({ toast: vi.fn(), drawn: [] as string[] }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

// Every member row draws one avatar, so this records which rows were redrawn.
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ userId, personalPlan }: { userId: string; personalPlan?: string }) => {
    drawn.push(userId);
    return <span data-testid={`avatar-${userId}`}>{personalPlan ?? "free"}</span>;
  },
}));

type Role = "viewer" | "editor" | "admin" | "owner";

const owner = { id: "o1", name: "Acme Inc", role: "owner" as Role };
const viewerOrg = { id: "o1", name: "Acme Inc", role: "viewer" as Role };

const aliceMember = { id: "m2", userId: "u2", email: "alice@x.com", name: "Alice", role: "editor" as Role, accepted: true };
const pendingMember = { id: "m3", userId: "u3", email: "pending@x.com", name: "pending@x.com", role: "viewer" as Role, accepted: false };

const attachedSite = { id: "s1", name: "Handbook" };
const ownedAttachable = [
  { id: "s9", name: "Spare Site", role: "owner", organization_id: null },
  { id: "s8", name: "In Org Already", role: "owner", organization_id: "other" },
];

interface Config {
  org?: { id: string; name: string; role: Role } | { status: number };
  members?: unknown[];
  sites?: unknown[];
  owned?: unknown[];
}

function installApi(cfg: Config) {
  mockApi.mockImplementation(async (url: string, opts?: { method?: string }) => {
    const method = opts?.method ?? "GET";

    if (url === "/api/projects") {
      return { ok: true, status: 200, data: cfg.owned ?? ownedAttachable } as never;
    }

    // .../members/:userId  (PATCH role, DELETE remove/leave)
    if (/\/members\/[^/]+$/.test(url)) {
      return { ok: true, status: 200, data: { role: "viewer" } } as never;
    }
    // .../members  (GET list, POST invite)
    if (url.endsWith("/members")) {
      if (method === "POST") {
        return { ok: true, status: 200, data: { id: "m9", userId: "u9", email: "bob@x.com", name: "Bob", role: "viewer", accepted: false } } as never;
      }
      return { ok: true, status: 200, data: cfg.members ?? [] } as never;
    }
    // .../projects/:id/attach  (POST attach, DELETE detach)
    if (url.endsWith("/attach")) {
      return { ok: true, status: 200 } as never;
    }
    // .../projects  (org's sites)
    if (url.endsWith("/projects")) {
      return { ok: true, status: 200, data: cfg.sites ?? [] } as never;
    }
    // org detail  /api/organizations/o1  (GET, PATCH rename, DELETE)
    const org = cfg.org ?? owner;
    if ("status" in org) return { ok: false, status: org.status } as never;
    if (method === "PATCH") return { ok: true, status: 200, data: { ...org, name: "Renamed" } } as never;
    return { ok: true, status: 200, data: org } as never;
  });
}

function OtherOrg() {
  const navigate = useNavigate();
  return <button onClick={() => navigate("/orgs/o2/settings")}>other org</button>;
}

type CurrentUser = { id: string; name: string } | null;
const settingsPage = (currentUser: CurrentUser) => {
  const ctx = { currentUser };
  return (
    <MemoryRouter initialEntries={["/orgs/o1/settings"]}>
      <OtherOrg />
      <Routes>
        <Route element={<Outlet context={ctx} />}>
          <Route path="/orgs/:orgId/settings" element={<OrgSettingsPage />} />
        </Route>
        <Route path="/dashboard" element={<div>DASHBOARD</div>} />
        <Route path="/projects/:projectId" element={<div>PROJECT PAGE</div>} />
      </Routes>
    </MemoryRouter>
  );
};
const renderSettings = (currentUser: CurrentUser = { id: "me", name: "Me" }) => render(settingsPage(currentUser));

beforeEach(() => {
  window.localStorage.clear();
  mockApi.mockReset();
  toast.mockReset();
  drawn.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("OrgSettingsPage", () => {
  it("renders the org name and admin sections for an owner", async () => {
    installApi({ org: owner, members: [aliceMember], sites: [attachedSite] });
    renderSettings();

    expect(await screen.findByText("Acme Inc")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "General" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Members" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sites" })).toBeInTheDocument();
    // member + attached site render
    expect(await screen.findByText("Alice")).toBeInTheDocument();
    expect(screen.getByText("Handbook")).toBeInTheDocument();
  });

  it("renders the not-found state when the org is inaccessible", async () => {
    installApi({ org: { status: 403 } });
    renderSettings();
    expect(await screen.findByText(/organization not found/i)).toBeInTheDocument();
  });

  it("shows a load-error state when the org fetch rejects", async () => {
    mockApi.mockImplementation(async (url: string) => {
      if (url === "/api/organizations/o1") throw new Error("network");
      return { ok: true, status: 200, data: [] } as never;
    });
    renderSettings();
    expect(await screen.findByText(/could not load this organization/i)).toBeInTheDocument();
  });

  it("hides admin-only sections and shows Leave for a non-admin member", async () => {
    installApi({ org: viewerOrg, members: [], sites: [] });
    renderSettings();

    expect(await screen.findByText("Acme Inc")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Members" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sites" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /leave organization/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete organization/i })).not.toBeInTheDocument();
  });

  it("renames the organization via PATCH", async () => {
    installApi({ org: owner, members: [], sites: [] });
    renderSettings();

    const input = await screen.findByLabelText("Name");
    await userEvent.clear(input);
    await userEvent.type(input, "New Name");
    await userEvent.click(screen.getByRole("button", { name: /save/i }));

    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(
        "/api/organizations/o1",
        expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "New Name" }) }),
      ),
    );
  });

  it("invites a member by email and appends them to the list", async () => {
    installApi({ org: owner, members: [], sites: [] });
    renderSettings();

    await screen.findByRole("heading", { name: "Members" });
    await userEvent.type(screen.getByLabelText(/invite by email/i), "bob@x.com");
    await userEvent.click(screen.getByRole("button", { name: /^invite$/i }));

    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(
        "/api/organizations/o1/members",
        expect.objectContaining({ method: "POST", body: JSON.stringify({ email: "bob@x.com", role: "viewer" }) }),
      ),
    );
    expect(await screen.findByText("bob@x.com")).toBeInTheDocument();
  });

  it("removes a member via DELETE", async () => {
    installApi({ org: owner, members: [aliceMember], sites: [] });
    renderSettings();

    await userEvent.click(await screen.findByRole("button", { name: /^remove$/i }));

    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(
        "/api/organizations/o1/members/u2",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
    await waitFor(() => expect(screen.queryByText("Alice")).not.toBeInTheDocument());
  });

  it("detaches a site via DELETE attach after confirming the dialog", async () => {
    installApi({ org: owner, members: [], sites: [attachedSite] });
    renderSettings();

    // Open the per-row confirmation dialog…
    await userEvent.click(await screen.findByRole("button", { name: /detach/i }));
    // …then confirm via the dialog's Detach action.
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /^detach$/i }));

    await waitFor(() =>
      expect(mockApi).toHaveBeenCalledWith(
        "/api/organizations/o1/projects/s1/attach",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
    await waitFor(() => expect(screen.queryByText("Handbook")).not.toBeInTheDocument());
  });

  it("deletes the org from the danger zone and returns to the dashboard", async () => {
    installApi({ org: owner, members: [], sites: [] });
    renderSettings();

    await userEvent.click(await screen.findByRole("button", { name: /delete organization/i }));
    await userEvent.click(await screen.findByRole("button", { name: /yes, delete/i }));

    await waitFor(() => expect(screen.getByText("DASHBOARD")).toBeInTheDocument());
    expect(mockApi).toHaveBeenCalledWith("/api/organizations/o1", expect.objectContaining({ method: "DELETE" }));
  });

  it("lets a non-admin leave the org from the danger zone", async () => {
    installApi({ org: viewerOrg, members: [], sites: [] });
    renderSettings({ id: "me", name: "Me" });

    await userEvent.click(await screen.findByRole("button", { name: /leave organization/i }));
    await userEvent.click(await screen.findByRole("button", { name: /yes, leave/i }));

    await waitFor(() => expect(screen.getByText("DASHBOARD")).toBeInTheDocument());
    expect(mockApi).toHaveBeenCalledWith("/api/organizations/o1/members/me", expect.objectContaining({ method: "DELETE" }));
  });
});

describe("OrgSettingsPage lists", () => {
  const me = { id: "m1", userId: "me", email: "me@x.com", name: "Me", role: "owner" as Role, accepted: true };
  const bobMember = { id: "m4", userId: "u4", email: "bob@x.com", name: "Bob", role: "viewer" as Role, accepted: true };
  const wiki = { id: "s2", name: "Wiki" };

  /** Holds every member or site write until answered. */
  let answer: (response: { ok: boolean; status?: number; data?: unknown }) => Promise<void>;
  function holdWrites() {
    const respond = mockApi.getMockImplementation()!;
    mockApi.mockImplementation((url, opts) => {
      if (!opts?.method || opts.method === "GET") return respond(url, opts);
      return new Promise(resolve => { answer = response => act(async () => resolve(response as never)); });
    });
  }
  const writes = () => mockApi.mock.calls.filter(([, opts]) => opts?.method).map(([url, opts]) => `${opts!.method} ${url} ${opts!.body ?? ""}`.trim());

  const row = (userId: string) => {
    let el: HTMLElement | null = screen.getByTestId(`avatar-${userId}`);
    while (el && !el.classList.contains("py-3")) el = el.parentElement;
    return within(el!);
  };
  const roleMenu = (name: string) => screen.getByRole("combobox", { name: `Role for ${name}` });
  async function pickRole(name: string, role: string) {
    roleMenu(name).focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("option", { name: role }));
  }

  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
    installApi({ org: owner, members: [me, aliceMember, bobMember, pendingMember], sites: [attachedSite, wiki] });
    holdWrites();
  });

  it("doesn't redraw any member while someone types", async () => {
    renderSettings();
    await screen.findByText("Alice");
    drawn.length = 0;
    await userEvent.type(screen.getByLabelText("Name"), "abc");
    await userEvent.type(screen.getByLabelText(/invite by email/i), "abc");
    expect(screen.getByLabelText("Name")).toHaveValue("Acme Incabc");
    expect(drawn).toEqual([]);
  });

  it("changes the role of the member it was picked for, more than once, and redraws only them", async () => {
    renderSettings();
    await screen.findByText("Alice");
    drawn.length = 0;
    await pickRole("Alice", "Admin");
    expect(roleMenu("Alice")).toHaveTextContent("Editor");
    await answer({ ok: true, data: {} });
    expect(roleMenu("Alice")).toHaveTextContent("Admin");
    expect(roleMenu("Bob")).toHaveTextContent("Viewer");
    expect(toast).toHaveBeenLastCalledWith({ title: "Alice's role updated to Admin." });
    await pickRole("Alice", "Viewer");
    await answer({ ok: false });
    expect(roleMenu("Alice")).toHaveTextContent("Admin");
    expect(writes()).toEqual([
      'PATCH /api/organizations/o1/members/u2 {"role":"admin"}',
      'PATCH /api/organizations/o1/members/u2 {"role":"viewer"}',
    ]);
    expect(new Set(drawn)).toEqual(new Set(["u2"]));
  });

  it("shows the busy state on the right member only, and again offers Remove when it fails", async () => {
    renderSettings();
    await screen.findByText("Alice");
    await userEvent.click(row("u2").getByRole("button", { name: "Remove" }));
    expect(row("u2").getByRole("button", { name: "Removing…" })).toBeDisabled();
    expect(row("u4").getByRole("button", { name: "Remove" })).toBeEnabled();
    await answer({ ok: false });
    expect(row("u2").getByRole("button", { name: "Remove" })).toBeEnabled();
  });

  it("cancels a pending invite", async () => {
    renderSettings();
    await screen.findByText("Alice");
    expect(row("u3").getByText("Pending")).toBeInTheDocument();
    expect(row("u3").queryByRole("combobox")).toBeNull();
    await userEvent.click(row("u3").getByRole("button", { name: "Cancel" }));
    expect(row("u3").getByRole("button", { name: "Canceling…" })).toBeDisabled();
    await answer({ ok: true });
    expect(screen.queryByTestId("avatar-u3")).toBeNull();
    expect(toast).toHaveBeenLastCalledWith({ title: "Invite to pending@x.com canceled." });
  });

  it("marks you, and lets an admin manage only people below them", async () => {
    installApi({
      org: { ...owner, role: "admin" },
      members: [{ ...bobMember, role: "owner" }, { ...me, role: "admin" }, { ...pendingMember, role: "admin", accepted: true }, aliceMember],
    });
    renderSettings();
    await screen.findByText("Alice");
    expect(row("me").getByText("(you)")).toBeInTheDocument();
    expect(screen.getAllByText("(you)")).toHaveLength(1);
    for (const id of ["u4", "me", "u3"]) {
      expect(row(id).queryByRole("combobox")).toBeNull();
      expect(row(id).queryByRole("button", { name: "Remove" })).toBeNull();
    }
    roleMenu("Alice").focus();
    await userEvent.keyboard("{Enter}");
    expect((await screen.findAllByRole("option")).map(o => o.textContent)).toEqual(["Viewer", "Editor"]);
  });

  it("updates rows already on screen when it learns who you are, or your role changes", async () => {
    let answerOrg = () => {};
    installApi({ org: owner, members: [{ ...aliceMember, role: "admin" }, bobMember] });
    const { rerender } = renderSettings(null);
    await screen.findByText("Alice");
    expect(row("u2").getByRole("button", { name: "Remove" })).toBeEnabled();
    rerender(settingsPage({ id: "u2", name: "Alice" }));
    expect(row("u2").getByText("(you)")).toBeInTheDocument();
    expect(row("u2").queryByRole("button", { name: "Remove" })).toBeNull();

    // Switching organization, the new member list can arrive before the organization itself.
    installApi({ org: { ...owner, id: "o2", role: "admin" }, members: [{ ...bobMember, role: "admin" }] });
    const respond = mockApi.getMockImplementation()!;
    mockApi.mockImplementation(async (url, opts) => {
      if (url === "/api/organizations/o2") await new Promise<void>(resolve => { answerOrg = resolve; });
      return respond(url, opts);
    });
    await userEvent.click(screen.getByText("other org"));
    await waitFor(() => expect(roleMenu("Bob")).toHaveTextContent("Admin"));
    answerOrg();
    await waitFor(() => expect(row("u4").queryByRole("combobox")).toBeNull());
    expect(row("u4").queryByRole("button", { name: "Remove" })).toBeNull();
  });

  it("shows the busy state on the site being detached only", async () => {
    renderSettings();
    await userEvent.click((await screen.findAllByRole("button", { name: "Detach" }))[1]);
    const dialog = await screen.findByRole("alertdialog", { name: "Detach Wiki?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Detach" }));
    expect(writes()).toEqual(["DELETE /api/organizations/o1/projects/s2/attach"]);
    expect(screen.getByRole("button", { name: "Detaching…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Detach" })).toBeEnabled();
    await answer({ ok: true });
    expect(screen.queryByText("Wiki")).toBeNull();
    expect(screen.getByText("Handbook")).toBeInTheDocument();
  });

  it("shows new names and plans, and acts on the new organization, after switching", async () => {
    renderSettings();
    await screen.findByText("Alice");
    installApi({
      org: { ...owner, id: "o2" },
      members: [me, { ...aliceMember, name: "Alice Smith", role: "viewer", personalPlan: "ink" }],
      sites: [wiki],
    });
    holdWrites();
    await userEvent.click(screen.getByText("other org"));
    expect(await screen.findByText("Alice Smith")).toBeInTheDocument();
    expect(screen.getByTestId("avatar-u2")).toHaveTextContent("ink");
    expect(roleMenu("Alice Smith")).toHaveTextContent("Viewer");
    await pickRole("Alice Smith", "Editor");
    await userEvent.click(row("u2").getByRole("button", { name: "Remove" }));
    await userEvent.click(screen.getByRole("button", { name: "Detach" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Detach" }));
    expect(writes()).toEqual([
      'PATCH /api/organizations/o2/members/u2 {"role":"editor"}',
      "DELETE /api/organizations/o2/members/u2",
      "DELETE /api/organizations/o2/projects/s2/attach",
    ]);
  });
});
