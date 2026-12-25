import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useRetry } from "@/hooks/useRetry";
import { apiFetchJson, countFailures } from "@/lib/apiFetch";
import { getToken } from "@/lib/auth";
import { folderCopy, forgetFolderCopies, saveFolderCopy } from "@/lib/folderCopies";
import { bumpFolderCounts, type FolderCounts } from "@/lib/fileManager";

// The listing state for one folder of the File Manager: folders / docs / files
// plus per-folder counts and the breadcrumb ancestor chain. Owns the load
// lifecycle so the component doesn't have to:
//
// - A monotonically-increasing sequence number tags every load; a response is
//   applied only if it is still the newest request, so rapid navigation can
//   never leave folder A's contents rendered under folder B's URL.
// - The skeleton only appears when a load takes >150ms (the timer also clears
//   the previous folder's rows at that point, so fast loads swap in place).
// - A failed load sets `error` (surfaced as a retry state) instead of leaving
//   the cleared lists looking like an empty folder.
// - A folder seen before shows its last contents straight away and is fetched
//   again behind them (lib/folderCopies). A reply that may predate an edit made
//   here is dropped and asked for again, so it can't bring a deleted row back.

export interface FolderItem {
  id: string;
  name: string;
  project_id: string;
  parent_id: string | null;
  created_at: string;
}

type Role = "viewer" | "editor" | "admin" | "owner";

export interface DocItem {
  id: string;
  title: string;
  folder_id: string | null;
  updated_at: string;
  author_id?: string;
  author_name?: string;
  author_role?: Role | null;
  is_home?: number;
}

export interface FileItem {
  id: string;
  name: string;
  mime_type: string;
  size: number;
  folder_id: string | null;
  uploaded_by: string;
  created_at: string;
  updated_at?: string;
  uploader_name?: string;
  uploader_role?: Role | null;
}

export interface BreadcrumbEntry {
  id: string | null;
  name: string;
}

interface ContentsResponse {
  folders: FolderItem[];
  docs: DocItem[];
  files: FileItem[];
  folderCounts: Record<string, FolderCounts>;
  ancestors: { id: string; name: string }[];
}

export interface FolderContents extends Omit<ContentsResponse, "folderCounts"> {
  /** Whose listing this is: sign-in, site and folder. Null while there is none. */
  key: string | null;
  folderCounts: Map<string, FolderCounts>;
}

const NOTHING: FolderContents = { key: null, folders: [], docs: [], files: [], folderCounts: new Map(), ancestors: [] };

// How often one load asks again because the user kept editing meanwhile.
const MAX_TRIES = 3;

type Update<T> = (prev: T[]) => T[];

export function useFolderContents(projectId: string, folderId: string | null, projectName: string) {
  const key = JSON.stringify([getToken(), projectId, folderId]);
  const [contents, setContents] = useState<FolderContents>(NOTHING);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  // Goes up with every edit made here, never when a load fills the lists.
  const [edits, setEdits] = useState(0);
  const editsRef = useRef(0);
  // Changes already shown in the lists that the server is still saving, and the
  // folder each was made in.
  const savingRef = useRef(new Map<Promise<unknown>, string>());

  const loadingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const loadSeqRef = useRef(0);
  // The folder on screen. Actions hold on to the `reload` of the folder they
  // started in; once the user has left it, that reload must do nothing.
  const shownRef = useRef("");

  // `behindCopy`: rows from the last visit are on screen, so there's no
  // skeleton, and a reply that can't be trusted needn't be used. `behindError`:
  // the error stays on screen until this load works.
  const load = useCallback(async (behindCopy: boolean, behindError = false) => {
    if (shownRef.current !== key) return;
    const seq = ++loadSeqRef.current;
    if (!behindError) setError(null);
    clearTimeout(loadingTimerRef.current);
    if (!behindCopy && !behindError) {
      loadingTimerRef.current = setTimeout(() => {
        setLoading(true);
        setContents(prev => ({ ...NOTHING, ancestors: prev.ancestors }));
      }, 150);
    }

    const folderParam = folderId ? `?folderId=${folderId}` : "";
    const unsaved = () => [...savingRef.current].filter(([, madeIn]) => madeIn === key).map(([request]) => request);
    let result;
    for (let tries = 1; ; tries++) {
      while ((behindCopy || tries > 1) && unsaved().length > 0) await Promise.allSettled(unsaved());
      // A newer load started while this one was in flight - let it win.
      if (seq !== loadSeqRef.current) return;
      const editsBefore = editsRef.current;
      result = await apiFetchJson<ContentsResponse>(`/api/projects/${projectId}/contents${folderParam}`);
      if (seq !== loadSeqRef.current) return;
      if (!result.ok || (editsRef.current === editsBefore && unsaved().length === 0)) break;
      if (tries === MAX_TRIES) {
        if (behindCopy) return;
        break;
      }
    }
    clearTimeout(loadingTimerRef.current);
    if (result.redirected) return;

    setFailures(countFailures(result));
    if (result.ok && result.data) {
      const { folders, docs, files, folderCounts, ancestors } = result.data;
      setContents({ key, folders, docs, files, folderCounts: new Map(Object.entries(folderCounts)), ancestors });
      setError(null);
    } else {
      forgetFolderCopies(key);
      setContents(prev => ({ ...NOTHING, ancestors: prev.ancestors }));
      setError(result.error ?? "Failed to load this folder.");
    }
    setLoading(false);
  }, [key, projectId, folderId]);

  useRetry(failures, () => void load(false, true));

  // Before paint, so a folder seen before doesn't flash the previous one.
  useLayoutEffect(() => {
    shownRef.current = key;
    setFailures(0);
    const copy = folderCopy(key);
    if (copy) {
      setContents(copy);
      setLoading(false);
    }
    void load(copy !== undefined);
    return () => {
      loadSeqRef.current++;
      clearTimeout(loadingTimerRef.current);
    };
  }, [load, key]);

  useEffect(() => saveFolderCopy(contents), [contents]);

  const markEdited = useCallback(() => {
    editsRef.current++;
    setEdits(n => n + 1);
  }, []);
  // A setter belongs to the folder it was made for: an action that finishes
  // after the user has moved on must not touch the folder now on screen.
  const { setFolders, setDocs, setFiles } = useMemo(() => {
    const setter = <K extends "folders" | "docs" | "files">(list: K) => (update: Update<FolderContents[K][number]>) => {
      markEdited();
      setContents(prev => prev.key === key
        ? { ...prev, [list]: (update as Update<unknown>)(prev[list]) }
        : prev);
    };
    return { setFolders: setter("folders"), setDocs: setter("docs"), setFiles: setter("files") };
  }, [key, markEdited]);

  // Optimistic badge update for a child folder after a local move/upload/
  // delete - cheaper than refetching /contents per mutation. A failed mutation
  // reloads, which replaces the whole map with fresh server counts.
  const bumpFolderCount = useCallback((id: string, delta: Partial<FolderCounts>) => {
    editsRef.current++;
    setContents(prev => ({ ...prev, folderCounts: bumpFolderCounts(prev.folderCounts, id, delta) }));
  }, []);

  // Wrap the request behind a change that is already in the lists, so that no
  // load trusts a reply from before the server has it.
  const saving = useCallback(async <T,>(request: Promise<T>): Promise<T> => {
    savingRef.current.set(request, key);
    try {
      return await request;
    } finally {
      savingRef.current.delete(request);
      editsRef.current++;
    }
  }, [key]);

  // Breadcrumb path comes from the API's ancestors response. URL (folderId
  // prop) is the source of truth for the current folder.
  const { folders, docs, files, folderCounts, ancestors } = contents;
  const path = useMemo<BreadcrumbEntry[]>(() => [{ id: null, name: projectName }, ...ancestors], [projectName, ancestors]);
  const reload = useCallback(() => load(false), [load]);

  return { folders, setFolders, docs, setDocs, files, setFiles, folderCounts, bumpFolderCount, saving, edits, path, loading, error, reload };
}
