import { describe, it, expect, vi } from "vitest";
import { handleUserReport } from "./reports";
import { MAX_REPORT_NOTE_LENGTH } from "./public";
import { recordingD1 } from "../test/recordingD1";
import type { Env } from "../index";
import type { Session } from "../lib";

const SESSION = { userId: "user-reporter", email: "r@example.com" } as Session;

// Handler order: users-mirror target lookup (.first), then the report insert
// (.run).
function makeEnv(opts: { targetExists?: boolean; limiterSuccess?: boolean; hasLimiter?: boolean } = {}) {
  const { db, calls } = recordingD1(sql =>
    /FROM users/.test(sql) && (opts.targetExists ?? true) ? { id: "user-target" } : null);
  const limit = vi.fn().mockResolvedValue({ success: opts.limiterSuccess ?? true });
  const env = {
    DB: db,
    ...(opts.hasLimiter === false ? {} : { RATE_LIMITER_REPORT: { limit } }),
  } as unknown as Env;
  return { env, calls, limit };
}

function reportRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request("http://localhost/users/user-target/report", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("POST /users/:userId/report", () => {
  it("files a report attributed to the signed-in caller", async () => {
    const { env, calls, limit } = makeEnv();
    const res = await handleUserReport(
      reportRequest({ note: "  Harassing members in comments.  " }, { "CF-Connecting-IP": "203.0.113.9" }),
      env, SESSION, "user-target",
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true, data: { submitted: true } });

    // Limiter keyed by the reporting user, not the IP.
    expect(limit).toHaveBeenCalledWith({ key: "report:user:user-reporter" });
    expect(calls[0].sql).toContain("FROM users WHERE id = ?");
    expect(calls[0].binds).toEqual(["user-target"]);
    // Insert: trimmed note, reporter attribution, edge IP captured.
    expect(calls[1].sql).toContain("INSERT INTO user_reports");
    const [, reportedId, reporterId, ip, note] = calls[1].binds;
    expect(reportedId).toBe("user-target");
    expect(reporterId).toBe("user-reporter");
    expect(ip).toBe("203.0.113.9");
    expect(note).toBe("Harassing members in comments.");
  });

  it("400s when reporting yourself", async () => {
    const { env, calls } = makeEnv();
    const res = await handleUserReport(reportRequest({ note: "hm" }), env, SESSION, SESSION.userId);
    expect(res.status).toBe(400);
    expect(calls.length).toBe(0);
  });

  it("400s on a missing, empty, or oversized note", async () => {
    for (const body of [{}, { note: "   " }, { note: "x".repeat(MAX_REPORT_NOTE_LENGTH + 1) }]) {
      const { env, calls } = makeEnv();
      const res = await handleUserReport(reportRequest(body), env, SESSION, "user-target");
      expect(res.status).toBe(400);
      expect(calls.some(c => c.sql.includes("INSERT"))).toBe(false);
    }
  });

  it("404s when the reported user does not exist", async () => {
    const { env, calls } = makeEnv({ targetExists: false });
    const res = await handleUserReport(reportRequest({ note: "report" }), env, SESSION, "user-gone");
    expect(res.status).toBe(404);
    expect(calls.some(c => c.sql.includes("INSERT"))).toBe(false);
  });

  it("429s when the per-user limiter trips, before touching the DB", async () => {
    const { env, calls } = makeEnv({ limiterSuccess: false });
    const res = await handleUserReport(reportRequest({ note: "report" }), env, SESSION, "user-target");
    expect(res.status).toBe(429);
    expect(calls.length).toBe(0);
  });

  it("fails open when the limiter binding is absent (local dev)", async () => {
    const { env } = makeEnv({ hasLimiter: false });
    const res = await handleUserReport(reportRequest({ note: "report" }), env, SESSION, "user-target");
    expect(res.status).toBe(201);
  });
});
