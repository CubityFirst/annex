import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Outlet, useNavigate } from "react-router-dom";
import { SiteSettingsPage } from "./SiteSettingsPage";

const { toast, drawn } = vi.hoisted(() => ({ toast: vi.fn(), drawn: [] as string[] }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
// Every member row draws one avatar, so this records which rows were redrawn.
vi.mock("@/components/UserAvatar", () => ({
  UserAvatar: ({ userId, personalPlan }: { userId: string; personalPlan?: string }) => {
    drawn.push(userId);
    return <span data-testid={`avatar-${userId}`}>{personalPlan ?? "free"}</span>;
  },
}));

type Role = "limited" | "viewer" | "editor" | "admin" | "owner";
interface TestMember { id: string; userId: string; email: string; name: string; role: Role; accepted: boolean; personalPlan?: string }

const member = (userId: string, name: string, role: Role, extra: Partial<TestMember> = {}): TestMember => ({
  id: `m-${userId}`, userId, name, role, email: `${userId}@x.com`, accepted: true, ...extra,
});
const me = member("me", "Me", "owner");
const alice = member("alice", "Alice", "editor");
const bob = member("bob", "Bob", "viewer");
const pending = member("pat", "pat@x.com", "viewer", { accepted: false });

const tokenFor = (n: number) => `h.${btoa(JSON.stringify({ userId: "me", email: "me@x.com", n }))}.s`;
const site = (role: Role) => ({
  id: "p1", name: "Handbook", description: null, owner_id: "me", published_at: null, changelog_mode: "off",
  vanity_slug: null, features: 0, ai_enabled: 0, ai_summarization_type: "manual", graph_enabled: 0,
  published_graph_enabled: 0, graph_tag_colors: null, graph_reindex_available_at: null, home_doc_id: null,
  logo_square_updated_at: null, logo_wide_updated_at: null, organization_id: null, organization_name: null, role,
});

/** Answers GETs from `sites`; member writes wait for `answer`. */
let sites: Record<string, { role: Role; members: TestMember[] }>;
let writes: { method: string; url: string; body: unknown; token: string | null }[];
let answer: (response: { ok: boolean; data?: unknown } | "offline") => Promise<void>;

function installApi() {
  writes = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const reply = (json: unknown) => new Response(JSON.stringify(json));
    const [, projectId, rest] = /^\/api\/projects\/([^/]+)\/?(.*)$/.exec(url) ?? [];
    const method = init?.method ?? "GET";
    if (method !== "GET" && rest?.startsWith("members")) {
      writes.push({
        method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined,
        token: new Headers(init?.headers).get("Authorization"),
      });
      return new Promise<Response>((resolve, reject) => {
        answer = response => act(async () => {
          if (response === "offline") reject(new Error("offline"));
          else resolve(reply(response));
        });
      });
    }
    if (!projectId) return reply({ ok: true, data: [] });
    if (rest === "") return reply({ ok: true, data: { ...site(sites[projectId].role), id: projectId } });
    if (rest === "members") return reply({ ok: true, data: sites[projectId].members });
    if (rest === "trash") return reply({ ok: true, data: { entries: [], retentionDays: 30, canPurge: true } });
    return reply({ ok: true, data: [] });
  }));
}

function OtherSite() {
  const navigate = useNavigate();
  return <button onClick={() => navigate("/projects/p2/settings")}>other site</button>;
}

async function renderSettings() {
  render(
    <MemoryRouter initialEntries={["/projects/p1/settings"]}>
      <OtherSite />
      <Routes>
        <Route element={<Outlet context={{ setBreadcrumbs: () => {}, currentUser: { id: "me", name: "Me" } }} />}>
          <Route path="/projects/:projectId/settings" element={<SiteSettingsPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByTestId("avatar-alice");
}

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
  window.localStorage.clear();
  window.localStorage.setItem("token", tokenFor(1));
  toast.mockReset();
  drawn.length = 0;
  sites = { p1: { role: "owner", members: [me, alice, bob, pending] } };
  installApi();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SiteSettingsPage member list", () => {
  it("doesn't redraw any member while someone types", async () => {
    await renderSettings();
    drawn.length = 0;
    await userEvent.type(screen.getByLabelText("Name"), "abc");
    await userEvent.type(screen.getByLabelText("Description"), "abc");
    await userEvent.type(screen.getByLabelText("Member email"), "abc");
    expect(screen.getByLabelText("Name")).toHaveValue("Handbookabc");
    expect(drawn).toEqual([]);
  });

  it("changes the role of the member it was picked for, more than once, and redraws only them", async () => {
    await renderSettings();
    await userEvent.type(screen.getByLabelText("Name"), "x");
    drawn.length = 0;

    await pickRole("Alice", "Admin");
    expect(writes).toEqual([{ method: "PATCH", url: "/api/projects/p1/members/alice", body: { role: "admin" }, token: `Bearer ${tokenFor(1)}` }]);
    expect(roleMenu("Alice")).toHaveTextContent("Editor");
    await answer({ ok: true, data: {} });
    expect(roleMenu("Alice")).toHaveTextContent("Admin");
    expect(roleMenu("Bob")).toHaveTextContent("Viewer");
    expect(toast).toHaveBeenLastCalledWith({ title: "Alice's role updated to Admin." });

    await pickRole("Alice", "Limited");
    await answer({ ok: true, data: {} });
    expect(roleMenu("Alice")).toHaveTextContent("Limited");
    expect(new Set(drawn)).toEqual(new Set(["alice"]));
  });

  it.each([
    [{ ok: false }, "Failed to update role."],
    ["offline" as const, "Could not connect to the server."],
  ])("keeps the old role when the change fails (%s)", async (response, title) => {
    await renderSettings();
    await pickRole("Bob", "Editor");
    await answer(response);
    expect(roleMenu("Bob")).toHaveTextContent("Viewer");
    expect(toast).toHaveBeenLastCalledWith({ title, variant: "destructive" });
  });

  it("shows the busy state on the member being removed only, then removes them", async () => {
    await renderSettings();
    await userEvent.click(row("alice").getByRole("button", { name: "Remove" }));
    expect(row("alice").getByRole("button", { name: "Removing…" })).toBeDisabled();
    expect(row("bob").getByRole("button", { name: "Remove" })).toBeEnabled();
    expect(writes).toMatchObject([{ method: "DELETE", url: "/api/projects/p1/members/alice" }]);

    // Typing while the request runs changes nothing about the row.
    await userEvent.type(screen.getByLabelText("Name"), "x");
    expect(row("alice").getByRole("button", { name: "Removing…" })).toBeDisabled();

    await answer({ ok: true });
    expect(screen.queryByText("Alice")).toBeNull();
    expect(screen.getByText("Bob")).toBeInTheDocument();
    expect(toast).toHaveBeenLastCalledWith({ title: "Alice removed." });
  });

  it.each([{ ok: false }, "offline" as const])("offers Remove again when removing fails (%s)", async response => {
    await renderSettings();
    await userEvent.click(row("alice").getByRole("button", { name: "Remove" }));
    await answer(response);
    expect(row("alice").getByRole("button", { name: "Remove" })).toBeEnabled();
  });

  it("cancels a pending invite", async () => {
    await renderSettings();
    expect(row("pat").getByText("Pending")).toBeInTheDocument();
    expect(row("pat").queryByRole("combobox")).toBeNull();
    await userEvent.click(row("pat").getByRole("button", { name: "Cancel" }));
    expect(row("pat").getByRole("button", { name: "Canceling…" })).toBeDisabled();
    await answer({ ok: true });
    expect(screen.queryByTestId("avatar-pat")).toBeNull();
    expect(toast).toHaveBeenLastCalledWith({ title: "Invite to pat@x.com cancelled." });
  });

  it("adds an invited member, who can then be cancelled", async () => {
    await renderSettings();
    await userEvent.type(screen.getByLabelText("Member email"), "new@x.com");
    drawn.length = 0;
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await answer({ ok: true, data: member("new", "new@x.com", "editor", { accepted: false }) });
    expect(new Set(drawn)).toEqual(new Set(["new"]));
    await userEvent.click(row("new").getByRole("button", { name: "Cancel" }));
    expect(writes.at(-1)).toMatchObject({ method: "DELETE", url: "/api/projects/p1/members/new" });
  });

  it("marks you, and never offers to change or remove you or the owner", async () => {
    sites.p1 = { role: "admin", members: [member("olive", "Olive", "owner"), { ...me, role: "admin" }, member("ann", "Ann", "admin"), alice] };
    await renderSettings();
    expect(screen.getAllByText("(you)")).toHaveLength(1);
    expect(row("me").getByText("(you)")).toBeInTheDocument();
    for (const id of ["olive", "me", "ann"]) {
      expect(row(id).queryByRole("combobox")).toBeNull();
      expect(row(id).queryByRole("button", { name: "Remove" })).toBeNull();
    }
    // An admin can't make someone else an admin.
    roleMenu("Alice").focus();
    await userEvent.keyboard("{Enter}");
    expect((await screen.findAllByRole("option")).map(o => o.textContent)).toEqual(["Limited", "Viewer", "Editor"]);
  });

  it("updates every row when your own role turns out to be different", async () => {
    // The site says admin; the member list, answered later, says owner.
    let answerMembers = () => {};
    const respond = vi.mocked(fetch).getMockImplementation()!;
    sites.p1 = { role: "admin", members: [me, member("ann", "Ann", "admin"), alice] };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects/p1/members") await new Promise<void>(resolve => { answerMembers = resolve; });
      return respond(url, init);
    });
    const rendered = renderSettings();
    await screen.findByText("Loading members…");
    answerMembers();
    await rendered;
    expect(roleMenu("Ann")).toHaveTextContent("Admin");
    expect(row("ann").getByRole("button", { name: "Remove" })).toBeEnabled();
  });

  it("updates rows already on screen when your own role changes", async () => {
    // Switching site, the new member list can arrive before the site itself.
    let answerSite = () => {};
    const respond = vi.mocked(fetch).getMockImplementation()!;
    sites.p2 = { role: "admin", members: [member("ann", "Ann", "admin"), alice] };
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects/p2") await new Promise<void>(resolve => { answerSite = resolve; });
      return respond(url, init);
    });
    await renderSettings();
    await userEvent.click(screen.getByText("other site"));
    await screen.findByText("Ann");
    expect(row("ann").getByRole("button", { name: "Remove" })).toBeEnabled();
    answerSite();
    await waitFor(() => expect(row("ann").queryByRole("button", { name: "Remove" })).toBeNull());
    expect(row("ann").queryByRole("combobox")).toBeNull();
    expect(roleMenu("Alice")).toBeInTheDocument();
  });

  it("shows new names and plans, and acts on the new site, after switching site", async () => {
    sites.p2 = { role: "owner", members: [me, { ...alice, name: "Alice Smith", role: "viewer", personalPlan: "ink" }] };
    await renderSettings();
    await userEvent.click(screen.getByText("other site"));
    expect(await screen.findByText("Alice Smith")).toBeInTheDocument();
    expect(screen.getByTestId("avatar-alice")).toHaveTextContent("ink");
    expect(roleMenu("Alice Smith")).toHaveTextContent("Viewer");
    await userEvent.click(row("alice").getByRole("button", { name: "Remove" }));
    expect(writes).toMatchObject([{ method: "DELETE", url: "/api/projects/p2/members/alice" }]);
  });

  it("sends the current sign-in, not the one the rows were first drawn with", async () => {
    await renderSettings();
    window.localStorage.setItem("token", tokenFor(2));
    await userEvent.type(screen.getByLabelText("Name"), "x");
    await userEvent.click(row("alice").getByRole("button", { name: "Remove" }));
    expect(writes).toMatchObject([{ token: `Bearer ${tokenFor(2)}` }]);
  });
});

describe("the warning about documents marked unpublished", () => {
  const T = "2026-01-01T00:00:00Z";
  async function openWith(sitePublishedAt: string | null, docs: (string | null)[]) {
    const respond = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (url === "/api/projects/p1") return Response.json({ ok: true, data: { ...site("owner"), published_at: sitePublishedAt } });
      if (url === "/api/docs?projectId=p1") return Response.json({ ok: true, data: docs.map((published_at, i) => ({ id: `d${i}`, published_at })) });
      return respond(url, init);
    });
    await renderSettings();
  }

  it("counts them on a published site", async () => {
    await openWith(T, [null, T, null]);
    expect(await screen.findByText("2 documents are marked unpublished")).toBeInTheDocument();
  });

  it.each([
    ["the site is private", null, [null]],
    ["every document is published on its own", T, [T, T]],
  ])("stays away when %s", async (_when, sitePublishedAt, docs) => {
    await openWith(sitePublishedAt, docs);
    await act(async () => {});
    expect(screen.queryByText(/marked unpublished/)).toBeNull();
  });
});
