import { describe, it, expect, vi, beforeEach } from "vitest";
import { handleUpdateReadingFont } from "./update-reading-font";
import { jsonReq, mockSession, prefsEnv } from "../../test/prefs";

vi.mock("../../account/requestSession", () => ({
  requireAuthenticatedSession: vi.fn(),
}));

import { requireAuthenticatedSession } from "../../account/requestSession";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAuthenticatedSession).mockResolvedValue(mockSession);
});

describe("handleUpdateReadingFont", () => {
  it("returns 401 when session is invalid", async () => {
    vi.mocked(requireAuthenticatedSession).mockResolvedValue(
      Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }),
    );
    const { env } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ readingFont: "mono" }), env);
    expect(res.status).toBe(401);
  });

  it("rejects empty body", async () => {
    const { env, prepare } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({}), env);
    expect(res.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects bogus readingFont value", async () => {
    const { env, prepare } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ readingFont: "comic-sans" }), env);
    expect(res.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects bogus editingFont value", async () => {
    const { env, prepare } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ editingFont: "papyrus" }), env);
    expect(res.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("writes valid readingFont and returns echo", async () => {
    const { env, prepare, run, bind } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ readingFont: "dyslexic" }), env);
    expect(res.status).toBe(200);
    const json = await res.json() as { ok: boolean; data: { readingFont: string | null } };
    expect(json.ok).toBe(true);
    expect(json.data.readingFont).toBe("dyslexic");
    expect(prepare).toHaveBeenCalledWith(expect.stringContaining("reading_font"));
    // user_id leads (UPSERT key), then the column values
    expect(bind).toHaveBeenCalledWith("user-1", "dyslexic");
    expect(run).toHaveBeenCalledOnce();
  });

  it("writes uiFont when present", async () => {
    const { env, prepare, bind } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ uiFont: "dyslexic" }), env);
    expect(res.status).toBe(200);
    expect(prepare.mock.calls[0]?.[0]).toContain("ui_font");
    expect(bind).toHaveBeenCalledWith("user-1", "dyslexic");
  });

  it("rejects bogus uiFont value", async () => {
    const { env, prepare } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ uiFont: "wingdings" }), env);
    expect(res.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("writes all three fields together", async () => {
    const { env, prepare, bind } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ readingFont: "sans", editingFont: "mono", uiFont: "dyslexic" }), env);
    expect(res.status).toBe(200);
    const sql = prepare.mock.calls[0]?.[0] as string;
    for (const column of ["reading_font", "editing_font", "ui_font"]) expect(sql).toContain(column);
    expect(bind).toHaveBeenCalledWith("user-1", "sans", "mono", "dyslexic");
  });

  it("treats null as a reset (NULL on the row)", async () => {
    const { env, bind } = prefsEnv();
    const res = await handleUpdateReadingFont(jsonReq({ readingFont: null }), env);
    expect(res.status).toBe(200);
    expect(bind).toHaveBeenCalledWith("user-1", null);
  });
});
