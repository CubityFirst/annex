import { Zip, ZipPassThrough } from "fflate";
import { errorResponse, Errors, ROLE_RANK, contentDispositionValue, type Session } from "../lib";
import type { Env } from "../index";
import { resolveRole } from "../lib/access";
import { buildFolderPaths } from "../lib/docLinks";

function sanitizeSegment(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/[\x00-\x1f\x7f]/g, "_")
    .replace(/[. ]+$/, "")
    .slice(0, 200);
  return cleaned || "untitled";
}

function deduplicateName(dirCounts: Map<string, Map<string, number>>, dir: string, name: string): string {
  if (!dirCounts.has(dir)) dirCounts.set(dir, new Map());
  const counts = dirCounts.get(dir)!;
  const lower = name.toLowerCase();
  if (!counts.has(lower)) {
    counts.set(lower, 1);
    return name;
  }
  const n = counts.get(lower)! + 1;
  counts.set(lower, n);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

// How much zip data may wait in the Worker for a slow client before we stop
// reading R2. Small exports fit entirely, so their R2 reads still overlap the
// download; big ones stay far below the 128 MB isolate limit.
const EXPORT_BUFFER_BYTES = 4 * 1024 * 1024;

// Small objects are read this many ahead of the one being zipped, whole, so an
// export doesn't wait for R2 once per document. A Worker has at most six
// connections open at once. Bigger objects are only streamed on their turn, so
// this never holds more than READ_AHEAD * READ_AHEAD_BYTES.
const READ_AHEAD = 6;
const READ_AHEAD_BYTES = 512 * 1024;

interface ExportEntry {
  path: string;
  key: string;
  size: number | null; // null = unknown until it is read
}

export async function handleProjectExport(
  request: Request,
  env: Env,
  user: Session,
  url: URL,
): Promise<Response> {
  if (request.method !== "GET") return errorResponse(Errors.NOT_FOUND);

  const projectId = url.pathname.replace(/^\/projects\//, "").replace(/\/export$/, "");

  const role = await resolveRole(env.DB, projectId, user.userId);
  if (role === null) return errorResponse(Errors.NOT_FOUND);
  if (ROLE_RANK[role] < ROLE_RANK["admin"]) return errorResponse(Errors.FORBIDDEN);

  const [projectRow, docsResult, filesResult, foldersResult] = await Promise.all([
    env.DB.prepare("SELECT name FROM projects WHERE id = ?").bind(projectId).first<{ name: string }>(),
    env.DB.prepare("SELECT id, title, folder_id FROM docs WHERE project_id = ?").bind(projectId).all<{ id: string; title: string; folder_id: string | null }>(),
    env.DB.prepare("SELECT id, name, folder_id, size FROM files WHERE project_id = ?").bind(projectId).all<{ id: string; name: string; folder_id: string | null; size: number }>(),
    env.DB.prepare("SELECT id, name, parent_id, type FROM folders WHERE project_id = ?").bind(projectId).all<{ id: string; name: string; parent_id: string | null; type: string }>(),
  ]);

  if (!projectRow) return errorResponse(Errors.NOT_FOUND);

  // Sanitized before joining, so a "/" in a folder name can't add a level.
  const folders = foldersResult.results.map(f => ({ ...f, name: sanitizeSegment(f.name) }));
  const docFolderPaths = buildFolderPaths(folders.filter(f => f.type === "docs"));
  const fileFolderPaths = buildFolderPaths(folders.filter(f => f.type === "files"));

  const zipName = sanitizeSegment(projectRow.name);
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  let wake = () => {};
  const readable = new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    pull() { wake(); },
    cancel() { cancelled = true; wake(); },
  }, new ByteLengthQueuingStrategy({ highWaterMark: EXPORT_BUFFER_BYTES }));

  const zip = new Zip((err, data, final) => {
    if (err) {
      controller.error(err);
      return;
    }
    controller.enqueue(data); // throws once the client is gone, which ends the pump
    if (final) controller.close();
  });

  // fflate's callback is synchronous and can't wait, so wait here instead while
  // the buffer is full: `pull` fires when the client has made room again.
  async function push(file: ZipPassThrough, chunk: Uint8Array, final: boolean) {
    file.push(chunk, final);
    if ((controller.desiredSize ?? 0) <= 0) await new Promise<void>(resolve => { wake = resolve; });
    if (cancelled) throw new Error("Export cancelled by the client");
  }

  // The whole object, or null when it must be streamed instead.
  async function readSmall({ key, size }: ExportEntry): Promise<Uint8Array | null> {
    if (size !== null && size > READ_AHEAD_BYTES) return null;
    const obj = await env.ASSETS.get(key);
    if (!obj) return new Uint8Array(0);
    if (obj.size <= READ_AHEAD_BYTES) return new Uint8Array(await obj.arrayBuffer());
    await obj.body.cancel();
    return null;
  }

  async function streamObject(file: ZipPassThrough, key: string) {
    const obj = await env.ASSETS.get(key);
    if (obj) {
      const reader = obj.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          await push(file, value, false);
        }
      } catch (err) {
        reader.cancel(err).catch(() => {});
        throw err;
      }
    }
    await push(file, new Uint8Array(0), true);
  }

  // Stream the zip asynchronously; return the readable side immediately. Never
  // await this: the pump waits for the client, who only reads once we return.
  (async () => {
    const dirCounts = new Map<string, Map<string, number>>();
    const entry = (dir: string, name: string, key: string, size: number | null): ExportEntry => {
      const unique = deduplicateName(dirCounts, dir, name);
      return { path: dir ? `${dir}/${unique}` : unique, key, size };
    };
    const entries = [
      ...docsResult.results.map(doc => entry(
        doc.folder_id ? (docFolderPaths.get(doc.folder_id) ?? "") : "",
        `${sanitizeSegment(doc.title)}.md`, `${projectId}/${doc.id}`, null)),
      ...filesResult.results.map(f => entry(
        f.folder_id ? (fileFolderPaths.get(f.folder_id) ?? "") : "",
        f.name || "untitled", `files/${f.id}`, f.size)),
    ];

    const ahead: Promise<Uint8Array | null>[] = [];
    let started = 0;
    for (const [i, { path, key }] of entries.entries()) {
      for (; started < Math.min(i + READ_AHEAD, entries.length); started++) {
        const read = readSmall(entries[started]);
        read.catch(() => {}); // reported on its turn
        ahead.push(read);
      }
      const file = new ZipPassThrough(path);
      zip.add(file);
      const body = await ahead.shift()!;
      if (body) await push(file, body, true);
      else await streamObject(file, key);
    }

    zip.end();
  })().catch(err => controller.error(err));

  return new Response(readable, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": contentDispositionValue("attachment", `${zipName}.zip`),
    },
  });
}
