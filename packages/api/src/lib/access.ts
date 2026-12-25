import { ROLE_RANK, type Role } from "../lib";

// ── The single per-site access-check boundary ───────────────────────────────
//
// Every authenticated per-site authorization gate resolves a caller's EFFECTIVE
// role here, instead of querying project_members directly. The effective role
// is the higher-ranked (by ROLE_RANK) of:
//   (a) the caller's direct, accepted project_members row, and
//   (b) the caller's accepted organization_members role for the site's
//       organization_id (org membership trickles down to every site in the org).
//
// Org roles never include 'limited' (a per-doc-share concept with no org
// meaning), so a direct-'limited' member who is ALSO an org viewer+ is correctly
// elevated out of the per-doc-share gate - exactly the intended trickle-down.
//
// Resolved at read time (NOT materialized into project_members rows): one
// source of truth, no fan-out writes on membership/attach changes, and
// project_members row semantics (favourite/hidden/accepted/invited_by, the
// members list, doc_shares) stay meaning "directly invited here".
//
// DO NOT re-introduce a local getCallerRole / inline project_members role query
// for a caller-access gate. Direct project_members queries remain ONLY for:
// target-row escalation guards (members/docShares), attribution joins
// (author_id/uploaded_by), the GET /projects "Your Sites" list, the site
// members-list CONTENTS, and attach's site-owner check (which must be direct,
// not effective - see routes/organizations.ts).

export interface EffectiveAccess {
  /** Higher-ranked of the direct vs. org role. */
  role: Role;
  /** Display name for attribution; falls back to the userId. */
  name: string;
  /** Raw direct project_members role (null if the caller has no direct row). */
  projectRole: Role | null;
  /** Raw organization_members role (null if the caller has no org row). */
  orgRole: Role | null;
  /** Which membership won (ties resolve to org - identical effect). */
  source: "project" | "org";
}

/** One row of the membership query below. Only accessFromRow interprets it. */
export interface AccessRow {
  project_role: Role | null; project_name: string | null;
  org_role: Role | null;     org_name: string | null;
}

// ONE D1 read: projects is the anchor (PK lookup), both memberships are LEFT
// JOINs on indexed columns. Same cost class as the old single-table query -
// don't split this into two reads.
const membershipJoins = (userId: "?" | "?2") =>
  `LEFT JOIN project_members pm
          ON pm.project_id = p.id AND pm.user_id = ${userId} AND pm.accepted = 1
   LEFT JOIN organization_members om
          ON om.organization_id = p.organization_id AND om.user_id = ${userId} AND om.accepted = 1`;

// `projectId` is a SQL expression with exactly one placeholder; binds are
// (userId, userId, <that placeholder>).
const accessSql = (projectId: "?" | `(SELECT project_id FROM ${"docs" | "files"} WHERE id = ?)`) =>
  `SELECT pm.role AS project_role, pm.name AS project_name,
          om.role AS org_role,     om.name AS org_name
     FROM projects p
     ${membershipJoins("?")}
    WHERE p.id = ${projectId}`;

// For a route that wants to resolve access in the same db.batch() as its data.
// The caller MUST pass the row through accessFromRow and act on the result
// before it uses anything else from the batch.
export function siteAccessStatement(db: D1Database, projectId: string, userId: string): D1PreparedStatement {
  return db.prepare(accessSql("?")).bind(userId, userId, projectId);
}

// The same query keyed by a doc instead of its site. "No row" covers both a
// missing doc and a missing site.
export function docAccessStatement(db: D1Database, docId: string, userId: string): D1PreparedStatement {
  return db.prepare(accessSql("(SELECT project_id FROM docs WHERE id = ?)")).bind(userId, userId, docId);
}

// The same query keyed by a file, with the same meaning of "no row".
export function fileAccessStatement(db: D1Database, fileId: string, userId: string): D1PreparedStatement {
  return db.prepare(accessSql("(SELECT project_id FROM files WHERE id = ?)")).bind(userId, userId, fileId);
}

// A SQL expression for the data statements batched with siteAccessStatement: the
// site's id if the caller may read the whole site (any effective role except
// limited), else NULL, so `project_id = ${FULL_READER_SITE_ID}` matches nothing.
// Binds are ?1 = site id and ?2 = user id. It only keeps a refused request from
// reading the whole site (work that would also show a big private site exists).
// It is NOT the access decision: accessFromRow must still be checked, and the
// two must agree on who is a full reader.
export const FULL_READER_SITE_ID =
  `(SELECT p.id
      FROM projects p
      ${membershipJoins("?2")}
     WHERE p.id = ?1 AND (pm.role <> 'limited' OR om.role <> 'limited'))`;

// The same idea for one doc, for data batched with docAccessStatement: the doc's
// id if the caller may read that doc (a full reader of its site, or a limited
// member with a doc_share on it), else NULL. Binds are ?1 = doc id and
// ?2 = user id. It is NOT the access decision either.
export const READABLE_DOC_ID =
  `(SELECT d.id
      FROM docs d
      JOIN projects p ON p.id = d.project_id
      ${membershipJoins("?2")}
     WHERE d.id = ?1
       AND (pm.role <> 'limited' OR om.role <> 'limited'
            OR (pm.role = 'limited' AND EXISTS (SELECT 1 FROM doc_shares WHERE doc_id = ?1 AND user_id = ?2))))`;

// Turns a membership row into the effective role; null means no access.
export function accessFromRow(row: AccessRow | null | undefined, userId: string): EffectiveAccess | null {
  if (!row) return null;                                  // project doesn't exist
  const pr = row.project_role;
  const orr = row.org_role;
  if (pr === null && orr === null) return null;           // no membership either way

  const prRank = pr === null ? -Infinity : ROLE_RANK[pr];
  const orRank = orr === null ? -Infinity : ROLE_RANK[orr];
  const useOrg = orRank >= prRank;                        // tie -> org (same effect)

  return {
    role: useOrg ? orr! : pr!,
    name: (useOrg ? row.org_name : row.project_name) ?? userId,
    projectRole: pr,
    orgRole: orr,
    source: useOrg ? "org" : "project",
  };
}

export async function resolveAccess(
  db: D1Database,
  projectId: string,
  userId: string,
): Promise<EffectiveAccess | null> {
  const row = await siteAccessStatement(db, projectId, userId).first<AccessRow>();
  return accessFromRow(row, userId);
}

// Role-only convenience - the drop-in replacement for every former
// getCallerRole(db, projectId, userId): Promise<Role | null>.
export async function resolveRole(
  db: D1Database,
  projectId: string,
  userId: string,
): Promise<Role | null> {
  return (await resolveAccess(db, projectId, userId))?.role ?? null;
}
