import { describe, it, expect, vi, beforeEach } from "vitest";
import { handleUpdateTheme } from "./update-theme";
import { jsonReq, mockSession, prefsEnv } from "../../test/prefs";

vi.mock("../../account/requestSession", () => ({
  requireAuthenticatedSession: vi.fn(),
}));

import { requireAuthenticatedSession } from "../../account/requestSession";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAuthenticatedSession).mockResolvedValue(mockSession);
});

describe("handleUpdateTheme", () => {
  it("returns 401 when the session is invalid", async () => {
    vi.mocked(requireAuthenticatedSession).mockResolvedValue(
      Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }),
    );
    const { env } = prefsEnv();
    expect((await handleUpdateTheme(jsonReq({ theme: "dark" }), env)).status).toBe(401);
  });

  it("rejects a missing / unknown theme", async () => {
    const { env, prepare } = prefsEnv();
    expect((await handleUpdateTheme(jsonReq({}), env)).status).toBe(400);
    expect((await handleUpdateTheme(jsonReq({ theme: "solarized" }), env)).status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects custom without a valid #rrggbb colour", async () => {
    const { env, prepare } = prefsEnv();
    expect((await handleUpdateTheme(jsonReq({ theme: "custom" }), env)).status).toBe(400);
    expect((await handleUpdateTheme(jsonReq({ theme: "custom", customColor: "teal" }), env)).status).toBe(400);
    expect((await handleUpdateTheme(jsonReq({ theme: "custom", customColor: "#abc" }), env)).status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("writes dark and nulls the custom colour", async () => {
    const { env, prepare, bind, run } = prefsEnv();
    const res = await handleUpdateTheme(jsonReq({ theme: "dark" }), env);
    expect(res.status).toBe(200);
    const json = await res.json() as { ok: boolean; data: { theme: string; customColor: string | null } };
    expect(json.ok).toBe(true);
    expect(json.data).toEqual({ theme: "dark", customColor: null });
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining("theme_mode"));
    expect(bind).toHaveBeenCalledWith("user-1", "dark", null);
    expect(run).toHaveBeenCalledOnce();
  });

  it("writes light and ignores any supplied colour", async () => {
    const { env, bind } = prefsEnv();
    const res = await handleUpdateTheme(jsonReq({ theme: "light", customColor: "#2e7d6b" }), env);
    expect(res.status).toBe(200);
    expect(bind).toHaveBeenCalledWith("user-1", "light", null);
  });

  it("writes custom with a normalised (lower-cased) colour", async () => {
    const { env, bind } = prefsEnv();
    const res = await handleUpdateTheme(jsonReq({ theme: "custom", customColor: "#2E7D6B" }), env);
    expect(res.status).toBe(200);
    const json = await res.json() as { data: { theme: string; customColor: string | null } };
    expect(json.data).toEqual({ theme: "custom", customColor: "#2e7d6b" });
    expect(bind).toHaveBeenCalledWith("user-1", "custom", "#2e7d6b");
  });
});
