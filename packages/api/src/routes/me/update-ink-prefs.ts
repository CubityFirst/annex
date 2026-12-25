import { requireAuthenticatedSession } from "../../account/requestSession";
import { okResponse, errorResponse, Errors } from "../../lib";
import { isInkRingStyle } from "../../account/plan";
import { isHexColor } from "../../account/theme";
import { savePreferences, type PreferenceValues } from "../../account/preferences";
import type { Env } from "../../index";

// Patch Ink supporter cosmetic prefs: ring style, presence colour and crit
// sparkles. All fields are optional in the body; pass `null` to reset back to
// default (NULL on the row means "use the default" - see plan.ts).
//
// Gated on the session's plan (read from the database on this request), so
// expired-grant or canceled-paid users can't keep tweaking: hiding the UI
// alone wouldn't stop a user whose Ink ended since the page loaded.
export async function handleUpdateInkPrefs(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const session = await requireAuthenticatedSession(request, env, ctx);
  if (session instanceof Response) return session;

  const body = await request.json<{ style?: string | null; presenceColor?: string | null; critSparkles?: boolean | null }>();

  if (!("style" in body) && !("presenceColor" in body) && !("critSparkles" in body)) return errorResponse(Errors.BAD_REQUEST);

  if ("style" in body && body.style !== null && !isInkRingStyle(body.style)) {
    return errorResponse(Errors.BAD_REQUEST);
  }
  if ("presenceColor" in body && body.presenceColor !== null && !isHexColor(body.presenceColor)) {
    return errorResponse(Errors.BAD_REQUEST);
  }
  if ("critSparkles" in body && body.critSparkles !== null && typeof body.critSparkles !== "boolean") {
    return errorResponse(Errors.BAD_REQUEST);
  }

  if (session.personalPlan !== "ink") return errorResponse(Errors.FORBIDDEN);

  const prefs: PreferenceValues = {};
  if ("style" in body) prefs.personal_plan_style = body.style ?? null;
  if ("presenceColor" in body) prefs.personal_presence_color = body.presenceColor ?? null;
  // NULL means "use the default" (on). Persist 0/1 for explicit values.
  if ("critSparkles" in body) prefs.personal_crit_sparkles = body.critSparkles === null ? null : body.critSparkles ? 1 : 0;
  await savePreferences(env.DB, session.userId, prefs);

  return okResponse({
    style: "style" in body ? (body.style ?? null) : session.personalPlanStyle,
    presenceColor: "presenceColor" in body ? (body.presenceColor ?? null) : session.personalPresenceColor,
    critSparkles: "critSparkles" in body ? (body.critSparkles ?? true) : session.personalCritSparkles,
  });
}
