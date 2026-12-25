// Shared date/identity formatting for the admin pages.
//
// Timestamps arrive in two shapes:
//  - ISO 8601 with a zone (JS `toISOString`, most API-DB columns), which
//    `new Date(...)` parses correctly, and
//  - SQLite's `datetime('now')` form "YYYY-MM-DD HH:MM:SS", which is UTC but
//    carries NO zone marker - `new Date(...)` would parse it as LOCAL time
//    and render moderation/audit history shifted by the operator's UTC
//    offset. Detect that shape and append the missing Z.
const SQLITE_DATETIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/;

export function parseDbDate(value: string): Date {
  if (SQLITE_DATETIME.test(value)) {
    return new Date(`${value.replace(" ", "T")}Z`);
  }
  return new Date(value);
}

export function formatDateTime(value: string): string {
  const d = parseDbDate(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatDate(value: string): string {
  const d = parseDbDate(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString();
}

// Unix-ms timestamp (Stripe/plan fields).
export function formatTimestampMs(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

// Unix-seconds timestamp (moderation `until` values).
export function formatTimestampSeconds(seconds: number): string {
  return formatTimestampMs(seconds * 1000);
}

// Avatar-fallback initials: first letter of the first and last words, so
// "Ada Lovelace King" -> "AK" and "Ada" -> "A".
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
