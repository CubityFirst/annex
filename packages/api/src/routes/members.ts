import { findUserByEmail, inviteeNotFoundResponse } from "../account/identity";
import { okResponse, errorResponse, Errors, ROLE_RANK, type Role, type Member } from "../lib";
import type { Env } from "../index";
import { resolveRole } from "../lib/access";
import type { Session } from "../lib";
import { resolvePersonalPlan, type InkRingStyle, type PersonalPlan, type PlanRow } from "../account/plan";

const VALID_ROLES: Role[] = ["limited", "viewer", "editor", "admin", "owner"];

interface MemberRow {
  id: string; project_id: string; user_id: string; email: string; name: string;
  role: Role; invited_by: string; created_at: string; accepted: number;
}

// Plan columns for a member list, LEFT JOINed onto the membership table (alias
// `m`) so the whole list is one read with one bound value. Don't look members
// up with an IN() list: D1 refuses more than 100 bound values, which broke
// every list past 100 members. A member with no satellite row gets NULLs, which
// resolvePersonalPlan treats as free/defaults.
export const MEMBER_PLAN_COLUMNS = `
  b.granted_plan, b.granted_plan_expires_at, b.granted_plan_started_at,
  b.personal_plan, b.personal_plan_status, b.personal_plan_started_at, b.personal_plan_cancel_at,
  p.personal_plan_style, p.personal_presence_color, p.personal_crit_sparkles`;
export const MEMBER_PLAN_JOINS = `
  LEFT JOIN user_billing b ON b.user_id = m.user_id
  LEFT JOIN user_preferences p ON p.user_id = m.user_id`;

// The only plan details a member list exposes: the resolved plan and the
// chosen ring style, for each supporter's avatar.
export function memberPlanFields(row: PlanRow): { personalPlan: PersonalPlan; personalPlanStyle: InkRingStyle | null } {
  const { plan, style } = resolvePersonalPlan(row);
  return { personalPlan: plan, personalPlanStyle: style };
}

export async function handleMembers(
  request: Request,
  env: Env,
  user: Session,
  url: URL,
): Promise<Response> {
  // URL pattern: /projects/:projectId/members[/:userId]
  const match = url.pathname.match(/^\/projects\/([^/]+)\/members\/?([^/]*)$/);
  if (!match) return errorResponse(Errors.NOT_FOUND);
  const projectId = match[1];
  const targetUserId = match[2] || null;

  const callerRole = await resolveRole(env.DB, projectId, user.userId);
  if (callerRole === null) return errorResponse(Errors.NOT_FOUND);

  // GET /projects/:id/members - admin/owner can list
  if (!targetUserId && request.method === "GET") {
    if (ROLE_RANK[callerRole] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);

    const rows = await env.DB.prepare(
      `SELECT m.*, ${MEMBER_PLAN_COLUMNS}
         FROM project_members m ${MEMBER_PLAN_JOINS}
        WHERE m.project_id = ? ORDER BY m.created_at ASC`,
    ).bind(projectId).all<MemberRow & PlanRow>();

    return okResponse(rows.results.map(r => ({
      id: r.id,
      projectId: r.project_id,
      userId: r.user_id,
      email: r.email,
      name: r.name,
      role: r.role,
      accepted: r.accepted === 1,
      invitedBy: r.invited_by,
      createdAt: r.created_at,
      ...memberPlanFields(r),
    })));
  }

  // POST /projects/:id/members - admin/owner can invite
  if (!targetUserId && request.method === "POST") {
    if (ROLE_RANK[callerRole] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);

    const body = await request.json<{ email: string; role: Role }>();
    if (!body.email || !body.role) return errorResponse(Errors.BAD_REQUEST);
    if (!VALID_ROLES.includes(body.role) || body.role === "owner") return errorResponse(Errors.BAD_REQUEST);
    // Admins cannot grant admin or above - same rule as PATCH and invite links,
    // otherwise an admin could mint a second admin account that only the owner
    // can remove.
    if (callerRole === "admin" && ROLE_RANK[body.role] >= ROLE_RANK["admin"]) {
      return errorResponse(Errors.FORBIDDEN);
    }

    // Per-user rate limit on the email→user lookup. The auth worker enforces
    // a coarser IP-keyed limit; this one stops any single account from
    // scraping the email map even from many IPs.
    const { success } = await env.RATE_LIMITER_INVITE_LOOKUP.limit({ key: user.userId });
    if (!success) return errorResponse(Errors.RATE_LIMITED);

    // Look the person up on the identity service (they may never have used
    // Annex yet); findUserByEmail mirrors them so the member row has a user.
    const invitee = await findUserByEmail(env, String(body.email));
    if (!invitee || "unverified" in invitee) return inviteeNotFoundResponse(invitee);
    const { id: inviteeId, email: inviteeEmail, name: inviteeName } = invitee;

    // Check if already a member (covers the owner case too)
    const existing = await env.DB.prepare("SELECT id FROM project_members WHERE project_id = ? AND user_id = ?")
      .bind(projectId, inviteeId).first();
    if (existing) return errorResponse(Errors.CONFLICT);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
    ).bind(id, projectId, inviteeId, inviteeEmail, inviteeName, body.role, user.userId, now).run();

    return okResponse({ id, projectId, userId: inviteeId, email: inviteeEmail, name: inviteeName, role: body.role, accepted: false, invitedBy: user.userId, createdAt: now }, 201);
  }

  // PATCH /projects/:id/members/:userId - admin/owner can change roles
  if (targetUserId && request.method === "PATCH") {
    if (ROLE_RANK[callerRole] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);

    const body = await request.json<{ role: Role }>();
    if (!body.role || !VALID_ROLES.includes(body.role) || body.role === "owner") return errorResponse(Errors.BAD_REQUEST);

    const row = await env.DB.prepare("SELECT id, role FROM project_members WHERE project_id = ? AND user_id = ?")
      .bind(projectId, targetUserId).first<{ id: string; role: Role }>();
    if (!row) return errorResponse(Errors.NOT_FOUND);
    if (row.role === "owner") return errorResponse(Errors.FORBIDDEN);

    // Admins cannot promote to admin or above
    if (callerRole === "admin" && ROLE_RANK[body.role] >= ROLE_RANK["admin"]) {
      return errorResponse(Errors.FORBIDDEN);
    }
    // Admins cannot change another admin's role
    if (callerRole === "admin" && ROLE_RANK[row.role] >= ROLE_RANK["admin"]) {
      return errorResponse(Errors.FORBIDDEN);
    }

    const stmts = [
      env.DB.prepare("UPDATE project_members SET role = ? WHERE project_id = ? AND user_id = ?")
        .bind(body.role, projectId, targetUserId),
    ];
    // Promotion to editor or above makes any per-doc share inert (project-wide
    // access supersedes it). Drop the rows so the share dialog doesn't show
    // them and so a future demotion doesn't silently re-grant old access.
    if (ROLE_RANK[body.role] >= ROLE_RANK["editor"]) {
      stmts.push(env.DB.prepare("DELETE FROM doc_shares WHERE project_id = ? AND user_id = ?")
        .bind(projectId, targetUserId));
    }
    await env.DB.batch(stmts);

    const updated = await env.DB.prepare("SELECT * FROM project_members WHERE project_id = ? AND user_id = ?")
      .bind(projectId, targetUserId).first<MemberRow>();
    if (!updated) return errorResponse(Errors.NOT_FOUND);

    return okResponse({
      id: updated.id, projectId: updated.project_id, userId: updated.user_id,
      email: updated.email, name: updated.name, role: updated.role,
      invitedBy: updated.invited_by, createdAt: updated.created_at,
    });
  }

  // DELETE /projects/:id/members/:userId - admin/owner can remove; any non-owner can remove themselves
  if (targetUserId && request.method === "DELETE") {
    const isSelf = targetUserId === user.userId;

    if (isSelf) {
      // Allow any member to leave, except the owner
      if (callerRole === "owner") return errorResponse(Errors.FORBIDDEN);
      await removeMember(env, projectId, targetUserId);
      return okResponse({ deleted: true });
    }

    if (ROLE_RANK[callerRole] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);

    const row = await env.DB.prepare("SELECT id, role FROM project_members WHERE project_id = ? AND user_id = ?")
      .bind(projectId, targetUserId).first<{ id: string; role: Role }>();
    if (!row) return errorResponse(Errors.NOT_FOUND);
    if (row.role === "owner") return errorResponse(Errors.FORBIDDEN);

    // Admins cannot remove other admins
    if (callerRole === "admin" && ROLE_RANK[row.role] >= ROLE_RANK["admin"]) {
      return errorResponse(Errors.FORBIDDEN);
    }

    await removeMember(env, projectId, targetUserId);

    return okResponse({ deleted: true });
  }

  return errorResponse(Errors.NOT_FOUND);
}

// Removing a member must also drop their per-doc shares: doc_shares only
// cascades from docs, so a leftover edit share would keep granting edit access
// to someone who still reaches the site another way (org viewer, re-invite as
// limited/viewer) - and stay invisible in the shares UI, which joins members.
export async function removeMember(env: Env, projectId: string, userId: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM doc_shares WHERE project_id = ? AND user_id = ?").bind(projectId, userId),
    env.DB.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").bind(projectId, userId),
  ]);
}
