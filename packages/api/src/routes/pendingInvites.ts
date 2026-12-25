import { okResponse, errorResponse, Errors, type Role, type Session } from "../lib";
import type { Env } from "../index";
import { removeMember } from "./members";

// A user's invitation inbox spans BOTH site (project) and org invites. The list
// is unioned and each item is tagged with `type` so the page can render and
// accept/decline either kind. Accept/decline disambiguate via ?type=org.

interface PendingProjectRow {
  id: string;
  project_id: string;
  role: Role;
  invited_by: string;
  created_at: string;
  project_name: string;
  project_description: string | null;
  inviter_name: string;
}

interface PendingOrgRow {
  id: string;
  organization_id: string;
  role: Role;
  invited_by: string;
  created_at: string;
  org_name: string;
  inviter_name: string;
}

export async function handlePendingInvites(
  request: Request,
  env: Env,
  user: Session,
  url: URL,
): Promise<Response> {
  // GET /pending-invites - site + org invites, merged, newest first.
  if (request.method === "GET" && url.pathname === "/pending-invites") {
    const [projectRes, orgRes] = await env.DB.batch([
      env.DB.prepare(
        `SELECT pm.id, pm.project_id, pm.role, pm.invited_by, pm.created_at,
                p.name as project_name, p.description as project_description,
                COALESCE(pm_inv.name, 'Unknown') as inviter_name
         FROM project_members pm
         JOIN projects p ON p.id = pm.project_id
         LEFT JOIN project_members pm_inv ON pm_inv.project_id = pm.project_id AND pm_inv.user_id = pm.invited_by AND pm_inv.accepted = 1
         WHERE pm.user_id = ? AND pm.accepted = 0`,
      ).bind(user.userId),
      env.DB.prepare(
        `SELECT om.id, om.organization_id, om.role, om.invited_by, om.created_at,
                o.name as org_name,
                COALESCE(om_inv.name, 'Unknown') as inviter_name
         FROM organization_members om
         JOIN organizations o ON o.id = om.organization_id
         LEFT JOIN organization_members om_inv ON om_inv.organization_id = om.organization_id AND om_inv.user_id = om.invited_by AND om_inv.accepted = 1
         WHERE om.user_id = ? AND om.accepted = 0`,
      ).bind(user.userId),
    ]);

    const projectRows = (projectRes as D1Result<PendingProjectRow>).results;
    const orgRows = (orgRes as D1Result<PendingOrgRow>).results;

    const projectInvites = projectRows.map(r => ({
      id: r.id,
      type: "site" as const,
      role: r.role,
      invitedBy: r.invited_by,
      inviterName: r.inviter_name,
      createdAt: r.created_at,
      projectId: r.project_id,
      projectName: r.project_name,
      projectDescription: r.project_description,
    }));

    const orgInvites = orgRows.map(r => ({
      id: r.id,
      type: "org" as const,
      role: r.role,
      invitedBy: r.invited_by,
      inviterName: r.inviter_name,
      createdAt: r.created_at,
      organizationId: r.organization_id,
      organizationName: r.org_name,
    }));

    const merged = [...projectInvites, ...orgInvites].sort(
      (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0),
    );
    return okResponse(merged);
  }

  // POST /pending-invites/:id/accept[?type=org], DELETE /pending-invites/:id[?type=org] (decline)
  const match = url.pathname.match(/^\/pending-invites\/([^/]+)(\/accept)?$/);
  const isAccept = !!match?.[2];
  if (match && request.method === (isAccept ? "POST" : "DELETE")) {
    const inviteId = match[1];
    const isOrg = url.searchParams.get("type") === "org";
    const table = isOrg ? "organization_members" : "project_members";
    const row = await env.DB.prepare(
      `SELECT ${isOrg ? "NULL" : "project_id"} AS project_id FROM ${table} WHERE id = ? AND user_id = ? AND accepted = 0`,
    ).bind(inviteId, user.userId).first<{ project_id: string | null }>();
    if (!row) return errorResponse(Errors.NOT_FOUND);

    // Documents can be shared with someone before they answer the invite, so
    // declining has to take those shares back too.
    if (!isAccept && row.project_id) {
      await removeMember(env, row.project_id, user.userId);
    } else {
      await env.DB.prepare(isAccept ? `UPDATE ${table} SET accepted = 1 WHERE id = ?` : `DELETE FROM ${table} WHERE id = ?`)
        .bind(inviteId).run();
    }
    return okResponse(isAccept ? { accepted: true } : { declined: true });
  }

  return errorResponse(Errors.NOT_FOUND);
}
