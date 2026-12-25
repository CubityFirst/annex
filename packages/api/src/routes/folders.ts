import { okResponse, errorResponse, Errors, ROLE_RANK, folderInProject, wouldCreateFolderCycle, type Session, type Folder } from "../lib";
import type { Env } from "../index";
import { resolveRole } from "../lib/access";
import { moveToTrash } from "../lib/trash";

// The docs folders a limited member can see: every ancestor of a doc shared with
// them. `where` narrows the result further; its binds start at ?3.
export function sharedFolders(db: D1Database, projectId: string, userId: string, where = "", ...rest: (string | null)[]) {
  return db.prepare(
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
     WHERE f.id IN (SELECT id FROM ancestors) AND f.project_id = ?1 AND f.type = 'docs' ${where}
     ORDER BY f.name ASC`,
  ).bind(projectId, userId, ...rest);
}

export async function handleFolders(
  request: Request,
  env: Env,
  user: Session,
  url: URL,
): Promise<Response> {
  const parts = url.pathname.replace(/^\/folders\/?/, "").split("/");
  const folderId = parts[0] || null;

  // GET /folders?projectId=xxx - every docs folder the caller can see
  if (!folderId && request.method === "GET") {
    const projectId = url.searchParams.get("projectId");
    if (!projectId) return errorResponse(Errors.BAD_REQUEST);

    const role = await resolveRole(env.DB, projectId, user.userId);
    if (role === null) return errorResponse(Errors.FORBIDDEN);

    const rows = await (role === "limited"
      ? sharedFolders(env.DB, projectId, user.userId)
      : env.DB.prepare("SELECT * FROM folders WHERE project_id = ? AND type = 'docs' ORDER BY name ASC").bind(projectId)
    ).all<Folder>();
    return okResponse(rows.results);
  }

  // POST /folders - editor or above
  if (!folderId && request.method === "POST") {
    const body = await request.json<{ name: string; projectId: string; parentId?: string | null; type?: string }>();
    if (!body.name || !body.projectId) return errorResponse(Errors.BAD_REQUEST);

    const role = await resolveRole(env.DB, body.projectId, user.userId);
    if (role === null) return errorResponse(Errors.FORBIDDEN);
    if (ROLE_RANK[role] < ROLE_RANK["editor"]) return errorResponse(Errors.FORBIDDEN);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const type = body.type ?? "docs";

    // Parent folder (if any) must live in this project and share the type.
    if (!(await folderInProject(env.DB, body.parentId, body.projectId, type))) {
      return errorResponse(Errors.BAD_REQUEST);
    }

    await env.DB.prepare(
      "INSERT INTO folders (id, name, type, project_id, parent_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, body.name, type, body.projectId, body.parentId ?? null, now).run();

    return okResponse({ id, name: body.name, type, project_id: body.projectId, parent_id: body.parentId ?? null, created_at: now }, 201);
  }

  // PUT /folders/:id - editor or above (rename or move)
  if (folderId && request.method === "PUT") {
    const folder = await env.DB.prepare("SELECT * FROM folders WHERE id = ?")
      .bind(folderId).first<Folder & { type: string }>();
    if (!folder) return errorResponse(Errors.NOT_FOUND);

    const role = await resolveRole(env.DB, folder.project_id, user.userId);
    if (role === null) return errorResponse(Errors.FORBIDDEN);
    if (ROLE_RANK[role] < ROLE_RANK["editor"]) return errorResponse(Errors.FORBIDDEN);

    const body = await request.json<Partial<{ name: string; parentId: string | null }>>();

    // Validate a re-parent: target must be in the same project + type, and the
    // move must not create a cycle (which would make the recursive subtree CTEs
    // loop forever - a DoS).
    if (body.parentId !== undefined && body.parentId !== null) {
      if (!(await folderInProject(env.DB, body.parentId, folder.project_id, folder.type))) {
        return errorResponse(Errors.BAD_REQUEST);
      }
      if (body.parentId === folderId || (await wouldCreateFolderCycle(env.DB, folderId, body.parentId))) {
        return errorResponse(Errors.BAD_REQUEST);
      }
    }

    const sets: string[] = [];
    const binds: (string | null)[] = [];
    if (body.name !== undefined) { sets.push("name = ?"); binds.push(body.name); }
    if (body.parentId !== undefined) { sets.push("parent_id = ?"); binds.push(body.parentId); }
    if (sets.length > 0) {
      await env.DB.prepare(`UPDATE folders SET ${sets.join(", ")} WHERE id = ?`)
        .bind(...binds, folderId).run();
    }

    return okResponse({
      ...folder,
      name: body.name ?? folder.name,
      parent_id: body.parentId !== undefined ? body.parentId : folder.parent_id,
    });
  }

  // DELETE /folders/:id - editor or above; bins the folder and its contents
  if (folderId && request.method === "DELETE") {
    const folder = await env.DB.prepare("SELECT project_id FROM folders WHERE id = ?")
      .bind(folderId).first<{ project_id: string }>();
    if (!folder) return errorResponse(Errors.NOT_FOUND);

    const role = await resolveRole(env.DB, folder.project_id, user.userId);
    if (role === null) return errorResponse(Errors.FORBIDDEN);
    if (ROLE_RANK[role] < ROLE_RANK["editor"]) return errorResponse(Errors.FORBIDDEN);

    // The whole subtree (subfolders, docs, files) goes to the recycle bin as
    // one entry. Previously the folder_id SET NULL cascade dumped the
    // contents at the site root.
    const trashed = await moveToTrash(env, { projectId: folder.project_id, type: "folder", id: folderId, deletedBy: user.userId });
    if (!trashed) return errorResponse(Errors.NOT_FOUND);
    return okResponse({ deleted: true, trashEntryId: trashed.entryId, homeDocMoved: trashed.homeDocMoved });
  }

  return errorResponse(Errors.NOT_FOUND);
}
