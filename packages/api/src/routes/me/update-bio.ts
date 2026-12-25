import { requireAuthenticatedSession } from "../../account/requestSession";
import { okResponse, errorResponse, Errors } from "../../lib";
import { savePreferences } from "../../account/preferences";
import type { Env } from "../../index";

const MAX_BIO_LENGTH = 280;

// PATCH the supporter bio. Pass `null` (or empty/whitespace string) to clear.
//
// Gated on the session's plan (read from the database on this request), like
// update-ink-prefs: hiding the UI alone wouldn't stop a user whose Ink ended
// since the page loaded.
export async function handleUpdateBio(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const session = await requireAuthenticatedSession(request, env, ctx);
  if (session instanceof Response) return session;

  const body = await request.json<{ bio?: string | null }>();
  if (!("bio" in body)) return errorResponse(Errors.BAD_REQUEST);

  let normalized: string | null;
  if (body.bio === null) {
    normalized = null;
  } else if (typeof body.bio === "string") {
    const trimmed = body.bio.trim();
    if (trimmed.length === 0) {
      normalized = null;
    } else if (trimmed.length > MAX_BIO_LENGTH) {
      return errorResponse(Errors.BAD_REQUEST);
    } else {
      normalized = trimmed;
    }
  } else {
    return errorResponse(Errors.BAD_REQUEST);
  }

  if (session.personalPlan !== "ink") return errorResponse(Errors.FORBIDDEN);

  await savePreferences(env.DB, session.userId, { bio: normalized });

  return okResponse({ bio: normalized });
}
