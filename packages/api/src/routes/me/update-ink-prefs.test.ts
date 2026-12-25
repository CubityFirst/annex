import { describe, it, expect, vi, beforeEach } from "vitest";
import { handleUpdateInkPrefs } from "./update-ink-prefs";

vi.mock("../../account/requestSession", () => ({
  requireAuthenticatedSession: vi.fn(),
}));

import { requireAuthenticatedSession } from "../../account/requestSession";

const inkSession = { userId: "user-1", email: "test@example.com", expiresAt: Date.now() + 3600_000, personalPlan: "ink" as const };
const freeSession = { ...inkSession, personalPlan: "free" as const };

function makeEnv() {
  const run = vi.fn().mockResolvedValue({});
  const bind = vi.fn().mockReturnValue({ run });
  const prepare = vi.fn().mockReturnValue({ bind });
  return { env: { DB: { prepare } } as unknown as Parameters<typeof handleUpdateInkPrefs>[1], prepare, bind, run };
}

function req(body: unknown) {
  return new Request("http://localhost/update-ink-prefs", {
    method: "POST",
    headers: { Authorization: "Bearer t", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAuthenticatedSession).mockResolvedValue(inkSession);
});

describe("handleUpdateInkPrefs", () => {
  it("returns 401 when the session is invalid", async () => {
    vi.mocked(requireAuthenticatedSession).mockResolvedValue(
      Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }),
    );
    const { env } = makeEnv();
    const res = await handleUpdateInkPrefs(req({ style: "aurora" }), env);
    expect(res.status).toBe(401);
  });

  it("rejects an empty body", async () => {
    const { env, prepare } = makeEnv();
    const res = await handleUpdateInkPrefs(req({}), env);
    expect(res.status).toBe(400);
    expect(prepare).not.toHaveBeenCalled();
  });

  it("rejects a bogus ring style", async () => {
    const { env } = makeEnv();
    const res = await handleUpdateInkPrefs(req({ style: "rainbow" }), env);
    expect(res.status).toBe(400);
  });

  it("rejects a non-hex presence colour", async () => {
    const { env } = makeEnv();
    const res = await handleUpdateInkPrefs(req({ presenceColor: "red" }), env);
    expect(res.status).toBe(400);
  });

  it("rejects a non-boolean critSparkles", async () => {
    const { env } = makeEnv();
    const res = await handleUpdateInkPrefs(req({ critSparkles: "yes" }), env);
    expect(res.status).toBe(400);
  });

  it("returns 403 for a free (non-Ink) user", async () => {
    vi.mocked(requireAuthenticatedSession).mockResolvedValue(freeSession);
    const { env, run } = makeEnv();
    const res = await handleUpdateInkPrefs(req({ style: "aurora" }), env);
    expect(res.status).toBe(403);
    expect(run).not.toHaveBeenCalled();
  });

  it("writes a valid style for an Ink user", async () => {
    const { env, run, bind } = makeEnv();
    const res = await handleUpdateInkPrefs(req({ style: "aurora" }), env);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: { style: string | null } };
    expect(json.data.style).toBe("aurora");
    expect(run).toHaveBeenCalledOnce();
    expect(bind).toHaveBeenLastCalledWith("user-1", "aurora");
  });

  it("answers with the session's values for the fields it didn't touch", async () => {
    vi.mocked(requireAuthenticatedSession).mockResolvedValue({
      ...inkSession, personalPlanStyle: "aurora", personalPresenceColor: "#112233", personalCritSparkles: false,
    });
    const { env } = makeEnv();
    const res = await handleUpdateInkPrefs(req({ style: null }), env);
    expect(await res.json()).toEqual({ ok: true, data: { style: null, presenceColor: "#112233", critSparkles: false } });
  });

  it("persists critSparkles as 0/1", async () => {
    const { env, bind } = makeEnv();
    await handleUpdateInkPrefs(req({ critSparkles: false }), env);
    expect(bind).toHaveBeenLastCalledWith("user-1", 0);
  });

  it("writes all three prefs together", async () => {
    const { env, bind } = makeEnv();
    const res = await handleUpdateInkPrefs(
      req({ style: "ember", presenceColor: "#aabbcc", critSparkles: true }),
      env,
    );
    expect(res.status).toBe(200);
    expect(bind).toHaveBeenLastCalledWith("user-1", "ember", "#aabbcc", 1);
  });
});
