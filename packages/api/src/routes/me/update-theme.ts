import { requireAuthenticatedSession } from "../../account/requestSession";
import { okResponse, errorResponse, Errors } from "../../lib";
import { isThemeMode, isHexColor } from "../../account/theme";
import { savePreferences } from "../../account/preferences";
import type { Env } from "../../index";

// Sets the user's site theme (dark / light / custom). Available to any
// authenticated user - callers are responsible for Flagship flag gating.
//
// `customColor` is only persisted for the 'custom' mode; any other mode nulls
// it so a stale colour doesn't linger and re-apply if the user flips back to
// custom later. Both columns are written every time (single radio on the UI).
export async function handleUpdateTheme(request: Request, env: Env): Promise<Response> {
  const session = await requireAuthenticatedSession(request, env);
  if (session instanceof Response) return session;

  const body = await request.json<{ theme?: unknown; customColor?: unknown }>();

  if (!isThemeMode(body.theme)) return errorResponse(Errors.BAD_REQUEST);

  let customColor: string | null = null;
  if (body.theme === "custom") {
    if (!isHexColor(body.customColor)) return errorResponse(Errors.BAD_REQUEST);
    customColor = body.customColor.toLowerCase();
  }

  await savePreferences(env.DB, session.userId, { theme_mode: body.theme, theme_custom_color: customColor });

  return okResponse({ theme: body.theme, customColor });
}
