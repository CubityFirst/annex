// The signed-in user's own Annex sessions (docs app):
//
//   GET  /me/sessions                -> { sessions } (current one flagged)
//   POST /me/sessions/revoke         -> { sessionId } ends one other session
//   POST /me/sessions/revoke-others  -> ends every session but this one
//
// Annex sessions outlive the identity service's (7 days, see
// account/session.ts), so this is how someone ends a session on a device they
// no longer trust without waiting for it to expire. "Sign out everywhere" on
// the identity service ends them all as well (sessionsValidAfter).

import { errorResponse, Errors, okResponse, type Session } from "../../lib";
import { listActiveSessions, revokeOtherSessions, revokeSessionById } from "../../account/session";
import type { Env } from "../../index";

export async function handleSessionsList(env: Env, session: Session): Promise<Response> {
  return okResponse({ sessions: await listActiveSessions(env.DB, session.userId, session.sid) });
}

export async function handleSessionsRevoke(request: Request, env: Env, session: Session): Promise<Response> {
  const body = await request.json<{ sessionId?: unknown }>().catch(() => null);
  const sessionId = body && typeof body.sessionId === "string" ? body.sessionId : "";
  if (!sessionId || sessionId.length > 64) return errorResponse(Errors.BAD_REQUEST);
  // Ending the session you're using is what sign-out is for (it also ends the
  // identity service's session); refusing it here keeps the two apart.
  if (sessionId === session.sid) return errorResponse(Errors.BAD_REQUEST);
  if (!(await revokeSessionById(env.DB, session.userId, sessionId))) return errorResponse(Errors.NOT_FOUND);
  return okResponse({});
}

export async function handleSessionsRevokeOthers(env: Env, session: Session): Promise<Response> {
  if (!session.sid) return errorResponse(Errors.BAD_REQUEST);
  return okResponse({ revoked: await revokeOtherSessions(env.DB, session.userId, session.sid) });
}
