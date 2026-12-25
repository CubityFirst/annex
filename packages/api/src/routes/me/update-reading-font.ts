import { requireAuthenticatedSession } from "../../account/requestSession";
import { okResponse, errorResponse, Errors } from "../../lib";
import { isFontChoice } from "../../account/fonts";
import { savePreferences, type PreferenceValues } from "../../account/preferences";
import type { Env } from "../../index";

// Patch the user's font choices for reading, editing and the interface. All
// fields are optional in the body; pass `null` to reset to the default
// (NULL on the row → frontend falls back to the default sans stack).
//
// Unlike update-ink-prefs, this is NOT gated on the Ink plan - OpenDyslexic
// in particular is an accessibility feature, so every user can pick it.
export async function handleUpdateReadingFont(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const session = await requireAuthenticatedSession(request, env, ctx);
  if (session instanceof Response) return session;

  const body = await request.json<{ readingFont?: string | null; editingFont?: string | null; uiFont?: string | null }>();

  if (!("readingFont" in body) && !("editingFont" in body) && !("uiFont" in body)) return errorResponse(Errors.BAD_REQUEST);

  if ("readingFont" in body && body.readingFont !== null && !isFontChoice(body.readingFont)) {
    return errorResponse(Errors.BAD_REQUEST);
  }
  if ("editingFont" in body && body.editingFont !== null && !isFontChoice(body.editingFont)) {
    return errorResponse(Errors.BAD_REQUEST);
  }
  if ("uiFont" in body && body.uiFont !== null && !isFontChoice(body.uiFont)) {
    return errorResponse(Errors.BAD_REQUEST);
  }

  const prefs: PreferenceValues = {};
  if ("readingFont" in body) prefs.reading_font = body.readingFont ?? null;
  if ("editingFont" in body) prefs.editing_font = body.editingFont ?? null;
  if ("uiFont" in body) prefs.ui_font = body.uiFont ?? null;
  await savePreferences(env.DB, session.userId, prefs);

  return okResponse({
    readingFont: "readingFont" in body ? (body.readingFont ?? null) : undefined,
    editingFont: "editingFont" in body ? (body.editingFont ?? null) : undefined,
    uiFont: "uiFont" in body ? (body.uiFont ?? null) : undefined,
  });
}
