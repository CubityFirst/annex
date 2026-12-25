// Shared setup for the routes/me/update-* handler tests: signed-in non-admins,
// a stub D1 and a JSON request.
import { vi } from "vitest";
import type { Env } from "../index";

export const mockSession = { userId: "user-1", email: "test@example.com", expiresAt: Date.now() + 3600_000 };

export const inkSession = { ...mockSession, personalPlan: "ink" as const };
export const freeSession = { ...mockSession, personalPlan: "free" as const };

export function prefsEnv() {
  const run = vi.fn().mockResolvedValue({});
  const bind = vi.fn().mockReturnValue({ run });
  const prepare = vi.fn().mockReturnValue({ bind });
  return { env: { DB: { prepare } } as unknown as Env, prepare, bind, run };
}

export function jsonReq(body: unknown) {
  return new Request("http://localhost/", {
    method: "POST",
    headers: { Authorization: "Bearer t", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
