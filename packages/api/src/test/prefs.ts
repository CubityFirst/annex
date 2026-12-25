// Shared setup for the routes/me/update-* handler tests: signed-in non-admins,
// a plan row, a stub D1 and a JSON request.
import { vi } from "vitest";
import type { Env } from "../index";
import type { PlanRow } from "../account/plan";

export const mockSession = { userId: "user-1", email: "test@example.com", expiresAt: Date.now() + 3600_000 };

export const inkSession = { ...mockSession, personalPlan: "ink" as const };
export const freeSession = { ...mockSession, personalPlan: "free" as const };

export const FREE_PLAN_ROW: PlanRow = {
  granted_plan: null,
  granted_plan_expires_at: null,
  granted_plan_started_at: null,
  personal_plan: null,
  personal_plan_status: null,
  personal_plan_started_at: null,
  personal_plan_cancel_at: null,
  personal_plan_style: null,
  personal_presence_color: null,
  personal_crit_sparkles: null,
};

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
