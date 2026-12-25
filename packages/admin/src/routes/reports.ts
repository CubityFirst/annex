import { Hono } from "hono";
import type { Context } from "hono";
import { writeAdminAudit } from "../audit";
import { keysetClause, readCursor, splitPage } from "../lib/cursor";
import type { AppEnv } from "../index";

const reportsRouter = new Hono<AppEnv>();

const REPORT_PAGE_SIZE = 25;

export const REPORT_STATUSES = ["open", "acknowledged", "resolved", "dismissed"] as const;

export interface SiteReportRow {
  id: string;
  project_id: string;
  project_name: string | null;
  reporter_user_id: string | null;
  reporter_ip: string | null;
  doc_id: string | null;
  doc_title: string | null;
  note: string;
  status: string;
  created_at: string;
  status_changed_at: string | null;
  status_changed_by: string | null;
  reporter_email: string | null;
  reporter_name: string | null;
}

export interface UserReportRow {
  id: string;
  reported_user_id: string;
  reporter_user_id: string;
  reporter_ip: string | null;
  note: string;
  status: string;
  created_at: string;
  status_changed_at: string | null;
  status_changed_by: string | null;
  reported_email: string | null;
  reported_name: string | null;
  reporter_email: string | null;
  reporter_name: string | null;
}

// email/name joined from the users mirror. Null for a missing user (deleted
// account), which the panel renders as the bare id; users.email is NOT NULL.
function identity(email: string | null, name: string | null) {
  return email === null ? null : { email, name };
}

// Shared list filters for both report kinds: status ("current" = the
// open+acknowledged triage queue) and keyset cursor. Returns a Response on a
// bad filter/cursor.
function buildListFilters(c: Context<AppEnv>): { where: string[]; binds: unknown[] } | Response {
  const status = c.req.query("status") ?? "current";
  const cursor = readCursor(c);
  if (cursor instanceof Response) return cursor;
  const keyset = keysetClause(cursor, "r.created_at", "r.id");

  const where: string[] = [];
  const binds: unknown[] = [];
  if (status === "current") {
    where.push("r.status IN ('open', 'acknowledged')");
  } else if (status !== "all") {
    if (!(REPORT_STATUSES as readonly string[]).includes(status)) {
      return c.json({ ok: false, error: "Invalid status filter" }, 400);
    }
    where.push("r.status = ?");
    binds.push(status);
  }
  if (keyset.sql) {
    where.push(keyset.sql);
    binds.push(...keyset.binds);
  }
  return { where, binds };
}

// PATCH handler shared by both kinds - move a report through triage
// (acknowledge / resolve / dismiss, or back to open). Records who changed it
// and writes an audit row with the report kind.
function makePatchHandler(table: "site_reports" | "user_reports", kind: "site" | "user") {
  // What the report targets, for the audit trail: the site or the user.
  const targetCol = kind === "site" ? "project_id" : "reported_user_id";
  return async (c: Context<AppEnv>) => {
    const session = c.get("session");
    // The handler is built outside a typed .patch(":id") call, so Hono can't
    // prove the param exists - guard rather than assert.
    const id = c.req.param("id");
    if (!id) return c.json({ ok: false, error: "Not found" }, 404);
    const body = await c.req.json<{ status?: string }>().catch(() => ({} as { status?: string }));
    const status = body.status;
    if (!status || !(REPORT_STATUSES as readonly string[]).includes(status)) {
      return c.json({ ok: false, error: "Invalid status" }, 400);
    }

    // Existence check so a stale id 404s instead of ok:true + phantom audit row.
    const report = await c.env.DB.prepare(`SELECT id, status, ${targetCol} AS target FROM ${table} WHERE id = ?`)
      .bind(id).first<{ id: string; status: string; target: string }>();
    if (!report) return c.json({ ok: false, error: "Not found" }, 404);

    await c.env.DB.prepare(
      `UPDATE ${table} SET status = ?, status_changed_at = datetime('now'), status_changed_by = ? WHERE id = ?`,
    ).bind(status, session.userId, id).run();

    await writeAdminAudit(c.env, session, "report.status.update", "report", id, {
      kind,
      target: report.target,
      from: report.status,
      to: status,
    });
    return c.json({ ok: true });
  };
}

// GET /api/reports/sites?status=&projectId=&cursor=
//
// status: "current" (default), "all", or one concrete status. projectId
// narrows to a single site (the per-site "Reports" view in the Projects
// page). Newest first, keyset-paged.
reportsRouter.get("/sites", async (c) => {
  const filters = buildListFilters(c);
  if (filters instanceof Response) return filters;
  const { where, binds } = filters;

  const projectId = c.req.query("projectId");
  if (projectId) {
    where.push("r.project_id = ?");
    binds.push(projectId);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  // LEFT JOINs: reports survive as long as their project does (CASCADE), and
  // doc_id goes NULL when the reported page is deleted - keep the report
  // either way rather than dropping it.
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.project_id, p.name AS project_name, r.reporter_user_id, r.reporter_ip,
            r.doc_id, d.title AS doc_title,
            r.note, r.status, r.created_at, r.status_changed_at, r.status_changed_by,
            u.email AS reporter_email, u.name AS reporter_name
       FROM site_reports r
       LEFT JOIN projects p ON p.id = r.project_id
       LEFT JOIN docs d ON d.id = r.doc_id
       LEFT JOIN users u ON u.id = r.reporter_user_id
       ${whereSql}
       ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
  ).bind(...binds, REPORT_PAGE_SIZE + 1).all<SiteReportRow>();

  const { page, nextCursor } = splitPage(rows.results, REPORT_PAGE_SIZE);
  const reports = page.map(({ reporter_email, reporter_name, ...r }) => ({
    ...r,
    reporter: identity(reporter_email, reporter_name),
  }));

  return c.json({ ok: true, data: { reports, nextCursor } });
});

reportsRouter.patch("/sites/:id", makePatchHandler("site_reports", "site"));

// GET /api/reports/users?status=&userId=&cursor=
//
// Same shape as /sites; userId narrows to reports filed against one user.
reportsRouter.get("/users", async (c) => {
  const filters = buildListFilters(c);
  if (filters instanceof Response) return filters;
  const { where, binds } = filters;

  const userId = c.req.query("userId");
  if (userId) {
    where.push("r.reported_user_id = ?");
    binds.push(userId);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.reported_user_id, r.reporter_user_id, r.reporter_ip,
            r.note, r.status, r.created_at, r.status_changed_at, r.status_changed_by,
            bad.email AS reported_email, bad.name AS reported_name,
            u.email AS reporter_email, u.name AS reporter_name
       FROM user_reports r
       LEFT JOIN users bad ON bad.id = r.reported_user_id
       LEFT JOIN users u ON u.id = r.reporter_user_id
       ${whereSql}
       ORDER BY r.created_at DESC, r.id DESC LIMIT ?`,
  ).bind(...binds, REPORT_PAGE_SIZE + 1).all<UserReportRow>();

  const { page, nextCursor } = splitPage(rows.results, REPORT_PAGE_SIZE);
  const reports = page.map(({ reported_email, reported_name, reporter_email, reporter_name, ...r }) => ({
    ...r,
    reported: identity(reported_email, reported_name),
    reporter: identity(reporter_email, reporter_name),
  }));

  return c.json({ ok: true, data: { reports, nextCursor } });
});

reportsRouter.patch("/users/:id", makePatchHandler("user_reports", "user"));

export { reportsRouter };
