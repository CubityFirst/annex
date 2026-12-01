import { describe, it, expect, vi, beforeEach } from "vitest";
import { createSqliteD1, type SqliteD1 } from "../test/sqliteD1";

const { syncStripeCustomerEmail } = vi.hoisted(() => ({ syncStripeCustomerEmail: vi.fn(async () => undefined) }));
vi.mock("./stripe-client", () => ({ syncStripeCustomerEmail }));

import { accountStanding, clearIdentityCache, findUserByEmail, refreshMirror, sessionEndedByIdentity, standingFromIdentity, standingFromMirror, type IdentityService, type IdentityUser, type MirrorUser } from "./identity";

let db: SqliteD1;
const user = (over: Partial<IdentityUser> = {}): IdentityUser => ({
  id: "u1", email: "new@example.com", name: "U", emailVerified: true, isAdmin: false,
  status: "active", suspendedUntil: null, createdAt: "2025-01-01", ...over,
});

beforeEach(() => {
  db = createSqliteD1();
  clearIdentityCache();
  syncStripeCustomerEmail.mockClear();
  db.sqlite.prepare("INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES ('u1', 'old@example.com', 'U', '2025-01-01', 0, 0)").run();
});

describe("findUserByEmail", () => {
  const down = { findUserByEmail: vi.fn(async () => { throw new Error("identity down"); }) } as unknown as IdentityService;

  it("fails rather than guessing from the (non-unique, possibly stale) mirror when the identity service is down", async () => {
    await expect(findUserByEmail({ DB: db.db, IDENTITY: down, APP_ORIGIN: "https://docs.cubityfir.st" }, "old@example.com")).rejects.toThrow("identity down");
  });

  it("syncs the Stripe email when the invite lookup is the first to see a new address", async () => {
    const env = { DB: db.db, IDENTITY: { findUserByEmail: vi.fn(async () => user()) } as unknown as IdentityService, STRIPE_SECRET_KEY: "sk" };
    await findUserByEmail(env, "new@example.com");
    expect(syncStripeCustomerEmail).toHaveBeenCalledWith(env, "u1", "new@example.com");
    // A later refresh (sign-in, standing check) sees nothing new and doesn't repeat it.
    syncStripeCustomerEmail.mockClear();
    await refreshMirror(env, user(), 9, { login: true });
    expect(syncStripeCustomerEmail).not.toHaveBeenCalled();
  });

  it("falls back to the mirror in local dev", async () => {
    db.sqlite.prepare("UPDATE users SET email_verified = 1 WHERE id = 'u1'").run();
    expect(await findUserByEmail({ DB: db.db, IDENTITY: down, APP_ORIGIN: "http://localhost:5173" }, "OLD@example.com"))
      .toEqual({ id: "u1", email: "old@example.com", name: "U" });
  });

  it("doesn't resolve an invite to an account that holds the address without having proven it", async () => {
    // Anyone can register with, or switch to, an address they don't control.
    const env = { DB: db.db, IDENTITY: { findUserByEmail: vi.fn(async () => user({ emailVerified: false })) } as unknown as IdentityService };
    expect(await findUserByEmail(env, "new@example.com")).toEqual({ unverified: true });
    // Same answer from the mirror fallback (u1's mirror row is unverified).
    expect(await findUserByEmail({ DB: db.db, IDENTITY: down, APP_ORIGIN: "http://localhost:5173" }, "new@example.com"))
      .toEqual({ unverified: true });
  });

  it("prefers the verified holder when a stale mirror has two rows for one address", async () => {
    db.sqlite.prepare("INSERT INTO users (id, email, name, email_verified, created_at, first_seen_at, synced_at) VALUES ('u2', 'old@example.com', 'Real', 1, '2025-01-01', 0, 0)").run();
    expect(await findUserByEmail({ DB: db.db, IDENTITY: down, APP_ORIGIN: "http://localhost:5173" }, "old@example.com"))
      .toEqual({ id: "u2", email: "old@example.com", name: "Real" });
  });
});

describe("accountStanding", () => {
  it("keeps the Stripe customer's email in step when the standing check sees a new identity email", async () => {
    const mirror = db.sqlite.prepare("SELECT * FROM users WHERE id = 'u1'").get() as unknown as MirrorUser;
    const env = { DB: db.db, IDENTITY: { getUser: vi.fn(async () => user()) } as unknown as IdentityService, STRIPE_SECRET_KEY: "sk" };
    expect((await accountStanding(env, mirror)).ok).toBe(true);
    expect(db.sqlite.prepare("SELECT email FROM users WHERE id = 'u1'").get()).toEqual({ email: "new@example.com" });
    expect(syncStripeCustomerEmail).toHaveBeenCalledWith(env, "u1", "new@example.com");
  });
});

describe("standing from the identity service", () => {
  it("asks for a fresh sign-in while a password change is being forced", () => {
    expect(standingFromIdentity(user({ forcePasswordChange: true }), 0)).toEqual({ ok: false, reason: "reauth" });
  });

  it("carries the 'signed out everywhere' instant, and ends only the sessions that predate it", () => {
    const standing = standingFromIdentity(user({ sessionsValidAfter: 1_000 }), 0);
    expect(standing).toEqual({ ok: true, isAdmin: false, sessionsValidAfter: 1_000 });
    expect(sessionEndedByIdentity(standing, 999)).toBe(true);
    expect(sessionEndedByIdentity(standing, 1_000)).toBe(false);
    expect(sessionEndedByIdentity(standing, 5_000)).toBe(false);
  });

  it("ends nothing when the identity service doesn't report an instant, or can't be reached", () => {
    for (const v of [undefined, null, 0]) {
      expect(sessionEndedByIdentity(standingFromIdentity(user({ sessionsValidAfter: v }), 0), 1)).toBe(false);
    }
    expect(sessionEndedByIdentity(standingFromMirror({ status: "active", suspended_until: null, is_admin: 0 }, 0), 1)).toBe(false);
  });
});

describe("refreshMirror", () => {
  it("can't revive an account recorded as deleted, nor rewrite its scrubbed member rows", async () => {
    db.sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p1', 'P', 'u1', 't')").run();
    db.sqlite.prepare("INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at) VALUES ('m1', 'p1', 'u1', '', 'Deleted account', 'owner', 'u1', 't')").run();
    db.sqlite.prepare("INSERT INTO identity_deletions (user_id, deleted_at, deleted_by) VALUES ('u1', 1, 'self')").run();
    await refreshMirror({ DB: db.db }, user({ name: "Late" }), 5);
    expect(db.sqlite.prepare("SELECT name FROM users WHERE id = 'u1'").get()).toEqual({ name: "U" });
    expect(db.sqlite.prepare("SELECT name, email FROM project_members WHERE id = 'm1'").get()).toEqual({ name: "Deleted account", email: "" });

    db.sqlite.prepare("DELETE FROM identity_deletions").run();
    db.sqlite.prepare("UPDATE users SET status = 'deleted' WHERE id = 'u1'").run();
    await refreshMirror({ DB: db.db }, user(), 6);
    expect(db.sqlite.prepare("SELECT status FROM users WHERE id = 'u1'").get()).toEqual({ status: "deleted" });
  });

  it("doesn't re-insert a mirror row the deletion sync already removed", async () => {
    db.sqlite.prepare("INSERT INTO identity_deletions (user_id, deleted_at, deleted_by) VALUES ('u1', 1, 'self')").run();
    db.sqlite.prepare("DELETE FROM users WHERE id = 'u1'").run();
    await refreshMirror({ DB: db.db }, user(), 7);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
  });
});
