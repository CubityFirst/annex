import { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Outlet } from "react-router-dom";
import { toast } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setToken, clearToken } from "@/lib/auth";
import { detectTimezoneGroup } from "@/lib/timezone";
import { UserSettingsPage } from "./UserSettingsPage";

// Long click-throughs; the default 5s is tight on a busy machine.
vi.setConfig({ testTimeout: 15_000 });
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() } }));

const me = {
  userId: "u1", name: "Mona Lisa", email: "mona@example.com", timezone: null as string | null, bio: "Hello" as string | null,
  handle: null as string | null, handleLocked: false, personalPlan: "ink" as "free" | "ink", personalPlanSince: null,
  personalPlanStatus: "active" as string | null, personalPlanCancelAt: null, personalPlanStyle: null as string | null,
  personalPresenceColor: null, personalCritSparkles: true,
};
const handbook = { id: "s1", name: "Handbook", vanitySlug: "book", logoSquareUpdatedAt: null, note: "Good read" };
const atlas = { id: "s2", name: "Atlas", vanitySlug: null, logoSquareUpdatedAt: "2026-01-01" };

type Reply = { status?: number; body?: unknown } | "network error";
let replies: Record<string, Reply>;
let requests: { key: string; auth: string | null; body: unknown }[];

const ok = (data?: unknown): Reply => ({ body: { ok: true, data } });
const refused = (status = 400, extra: object = {}): Reply => ({ status, body: { ok: false, ...extra } });
const bodies = (key: string) => requests.filter(r => r.key === key).map(r => r.body);

beforeEach(() => {
  setToken("t0ken");
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  requests = [];
  replies = { "GET /api/me": ok(me), "GET /api/me/favourite-sites": ok([handbook]), "GET /api/me/sessions": ok({ sessions: [] }) };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    requests.push({
      key,
      auth: new Headers(init.headers).get("Authorization"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
    });
    const reply = replies[key] ?? { status: 404, body: { ok: false } };
    if (reply === "network error") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }));
});

afterEach(() => {
  clearToken();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Stands in for DocsLayout, which owns the ink, font and theme values. */
function Layout() {
  const [ink, setInk] = useState<object>({ personalPlanStyle: null, personalPresenceColor: null, personalCritSparkles: true });
  const [fonts, setFonts] = useState<object>({ readingFont: "sans", editingFont: "sans", uiFont: "sans" });
  const [theme, setTheme] = useState<{ mode: string; customColor?: string | null }>({ mode: "dark", customColor: null });
  return (
    <>
      <output data-testid="layout">{JSON.stringify({ ink, fonts, theme })}</output>
      <Outlet
        context={{
          currentUser: { id: "u1", name: me.name, isAdmin: true, ...ink },
          updateInkAppearance: (p: object) => setInk(v => ({ ...v, ...p })),
          ...fonts,
          updateFontAppearance: (p: object) => setFonts(v => ({ ...v, ...p })),
          theme: theme.mode, customColor: theme.customColor, customThemingEnabled: false,
          updateTheme: (p: object) => setTheme(v => ({ ...v, ...p })),
        }}
      />
    </>
  );
}
const layout = () => JSON.parse(screen.getByTestId("layout").textContent!);

function renderSettingsPage() {
  render(
    <MemoryRouter initialEntries={["/settings"]}>
      <TooltipProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/settings" element={<UserSettingsPage />} />
          </Route>
        </Routes>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

async function renderSettings() {
  renderSettingsPage();
  await screen.findByDisplayValue(me.email);
  await screen.findByRole("link", { name: "Handbook" });
  return userEvent.setup();
}

const failedSave = ["Couldn't save", { description: "Please try again in a moment." }] as const;
function expectError(title: string, options: object = {}) {
  return waitFor(() => expect(toast.error).toHaveBeenCalledWith(title, expect.objectContaining(options)));
}

function expectSuccess(title: string) {
  return waitFor(() => expect(vi.mocked(toast.success).mock.calls.map(call => call[0])).toContain(title));
}

describe("UserSettingsPage when favourites can't be loaded", () => {
  it.each<[string, Reply]>([["a dropped connection", "network error"], ["a server error", refused(500)]])("doesn't say there are none: %s", async (_name, reply) => {
    replies["GET /api/me/favourite-sites"] = reply;
    replies["GET /api/me/favourite-sites/search?q=atl"] = reply;
    renderSettingsPage();
    expect(await screen.findByText(/Couldn’t load your favourites/)).toBeInTheDocument();
    expect(screen.queryByText("No favourites yet")).toBeNull();
    await userEvent.type(screen.getByPlaceholderText("Search published sites to add…"), "atl");
    expect(await screen.findByText(/The search failed/)).toBeInTheDocument();
    expect(screen.queryByText("No matching sites.")).toBeNull();
  });
});

describe("UserSettingsPage", () => {
  it("loads the account with the session token", async () => {
    await renderSettings();
    expect(screen.getByLabelText("Display name")).toHaveValue("Mona Lisa");
    expect(requests.filter(r => r.key.includes("/api/me")).every(r => r.auth === "Bearer t0ken")).toBe(true);
    for (const name of ["Password, two-factor & passkeys", "Email & display name", "Signed-in devices"]) {
      expect(screen.getByRole("heading", { level: 3, name })).toBeInTheDocument();
    }
  });

  it("turns the timezone on and off", async () => {
    replies["PATCH /api/me"] = ok();
    const user = await renderSettings();
    const visible = screen.getByRole("switch", { name: "Show my timezone on my profile card" });
    expect(visible).not.toBeChecked();
    expect(screen.queryByLabelText("Timezone")).not.toBeInTheDocument();

    await user.click(visible);
    expect(visible).toBeChecked();
    expect(await screen.findByLabelText("Timezone")).toBeInTheDocument();
    await waitFor(() => expect(visible).toBeEnabled());
    await user.click(screen.getByRole("button", { name: "Auto-detect" }));
    await waitFor(() => expect(visible).toBeEnabled());
    await user.click(visible);
    expect(visible).not.toBeChecked();
    const detected = detectTimezoneGroup()!.iana;
    expect(bodies("PATCH /api/me")).toEqual([{ timezone: detected }, { timezone: detected }, { timezone: null }]);
  });

  it("says when a timezone save is refused or cannot be sent", async () => {
    replies["PATCH /api/me"] = refused();
    const user = await renderSettings();
    const visible = screen.getByRole("switch", { name: "Show my timezone on my profile card" });
    await user.click(visible);
    await expectError("Failed to update timezone");
    replies["PATCH /api/me"] = "network error";
    await waitFor(() => expect(visible).toBeEnabled());
    await user.click(visible);
    await expectError("Could not connect to the server.");
  });

  it("saves the ring style and sparkles, and puts them back when a save fails", async () => {
    replies["PATCH /api/me/ink-prefs"] = ok();
    const user = await renderSettings();
    await user.click(screen.getByRole("button", { name: "Customise appearance" }));
    const aurora = screen.getByRole("button", { name: "Aurora" });
    const sparkles = screen.getByRole("switch", { name: "Toggle dice crit sparkles" });

    await user.click(aurora);
    await waitFor(() => expect(sparkles).toBeEnabled());
    expect(aurora).toHaveAttribute("aria-pressed", "true");
    expect(layout().ink.personalPlanStyle).toBe("aurora");

    for (const failure of [refused(), "network error"] as Reply[]) {
      replies["PATCH /api/me/ink-prefs"] = failure;
      vi.mocked(toast.error).mockClear();
      await user.click(sparkles);
      await expectError(...failedSave);
      await waitFor(() => expect(sparkles).toBeEnabled());
      await user.click(screen.getByRole("button", { name: "Shimmer" }));
      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(sparkles).toBeEnabled());
      expect(sparkles).toBeChecked();
      expect(aurora).toHaveAttribute("aria-pressed", "true");
      expect(layout().ink).toEqual({ personalPlanStyle: "aurora", personalPresenceColor: null, personalCritSparkles: true });
    }
    expect(bodies("PATCH /api/me/ink-prefs").slice(0, 3)).toEqual([{ style: "aurora" }, { critSparkles: false }, { style: null }]);
  });

  it("saves and resets fonts, and puts them back when that fails", async () => {
    replies["PATCH /api/me/reading-font"] = ok();
    const user = await renderSettings();
    const pick = () => screen.getByRole("radio", { name: "Use OpenDyslexic for editing mode" });
    const reset = () => screen.getByRole("button", { name: "Reset to defaults" });

    await user.click(pick());
    await expectSuccess("Editing font updated");
    const picked = layout().fonts;
    expect(picked.editingFont).not.toBe("sans");

    for (const failure of [refused(), "network error"] as Reply[]) {
      replies["PATCH /api/me/reading-font"] = failure;
      vi.mocked(toast.error).mockClear();
      await waitFor(() => expect(reset()).toBeEnabled());
      await user.click(reset());
      await expectError("Couldn't reset", failedSave[1]);
      await waitFor(() => expect(reset()).toBeEnabled());
      await user.click(screen.getByRole("radio", { name: "Use OpenDyslexic for reading mode" }));
      await expectError(...failedSave);
      expect(layout().fonts).toEqual(picked);
    }

    replies["PATCH /api/me/reading-font"] = ok();
    await waitFor(() => expect(reset()).toBeEnabled());
    await user.click(reset());
    await expectSuccess("Fonts reset to defaults");
    expect(layout().fonts).toEqual({ readingFont: "sans", editingFont: "sans", uiFont: "sans" });
    expect(bodies("PATCH /api/me/reading-font").at(-1)).toEqual({ readingFont: null, editingFont: null, uiFont: null });
  });

  it("saves the theme and puts it back when that fails", async () => {
    replies["PATCH /api/me/theme"] = ok();
    const user = await renderSettings();
    const theme = within(screen.getByRole("group", { name: "Theme" }));
    await user.click(theme.getByRole("button", { name: "Light" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(layout().theme.mode).toBe("light");

    for (const failure of [refused(), "network error"] as Reply[]) {
      replies["PATCH /api/me/theme"] = failure;
      vi.mocked(toast.error).mockClear();
      await waitFor(() => expect(theme.getByRole("button", { name: "Custom" })).toBeEnabled());
      await user.click(theme.getByRole("button", { name: "Custom" }));
      await expectError(...failedSave);
      expect(layout().theme.mode).toBe("light");
    }
    expect(bodies("PATCH /api/me/theme")[0]).toEqual({ theme: "light" });
    expect(bodies("PATCH /api/me/theme")[1]).toEqual({ theme: "custom", customColor: expect.any(String) });
  });

  it("saves the bio", async () => {
    replies["PATCH /api/me/bio"] = ok({ bio: "New bio" });
    const user = await renderSettings();
    await user.click(screen.getByRole("button", { name: "Customise appearance" }));
    const bio = screen.getByLabelText("Bio");
    await user.clear(bio);
    await user.type(bio, "  New bio ");
    await user.click(screen.getByRole("button", { name: "Save bio" }));
    await waitFor(() => expect(bio).toHaveValue("New bio"));
    expect(bodies("PATCH /api/me/bio")).toEqual([{ bio: "New bio" }]);

    replies["PATCH /api/me/bio"] = refused();
    await user.type(bio, "!");
    await user.click(screen.getByRole("button", { name: "Save bio" }));
    await expectError("Failed to update bio");
    expect(bio).toHaveValue("New bio!");
  });

  it("claims, reports problems with, and turns off a profile link", async () => {
    replies["PATCH /api/me/handle"] = refused(409);
    const user = await renderSettings();
    const toggle = screen.getByRole("switch", { name: "Profile link" });
    await user.click(toggle);
    const username = screen.getByLabelText("Username");
    await user.type(username, "mona");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That username is taken.");

    replies["PATCH /api/me/handle"] = ok({ handle: "mona" });
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(await screen.findByRole("link", { name: /\/@mona$/ })).toBeInTheDocument();

    replies["PATCH /api/me/handle"] = ok({ handle: null });
    await user.click(toggle);
    const dialog = screen.getByRole("alertdialog", { name: "Turn off your profile link?" });
    expect(dialog).toHaveTextContent("/@mona will stop working");
    await user.click(within(dialog).getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(bodies("PATCH /api/me/handle")).toEqual([{ handle: "mona" }, { handle: "mona" }, { handle: null }]);
  });

  it("locks the username when the server says an admin locked it", async () => {
    replies["PATCH /api/me/handle"] = refused(403, { reason: "locked" });
    const user = await renderSettings();
    await user.click(screen.getByRole("switch", { name: "Profile link" }));
    await user.type(screen.getByLabelText("Username"), "mona");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    await expectError("Your profile link is locked by an admin.");
    expect(screen.getByText(/Managed by an Annex admin/)).toBeInTheDocument();
  });

  it("adds, annotates and removes favourite sites", async () => {
    replies["GET /api/me/favourite-sites/search?q=atl"] = ok([atlas]);
    replies["POST /api/me/favourite-sites/s2"] = ok();
    replies["PATCH /api/me/favourite-sites/s2"] = ok({ note: "Maps" });
    replies["DELETE /api/me/favourite-sites/s1"] = ok();
    const user = await renderSettings();
    expect(screen.getByLabelText("Note for Handbook")).toHaveValue("Good read");

    await user.type(screen.getByPlaceholderText("Search published sites to add…"), "atl");
    await user.click(await screen.findByRole("button", { name: "Add" }));
    expect(await screen.findByRole("link", { name: "Atlas" })).toHaveAttribute("href", "/s/s2");

    const note = screen.getByLabelText("Note for Atlas");
    await user.type(note, " Maps ");
    await user.click(screen.getByRole("button", { name: "Save note for Atlas" }));
    await waitFor(() => expect(note).toHaveValue("Maps"));
    expect(bodies("PATCH /api/me/favourite-sites/s2")).toEqual([{ note: "Maps" }]);

    await user.click(screen.getByRole("button", { name: "Remove Handbook from favourites" }));
    await waitFor(() => expect(screen.queryByRole("link", { name: "Handbook" })).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Remove Atlas from favourites" }));
    await expectError("Couldn't remove favourite");
  });

  it("removes the photo and says when billing cannot open", async () => {
    replies["DELETE /api/avatar?variant=dark"] = ok();
    replies["POST /api/billing/portal"] = refused(500);
    const user = await renderSettings();
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await user.click(screen.getByRole("button", { name: "Change photo" }));
    await user.click(await screen.findByRole("button", { name: "Remove photo" }));
    await expectSuccess("Avatar removed");

    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Manage subscription" }));
    await expectError("Couldn't open billing", failedSave[1]);
  });
});
