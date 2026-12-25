import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Outlet } from "react-router-dom";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SiteSettingsPage } from "./SiteSettingsPage";

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));

const project = {
  id: "p1", name: "Handbook", description: "All the docs", owner_id: "me",
  published_at: null as string | null, changelog_mode: "off", vanity_slug: null as string | null,
  features: 3, ai_enabled: 0, ai_summarization_type: "manual", graph_enabled: 1, published_graph_enabled: 0,
  graph_tag_colors: null, graph_reindex_available_at: null, home_doc_id: null as string | null,
  logo_square_updated_at: null as string | null, logo_wide_updated_at: null as string | null,
  organization_id: null as string | null, organization_name: null as string | null, role: "owner",
};
const me = { id: "m1", userId: "me", email: "me@x.com", name: "Me", role: "owner", accepted: true };
const alice = { id: "m2", userId: "u2", email: "alice@x.com", name: "Alice", role: "editor", accepted: true };
const pending = { id: "m3", userId: "u3", email: "pat@x.com", name: "Pat", role: "viewer", accepted: false };

type Handler = (body: unknown) => { status?: number; json: unknown };
let handlers: Record<string, Handler>;
let calls: { key: string; body: unknown; auth: string | null }[];

/** Fresh role and organization fields come only from GET, as in the API. */
function patched(body: Record<string, unknown>) {
  const { role: _role, organization_name: _org, ...row } = project;
  return { ok: true, data: { ...row, ...body } };
}

function renderPage() {
  const ctx = { currentUser: { id: "me", name: "Me" }, setBreadcrumbs: () => {} };
  return render(
    <MemoryRouter initialEntries={["/projects/p1/settings"]}>
      <Routes>
        <Route element={<Outlet context={ctx} />}>
          <Route path="/projects/:projectId/settings" element={<TooltipProvider><SiteSettingsPage /></TooltipProvider>} />
        </Route>
        <Route path="/dashboard" element={<div>DASHBOARD</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const lastCall = (key: string) => calls.filter(c => c.key === key).at(-1);

beforeEach(() => {
  toastSpy.mockReset();
  calls = [];
  // Radix Select needs these in jsdom.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  URL.createObjectURL = vi.fn(() => "blob:logo");
  URL.revokeObjectURL = vi.fn();
  window.localStorage.clear();
  window.localStorage.setItem("token", `h.${btoa(JSON.stringify({ userId: "me", email: "me@x.com" }))}.s`);
  handlers = {
    "GET /api/projects/p1": () => ({ json: { ok: true, data: project } }),
    "GET /api/projects/p1/members": () => ({ json: { ok: true, data: [me, alice, pending] } }),
    "GET /api/projects/p1/api-keys": () => ({ json: { ok: true, data: [{ id: "k1", name: "CI bot", keyPrefix: "annx_ab", scope: "read", canInvite: true, createdAt: "", lastUsedAt: null, expiresAt: null }] } }),
    "GET /api/projects/p1/invite-links": () => ({ json: { ok: true, data: [{ id: "l1", projectId: "p1", role: "viewer", maxUses: null, useCount: 2, expiresAt: null, createdBy: "me", createdAt: "", isActive: true }] } }),
    "GET /api/projects/p1/domain": () => ({ json: { ok: true, data: { configured: true, cnameTarget: "publish.example", domain: null } } }),
    "GET /api/docs?projectId=p1": () => ({ json: { ok: true, data: [{ published_at: null }] } }),
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${input}`;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ key, body, auth: new Headers(init.headers).get("Authorization") });
    const res = handlers[key]?.(body) ?? { status: 404, json: { ok: false } };
    return new Response(JSON.stringify(res.json), { status: res.status ?? 200 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("SiteSettingsPage", () => {
  it.each([
    ["Publish site", { published_at: "2026-01-01" }, "Site published.", "Failed to update publish state."],
    ["switch:AI features", { ai_enabled: 1 }, "AI features enabled.", "Failed to update AI setting."],
    ["switch:Home document", { home_doc_id: "d1" }, "Home document created.", "Failed to update home document setting."],
    ["switch:Graph view", { graph_enabled: 0 }, "Graph view disabled.", "Failed to update graph view setting."],
    ["switch:Show graph view on published site", { published_graph_enabled: 1 }, "Graph visible on public site.", "Failed to update setting."],
  ])("saves and reports %s", async (control, row, success, failure) => {
    renderPage();
    const find = () => control.startsWith("switch:")
      ? screen.findByRole("switch", { name: new RegExp(`^${control.slice(7)}`) })
      : screen.findByRole("button", { name: control });

    handlers["PATCH /api/projects/p1"] = () => ({ status: 500, json: { ok: false } });
    await userEvent.click(await find());
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: failure, variant: "destructive" }));

    handlers["PATCH /api/projects/p1"] = () => { throw new Error("offline"); };
    await userEvent.click(await find());
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Could not connect to the server.", variant: "destructive" }));

    handlers["PATCH /api/projects/p1"] = () => ({ json: patched(row) });
    await userEvent.click(await find());
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: success }));
    expect(lastCall("PATCH /api/projects/p1")).toMatchObject({ auth: expect.stringMatching(/^Bearer /) });
  });

  it("changes the changelog mode and AI summary type from their selects", async () => {
    handlers["GET /api/projects/p1"] = () => ({ json: { ok: true, data: { ...project, ai_enabled: 1 } } });
    handlers["PATCH /api/projects/p1"] = () => ({ json: patched({ ai_enabled: 1 }) });
    renderPage();
    await userEvent.click(await screen.findByRole("combobox", { name: "Save changelog mode" }));
    await userEvent.click(await screen.findByRole("option", { name: "Enforced" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Changelog setting updated." }));
    expect(lastCall("PATCH /api/projects/p1")?.body).toEqual({ changelogMode: "enforced" });

    await userEvent.click(screen.getByRole("combobox", { name: "AI summarisation type" }));
    await userEvent.click(await screen.findByRole("option", { name: "Automatic" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "AI summarisation type updated." }));
    expect(lastCall("PATCH /api/projects/p1")?.body).toEqual({ aiSummarizationType: "automatic" });
  });

  it("saves only named tag colour rules", async () => {
    handlers["PATCH /api/projects/p1"] = () => ({ json: patched({}) });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: /tag colours/i }));
    await userEvent.type(screen.getByLabelText("Tag 1 name"), " guide ");
    await userEvent.click(screen.getByRole("button", { name: "Add another tag" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Tag colours saved." }));
    expect(lastCall("PATCH /api/projects/p1")?.body).toEqual({ graphTagColors: [{ tag: "guide", color: "#6366f1" }] });
  });

  it("saves the name and explains a taken custom link", async () => {
    handlers["PATCH /api/projects/p1"] = body => {
      const b = body as { name?: string };
      return b.name ? { json: patched({ name: b.name }) } : { status: 409, json: { ok: false } };
    };
    renderPage();
    const name = await screen.findByLabelText("Name");
    await userEvent.type(name, " 2{Enter}");
    await waitFor(() => expect(lastCall("PATCH /api/projects/p1")?.body).toEqual({ name: "Handbook 2" }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    // The admin sections survive a PATCH response, which carries no role.
    expect(screen.getByRole("heading", { name: "Members" })).toBeInTheDocument();

    await userEvent.type(screen.getByPlaceholderText("my-site"), "taken{Enter}");
    expect(await screen.findByText("This URL is already taken.")).toBeInTheDocument();
  });

  it("lists members, changes a role and removes a member or an invite", async () => {
    handlers["PATCH /api/projects/p1/members/u2"] = () => ({ json: { ok: true, data: alice } });
    handlers["DELETE /api/projects/p1/members/u2"] = () => ({ json: { ok: true } });
    handlers["DELETE /api/projects/p1/members/u3"] = () => ({ json: { ok: true } });
    renderPage();
    const members = (await screen.findByText("alice@x.com")).closest<HTMLElement>("#members")!;
    expect(within(members).getByText("(you)")).toBeInTheDocument();
    expect(within(members).getByText("Pending")).toBeInTheDocument();

    await userEvent.click(within(members).getByRole("combobox", { name: "Role for Alice" }));
    expect((await screen.findAllByRole("option")).map(o => o.textContent)).toEqual(["Limited", "Viewer", "Editor", "Admin"]);
    await userEvent.click(screen.getByRole("option", { name: "Viewer" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Alice's role updated to Viewer." }));

    await userEvent.click(within(members).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Alice removed." }));
    await userEvent.click(within(members).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Invite to pat@x.com cancelled." }));
    expect(screen.queryByText("alice@x.com")).not.toBeInTheDocument();
  });

  it("copies and revokes an invite link and revokes an API key", async () => {
    const user = userEvent.setup();
    handlers["DELETE /api/projects/p1/invite-links/l1"] = () => ({ json: { ok: true } });
    handlers["DELETE /api/projects/p1/api-keys/k1"] = () => ({ json: { ok: true } });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Copy" }));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/invite/l1`);

    const links = screen.getByRole("button", { name: "Copied" }).parentElement!;
    await user.click(within(links).getByRole("button", { name: "Revoke" }));
    expect(await screen.findByText("No invite links yet")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Revoke" }));
    const dialog = await screen.findByRole("alertdialog", { name: 'Revoke "CI bot"?' });
    await user.click(within(dialog).getByRole("button", { name: "Revoke key" }));
    expect(await screen.findByText("No API keys yet")).toBeInTheDocument();
  });

  it("creates an API key and reveals its secret once", async () => {
    const user = userEvent.setup();
    handlers["POST /api/projects/p1/api-keys"] = () => ({ json: { ok: true, data: { id: "k2", name: "New", keyPrefix: "annx_cd", scope: "read", canInvite: false, createdAt: "", lastUsedAt: null, expiresAt: null, secret: "annx_secret" } } });
    renderPage();
    await user.click(await screen.findByRole("button", { name: "New key" }));
    await user.type(screen.getByLabelText("Name", { selector: "#new-key-name" }), "New");
    await user.click(screen.getByRole("button", { name: "Create key" }));
    const reveal = await screen.findByRole("dialog", { name: "Copy your API key" });
    expect(within(reveal).getByRole("textbox")).toHaveValue("annx_secret");
    await user.click(within(reveal).getByRole("button", { name: "Copy" }));
    expect(await within(reveal).findByRole("button", { name: "Copied" })).toBeInTheDocument();
    await user.click(within(reveal).getByRole("button", { name: "Done" }));
    expect(screen.getByText("2 keys")).toBeInTheDocument();
  });

  it("uploads, previews and removes a wordmark, and rejects a wrong file type", async () => {
    handlers["POST /api/projects/p1/logo/wide"] = () => ({ json: patched({ logo_wide_updated_at: "v1" }) });
    handlers["DELETE /api/projects/p1/logo/wide"] = () => ({ json: patched({}) });
    handlers["GET /api/projects/p1/logo/wide?v=v1"] = () => ({ json: {} });
    renderPage();
    const row = (await screen.findByText("Wordmark")).parentElement!.parentElement!.parentElement!;
    const input = row.querySelector<HTMLInputElement>("input[type=file]")!;

    await userEvent.setup({ applyAccept: false }).upload(input, new File(["x"], "a.txt", { type: "text/plain" }));
    expect(await screen.findByText("Invalid file type. Allowed: JPEG, PNG, WebP, GIF.")).toBeInTheDocument();

    await userEvent.upload(input, new File(["x"], "logo.png", { type: "image/png" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Wordmark uploaded." }));
    expect((lastCall("POST /api/projects/p1/logo/wide")!.body as FormData).get("file")).toMatchObject({ name: "logo.png", type: "image/png" });
    expect(await within(row).findByRole("img", { name: "Handbook" })).toHaveAttribute("src", "blob:logo");
    expect(within(row).getByRole("button", { name: "Change" })).toBeInTheDocument();

    await userEvent.click(within(row).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Wordmark removed." }));
    expect(within(row).getByRole("button", { name: "Upload wordmark" })).toBeInTheDocument();
    expect(within(row).queryByRole("img")).not.toBeInTheDocument();
  });

  it("detaches the site from its organization after confirming", async () => {
    handlers["GET /api/projects/p1"] = () => ({ json: { ok: true, data: { ...project, organization_id: "o1", organization_name: "Acme" } } });
    handlers["DELETE /api/organizations/o1/projects/p1/attach"] = () => ({ json: { ok: true } });
    renderPage();
    await userEvent.click(await screen.findByRole("button", { name: "Detach" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Detach from Acme?" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Detach" }));
    await waitFor(() => expect(toastSpy).toHaveBeenLastCalledWith({ title: "Site detached from the organization." }));
    expect(screen.queryByText("Acme")).not.toBeInTheDocument();
  });

  it("lets a member leave, keeping a failure to show when the dialog is reopened", async () => {
    handlers["GET /api/projects/p1"] = () => ({ json: { ok: true, data: { ...project, role: "viewer" } } });
    handlers["GET /api/projects/p1/members"] = () => ({ status: 403, json: { ok: false } });
    renderPage();
    const leave = async () => {
      await userEvent.click(await screen.findByRole("button", { name: "Leave site" }));
      return screen.findByRole("alertdialog", { name: 'Leave "Handbook"?' });
    };
    await userEvent.click(within(await leave()).getByRole("button", { name: "Yes, leave" }));
    await waitFor(() => expect(lastCall("DELETE /api/projects/p1/members/me")).toBeTruthy());

    handlers["DELETE /api/projects/p1/members/me"] = () => ({ json: { ok: true } });
    const reopened = await leave();
    expect(within(reopened).getByText("Failed to leave site.")).toBeInTheDocument();
    await userEvent.click(within(reopened).getByRole("button", { name: "Yes, leave" }));
    expect(await screen.findByText("DASHBOARD")).toBeInTheDocument();
  });
});
