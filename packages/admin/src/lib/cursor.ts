// Opaque base64url keyset cursor encoding a (created_at, id) position.
//
// Shared by the paginated admin list endpoints (audit, users, projects, reports):
// each sorts newest-first by (created_at DESC, id DESC) and pages by seeking
// to the last row already shown, which keeps deep paging O(page) instead of
// O(offset). The cursor only encodes a position, so tampering merely changes
// where an already-authorized admin pages from - it is intentionally not signed.

import type { Context } from "hono";
import type { AppEnv } from "../index";

export interface KeysetCursor {
  // created_at of the last row on the page just shown.
  ts: string;
  // id of that same row (tiebreak within an equal created_at).
  id: string;
}

export function encodeCursor(cursor: KeysetCursor): string {
  return btoa(JSON.stringify(cursor))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function decodeCursor(raw: string): KeysetCursor | null {
  try {
    const json = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    const obj: unknown = JSON.parse(json);
    if (
      obj &&
      typeof obj === "object" &&
      typeof (obj as KeysetCursor).ts === "string" &&
      typeof (obj as KeysetCursor).id === "string"
    ) {
      return { ts: (obj as KeysetCursor).ts, id: (obj as KeysetCursor).id };
    }
    return null;
  } catch {
    return null;
  }
}

// The request's ?cursor=: null on the first page, a 400 Response when malformed.
export function readCursor(c: Context<AppEnv>): KeysetCursor | null | Response {
  const raw = c.req.query("cursor");
  if (!raw) return null;
  return decodeCursor(raw) ?? c.json({ ok: false, error: "Invalid cursor" }, 400);
}

// Splits rows fetched with LIMIT pageSize + 1: the extra row only says that an
// older page exists.
export function splitPage<T extends { created_at: string; id: string }>(
  rows: T[],
  pageSize: number,
): { page: T[]; nextCursor: string | null } {
  if (rows.length <= pageSize) return { page: rows, nextCursor: null };
  const page = rows.slice(0, pageSize);
  const last = page[pageSize - 1];
  return { page, nextCursor: encodeCursor({ ts: last.created_at, id: last.id }) };
}

// The keyset predicate + binds selecting rows strictly "older" than the
// cursor under ORDER BY (<tsCol> DESC, <idCol> DESC). Column names are
// caller-supplied SQL identifiers (e.g. "u.created_at" / "u.id") and must
// NEVER be user input. Returns an empty clause for a null cursor (first page).
//
// A row-value comparison rather than the equivalent
// `ts < ? OR (ts = ? AND id < ?)`: SQLite turns the row value into a range
// seek on a created_at index, whereas the OR form plans as a full index scan
// (or a MULTI-INDEX OR plus a sort of everything older), so page N would read
// every row before it. Both columns are NOT NULL wherever this is used, so
// the two forms select the same rows.
export function keysetClause(
  cursor: KeysetCursor | null,
  tsCol: string,
  idCol: string,
): { sql: string; binds: string[] } {
  if (!cursor) return { sql: "", binds: [] };
  return {
    sql: `(${tsCol}, ${idCol}) < (?, ?)`,
    binds: [cursor.ts, cursor.id],
  };
}
