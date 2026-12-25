import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetchJson } from "@/lib/apiFetch";
import { isDocImportName, stripDocImportExt } from "@/lib/fileManager";
import { EXCALIDRAW_MIME, EXCALIDRAW_EXT } from "@/lib/excalidraw";
import type { DocItem, FileItem } from "@/hooks/useFolderContents";

// Upload pipeline for the File Manager. Each dropped/picked file gets an
// UploadEntry rendered as an Attachment card; entries advance
// queued → uploading → (removed | error), and error → queued on retry.
//
// - At most MAX_CONCURRENT_UPLOADS POSTs run at once; the rest wait in a FIFO
//   queue (a 300-file drop no longer fires 300 parallel requests).
// - Files over the server's 50MB cap fail immediately client-side instead of
//   uploading the whole payload just to be rejected.
// - Uploads remember the folder they were dropped into; the success handler
//   only appends the new row when the user is still viewing that folder
//   (otherwise the row silently appears in whatever folder they navigated to).
//
// Uploads deliberately go through fetch (apiFetchJson), not XHR: the demo mode
// patches window.fetch, and apiFetch owns the auth header + forced-logout
// handling. The trade-off is no per-file progress percentage.

export interface UploadEntry {
  id: number;
  name: string;
  size: number;
  mime: string;
  status: "queued" | "uploading" | "error";
  error?: string;
  // Failed, but worth another try (a file that is too large isn't).
  canRetry?: boolean;
}

interface UploadJob {
  entryId: number;
  file: File;
  // Where it was dropped. The user may be in another folder or site by now.
  projectId: string;
  folderId: string | null;
}

const MAX_CONCURRENT_UPLOADS = 3;
const MAX_UPLOAD_SIZE = 50 * 1024 * 1024; // keep in sync with the API's MAX_SIZE

interface UseUploadsOptions {
  projectId: string;
  currentFolderId: string | null;
  onDocCreated: (doc: DocItem) => void;
  // Called on success while the user is still viewing the target folder.
  appendDoc: (doc: DocItem) => void;
  appendFile: (file: FileItem) => void;
  // Called on success when the user has navigated away from the target folder
  // - it may now be a child row whose count badge should include the upload.
  onUploadedElsewhere?: (kind: "docs" | "files", folderId: string | null) => void;
}

export function useUploads({ projectId, currentFolderId, onDocCreated, appendDoc, appendFile, onUploadedElsewhere }: UseUploadsOptions) {
  const [uploads, setUploads] = useState<UploadEntry[]>([]);
  const uploadIdRef = useRef(0);
  const activeRef = useRef(0);
  const queueRef = useRef<UploadJob[]>([]);
  // Failed uploads by entry id, kept until they are retried or dismissed.
  const failedRef = useRef(new Map<number, UploadJob>());

  // Read the current site and folder through a ref so queued jobs compare
  // against where the user is *now*, not where they were when the job was
  // enqueued.
  const currentRef = useRef({ projectId, folderId: currentFolderId });
  useEffect(() => { currentRef.current = { projectId, folderId: currentFolderId }; }, [projectId, currentFolderId]);

  const runUpload = useCallback(async (job: UploadJob) => {
    const { entryId, file, projectId, folderId } = job;
    const sameSite = () => currentRef.current.projectId === projectId;
    const sameFolder = () => sameSite() && currentRef.current.folderId === folderId;
    setUploads(prev => prev.map(u => (u.id === entryId ? { ...u, status: "uploading" } : u)));
    let ok = false;
    let errorText: string | undefined;
    try {
      // .md / .txt files → import content as a new document. Everything else
      // (including dropped .excalidraw drawings) falls through to a file upload.
      if (isDocImportName(file.name)) {
        const content = await file.text();
        const title = stripDocImportExt(file.name) || "Untitled";
        const docResult = await apiFetchJson<DocItem>("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, content, projectId, folderId }),
        });
        if (docResult.ok && docResult.data) {
          if (sameSite()) onDocCreated(docResult.data);
          if (sameFolder()) appendDoc(docResult.data);
          else if (sameSite()) onUploadedElsewhere?.("docs", folderId);
          ok = true;
        } else {
          errorText = docResult.error;
        }
      } else {
        // Everything else → upload as a native file entry. Imported/dropped
        // .excalidraw files arrive with an empty or application/json MIME, so
        // re-type them to the vendor MIME for the demo server, which stores the
        // declared type (the API derives its own from the name and bytes).
        const upload = file.name.toLowerCase().endsWith(EXCALIDRAW_EXT)
          ? new File([file], file.name, { type: EXCALIDRAW_MIME })
          : file;
        const form = new FormData();
        form.append("file", upload);
        form.append("projectId", projectId);
        if (folderId) form.append("folderId", folderId);
        const uploadResult = await apiFetchJson<FileItem>("/api/files", { method: "POST", body: form });
        if (uploadResult.ok && uploadResult.data) {
          if (sameFolder()) appendFile(uploadResult.data);
          else if (sameSite()) onUploadedElsewhere?.("files", folderId);
          ok = true;
        } else {
          errorText = uploadResult.error;
        }
      }
    } catch (e) {
      // Network-level failure (offline, aborted) - surface what we have so the
      // card isn't just a bare "Upload failed".
      errorText = e instanceof Error ? e.message : undefined;
    } finally {
      // On success drop the card; on failure flip it to "error" so it lingers
      // (with retry and dismiss actions and the server's reason) instead of
      // vanishing.
      if (!ok) failedRef.current.set(entryId, job);
      setUploads(prev =>
        ok
          ? prev.filter(u => u.id !== entryId)
          : prev.map(u => (u.id === entryId ? { ...u, status: "error", error: errorText, canRetry: true } : u)),
      );
    }
  }, [onDocCreated, appendDoc, appendFile, onUploadedElsewhere]);

  const pump = useCallback(() => {
    while (activeRef.current < MAX_CONCURRENT_UPLOADS && queueRef.current.length > 0) {
      const job = queueRef.current.shift()!;
      activeRef.current++;
      runUpload(job).finally(() => {
        activeRef.current--;
        pump();
      });
    }
  }, [runUpload]);

  // Enqueue a batch of files targeting the folder that is current *now* (the
  // drop-time folder, even if the user navigates away before the POST runs).
  const enqueueFiles = useCallback((files: File[]) => {
    const { projectId, folderId } = currentRef.current;
    // Build all entries first and apply one state update - N per-file updater
    // passes would copy the growing array O(N²) times on a large drop.
    const entries: UploadEntry[] = [];
    for (const file of files) {
      const id = ++uploadIdRef.current;
      if (file.size > MAX_UPLOAD_SIZE) {
        entries.push({ id, name: file.name, size: file.size, mime: file.type, status: "error", error: "File too large. Maximum size is 50MB." });
        continue;
      }
      entries.push({ id, name: file.name, size: file.size, mime: file.type, status: "queued" });
      queueRef.current.push({ entryId: id, file, projectId, folderId });
    }
    if (entries.length > 0) setUploads(prev => [...prev, ...entries]);
    pump();
  }, [pump]);

  // Sends a failed upload again, to the site and folder it was first meant for.
  const retryUpload = useCallback((id: number) => {
    const job = failedRef.current.get(id);
    if (!job) return;
    failedRef.current.delete(id);
    queueRef.current.push(job);
    setUploads(prev => prev.map(u => (u.id === id ? { ...u, status: "queued", error: undefined, canRetry: false } : u)));
    pump();
  }, [pump]);

  const dismissUpload = useCallback((id: number) => {
    failedRef.current.delete(id);
    setUploads(prev => prev.filter(u => u.id !== id));
  }, []);

  return { uploads, enqueueFiles, retryUpload, dismissUpload };
}
