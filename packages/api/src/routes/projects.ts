import { okResponse, errorResponse, Errors, ROLE_RANK, ProjectFeatures, type Session, type Project, type Role } from "../lib";
import { upsertFtsRow, ftsUpsertStatements, ftsPruneProjectStatements } from "../lib/fts";
import { resolveRole, siteAccessStatement, accessFromRow, FULL_READER_SITE_ID, type AccessRow } from "../lib/access";
import { deleteProjectCascade } from "../lib/projectDelete";
import type { Env } from "../index";

const VANITY_SLUG_REGEX = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

export async function handleProjects(
  request: Request,
  env: Env,
  user: Session,
  url: URL,
): Promise<Response> {
  const parts = url.pathname.replace(/^\/projects\/?/, "").split("/");
  const projectId = parts[0] || null;
  // Every /projects path without a route of its own ends up here. Changing or
  // deleting the site itself must not be what an unknown sub-path does.
  const isSitePath = !parts.slice(1).some(Boolean);

  // /projects/:id/logo/:variant - variant ∈ {"square","wide"}.
  // Square is the icon used in the projects sidebar / favourites; wide is the
  // wordmark used at the top-left of published-site headers.
  if (projectId && parts[1] === "logo" && parts[2]) {
    const variant = parts[2];
    if (variant !== "square" && variant !== "wide") return errorResponse(Errors.NOT_FOUND);
    const r2Key = `site-logos/${projectId}-${variant}`;
    const column = variant === "square" ? "logo_square_updated_at" : "logo_wide_updated_at";

    // GET - any member can fetch
    if (request.method === "GET") {
      const role = await resolveRole(env.DB, projectId, user.userId);
      if (role === null) return errorResponse(Errors.NOT_FOUND);
      const obj = await env.ASSETS.get(r2Key);
      if (!obj) return errorResponse(Errors.NOT_FOUND);
      return new Response(await obj.arrayBuffer(), {
        status: 200,
        headers: {
          "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
          "Cache-Control": "private, max-age=300",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    // POST - admin or owner uploads
    if (request.method === "POST") {
      const role = await resolveRole(env.DB, projectId, user.userId);
      if (role === null) return errorResponse(Errors.NOT_FOUND);
      if (ROLE_RANK[role] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);
      const contentType = request.headers.get("Content-Type") ?? "";
      if (!contentType.includes("multipart/form-data")) return errorResponse(Errors.BAD_REQUEST);
      const form = await request.formData();
      const file = form.get("file") as File | null;
      if (!file) return errorResponse(Errors.BAD_REQUEST);
      const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
      if (!allowed.includes(file.type)) {
        return Response.json({ ok: false, error: "Invalid file type. Allowed: JPEG, PNG, WebP, GIF." }, { status: 400 });
      }
      if (file.size > 2 * 1024 * 1024) {
        return Response.json({ ok: false, error: "File too large. Maximum size is 2MB." }, { status: 400 });
      }
      await env.ASSETS.put(r2Key, await file.arrayBuffer(), {
        httpMetadata: { contentType: file.type },
      });
      const now = new Date().toISOString();
      const updated = await env.DB.prepare(`UPDATE projects SET ${column} = ? WHERE id = ? RETURNING *`).bind(now, projectId).first<Project>();
      return okResponse(updated);
    }

    // DELETE - admin or owner clears
    if (request.method === "DELETE") {
      const role = await resolveRole(env.DB, projectId, user.userId);
      if (role === null) return errorResponse(Errors.NOT_FOUND);
      if (ROLE_RANK[role] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);
      await env.ASSETS.delete(r2Key);
      const updated = await env.DB.prepare(`UPDATE projects SET ${column} = NULL WHERE id = ? RETURNING *`).bind(projectId).first<Project>();
      return okResponse(updated);
    }
  }

  // GET /projects - list projects where user is a member (includes owned).
  // Explicit column list (not p.*) so we don't ship the large graph_tag_colors
  // JSON or the logo_wide / vanity_slug / home_doc_id columns that the list
  // consumers (DashboardPage, DocsLayout, UserSettingsPage) never read - those
  // belong on the single-project endpoint.
  // The per-site doc_count / member_count subqueries are opt-in (`?counts=1`):
  // only the dashboard cards render them, and they're two correlated COUNTs
  // per site on a list the sidebar loads on every app boot.
  if (!projectId && request.method === "GET") {
    const withCounts = url.searchParams.get("counts") === "1";
    const countColumns = withCounts
      ? `,
              (SELECT COUNT(*) FROM docs WHERE project_id = p.id) as doc_count,
              (SELECT COUNT(*) FROM project_members WHERE project_id = p.id AND accepted = 1) as member_count`
      : "";
    const rows = await env.DB.prepare(
      `SELECT p.id, p.name, p.description, p.owner_id, p.created_at, p.published_at,
              p.changelog_mode, p.ai_enabled, p.ai_summarization_type,
              p.graph_enabled, p.features, p.organization_id, p.logo_square_updated_at,
              pm.role, pm.is_favourite, pm.is_hidden,
              o.name AS organization_name${countColumns}
       FROM projects p
       INNER JOIN project_members pm ON pm.project_id = p.id
       LEFT JOIN organizations o ON o.id = p.organization_id
       WHERE pm.user_id = ? AND pm.accepted = 1
       ORDER BY pm.is_favourite DESC, p.created_at DESC`,
    ).bind(user.userId).all<Project & { role: Role; is_favourite: number; is_hidden: number; doc_count?: number; member_count?: number; organization_id: string | null; organization_name: string | null }>();
    return okResponse(rows.results);
  }

  // POST /projects
  if (!projectId && request.method === "POST") {
    const body = await request.json<{ name: string; description?: string; organizationId?: string }>();
    if (!body.name) return errorResponse(Errors.BAD_REQUEST);

    // Optional: create the site directly inside an org. Org-level gate (checked
    // against organization_members here, not a per-site role) - caller must be
    // an admin+ of that org.
    let organizationId: string | null = null;
    if (body.organizationId) {
      const orgRole = await env.DB.prepare(
        "SELECT role FROM organization_members WHERE organization_id = ? AND user_id = ? AND accepted = 1",
      ).bind(body.organizationId, user.userId).first<{ role: Role }>();
      if (!orgRole || ROLE_RANK[orgRole.role] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);
      organizationId = body.organizationId;
    }

    // Owner's display name from the users mirror (carried on the session).
    const ownerName = user.name || user.email;

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    // One batch so a failed member insert can't leave an ownerless site.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO projects (id, name, description, owner_id, created_at, organization_id) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(id, body.name, body.description ?? null, user.userId, now, organizationId),
      env.DB.prepare(
        "INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
      ).bind(crypto.randomUUID(), id, user.userId, user.email, ownerName, "owner", user.userId, now),
    ]);

    // `role` lets the SPA drop this straight into its site list: without it the
    // creator is treated as read-only until the list is next fetched.
    return okResponse({ id, name: body.name, ownerId: user.userId, createdAt: now, organizationId, role: "owner" }, 201);
  }

  // GET /projects/:id/contents?folderId=… - bundled folder + doc + file listing
  // for the FileManager view, plus project-wide folder counts. Replaces 4
  // separate calls (folders, docs, files, folder-counts) with a single
  // auth-checked round trip. Limited members see only docs they have shares
  // for, the ancestor folders to those docs, no files, and no counts - that
  // takes different SQL, so they alone need a second round trip.
  if (projectId && parts[1] === "contents" && request.method === "GET") {
    const folderId = url.searchParams.get("folderId");
    const folderFilter: string | null = folderId ? folderId : null;

    type FolderRow = { id: string; name: string; type: string; project_id: string; parent_id: string | null; created_at: string };
    type DocWithAuthor = {
      id: string; title: string; folder_id: string | null; author_id: string;
      created_at: string; updated_at: string; sidebar_position: number | null; tags: string | null;
      author_name: string; author_role: string | null; is_home: number;
    };
    type FileRow = {
      id: string; name: string; mime_type: string; size: number; project_id: string;
      folder_id: string | null; uploaded_by: string; created_at: string; updated_at: string;
      uploader_name: string; uploader_role: string | null;
    };
    type CountRow = { folder_id: string; folders: number; docs: number; files: number };

    // Every listing statement takes the same binds: ?1 site, ?2 caller, ?3 folder
    // (NULL for the root view). The full-member ones run before we know whether
    // the caller may see the site, so they go through FULL_READER_SITE_ID.
    const listing = (sql: string) => env.DB.prepare(sql).bind(projectId, user.userId, folderFilter);

    const foldersQuery = listing(
      `SELECT * FROM folders WHERE project_id = ${FULL_READER_SITE_ID} AND parent_id IS ?3 AND type = 'docs' ORDER BY name ASC`,
    );

    // is_home compares against one uncorrelated home_doc_id lookup instead of
    // joining projects per doc row.
    const docColumns = `
      SELECT d.id, d.title, d.folder_id, d.author_id, d.created_at, d.updated_at, d.sidebar_position, d.tags,
        COALESCE(pm.name, d.author_id) AS author_name,
        pm.role AS author_role,
        CASE WHEN d.id = (SELECT home_doc_id FROM projects WHERE id = ?1) THEN 1 ELSE 0 END AS is_home
    `;
    const authorJoin = "LEFT JOIN project_members pm ON pm.project_id = d.project_id AND pm.user_id = d.author_id";
    const docOrder = "ORDER BY CASE WHEN d.sidebar_position IS NULL THEN 1 ELSE 0 END, d.sidebar_position ASC, d.title ASC";

    const docsQuery = listing(
      `${docColumns} FROM docs d ${authorJoin}
       WHERE d.project_id = ${FULL_READER_SITE_ID} AND d.folder_id IS ?3 ${docOrder}`,
    );

    // files has no (project_id, folder_id) index, so pick one per view (a `+`
    // keeps SQLite off that column's index): folder_id inside a folder, but
    // project_id at the root, where folder_id would match every site's root
    // files. The site row is the outer loop, so a refused caller reads no files.
    const fileMatch = folderFilter
      ? "f.folder_id IS ?3 AND +f.project_id = site.id"
      : "f.project_id = site.id AND +f.folder_id IS ?3";
    const filesQuery = listing(`
      SELECT f.id, f.name, f.mime_type, f.size, f.project_id, f.folder_id, f.uploaded_by, f.created_at, f.updated_at,
        COALESCE(pm.name, f.uploaded_by) AS uploader_name,
        pm.role AS uploader_role
      FROM projects site CROSS JOIN files f ON ${fileMatch}
      LEFT JOIN project_members pm ON pm.project_id = f.project_id AND pm.user_id = f.uploaded_by
      WHERE site.id = ${FULL_READER_SITE_ID} ORDER BY f.name ASC
    `);

    // Counts are only ever displayed for the folders in the current view
    // (FileManager reads folderCounts[folder.id] for each rendered folder),
    // so root the subtree at exactly those folders - the same set foldersQuery
    // returns (parent_id IS folderFilter) - instead of every folder in the
    // project. Each count is still a full descendant total; we just stop
    // building closures for folders nobody asked about, which collapses the
    // recursion from O(folders × depth) to ~O(folders) and the docs join with it.
    // Docs and files are pre-aggregated per folder and joined as at most one
    // row each per subtree entry - joining the raw tables directly would fan
    // out to docs×files rows per folder (a 300-doc/300-file folder = 90k join
    // rows) before any COUNT could collapse them. This keeps the cost additive.
    // The recursive step is written `subtree CROSS JOIN folders` so SQLite
    // keeps the (small) work queue as the outer loop and probes folders by
    // (project_id, parent_id) per queue row - with folders as the outer loop
    // it re-read every folder in the site for each queued row.
    const countsQuery = listing(`
      WITH RECURSIVE subtree(ancestor_id, folder_id) AS (
        SELECT id, id FROM folders WHERE project_id = ${FULL_READER_SITE_ID} AND type = 'docs' AND parent_id IS ?3
        UNION ALL
        SELECT s.ancestor_id, f.id
          FROM subtree s CROSS JOIN folders f ON f.parent_id = s.folder_id
         WHERE f.project_id = ?1 AND f.type = 'docs'
      )
      SELECT
        s.ancestor_id AS folder_id,
        COUNT(DISTINCT CASE WHEN s.folder_id != s.ancestor_id THEN s.folder_id END) AS folders,
        COALESCE(SUM(d.n), 0) AS docs,
        COALESCE(SUM(fl.n), 0) AS files
      FROM subtree s
      LEFT JOIN (SELECT folder_id, COUNT(*) AS n FROM docs WHERE project_id = ${FULL_READER_SITE_ID} GROUP BY folder_id) d ON d.folder_id = s.folder_id
      LEFT JOIN (SELECT folder_id, COUNT(*) AS n FROM files WHERE project_id = ${FULL_READER_SITE_ID} GROUP BY folder_id) fl ON fl.folder_id = s.folder_id
      GROUP BY s.ancestor_id
    `);

    // Ancestor chain for the current folder (root → current), so the frontend
    // can rebuild breadcrumbs on a direct folder-URL load. Only fetched when a
    // folderId was supplied; root view doesn't need it.
    const ancestorsQuery = folderFilter
      ? env.DB.prepare(`
          WITH RECURSIVE chain(id, name, parent_id, depth) AS (
            SELECT id, name, parent_id, 0
              FROM folders WHERE id = ? AND project_id = ? AND type = 'docs'
            UNION ALL
            SELECT f.id, f.name, f.parent_id, c.depth + 1
              FROM folders f JOIN chain c ON f.id = c.parent_id
             WHERE f.project_id = ? AND f.type = 'docs'
          )
          SELECT id, name FROM chain ORDER BY depth DESC
        `).bind(folderFilter, projectId, projectId)
      : null;

    type AncestorRow = { id: string; name: string };

    // One round trip for access and data. Nothing from the data results may be
    // used until the access decision below is done.
    const stmts = [siteAccessStatement(env.DB, projectId, user.userId), foldersQuery, docsQuery, filesQuery, countsQuery];
    if (ancestorsQuery) stmts.push(ancestorsQuery);
    const [accessRes, ...dataRes] = await env.DB.batch(stmts);
    const role = accessFromRow((accessRes.results as AccessRow[])[0], user.userId)?.role ?? null;
    if (role === null) return errorResponse(Errors.NOT_FOUND);

    // Access granted from here on.
    let [foldersRes, docsRes, filesRes, countsRes] = dataRes as
      [D1Result<FolderRow>, D1Result<DocWithAuthor>, { results: FileRow[] }, { results: CountRow[] }];
    const ancestorsRes = ancestorsQuery ? dataRes[4] as D1Result<AncestorRow> : { results: [] as AncestorRow[] };

    if (role === "limited") {
      // Replace the full-member results with the member's own view. Both queries
      // are driven from their doc_shares rows (idx_doc_shares_project_user)
      // rather than every doc in the site; d.project_id is still checked so a
      // stray share can't surface a doc from another site.
      [foldersRes, docsRes] = await env.DB.batch([
        listing(
          `WITH accessible_folder_ids AS (
             SELECT DISTINCT d.folder_id
             FROM doc_shares ds CROSS JOIN docs d ON d.id = ds.doc_id
             WHERE ds.project_id = ?1 AND ds.user_id = ?2 AND d.project_id = ?1 AND d.folder_id IS NOT NULL
           ),
           ancestors(id, parent_id) AS (
             SELECT f.id, f.parent_id FROM folders f WHERE f.id IN (SELECT folder_id FROM accessible_folder_ids)
             UNION ALL
             SELECT f.id, f.parent_id FROM folders f JOIN ancestors a ON f.id = a.parent_id
           )
           SELECT DISTINCT f.id, f.name, f.type, f.project_id, f.parent_id, f.created_at
           FROM folders f
           WHERE f.id IN (SELECT id FROM ancestors) AND f.project_id = ?1 AND f.type = 'docs'
             AND f.parent_id IS ?3
           ORDER BY f.name ASC`,
        ),
        listing(
          `${docColumns} FROM doc_shares ds CROSS JOIN docs d ON d.id = ds.doc_id ${authorJoin}
           WHERE ds.project_id = ?1 AND ds.user_id = ?2 AND d.project_id = ?1 AND d.folder_id IS ?3 ${docOrder}`,
        ),
      ]) as [D1Result<FolderRow>, D1Result<DocWithAuthor>];
      filesRes = { results: [] };
      countsRes = { results: [] };
    }

    const folderCounts: Record<string, { docs: number; files: number; folders: number }> = {};
    for (const r of countsRes.results) folderCounts[r.folder_id] = { docs: r.docs, files: r.files, folders: r.folders };

    return okResponse({
      folders: foldersRes.results,
      docs: docsRes.results,
      files: filesRes.results,
      folderCounts,
      ancestors: ancestorsRes.results,
    });
  }

  // GET /projects/:id - any member can view
  if (projectId && request.method === "GET") {
    // One round trip. The site row may not be used until access is decided.
    const [accessRes, siteRes] = await env.DB.batch([
      siteAccessStatement(env.DB, projectId, user.userId),
      env.DB.prepare(
        "SELECT p.*, o.name AS organization_name FROM projects p LEFT JOIN organizations o ON o.id = p.organization_id WHERE p.id = ?",
      ).bind(projectId),
    ]);
    const role = accessFromRow((accessRes.results as AccessRow[])[0], user.userId)?.role ?? null;
    if (role === null) return errorResponse(Errors.NOT_FOUND);
    const row = (siteRes.results as (Project & { organization_name: string | null })[])[0];
    if (!row) return errorResponse(Errors.NOT_FOUND);
    return okResponse({ ...row, role });
  }

  // PATCH /projects/:id/favourite - toggle favourite for current user.
  // Favourite and hidden are mutually exclusive: favouriting a site clears the
  // hidden flag (the two are opposite intents - see /hidden below).
  if (projectId && parts[1] === "favourite" && request.method === "PATCH") {
    const row = await env.DB.prepare("SELECT is_favourite FROM project_members WHERE project_id = ? AND user_id = ? AND accepted = 1")
      .bind(projectId, user.userId).first<{ is_favourite: number }>();
    if (row === null) return errorResponse(Errors.NOT_FOUND);
    const next = row.is_favourite ? 0 : 1;
    await env.DB.prepare("UPDATE project_members SET is_favourite = ?, is_hidden = CASE WHEN ? = 1 THEN 0 ELSE is_hidden END WHERE project_id = ? AND user_id = ?")
      .bind(next, next, projectId, user.userId).run();
    return okResponse({ is_favourite: next, is_hidden: next === 1 ? 0 : undefined });
  }

  // PATCH /projects/:id/hidden - toggle hidden for current user. Hidden sites
  // are filtered out of the dashboard grid and every sidebar list (the inverse
  // of favourites). Hiding a site also clears its favourite flag.
  if (projectId && parts[1] === "hidden" && request.method === "PATCH") {
    const row = await env.DB.prepare("SELECT is_hidden FROM project_members WHERE project_id = ? AND user_id = ? AND accepted = 1")
      .bind(projectId, user.userId).first<{ is_hidden: number }>();
    if (row === null) return errorResponse(Errors.NOT_FOUND);
    const next = row.is_hidden ? 0 : 1;
    await env.DB.prepare("UPDATE project_members SET is_hidden = ?, is_favourite = CASE WHEN ? = 1 THEN 0 ELSE is_favourite END WHERE project_id = ? AND user_id = ?")
      .bind(next, next, projectId, user.userId).run();
    return okResponse({ is_hidden: next, is_favourite: next === 1 ? 0 : undefined });
  }

  // PATCH /projects/:id - admin or owner
  if (projectId && isSitePath && request.method === "PATCH") {
    const role = await resolveRole(env.DB, projectId, user.userId);
    if (role === null) return errorResponse(Errors.NOT_FOUND);
    if (ROLE_RANK[role] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);

    const body = await request.json<{ name?: string; description?: string | null; publishedAt?: string | null; changelogMode?: string; vanitySlug?: string | null; aiEnabled?: boolean; aiSummarizationType?: string; homeDocEnabled?: boolean; graphEnabled?: boolean; publishedGraphEnabled?: boolean; graphTagColors?: { tag: string; color: string }[] | null }>();
    if (body.name !== undefined && !body.name.trim()) return errorResponse(Errors.BAD_REQUEST);
    if (body.changelogMode !== undefined && !["off", "on", "enforced"].includes(body.changelogMode)) return errorResponse(Errors.BAD_REQUEST);
    if (body.aiSummarizationType !== undefined && !["automatic", "manual"].includes(body.aiSummarizationType)) return errorResponse(Errors.BAD_REQUEST);
    if (body.vanitySlug !== undefined && body.vanitySlug !== null) {
      if (!VANITY_SLUG_REGEX.test(body.vanitySlug) || body.vanitySlug.length < 3 || body.vanitySlug.length > 50) return errorResponse(Errors.BAD_REQUEST);
      const proj = await env.DB.prepare("SELECT features FROM projects WHERE id = ?").bind(projectId).first<{ features: number }>();
      if (!proj || !(proj.features & ProjectFeatures.CUSTOM_LINK)) return errorResponse(Errors.FORBIDDEN);
    }
    if (body.aiEnabled !== undefined) {
      const proj = await env.DB.prepare("SELECT features FROM projects WHERE id = ?").bind(projectId).first<{ features: number }>();
      if (!proj || !(proj.features & ProjectFeatures.AI_FEATURES)) return errorResponse(Errors.FORBIDDEN);
    }

    const fields: string[] = [];
    const values: unknown[] = [];
    if (body.name !== undefined) { fields.push("name = ?"); values.push(body.name.trim()); }
    if (body.description !== undefined) { fields.push("description = ?"); values.push(body.description ?? null); }
    if (body.publishedAt !== undefined) { fields.push("published_at = ?"); values.push(body.publishedAt ?? null); }
    if (body.changelogMode !== undefined) { fields.push("changelog_mode = ?"); values.push(body.changelogMode); }
    if (body.vanitySlug !== undefined) { fields.push("vanity_slug = ?"); values.push(body.vanitySlug ?? null); }
    if (body.aiEnabled !== undefined) { fields.push("ai_enabled = ?"); values.push(body.aiEnabled ? 1 : 0); }
    if (body.aiSummarizationType !== undefined) { fields.push("ai_summarization_type = ?"); values.push(body.aiSummarizationType); }
    if (body.graphEnabled !== undefined) { fields.push("graph_enabled = ?"); values.push(body.graphEnabled ? 1 : 0); }
    let publishedGraphValue: 0 | 1 | undefined = body.publishedGraphEnabled === undefined ? undefined : (body.publishedGraphEnabled ? 1 : 0);
    if (body.graphEnabled === false) publishedGraphValue = 0;
    if (publishedGraphValue === 1 && body.graphEnabled !== true) {
      const proj = await env.DB.prepare("SELECT graph_enabled FROM projects WHERE id = ?").bind(projectId).first<{ graph_enabled: number }>();
      if (!proj || !proj.graph_enabled) return errorResponse(Errors.BAD_REQUEST);
    }
    if (publishedGraphValue !== undefined) { fields.push("published_graph_enabled = ?"); values.push(publishedGraphValue); }
    if (body.graphTagColors !== undefined) { fields.push("graph_tag_colors = ?"); values.push(body.graphTagColors ? JSON.stringify(body.graphTagColors) : null); }
    if (body.homeDocEnabled === true) {
      const proj = await env.DB.prepare("SELECT home_doc_id FROM projects WHERE id = ?").bind(projectId).first<{ home_doc_id: string | null }>();
      if (!proj?.home_doc_id) {
        const docId = crypto.randomUUID();
        const now = new Date().toISOString();
        await env.ASSETS.put(`${projectId}/${docId}`, "");
        await env.DB.prepare(
          "INSERT INTO docs (id, title, project_id, author_id, folder_id, published_at, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)",
        ).bind(docId, "Home", projectId, user.userId, now, now).run();
        await upsertFtsRow(env.DB, docId, projectId, "Home", "");
        fields.push("home_doc_id = ?");
        values.push(docId);
      }
    } else if (body.homeDocEnabled === false) {
      fields.push("home_doc_id = ?");
      values.push(null);
    }
    if (fields.length === 0) return errorResponse(Errors.BAD_REQUEST);

    values.push(projectId);
    let updated: Project | null;
    try {
      updated = await env.DB.prepare(`UPDATE projects SET ${fields.join(", ")} WHERE id = ? RETURNING *`).bind(...values).first<Project>();
    } catch (e: unknown) {
      if (e instanceof Error && e.message.includes("UNIQUE")) return errorResponse(Errors.CONFLICT);
      throw e;
    }

    return okResponse(updated);
  }

  // POST /projects/:id/reindex - owner only, rebuilds the FTS index for all docs in this project
  const subPath = url.pathname.replace(/^\/projects\/[^/]+/, "");
  if (projectId && subPath === "/reindex" && request.method === "POST") {
    const role = await resolveRole(env.DB, projectId, user.userId);
    if (role !== "owner") return errorResponse(Errors.FORBIDDEN);

    const rows = await env.DB.prepare("SELECT id, title FROM docs WHERE project_id = ?")
      .bind(projectId).all<{ id: string; title: string }>();

    // Each doc's row is replaced by rowid (3 statements), 16 docs per batch to
    // keep batches under ~50 statements. Replacing in place rather than
    // clearing the site first means search never sees a half-empty index;
    // the prune at the end drops rows of docs no longer in the site.
    const CHUNK = 16;
    let indexed = 0;
    for (let i = 0; i < rows.results.length; i += CHUNK) {
      const chunk = rows.results.slice(i, i + CHUNK);
      const stmts: D1PreparedStatement[] = [];
      for (const doc of chunk) {
        const r2 = await env.ASSETS.get(`${projectId}/${doc.id}`);
        const content = r2 ? await r2.text() : "";
        stmts.push(...ftsUpsertStatements(env.DB, doc.id, projectId, doc.title, content));
      }
      await env.DB.batch(stmts);
      indexed += chunk.length;
    }
    await env.DB.batch(ftsPruneProjectStatements(env.DB, projectId));
    return okResponse({ indexed });
  }

  // DELETE /projects/:id - owner only
  if (projectId && isSitePath && request.method === "DELETE") {
    const role = await resolveRole(env.DB, projectId, user.userId);
    if (role !== "owner") return errorResponse(Errors.NOT_FOUND);

    await deleteProjectCascade(env, projectId);
    return okResponse({ deleted: true });
  }

  return errorResponse(Errors.NOT_FOUND);
}
