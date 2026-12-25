import { getToken, clearToken } from "./auth";
import { forgetFolderCopies } from "./folderCopies";

// Wraps fetch for API calls so account-level rejections from the API worker's
// session check (disabled / suspended) and expired sessions consistently log the
// user out and bounce them back to /login with a reason banner. Anything else falls
// through unchanged.
//
// Use this for any request that hits an authenticated endpoint. Anonymous
// endpoints can still call fetch directly.
export interface ApiFetchOptions extends RequestInit {
  // When true, do not auto-attach the Authorization header. Defaults to false.
  skipAuth?: boolean;
}

export interface ApiFetchJsonOptions extends ApiFetchOptions {
  // Give up after this long and resolve as a request that got no reply. Not
  // for use together with `signal`.
  timeoutMs?: number;
}

export interface ApiResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
  status: number;
  // True when apiFetch handled this response by triggering a forced redirect
  // (401 expired, 403 disabled/suspended). Callers should bail out of post-
  // response logic - the page is unloading.
  redirected?: boolean;
}

// Marker header on the body-less stub Response apiFetch returns when it
// redirects. Lets apiFetchJson distinguish "we redirected" from "endpoint
// genuinely returned an empty body" without depending on `response.body === null`.
const REDIRECT_MARKER = "X-Auth-Redirect";

const SIGN_IN_PATHS = ["/login", "/register"];

const CONNECTION_ERROR = "Could not connect to the server.";

function buildLoginUrl(reason: string): string {
  const here = window.location.pathname + window.location.search;
  // Don't bother with next= for trivially-empty paths.
  const next = here && here !== "/" ? `&next=${encodeURIComponent(here)}` : "";
  return `/login?reason=${reason}${next}`;
}

function redirectStub(status: number): Response {
  return new Response(null, { status, headers: { [REDIRECT_MARKER]: "1" } });
}

export async function apiFetch(input: string, options: ApiFetchOptions = {}): Promise<Response> {
  const { skipAuth, headers: extraHeaders, ...rest } = options;

  const headers = new Headers(extraHeaders);
  if (!skipAuth) {
    const token = getToken();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  // A change can alter any folder listing. Forget the saved ones now, and again
  // once it's done, for any that were saved while it was under way.
  const isChange = !["GET", "HEAD"].includes(rest.method?.toUpperCase() ?? "GET");
  if (isChange) forgetFolderCopies();
  let response: Response;
  try {
    response = await fetch(input, { ...rest, headers });
  } finally {
    if (isChange) forgetFolderCopies();
  }

  if (response.status === 401) {
    // Already signing in: this is a late reply to the page that sent them here.
    // Redirecting again would make /login the place to come back to, and lose
    // the document they opened.
    if (SIGN_IN_PATHS.includes(window.location.pathname)) return redirectStub(401);
    clearToken();
    window.location.replace(buildLoginUrl("expired"));
    return redirectStub(401);
  }

  if (response.status === 403) {
    // Peek at the body without consuming it for the caller.
    const reason = await peekAccountRejectReason(response);
    if (reason) {
      clearToken();
      // Replace so the back button doesn't bounce them back into a doomed page.
      window.location.replace(buildLoginUrl(reason));
      return redirectStub(403);
    }
  }

  return response;
}

// Convenience wrapper for the common `{ ok, data?, error? }` JSON envelope used
// across the API. Returns a result object that always has `status`, plus
// `redirected: true` when apiFetch handed back a marker stub during a forced
// redirect (the page is unloading; callers should bail). A request that never
// got a reply (offline, dropped connection, `timeoutMs`) resolves with
// `status: 0`; only an aborted one still rejects.
export async function apiFetchJson<T = unknown>(
  input: string,
  { timeoutMs, ...options }: ApiFetchJsonOptions = {},
): Promise<ApiResult<T>> {
  if (timeoutMs !== undefined) {
    const giveUp = new AbortController();
    const timer = setTimeout(() => giveUp.abort(), timeoutMs);
    try {
      return await apiFetchJson<T>(input, { ...options, signal: giveUp.signal });
    } catch (err) {
      if (!giveUp.signal.aborted) throw err;
      return { ok: false, status: 0, error: CONNECTION_ERROR };
    } finally {
      clearTimeout(timer);
    }
  }
  let response: Response;
  try {
    response = await apiFetch(input, options);
  } catch (err) {
    if (options.signal?.aborted || (err as Error | null)?.name === "AbortError") throw err;
    return { ok: false, status: 0, error: CONNECTION_ERROR };
  }
  if (response.headers.get(REDIRECT_MARKER)) {
    return { ok: false, status: response.status, redirected: true };
  }
  try {
    const json = await response.json() as { ok: boolean; data?: T; error?: string };
    return { ...json, status: response.status };
  } catch {
    // Aborted while the body was still coming in.
    if (options.signal?.aborted) throw options.signal.reason;
    return { ok: false, status: response.status };
  }
}

/** Whether a reply says nothing about what was asked for: the server failed or was too busy. */
export function serverFailed(status: number): boolean {
  return status >= 500 || status === 429;
}

/**
 * How many times in a row a load has now failed, for useRetry. Only counts
 * failures where asking again may help: no reply, or the server had a problem.
 */
export function countFailures(...results: (ApiResult<unknown> | undefined)[]): (before: number) => number {
  const failed = results.some(r => r && !r.redirected && (r.status === 0 || serverFailed(r.status)));
  return before => (failed ? before + 1 : 0);
}

/** What to tell the user about a failed request: `fallback`, unless it never reached the server. */
export function failureMessage(result: ApiResult<unknown>, fallback: string): string {
  return result.status === 0 ? CONNECTION_ERROR : fallback;
}

async function peekAccountRejectReason(response: Response): Promise<string | null> {
  try {
    const cloned = response.clone();
    const data = await cloned.json() as { error?: string };
    if (data.error === "account_disabled") return "disabled";
    if (data.error === "account_suspended") return "suspended";
  } catch {
    // not JSON, or unexpected shape - treat as a generic 403, not an account reject
  }
  return null;
}
