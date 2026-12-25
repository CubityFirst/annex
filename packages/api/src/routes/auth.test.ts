// Sign in with auth.cubityfir.st, end to end through the worker's fetch
// handler against a fake OpenID provider and a real SQLite main DB.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createSqliteD1, type SqliteD1 } from "../test/sqliteD1";
import { instrument, type D1Call } from "../test/instrumentD1";
import { createFakeIdp, type FakeIdp, type FakeUser } from "../test/fakeIdp";
import { setOidcFetchForTests, HOST_PREFIX, STATE_COOKIE, handoffCookieName as bareHandoffCookieName, stateCookieName as bareStateCookieName } from "./auth";
import { clearOidcCaches, identityFetch } from "../account/oidc";
import { clearIdentityCache, type IdentityService, type IdentityUser } from "../account/identity";
import { loadCurrentSession } from "../account/session";
import { ProjectFeatures } from "../lib";
import worker, { type Env } from "../index";

const APP = "https://docs.test";
// APP is https, so the sign-in cookies carry the __Host- prefix.
const stateCookieName = (state: string) => bareStateCookieName(state, true);
const handoffCookieName = (attempt: string) => bareHandoffCookieName(attempt, true);
const CALLBACK = `${APP}/api/auth/callback`;
const SECRET = "jwt-secret";

let db: SqliteD1;
let idp: FakeIdp;
let identity: { getUser: ReturnType<typeof vi.fn>; getUsers: ReturnType<typeof vi.fn>; findUserByEmail: ReturnType<typeof vi.fn>; listDeletedUsers: ReturnType<typeof vi.fn> };
let extraEnv: Partial<Env>;

const ALICE: FakeUser = { sub: "user-alice", email: "alice@example.com", name: "Alice", roles: ["user"] };

function identityUser(over: Partial<IdentityUser> = {}): IdentityUser {
  return { id: ALICE.sub, email: ALICE.email, name: ALICE.name, emailVerified: true, isAdmin: false, status: "active", suspendedUntil: null, createdAt: "2025-01-01T00:00:00.000Z", ...over };
}

function env(): Env {
  return {
    DB: db.db,
    JWT_SECRET: SECRET,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: "annex-docs",
    OIDC_CLIENT_SECRET: "s3cret",
    APP_ORIGIN: APP,
    IDENTITY: identity as unknown as IdentityService,
    ...extraEnv,
  } as unknown as Env;
}

function call(method: string, path: string, init: { token?: string; cookie?: string; body?: unknown; ctx?: ExecutionContext } = {}) {
  const headers: Record<string, string> = {};
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.cookie) headers.Cookie = init.cookie;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  return worker.fetch(new Request(`https://api${path}`, {
    method,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    redirect: "manual",
  }), env(), init.ctx);
}

function cookieFrom(res: Response, name = STATE_COOKIE): string {
  // The login-state cookie is named per sign-in (__Host-annex_oidc_<state>).
  const prefix = name === STATE_COOKIE ? `${HOST_PREFIX}${STATE_COOKIE}_` : `${name}=`;
  const set = res.headers.getSetCookie().find(c => c.startsWith(prefix)) ?? "";
  return set.split(";")[0];
}

function fragment(res: Response): URLSearchParams {
  const loc = res.headers.get("Location")!;
  expect(loc.startsWith(`${APP}/auth/complete#`)).toBe(true);
  return new URLSearchParams(loc.slice(loc.indexOf("#") + 1));
}

// The completion page's exchange for a callback response: its attempt id
// (from the fragment) and that attempt's handoff cookie.
function handoff(cb: Response): { path: string; cookie: string; name: string } {
  const attempt = fragment(cb).get("attempt")!;
  expect(attempt).toMatch(/^[0-9a-f]{32}$/);
  const name = handoffCookieName(attempt);
  return { path: `/auth/exchange?attempt=${attempt}`, cookie: cookieFrom(cb, name), name };
}

// login -> authorize at the IdP -> callback; returns the callback response.
async function signIn(user: FakeUser = ALICE, returnTo = "/projects"): Promise<Response> {
  const login = await call("GET", `/auth/login?return_to=${encodeURIComponent(returnTo)}`);
  expect(login.status).toBe(302);
  const callbackUrl = new URL(idp.authorize(login.headers.get("Location")!, user));
  return call("GET", `/auth/callback${callbackUrl.search}`, { cookie: cookieFrom(login) });
}

async function signInToken(user: FakeUser = ALICE): Promise<string> {
  const cb = await signIn(user);
  expect(fragment(cb).get("status")).toBe("ok");
  const h = handoff(cb);
  const ex = await call("POST", h.path, { cookie: h.cookie });
  expect(ex.status).toBe(200);
  return ((await ex.json()) as { data: { token: string } }).data.token;
}

beforeEach(async () => {
  db = createSqliteD1();
  idp = await createFakeIdp({ clients: { "annex-docs": { secret: "s3cret", redirectUris: [CALLBACK] } } });
  setOidcFetchForTests(idp.fetch);
  clearOidcCaches();
  clearIdentityCache();
  extraEnv = {};
  identity = {
    getUser: vi.fn(async () => identityUser()),
    getUsers: vi.fn(async () => []),
    findUserByEmail: vi.fn(async () => null),
    listDeletedUsers: vi.fn(async () => []),
  };
});

afterEach(() => setOidcFetchForTests(undefined));

describe("GET /auth/login", () => {
  it("redirects to the issuer's authorize endpoint with PKCE, state and nonce, and sets a sealed state cookie", async () => {
    const res = await call("GET", "/auth/login?return_to=/projects/p1");
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("Location")!);
    expect(`${loc.origin}${loc.pathname}`).toBe(`${idp.issuer}/oauth/authorize`);
    expect(loc.searchParams.get("client_id")).toBe("annex-docs");
    expect(loc.searchParams.get("redirect_uri")).toBe(CALLBACK);
    expect(loc.searchParams.get("scope")).toBe("openid profile email roles groups");
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
    expect(loc.searchParams.get("state")).toBeTruthy();
    expect(loc.searchParams.get("nonce")).toBeTruthy();
    const cookie = res.headers.get("Set-Cookie")!;
    expect(cookie).toContain(`${stateCookieName(loc.searchParams.get("state")!)}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    // __Host- (exact host, Secure, Path=/, no Domain): a sibling subdomain
    // can't plant its own sign-in cookie for this host.
    expect(cookie.startsWith(`${HOST_PREFIX}${STATE_COOKIE}_`)).toBe(true);
    expect(cookie).toContain("Path=/;");
    expect(cookie).not.toContain("Domain=");
  });

  it("keeps the bare cookie name, scoped to /api/auth, on plain-http local dev", async () => {
    extraEnv = { APP_ORIGIN: "http://localhost:5173" };
    const cookie = (await call("GET", "/auth/login")).headers.get("Set-Cookie")!;
    expect(cookie.startsWith(`${STATE_COOKIE}_`)).toBe(true);
    expect(cookie).toContain("Path=/api/auth");
    expect(cookie).not.toContain("Secure");
  });

  it("only passes prompt=login through", async () => {
    const forced = new URL((await call("GET", "/auth/login?prompt=login")).headers.get("Location")!);
    expect(forced.searchParams.get("prompt")).toBe("login");
    const other = new URL((await call("GET", "/auth/login?prompt=none")).headers.get("Location")!);
    expect(other.searchParams.has("prompt")).toBe(false);
  });

  it("503s when sign-in isn't configured", async () => {
    extraEnv = { OIDC_CLIENT_ID: undefined };
    expect((await call("GET", "/auth/login")).status).toBe(503);
  });
});

describe("GET /auth/callback", () => {
  it("verifies the id_token, upserts the users mirror and hands the browser a single-use code in a cookie", async () => {
    const res = await signIn(ALICE, "/projects/p1");
    expect(res.status).toBe(302);
    expect(res.headers.getSetCookie().find(c => c.startsWith(`${HOST_PREFIX}${STATE_COOKIE}_`))).toContain("Max-Age=0");
    const frag = fragment(res);
    expect(frag.get("return_to")).toBe("/projects/p1");
    // The code never appears in a URL: only in an HttpOnly, SameSite=Strict cookie.
    expect(frag.get("code")).toBeNull();
    expect(res.headers.get("Location")).not.toContain("code=");
    const h = handoff(res);
    const set = res.headers.getSetCookie().find(c => c.startsWith(`${h.name}=`))!;
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Strict");
    expect(set).toContain("Path=/;");
    expect(set).toContain("Secure");
    const cookie = h.cookie;
    expect(cookie.length).toBeGreaterThan(60);

    expect(db.sqlite.prepare("SELECT email, name, is_admin, status FROM users WHERE id = ?").get(ALICE.sub))
      .toEqual({ email: ALICE.email, name: ALICE.name, is_admin: 0, status: "active" });
    const session = db.sqlite.prepare("SELECT kind, id_token, handoff_hash FROM sessions WHERE user_id = ?").get(ALICE.sub) as Record<string, string>;
    expect(session.kind).toBe("app");
    expect(session.id_token.split(".")).toHaveLength(3);
    expect(session.handoff_hash).toBeTruthy();

    const ex = await call("POST", h.path, { cookie });
    expect(ex.status).toBe(200);
    expect(ex.headers.getSetCookie().find(c => c.startsWith(`${h.name}=`))).toContain("Max-Age=0");
    const token = ((await ex.json()) as { data: { token: string } }).data.token;
    // The code is single use.
    expect((await call("POST", h.path, { cookie })).status).toBe(400);

    const me = await call("GET", "/me/favourite-sites", { token });
    expect(me.status).toBe(200);
  });

  it("signs nobody in from a completion link or a code in the body - only the browser holding the cookie", async () => {
    const res = await signIn();
    const h = handoff(res);
    const value = h.cookie.split("=")[1];
    expect((await call("POST", h.path)).status).toBe(400);
    expect((await call("POST", h.path, { body: { code: value } })).status).toBe(400);
    // The rightful browser still can (the failed attempts didn't burn it).
    expect((await call("POST", h.path, { cookie: h.cookie })).status).toBe(200);
  });

  it("redeems each of two sign-ins finishing at once in one browser as its own session", async () => {
    const BOB: FakeUser = { sub: "user-bob", email: "bob@example.com", name: "Bob", roles: ["user"] };
    const a = handoff(await signIn(ALICE));
    const b = handoff(await signIn(BOB));
    const jar = `${a.cookie}; ${b.cookie}`;
    const tokenFor = async (path: string) => ((await (await call("POST", path, { cookie: jar })).json()) as { data: { token: string } }).data.token;
    const userOf = (t: string) => JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).userId;
    expect(userOf(await tokenFor(a.path))).toBe(ALICE.sub);
    expect(userOf(await tokenFor(b.path))).toBe(BOB.sub);
  });

  it("refreshes name/email on the mirror and the member snapshots at sign-in", async () => {
    await signInToken();
    db.sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p1', 'P', 'x', 't')").run();
    db.sqlite.prepare("INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at) VALUES ('m1', 'p1', ?, 'old@example.com', 'Old', 'editor', 'x', 't')").run(ALICE.sub);
    await signInToken({ ...ALICE, name: "Alice Liddell", email: "liddell@example.com" });
    expect(db.sqlite.prepare("SELECT name, email FROM users WHERE id = ?").get(ALICE.sub)).toEqual({ name: "Alice Liddell", email: "liddell@example.com" });
    expect(db.sqlite.prepare("SELECT name, email FROM project_members WHERE id = 'm1'").get()).toEqual({ name: "Alice Liddell", email: "liddell@example.com" });
  });

  it("records admin from the roles claim", async () => {
    await signInToken({ ...ALICE, roles: ["user", "admin"] });
    expect(db.sqlite.prepare("SELECT is_admin FROM users WHERE id = ?").get(ALICE.sub)).toEqual({ is_admin: 1 });
  });

  it("refuses a callback without the state cookie", async () => {
    const login = await call("GET", "/auth/login");
    const cb = new URL(idp.authorize(login.headers.get("Location")!, ALICE));
    const res = await call("GET", `/auth/callback${cb.search}`);
    expect(fragment(res).get("error")).toBe("login_expired");
    expect(idp.tokenRequests).toBe(0);
  });

  it("refuses a forged state cookie", async () => {
    const login = await call("GET", "/auth/login");
    const cb = new URL(idp.authorize(login.headers.get("Location")!, ALICE));
    const [name, value] = cookieFrom(login).split("=");
    const [body] = value.split(".");
    const res = await call("GET", `/auth/callback${cb.search}`, { cookie: `${name}=${body}.AAAA` });
    expect(fragment(res).get("error")).toBe("login_expired");
  });

  it("refuses a state mismatch (another login's sealed state under this login's cookie name)", async () => {
    const first = await call("GET", "/auth/login");
    const second = await call("GET", "/auth/login");
    const cb = new URL(idp.authorize(first.headers.get("Location")!, ALICE));
    const secondValue = cookieFrom(second).split("=")[1];
    const res = await call("GET", `/auth/callback${cb.search}`, { cookie: `${stateCookieName(cb.searchParams.get("state")!)}=${secondValue}` });
    expect(fragment(res).get("error")).toBeTruthy();
    expect(fragment(res).get("code")).toBeNull();
    expect(idp.tokenRequests).toBe(0);
  });

  it("refuses an id_token with the wrong nonce", async () => {
    idp.tamper.nonce = "attacker-nonce";
    const res = await signIn();
    expect(fragment(res).get("error")).toBe("invalid_token_response");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("refuses an id_token for another audience", async () => {
    idp.tamper.aud = "someone-else";
    expect(fragment(await signIn()).get("error")).toBe("invalid_token_response");
  });

  it("refuses an id_token from another issuer", async () => {
    idp.tamper.iss = "https://evil.test";
    expect(fragment(await signIn()).get("error")).toBe("invalid_token_response");
  });

  it("refuses an expired id_token", async () => {
    idp.tamper.expSec = Math.floor(Date.now() / 1000) - 3600;
    expect(fragment(await signIn()).get("error")).toBe("invalid_token_response");
  });

  it("refuses an id_token whose signature doesn't verify against the JWKS", async () => {
    idp.tamper.signWithOtherKey = true;
    expect(fragment(await signIn()).get("error")).toBe("invalid_signature");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
  });

  it("keeps two sign-ins started in different tabs apart until both callbacks land", async () => {
    const BOB: FakeUser = { sub: "user-bob", email: "bob@example.com", name: "Bob", roles: ["user"] };
    const first = await call("GET", "/auth/login?return_to=/a");
    const second = await call("GET", "/auth/login?return_to=/b");
    const jar = `${cookieFrom(first)}; ${cookieFrom(second)}`;
    const cbA = await call("GET", `/auth/callback${new URL(idp.authorize(first.headers.get("Location")!, ALICE)).search}`, { cookie: jar });
    // The first callback clears only its own state cookie.
    expect(cbA.headers.getSetCookie().filter(c => c.includes("Max-Age=0")).map(c => c.split("=")[0])).toEqual([cookieFrom(first).split("=")[0]]);
    const cbB = await call("GET", `/auth/callback${new URL(idp.authorize(second.headers.get("Location")!, BOB)).search}`, { cookie: jar });
    expect([fragment(cbA).get("return_to"), fragment(cbB).get("return_to")]).toEqual(["/a", "/b"]);
    expect([fragment(cbA).get("status"), fragment(cbB).get("status")]).toEqual(["ok", "ok"]);
  });

  it("passes an OAuth error code through, never the description", async () => {
    const login = await call("GET", "/auth/login");
    const state = new URL(login.headers.get("Location")!).searchParams.get("state")!;
    const res = await call("GET", `/auth/callback?error=access_denied&error_description=%3Cscript%3E&state=${state}`, { cookie: cookieFrom(login) });
    const frag = fragment(res);
    expect(frag.get("error")).toBe("access_denied");
    expect([...frag.keys()]).toEqual(["error"]);
  });

  it("refuses a user whose Annex data is scheduled for deletion", async () => {
    await signInToken();
    db.sqlite.prepare("INSERT INTO user_deletions (user_id, id, requested_by, requested_by_email, execute_after) VALUES (?, 'd1', 'admin', 'a@x', 0)").run(ALICE.sub);
    expect(fragment(await signIn()).get("error")).toBe("account_disabled");
  });

  it("refuses an account Annex has processed as deleted on the identity service", async () => {
    db.sqlite.prepare("INSERT INTO identity_deletions (user_id, deleted_at, deleted_by) VALUES (?, 1, 'self')").run(ALICE.sub);
    expect(fragment(await signIn()).get("error")).toBe("account_deleted");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
  });

  it("falls back to / for an off-site return_to", async () => {
    for (const bad of ["https://evil.test/", "//evil.test", "/\\evil.test", "javascript:alert(1)"]) {
      const res = await signIn(ALICE, bad);
      expect(fragment(res).get("return_to")).toBe("/");
    }
  });
});

describe("server-side OIDC requests over the IDENTITY_OIDC service binding", () => {
  it("does discovery, JWKS and the token exchange through the binding, never a direct fetch", async () => {
    const direct = vi.fn(async () => { throw new Error("same-zone fetch would hit the origin"); });
    setOidcFetchForTests(direct as unknown as typeof fetch);
    const viaBinding = vi.fn((url: string, init?: RequestInit) => idp.fetch(url, init));
    extraEnv = { IDENTITY_OIDC: { fetch: viaBinding } as unknown as Fetcher };

    const token = await signInToken();
    expect(token.split(".")).toHaveLength(3);
    expect(direct).not.toHaveBeenCalled();
    const paths = viaBinding.mock.calls.map(([u]) => new URL(u).pathname);
    expect(paths).toEqual(expect.arrayContaining(["/.well-known/openid-configuration", "/oauth/token", "/oauth/jwks"]));
    // The browser still goes to the public authorize URL.
    const login = await call("GET", "/auth/login");
    expect(login.headers.get("Location")!.startsWith(`${idp.issuer}/oauth/authorize?`)).toBe(true);
  });
});

describe("identityFetch", () => {
  const ISSUER = "https://auth.example";
  it("routes only the issuer's host through the binding", async () => {
    const binding = { fetch: vi.fn(async () => new Response("b")) };
    const direct = vi.fn(async () => new Response("d"));
    const f = identityFetch({ issuer: ISSUER, binding, fetchImpl: direct as unknown as typeof fetch });
    expect(await (await f(`${ISSUER}/oauth/token`, { method: "POST", body: "x" })).text()).toBe("b");
    expect(await (await f("https://elsewhere.example/x")).text()).toBe("d");
  });

  it("never falls back to a direct fetch outside local dev", async () => {
    const binding = { fetch: vi.fn(async () => new Response("down", { status: 503 })) };
    const direct = vi.fn(async () => new Response("d"));
    const f = identityFetch({ issuer: ISSUER, binding, fetchImpl: direct as unknown as typeof fetch });
    expect((await f(`${ISSUER}/oauth/jwks`)).status).toBe(503);
    expect(direct).not.toHaveBeenCalled();
  });

  it("falls back to the public issuer in local dev when the binding has no target", async () => {
    const direct = vi.fn(async (_u: string, init?: RequestInit) => new Response(String(init?.body ?? "")));
    for (const binding of [
      { fetch: vi.fn(async () => new Response("no local session", { status: 503 })) },
      { fetch: vi.fn(async () => { throw new Error("binding unavailable"); }) },
    ]) {
      const f = identityFetch({ issuer: ISSUER, binding, allowPublicFallback: true, fetchImpl: direct as unknown as typeof fetch });
      expect(await (await f(`${ISSUER}/oauth/token`, { method: "POST", body: "grant" })).text()).toBe("grant");
    }
  });
});

describe("session standing", () => {
  it("locks out a user disabled on the identity service", async () => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(identityUser({ status: "disabled" }));
    const res = await call("GET", "/me/favourite-sites", { token });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "account_disabled" });
    expect(db.sqlite.prepare("SELECT status FROM users WHERE id = ?").get(ALICE.sub)).toEqual({ status: "disabled" });
  });

  it("reports a suspension with its end", async () => {
    const token = await signInToken();
    clearIdentityCache();
    const until = Math.floor(Date.now() / 1000) + 600;
    identity.getUser.mockResolvedValue(identityUser({ status: "suspended", suspendedUntil: until }));
    const res = await call("GET", "/me/favourite-sites", { token });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "account_suspended", until });
  });

  it("treats an account deleted on the identity service as signed out", async () => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(null);
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(401);
  });

  it("persists a deleted-account answer, so a later identity outage can't fall back to an active mirror row", async () => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(null);
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(401);
    expect(db.sqlite.prepare("SELECT status FROM users WHERE id = ?").get(ALICE.sub)).toEqual({ status: "deleted" });
    clearIdentityCache();
    identity.getUser.mockRejectedValue(new Error("identity down"));
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(401);
  });

  it("a deletion recorded by the sync wins over a cached active answer", async () => {
    const token = await signInToken();
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(200); // caches "active"
    db.sqlite.prepare("INSERT INTO identity_deletions (user_id, deleted_at, deleted_by) VALUES (?, 1, 'self')").run(ALICE.sub);
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(401);
  });

  it("caches standing per isolate instead of calling the identity service on every request", async () => {
    const token = await signInToken();
    identity.getUser.mockClear();
    for (let i = 0; i < 3; i++) expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(200);
    expect(identity.getUser).toHaveBeenCalledTimes(1);
  });

  it("falls back to the mirror's standing when the identity service is unreachable", async () => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockRejectedValue(new Error("service binding unavailable"));
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(200);
    db.sqlite.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(ALICE.sub);
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(403);
  });

  it("blocks an existing session as soon as an admin deletion is scheduled", async () => {
    const token = await signInToken();
    db.sqlite.prepare("INSERT INTO user_deletions (user_id, id, requested_by, requested_by_email, execute_after) VALUES (?, 'd1', 'admin', 'a@x', 0)").run(ALICE.sub);
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(403);
  });

  it("refuses an app token on a session of the admin kind", async () => {
    const token = await signInToken();
    db.sqlite.prepare("UPDATE sessions SET kind = 'admin'").run();
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(401);
  });
});

describe("signed out everywhere on the identity service", () => {
  it("ends the Annex sessions that existed then, for good, and leaves later ones alone", async () => {
    const before = await signInToken();
    expect((await call("GET", "/me/favourite-sites", { token: before })).status).toBe(200);

    // Password change / "sign out everywhere" / an admin, on auth.cubityfir.st.
    const signedOutAt = Date.now() + 1;
    clearIdentityCache();
    identity.getUser.mockResolvedValue(identityUser({ sessionsValidAfter: signedOutAt }));
    expect((await call("GET", "/me/favourite-sites", { token: before })).status).toBe(401);
    expect(db.sqlite.prepare("SELECT revoked_at IS NOT NULL AS r FROM sessions").get()).toEqual({ r: 1 });

    // Revoked in the database, so an identity outage can't bring it back.
    clearIdentityCache();
    identity.getUser.mockRejectedValue(new Error("identity down"));
    expect((await call("GET", "/me/favourite-sites", { token: before })).status).toBe(401);

    // A sign-in after that instant is a new session and works.
    identity.getUser.mockResolvedValue(identityUser({ sessionsValidAfter: signedOutAt }));
    db.sqlite.prepare("UPDATE sessions SET created_at = created_at - 60000").run();
    vi.useFakeTimers({ now: signedOutAt + 60_000, toFake: ["Date"] });
    try {
      const after = await signInToken();
      clearIdentityCache();
      expect((await call("GET", "/me/favourite-sites", { token: after })).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses existing sessions while a password change is being forced", async () => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(identityUser({ forcePasswordChange: true }));
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(401);
    // Lifted once the password is changed (which also signs out everywhere,
    // but that's the identity service's call, not something Annex assumes).
    clearIdentityCache();
    identity.getUser.mockResolvedValue(identityUser());
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(200);
  });

  it("is unaffected by an identity worker that doesn't report the instant yet", async () => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(identityUser());
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(200);
  });
});

describe("/me/sessions", () => {
  type Listed = { id: string; current: boolean; clientLabel: string | null };
  const list = async (token: string) =>
    ((await (await call("GET", "/me/sessions", { token })).json()) as { data: { sessions: Listed[] } }).data.sessions;

  it("lists the user's live docs-app sessions and flags the one in use", async () => {
    const a = await signInToken();
    const b = await signInToken();
    // Not listed: an abandoned sign-in, an admin-panel session, someone else's.
    await signIn();
    db.sqlite.prepare("INSERT INTO sessions (id, user_id, kind, created_at, expires_at, last_used_at) VALUES ('adm', ?, 'admin', 1, ?, 1)").run(ALICE.sub, Date.now() + 60_000);
    db.sqlite.prepare("INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES ('other', 'o@example.com', 'O', 't', 0, 0)").run();
    db.sqlite.prepare("INSERT INTO sessions (id, user_id, kind, created_at, expires_at, last_used_at) VALUES ('theirs', 'other', 'app', 1, ?, 1)").run(Date.now() + 60_000);

    const fromA = await list(a);
    expect(fromA).toHaveLength(2);
    expect(fromA.filter(s => s.current)).toHaveLength(1);
    const fromB = await list(b);
    expect(fromB.find(s => s.current)!.id).not.toBe(fromA.find(s => s.current)!.id);
    expect((await call("GET", "/me/sessions")).status).toBe(401);
  });

  it("revokes another of the user's sessions, and only theirs", async () => {
    const a = await signInToken();
    const b = await signInToken();
    const other = (await list(a)).find(s => !s.current)!;

    expect((await call("POST", "/me/sessions/revoke", { token: a, body: { sessionId: other.id } })).status).toBe(200);
    expect((await call("GET", "/me/favourite-sites", { token: b })).status).toBe(401);
    expect((await call("GET", "/me/favourite-sites", { token: a })).status).toBe(200);

    // Already dead, unknown, someone else's, the admin kind, or the one in use.
    db.sqlite.prepare("INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES ('other', 'o@example.com', 'O', 't', 0, 0)").run();
    db.sqlite.prepare("INSERT INTO sessions (id, user_id, kind, created_at, expires_at, last_used_at) VALUES ('theirs', 'other', 'app', 1, ?, 1)").run(Date.now() + 60_000);
    db.sqlite.prepare("INSERT INTO sessions (id, user_id, kind, created_at, expires_at, last_used_at) VALUES ('adm', ?, 'admin', 1, ?, 1)").run(ALICE.sub, Date.now() + 60_000);
    for (const sessionId of [other.id, "nope", "theirs", "adm"]) {
      expect((await call("POST", "/me/sessions/revoke", { token: a, body: { sessionId } })).status).toBe(404);
    }
    const current = (await list(a)).find(s => s.current)!;
    expect((await call("POST", "/me/sessions/revoke", { token: a, body: { sessionId: current.id } })).status).toBe(400);
    expect((await call("POST", "/me/sessions/revoke", { token: a, body: {} })).status).toBe(400);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id IN ('theirs', 'adm') AND revoked_at IS NULL").get()).toEqual({ n: 2 });
  });

  it("revokes every other session, including a sign-in still in flight, and keeps this one", async () => {
    const a = await signInToken();
    const b = await signInToken();
    const inFlight = await signIn();

    const res = await call("POST", "/me/sessions/revoke-others", { token: a });
    expect(await res.json()).toMatchObject({ ok: true, data: { revoked: 2 } });
    expect((await call("GET", "/me/favourite-sites", { token: b })).status).toBe(401);
    const h = handoff(inFlight);
    expect((await call("POST", h.path, { cookie: h.cookie })).status).toBe(400);
    expect(await list(a)).toHaveLength(1);
  });
});

describe("last_used_at refresh", () => {
  const TOUCH = "UPDATE sessions SET last_used_at";
  const REVOKE = "UPDATE sessions SET revoked_at";
  const MARK_DELETED = "UPDATE users SET status = 'deleted'";
  const MIRROR = "INSERT INTO users";

  // Holds every D1 trip containing `match` until release().
  function holdWrites(match: string) {
    let release!: () => void;
    let started!: () => void;
    const released = new Promise<void>(r => { release = r; });
    const writing = new Promise<void>(r => { started = r; });
    const calls: D1Call[] = [];
    extraEnv.DB = instrument(db.db, calls, call => {
      if (!call.sql.some(s => s.includes(match))) return undefined;
      started();
      return released;
    });
    return { release, writing, calls };
  }

  function fakeCtx() {
    const deferred: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { deferred.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    return { ctx, deferred };
  }

  // The promise's value, or "pending" if it hasn't settled within `ms`.
  const within = <T>(p: Promise<T>, ms: number) =>
    Promise.race([p, new Promise<"pending">(r => setTimeout(() => r("pending"), ms))]);

  const lastUsed = () => (db.sqlite.prepare("SELECT last_used_at AS t FROM sessions").get() as { t: number }).t;
  const makeStale = () => db.sqlite.prepare("UPDATE sessions SET last_used_at = 1").run();

  async function staleSession(): Promise<string> {
    const token = await signInToken();
    makeStale();
    return token;
  }

  it("answers before the write lands, and hands the write to waitUntil", async () => {
    const token = await staleSession();
    const held = holdWrites(TOUCH);
    const { ctx, deferred } = fakeCtx();

    const res = await within(call("GET", "/me/favourite-sites", { token, ctx }), 1000);
    expect(res).not.toBe("pending");
    expect((res as Response).status).toBe(200);
    expect(await (res as Response).json()).toEqual({ ok: true, data: [] });
    expect(deferred).toHaveLength(1);
    expect(lastUsed()).toBe(1);

    held.release();
    await Promise.all(deferred);
    expect(Date.now() - lastUsed()).toBeLessThan(60_000);
  });

  it("defers it for routes that authenticate themselves", async () => {
    const token = await signInToken();
    db.sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at, published_at) VALUES ('pub', 'Pub', 'x', 't', 't')").run();
    for (const [method, path, body] of [
      ["GET", "/files", undefined],
      ["PATCH", "/me/ink-prefs", {}],
      ["PATCH", "/me/reading-font", {}],
      ["PATCH", "/me/bio", {}],
      ["PATCH", "/me/handle", {}],
      ["POST", "/invites/nope/accept", undefined],
      ["POST", "/public/projects/pub/report", { note: "spam" }],
    ] as const) {
      makeStale();
      const held = holdWrites(TOUCH);
      const { ctx, deferred } = fakeCtx();
      expect(await within(call(method, path, { token, body, ctx }), 1000), path).not.toBe("pending");
      expect(deferred, path).toHaveLength(1);
      held.release();
      await Promise.all(deferred);
      expect(lastUsed(), path).toBeGreaterThan(1);
    }
  });

  it("defers it on the collab websocket upgrade", async () => {
    const token = await staleSession();
    db.sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at, features) VALUES ('p', 'P', ?, 't', ?)").run(ALICE.sub, ProjectFeatures.REALTIME);
    db.sqlite.prepare("INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES ('m', 'p', ?, 'a@x', 'Alice', 'owner', 'x', 't', 1)").run(ALICE.sub);
    db.sqlite.prepare("INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES ('d', 'D', 'p', ?, 't', 't')").run(ALICE.sub);
    const held = holdWrites(TOUCH);
    const { ctx, deferred } = fakeCtx();
    const room = vi.fn(async () => new Response("room"));
    extraEnv.DOC_COLLAB = { idFromName: (n: string) => n, get: () => ({ fetch: room }) } as unknown as Env["DOC_COLLAB"];

    const upgrade = worker.fetch(new Request(`https://api/docs/d/collab?token=${token}`, { headers: { Upgrade: "websocket" } }), env(), ctx);
    const res = await within(upgrade, 1000);
    expect(res).not.toBe("pending");
    expect(await (res as Response).text()).toBe("room");
    expect(room).toHaveBeenCalledTimes(1);
    expect(deferred).toHaveLength(1);
    held.release();
    await Promise.all(deferred);
    expect(lastUsed()).toBeGreaterThan(1);
  });

  it("logs a failed write without failing the request", async () => {
    const token = await staleSession();
    const { ctx, deferred } = fakeCtx();
    extraEnv.DB = instrument(db.db, [], call =>
      call.sql[0].includes(TOUCH) ? Promise.reject(new Error("D1 down")) : undefined);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await call("GET", "/me/favourite-sites", { token, ctx })).status).toBe(200);
      expect(deferred).toHaveLength(1);
      await expect(Promise.all(deferred)).resolves.toBeDefined();
      expect(log).toHaveBeenCalledWith("[session] last_used_at refresh failed", "Error: D1 down");
    } finally {
      log.mockRestore();
    }
  });

  it("awaits the write when there is no ctx", async () => {
    const token = await staleSession();
    const held = holdWrites(TOUCH);
    const pending = call("GET", "/me/favourite-sites", { token });
    await held.writing;
    expect(await within(pending, 50)).toBe("pending");
    held.release();
    expect((await pending).status).toBe(200);
    expect(lastUsed()).toBeGreaterThan(1);
  });

  // The standing writes stay awaited even though a ctx is there to take them.
  it.each([
    ["revoking sessions ended by sign-out-everywhere", REVOKE, identityUser({ sessionsValidAfter: Number.MAX_SAFE_INTEGER }), 401],
    ["marking a deleted account", MARK_DELETED, null, 401],
    ["refreshing the users mirror", MIRROR, identityUser({ name: "Alice B" }), 200],
  ] as const)("still awaits %s", async (_name, sql, answer, status) => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(answer);
    const held = holdWrites(sql);
    const { ctx, deferred } = fakeCtx();
    const pending = call("GET", "/me/favourite-sites", { token, ctx });
    await held.writing;
    expect(await within(pending, 50)).toBe("pending");
    held.release();
    expect((await pending).status).toBe(status);
    expect(deferred).toHaveLength(0);
  });

  it("still defers the revoke for the admin worker, which passes no `defer`", async () => {
    const token = await signInToken();
    db.sqlite.prepare("UPDATE sessions SET kind = 'admin'").run();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(identityUser({ sessionsValidAfter: Date.now() + 1000 }));
    const held = holdWrites(REVOKE);
    const { ctx, deferred } = fakeCtx();
    expect(await within(loadCurrentSession(token, env(), "admin", ctx), 1000)).toEqual({ kind: "invalid" });
    expect(deferred).toHaveLength(1);
    held.release();
    await Promise.all(deferred);
  });

  it("shows an up-to-date time on the first /me/sessions after a break", async () => {
    const token = await staleSession();
    const { ctx, deferred } = fakeCtx();
    const res = await call("GET", "/me/sessions", { token, ctx });
    const { data } = (await res.json()) as { data: { sessions: { lastUsedAt: number }[] } };
    expect(Date.now() - data.sessions[0].lastUsedAt).toBeLessThan(60_000);
    expect(deferred).toHaveLength(0);
  });

  it("writes once for a theme change, which loads the session twice", async () => {
    const token = await staleSession();
    const { ctx } = fakeCtx();
    const calls: D1Call[] = [];
    extraEnv.DB = instrument(db.db, calls);
    expect((await call("PATCH", "/me/theme", { token, ctx, body: { theme: "dark" } })).status).toBe(200);
    expect(calls.filter(c => c.sql[0].includes(TOUCH))).toHaveLength(1);
  });

  // A trip is "after" every trip that had finished when it was sent, so the
  // handler's own query sits one deeper than the trips it had to wait for.
  it("costs a stale session no more sequential D1 trips than a fresh one", async () => {
    const token = await signInToken();
    const tripsBeforeHandler = async (stale: boolean) => {
      if (stale) makeStale();
      let finished = 0;
      let handlerDepth = 0;
      extraEnv.DB = instrument(db.db, [], async call => {
        const depth = finished + 1;
        if (call.sql[0].includes("FROM user_favourite_projects")) handlerDepth = depth;
        await new Promise(r => setTimeout(r, 20));
        finished = Math.max(finished, depth);
      });
      const { ctx, deferred } = fakeCtx();
      expect((await call("GET", "/me/favourite-sites", { token, ctx })).status).toBe(200);
      await Promise.all(deferred);
      return handlerDepth - 1;
    };
    expect({ fresh: await tripsBeforeHandler(false), stale: await tripsBeforeHandler(true) }).toEqual({ fresh: 1, stale: 1 });
  });
});

describe("sign-in rate limit", () => {
  it("sends a client that's over its budget to the completion page without touching the identity service", async () => {
    const login = await call("GET", "/auth/login");
    const cb = new URL(idp.authorize(login.headers.get("Location")!, ALICE));
    const keys: string[] = [];
    extraEnv = { RATE_LIMITER_SIGNIN: { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } } };

    const blockedLogin = await worker.fetch(new Request("https://api/auth/login", { headers: { "X-Client-IP": "203.0.113.9" }, redirect: "manual" }), env());
    expect(fragment(blockedLogin).get("error")).toBe("rate_limited");
    expect(blockedLogin.headers.get("Set-Cookie")).toBeNull();

    // A replayed callback is the request that would spend the identity
    // service's shared token budget.
    const blocked = await call("GET", `/auth/callback${cb.search}`, { cookie: cookieFrom(login) });
    expect(fragment(blocked).get("error")).toBe("rate_limited");
    expect(idp.tokenRequests).toBe(0);
    // Keyed per step and per client IP.
    expect(keys).toEqual(["signin-login:203.0.113.9", "signin-callback:unknown"]);

    extraEnv = { RATE_LIMITER_SIGNIN: { limit: async () => ({ success: true }) } };
    expect(fragment(await call("GET", `/auth/callback${cb.search}`, { cookie: cookieFrom(login) })).get("status")).toBe("ok");
  });
});

describe("POST /auth/logout", () => {
  it("revokes the Annex session and returns the end-session URL with id_token_hint", async () => {
    const token = await signInToken();
    const idToken = (db.sqlite.prepare("SELECT id_token FROM sessions").get() as { id_token: string }).id_token;
    const res = await call("POST", "/auth/logout", { token });
    expect(res.status).toBe(200);
    const url = new URL(((await res.json()) as { data: { logoutUrl: string } }).data.logoutUrl);
    expect(`${url.origin}${url.pathname}`).toBe(`${idp.issuer}/oauth/logout`);
    expect(url.searchParams.get("id_token_hint")).toBe(idToken);
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(APP);
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(401);
  });

  it("still signs a disabled user out", async () => {
    const token = await signInToken();
    clearIdentityCache();
    identity.getUser.mockResolvedValue(identityUser({ status: "disabled" }));
    const res = await call("POST", "/auth/logout", { token });
    expect(res.status).toBe(200);
    expect(db.sqlite.prepare("SELECT revoked_at IS NOT NULL AS r FROM sessions").get()).toEqual({ r: 1 });
  });
});

describe("POST /dev/quick-login", () => {
  it("is a 404 unless DEV_QUICK_LOGIN is on AND the app origin is localhost", async () => {
    extraEnv = { DEV_QUICK_LOGIN: "true" };
    expect((await call("POST", "/dev/quick-login", { body: { variant: "standard-free" } })).status).toBe(404);
    extraEnv = { APP_ORIGIN: "http://localhost:5173" };
    expect((await call("POST", "/dev/quick-login", { body: { variant: "standard-free" } })).status).toBe(404);
  });

  it("mints a mirror-only dev user and a working session without asking the identity service", async () => {
    extraEnv = { DEV_QUICK_LOGIN: "true", APP_ORIGIN: "http://localhost:5173" };
    const res = await call("POST", "/dev/quick-login", { body: { email: "E2E-a@example.com", name: "E2E A" } });
    expect(res.status).toBe(200);
    const { token, userId } = ((await res.json()) as { data: { token: string; userId: string } }).data;
    expect(userId.startsWith("dev-")).toBe(true);
    identity.getUser.mockResolvedValue(null);
    expect((await call("GET", "/me/favourite-sites", { token })).status).toBe(200);
    expect(identity.getUser).not.toHaveBeenCalled();
    // Same email signs back in as the same dev user.
    const again = await call("POST", "/dev/quick-login", { body: { email: "e2e-a@example.com" } });
    expect(((await again.json()) as { data: { userId: string } }).data.userId).toBe(userId);
  });
});
