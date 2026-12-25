// /me routes driven through the worker's fetch handler with a real signed
// session JWT and real SQLite: the favourites cap, GET/PATCH /me from the
// users mirror, and the profile card.

import { describe, it, expect, beforeEach } from "vitest";
import { createSqliteD1, type SqliteD1 } from "./test/sqliteD1";
import { seedSession } from "./test/session";
import { handleUserProfile } from "./routes/me/me";
import type { Session } from "./lib";
import worker, { type Env } from "./index";

const JWT_SECRET = "test-secret";
const T = "2026-10-01T00:00:00.000Z";

class FakeR2 {
  keys = new Set<string>();
  async list({ prefix, cursor }: { prefix: string; cursor?: string }) {
    const all = [...this.keys].filter(k => k.startsWith(prefix) && (cursor === undefined || k > cursor)).sort();
    return { objects: all.map(key => ({ key })), truncated: false, delimitedPrefixes: [] };
  }
  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.keys.delete(k);
  }
}

let api: SqliteD1;
let r2: FakeR2;
let token: string;

function env(): Env {
  return { DB: api.db, ASSETS: r2, JWT_SECRET, OIDC_ISSUER: "https://auth.example" } as unknown as Env;
}

function call(method: string, path: string, body?: unknown) {
  return worker.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), env());
}

function exec(sql: string, ...args: (string | number | null)[]) {
  api.sqlite.prepare(sql).run(...args);
}

function count(sql: string, ...args: string[]): number {
  return (api.sqlite.prepare(sql).get(...args) as { n: number }).n;
}

function addSite(id: string, published: boolean, ownerId = "owner-x") {
  exec("INSERT INTO projects (id, name, owner_id, created_at, published_at) VALUES (?, ?, ?, ?, ?)", id, id, ownerId, T, published ? T : null);
}

function addFavourite(projectId: string, createdAt = Date.now()) {
  exec("INSERT INTO user_favourite_projects (user_id, project_id, created_at) VALUES ('u1', ?, ?)", projectId, createdAt);
}

beforeEach(async () => {
  api = createSqliteD1();
  r2 = new FakeR2();
  token = await seedSession(api.sqlite, { userId: "u1", email: "u1@example.com", name: "User One", sid: "s1", secret: JWT_SECRET });
});

describe("POST /me/favourite-sites/:id cap", () => {
  it("ignores favourites the list can't show (deleted or unpublished sites)", async () => {
    addSite("pub-1", true);
    addSite("draft", false);
    addSite("target", true);
    addFavourite("pub-1");
    addFavourite("draft");
    addFavourite("gone"); // orphan: site row no longer exists

    const list = await call("GET", "/me/favourite-sites");
    expect(((await list.json()) as { data: unknown[] }).data).toHaveLength(1);

    const res = await call("POST", "/me/favourite-sites/target");
    expect(res.status).toBe(200);
    expect(count("SELECT COUNT(*) AS n FROM user_favourite_projects WHERE user_id = 'u1' AND project_id = 'target'")).toBe(1);
  });

  it("still refuses a 4th visible favourite, but a re-POST at the cap stays idempotent", async () => {
    for (const id of ["a", "b", "c", "d"]) addSite(id, true);
    addFavourite("a");
    addFavourite("b");
    addFavourite("c");

    expect((await call("POST", "/me/favourite-sites/d")).status).toBe(409);
    expect((await call("POST", "/me/favourite-sites/a")).status).toBe(200);
  });
});

describe("GET /me/favourite-sites/search", () => {
  it("finds a site by a long part of its name, in any case", async () => {
    const name = "The Collected Handbook of the Northern Region Planning Team";
    addSite("long", true);
    addSite("other", true);
    exec("UPDATE projects SET name = ? WHERE id = 'long'", name);
    const res = await call("GET", `/me/favourite-sites/search?q=${encodeURIComponent(name.toLowerCase())}`);
    expect(((await res.json()) as { data: { id: string }[] }).data.map(s => s.id)).toEqual(["long"]);
  });
});

describe("GET /me", () => {
  it("serves identity facts from the users mirror plus Annex prefs and account links", async () => {
    exec("INSERT INTO user_preferences (user_id, timezone, handle, handle_locked) VALUES ('u1', 'Europe/London', 'one', 1)");
    const res = await call("GET", "/me");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toMatchObject({
      userId: "u1",
      name: "User One",
      email: "u1@example.com",
      timezone: "Europe/London",
      handle: "one",
      handleLocked: true,
      personalPlan: "free",
      accountUrl: "https://auth.example/account",
      securityUrl: "https://auth.example/account/security",
    });
  });
});

describe("PATCH /me", () => {
  it("refuses a name change: the name is managed on the identity service", async () => {
    const res = await call("PATCH", "/me", { name: "New Name" });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "name_managed_by_identity", accountUrl: "https://auth.example/account" });
    expect(api.sqlite.prepare("SELECT name FROM users WHERE id = 'u1'").get()).toEqual({ name: "User One" });
  });

  it("sets and clears the timezone, rejecting unknown zones", async () => {
    expect((await call("PATCH", "/me", { timezone: "Not/AZone" })).status).toBe(400);
    expect((await call("PATCH", "/me", { timezone: "Asia/Tokyo" })).status).toBe(200);
    expect(api.sqlite.prepare("SELECT timezone FROM user_preferences WHERE user_id = 'u1'").get()).toEqual({ timezone: "Asia/Tokyo" });
    expect((await call("PATCH", "/me", { timezone: null })).status).toBe(200);
    expect(api.sqlite.prepare("SELECT timezone FROM user_preferences WHERE user_id = 'u1'").get()).toEqual({ timezone: null });
  });
});

describe("GET /users/:userId", () => {
  it("builds the profile card from the mirror, shows the bio only while the user holds Ink, and 404s unknown users", async () => {
    exec("INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES ('u2', 'u2@example.com', 'Two', '2025-01-01', 0, 0)");
    exec("INSERT INTO user_preferences (user_id, bio, badges, handle) VALUES ('u2', 'hello', 3, 'two')");
    let data = ((await (await call("GET", "/users/u2")).json()) as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ userId: "u2", name: "Two", badges: 3, handle: "two", personalPlan: "free" });
    expect(data.bio).toBeUndefined();
    expect(data.email).toBeUndefined();

    exec("INSERT INTO user_billing (user_id, granted_plan, granted_plan_started_at) VALUES ('u2', 'ink', 1)");
    data = ((await (await call("GET", "/users/u2")).json()) as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ personalPlan: "ink", bio: "hello" });

    expect((await call("GET", "/users/nobody")).status).toBe(404);
  });
});

// The exact response body (values and field order) for each kind of profile.
describe("GET /users/:userId body", () => {
  // Counts D1 round trips: each first/all/run/raw is one, a batch is one.
  function countingDb(db: D1Database) {
    const trips = { n: 0 };
    const real = new WeakMap<object, D1PreparedStatement>();
    const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
      const sent = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A) => { trips.n++; return fn(...args); };
      const wrapped = {
        bind: (...args: unknown[]) => wrap(stmt.bind(...args)),
        first: sent((col?: string) => (col === undefined ? stmt.first() : stmt.first(col))),
        all: sent(() => stmt.all()),
        run: sent(() => stmt.run()),
        raw: sent(() => stmt.raw()),
      } as unknown as D1PreparedStatement;
      real.set(wrapped, stmt);
      return wrapped;
    };
    return {
      trips,
      db: {
        prepare: (sql: string) => wrap(db.prepare(sql)),
        batch: (stmts: D1PreparedStatement[]) => { trips.n++; return db.batch(stmts.map(s => real.get(s)!)); },
      } as unknown as D1Database,
    };
  }

  async function profile(targetUserId: string) {
    const { db, trips } = countingDb(api.db);
    const res = await handleUserProfile({ ...env(), DB: db }, { userId: "u1" } as Session, targetUserId);
    return { status: res.status, body: await res.text(), trips: trips.n };
  }

  function addUser(id: string, name: string) {
    exec("INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES (?, ?, ?, '2025-01-01', 0, 0)", id, `${id}@example.com`, name);
  }

  function addMember(projectId: string, userId: string, role: string, accepted = 1) {
    exec(
      "INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, ?, ?, ?, ?, ?, 'owner-x', ?, ?)",
      `${projectId}-${userId}`, projectId, userId, `${userId}@example.com`, userId, role, T, accepted,
    );
  }

  function favourite(userId: string, projectId: string, createdAt: number, note: string | null = null) {
    exec("INSERT INTO user_favourite_projects (user_id, project_id, created_at, note) VALUES (?, ?, ?, ?)", userId, projectId, createdAt, note);
  }

  const free = { personalPlan: "free", personalPlanSince: null, personalPlanStyle: null, badges: 0 };
  const site = (id: string) => ({ id, name: id, vanitySlug: null, logoSquareUpdatedAt: null, logoWideUpdatedAt: null, note: null });
  const ok = (data: unknown) => JSON.stringify({ ok: true, data });

  beforeEach(() => {
    exec("UPDATE users SET created_at = '2024-01-01' WHERE id = 'u1'");
    addUser("u2", "Two");
    addUser("u3", "Three");
    // Inserted out of name order: shared sites sort by name.
    addSite("zebra", true);
    addSite("apple", false);
    addSite("pending-caller", true);
    addSite("pending-target", true);
    addSite("theirs-only", true);
    addMember("zebra", "u1", "owner");
    addMember("zebra", "u2", "viewer");
    addMember("apple", "u1", "viewer");
    addMember("apple", "u2", "admin");
    addMember("pending-caller", "u1", "editor", 0);
    addMember("pending-caller", "u2", "editor");
    addMember("pending-target", "u1", "editor");
    addMember("pending-target", "u2", "editor", 0);
    addMember("theirs-only", "u2", "owner");
  });

  it("another user: shared sites by name, favourites newest first, unpublished and pending ones hidden", async () => {
    exec("UPDATE projects SET vanity_slug = 'zeb', logo_square_updated_at = 'sq', logo_wide_updated_at = 'wide' WHERE id = 'zebra'");
    exec("INSERT INTO user_preferences (user_id, timezone, bio, badges, handle, personal_plan_style) VALUES ('u2', 'Europe/London', 'hello', 3, 'two', 'aurora')");
    exec("INSERT INTO user_billing (user_id, granted_plan, granted_plan_started_at) VALUES ('u2', 'ink', 5)");
    favourite("u2", "zebra", 1, "nice");
    favourite("u2", "theirs-only", 3);
    favourite("u2", "apple", 2); // unpublished
    favourite("u1", "pending-target", 4); // the caller's, not theirs

    const res = await profile("u2");
    expect(res.status).toBe(200);
    expect(res.body).toBe(ok({
      userId: "u2", name: "Two", createdAt: "2025-01-01",
      sharedProjects: [{ id: "apple", name: "apple", theirRole: "admin" }, { id: "zebra", name: "zebra", theirRole: "viewer" }],
      favouriteSites: [
        site("theirs-only"),
        { id: "zebra", name: "zebra", vanitySlug: "zeb", logoSquareUpdatedAt: "sq", logoWideUpdatedAt: "wide", note: "nice" },
      ],
      personalPlan: "ink", personalPlanSince: 5, personalPlanStyle: "aurora", badges: 3,
      timezone: "Europe/London", handle: "two", bio: "hello",
    }));
  });

  it("yourself: every site you have joined, and no bio without Ink", async () => {
    exec("INSERT INTO user_preferences (user_id, bio) VALUES ('u1', 'mine')");
    favourite("u1", "zebra", 1);
    const res = await profile("u1");
    expect(res.status).toBe(200);
    expect(res.body).toBe(ok({
      userId: "u1", name: "User One", createdAt: "2024-01-01",
      sharedProjects: [
        { id: "apple", name: "apple", theirRole: "viewer" },
        { id: "pending-target", name: "pending-target", theirRole: "editor" },
        { id: "zebra", name: "zebra", theirRole: "owner" },
      ],
      favouriteSites: [site("zebra")],
      ...free,
    }));
  });

  it("a user with nothing: empty lists and defaults", async () => {
    const res = await profile("u3");
    expect(res.status).toBe(200);
    expect(res.body).toBe(ok({ userId: "u3", name: "Three", createdAt: "2025-01-01", sharedProjects: [], favouriteSites: [], ...free }));
  });

  it("a missing user: 404 even when rows still point at the id", async () => {
    addMember("zebra", "ghost", "viewer");
    favourite("ghost", "zebra", 1);
    const res = await profile("ghost");
    expect(res.status).toBe(404);
    expect(res.body).toBe(await (await call("GET", "/users/nobody")).text());
    expect(JSON.parse(res.body)).not.toHaveProperty("data");
  });

  it("takes one D1 round trip, found or not", async () => {
    expect({ found: (await profile("u2")).trips, missing: (await profile("nobody")).trips }).toEqual({ found: 1, missing: 1 });
  });
});
