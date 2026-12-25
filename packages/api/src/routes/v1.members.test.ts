// /v1/members invite + remove on real SQLite: the key's can_invite ceiling,
// the owner's live role, the email lookup and the stored row.

import { describe, it, expect, beforeEach } from "vitest";
import { createSqliteD1, type SqliteD1 } from "../test/sqliteD1";
import { handlePublicApi } from "./v1";
import { hashApiKey } from "../lib/apiKeys";
import type { Env } from "../index";

const SECRET = "annx_memberInviteSecret_0123456789abcdefghijklm";

let api: SqliteD1;
let limited: string[];
let withinLimit: boolean;

function call(method: string, path: string, body?: unknown) {
  const env = {
    DB: api.db,
    RATE_LIMITER_INVITE_LOOKUP: { limit: async ({ key }: { key: string }) => { limited.push(key); return { success: withinLimit }; } },
  } as unknown as Env;
  const url = new URL(`http://localhost${path}`);
  return handlePublicApi(new Request(url, {
    method,
    headers: { Authorization: `Bearer ${SECRET}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, url);
}

function addMember(userId: string, role: string) {
  api.sqlite.prepare(
    "INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, 'p1', ?, ?, ?, ?, 'u1', 't', 1)",
  ).run(`m-${userId}`, userId, `${userId}@example.com`, userId, role);
}

const memberIds = () =>
  (api.sqlite.prepare("SELECT user_id FROM project_members ORDER BY user_id").all() as { user_id: string }[]).map(r => r.user_id);

beforeEach(async () => {
  limited = [];
  withinLimit = true;
  api = createSqliteD1();
  for (const [id, verified] of [["u1", 1], ["u2", 1], ["u3", 0]] as const) {
    api.sqlite.prepare(
      "INSERT INTO users (id, email, name, email_verified, created_at, first_seen_at, synced_at) VALUES (?, ?, ?, ?, 't', 0, 0)",
    ).run(id, `${id}@example.com`, `User ${id}`, verified);
  }
  api.sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p1', 'Handbook', 'u1', 't')").run();
  addMember("u1", "admin");
  api.sqlite.prepare(
    `INSERT INTO api_keys (id, user_id, project_id, name, key_hash, key_prefix, scope, can_invite, created_at)
     VALUES ('k1', 'u1', 'p1', 'key', ?, 'annx_member', 'readwrite', 1, 't')`,
  ).run(await hashApiKey(SECRET));
});

describe("POST /v1/members", () => {
  it("creates a pending invite and returns exactly its public fields", async () => {
    const res = await call("POST", "/v1/members", { email: "U2@example.com ", role: "editor" });
    expect(res.status).toBe(201);
    const { data } = await res.json() as { data: Record<string, unknown> };
    expect(data).toEqual({
      userId: "u2", email: "u2@example.com", name: "User u2", role: "editor",
      accepted: false, invitedBy: "u1", createdAt: expect.any(String),
    });
    expect(api.sqlite.prepare("SELECT project_id, email, name, role, invited_by, created_at, accepted FROM project_members WHERE user_id = 'u2'").get())
      .toEqual({ project_id: "p1", email: "u2@example.com", name: "User u2", role: "editor", invited_by: "u1", created_at: data.createdAt, accepted: 0 });
    expect(limited).toEqual(["u1"]);
  });

  it("refuses bad input and roles above the owner's before looking anyone up", async () => {
    expect((await call("POST", "/v1/members", { email: 5, role: "editor" })).status).toBe(400);
    expect((await call("POST", "/v1/members", { email: "u2@example.com", role: "owner" })).status).toBe(400);
    expect((await call("POST", "/v1/members", { email: "u2@example.com", role: "admin" })).status).toBe(403);
    expect(limited).toEqual([]);
    expect(memberIds()).toEqual(["u1"]);
  });

  it("429s over the lookup limit, 404s unknown and unverified addresses, 409s an existing member", async () => {
    const invite = (email: string) => call("POST", "/v1/members", { email, role: "viewer" });
    withinLimit = false;
    expect((await invite("u2@example.com")).status).toBe(429);
    withinLimit = true;
    expect(await (await invite("nobody@example.com")).json()).toEqual({ ok: false, error: "No user found with that email address.", status: 404 });
    const unverified = await invite("u3@example.com");
    expect(unverified.status).toBe(404);
    expect((await unverified.json() as { error: string }).error).toMatch(/hasn't verified/);
    expect((await invite("u1@example.com")).status).toBe(409);
    expect(memberIds()).toEqual(["u1"]);
  });
});

describe("DELETE /v1/members/:userId", () => {
  it("removes a member below admin, never an admin or the owner", async () => {
    addMember("u2", "editor");
    addMember("u3", "admin");
    addMember("u4", "owner");
    expect((await call("DELETE", "/v1/members/u3")).status).toBe(403);
    expect((await call("DELETE", "/v1/members/u4")).status).toBe(403);
    expect((await call("DELETE", "/v1/members/u9")).status).toBe(404);
    expect((await call("DELETE", "/v1/members/u2")).status).toBe(200);
    expect(memberIds()).toEqual(["u1", "u3", "u4"]);
  });

  it("follows the owner's role through the site's organization, and stops when it is gone", async () => {
    addMember("u2", "editor");
    api.sqlite.exec(`DELETE FROM project_members WHERE user_id = 'u1';
      INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'u1', 't');
      UPDATE projects SET organization_id = 'o1';
      INSERT INTO organization_members (id, organization_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES ('om1', 'o1', 'u1', 'e', 'n', 'admin', 'u1', 't', 1)`);
    expect((await call("GET", "/v1/members")).status).toBe(200);
    api.sqlite.exec("DELETE FROM organization_members");
    expect((await call("GET", "/v1/members")).status).toBe(403);
    expect((await call("DELETE", "/v1/members/u2")).status).toBe(403);
  });
});
