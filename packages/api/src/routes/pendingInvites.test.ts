import { describe, it, expect, beforeEach } from "vitest";
import { handlePendingInvites } from "./pendingInvites";
import { routeCaller } from "../test/routeCaller";
import { createSqliteD1, type SqliteD1 } from "../test/sqliteD1";
import type { Env } from "../index";
import type { Session } from "../lib";

const call = routeCaller(handlePendingInvites, { userId: "user-1", email: "a@example.com" } as Session);

let d1: SqliteD1;
let env: Env;

// "mine" and "theirs" are pending invites for user-1 and user-2. Both ids exist
// as a site and an org invite, so acting on the wrong table shows up.
beforeEach(() => {
  d1 = createSqliteD1();
  env = { DB: d1.db } as unknown as Env;
  d1.sqlite.exec(`
    INSERT INTO projects (id, name, description, owner_id, created_at) VALUES ('p1', 'Site', 'd', 'x', '2026-01-01');
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'x', '2026-01-01');
  `);
  for (const [table, parent, parentId, date] of [["project_members", "project_id", "p1", "2026-01-01"], ["organization_members", "organization_id", "o1", "2026-02-01"]]) {
    for (const [id, userId] of [["mine", "user-1"], ["theirs", "user-2"]]) {
      d1.sqlite.prepare(
        `INSERT INTO ${table} (id, ${parent}, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, ?, ?, 'e', 'n', 'editor', 'x', ?, 0)`,
      ).run(id, parentId, userId, date);
    }
  }
});

// Every invite row as "<site|org> <id> <accepted>".
const invites = () => d1.sqlite.prepare(
  "SELECT 'site ' || id || ' ' || accepted AS s FROM project_members UNION ALL SELECT 'org ' || id || ' ' || accepted FROM organization_members",
).all().map(r => r.s);
const UNTOUCHED = ["site mine 0", "site theirs 0", "org mine 0", "org theirs 0"];

describe("handlePendingInvites GET", () => {
  it("merges the caller's site + org invites, newest first", async () => {
    const res = await call(env, "GET", "/pending-invites");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { data: unknown[] };
    expect(json.data).toHaveLength(2);
    expect(json.data[0]).toMatchObject({ id: "mine", type: "org", organizationName: "Org" });
    expect(json.data[1]).toMatchObject({ id: "mine", type: "site", projectName: "Site" });
  });
});

describe("handlePendingInvites accept / decline", () => {
  it.each([
    ["", ["site mine 1", "site theirs 0", "org mine 0", "org theirs 0"]],
    ["?type=org", ["site mine 0", "site theirs 0", "org mine 1", "org theirs 0"]],
  ])("accepts a pending invite%s in its own table only", async (query, after) => {
    const res = await call(env, "POST", `/pending-invites/mine/accept${query}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toEqual({ accepted: true });
    expect(invites()).toEqual(after);
    // Once accepted it is a membership, which this route must not remove.
    expect((await call(env, "DELETE", `/pending-invites/mine${query}`)).status).toBe(404);
    expect(invites()).toEqual(after);
  });

  it.each([
    ["", ["site theirs 0", "org mine 0", "org theirs 0"]],
    ["?type=org", ["site mine 0", "site theirs 0", "org theirs 0"]],
  ])("declines a pending invite%s in its own table only", async (query, after) => {
    const res = await call(env, "DELETE", `/pending-invites/mine${query}`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toEqual({ declined: true });
    expect(invites()).toEqual(after);
  });

  // A document can be shared with someone who hasn't answered the invite yet.
  it("takes back the site's document shares when its invite is declined", async () => {
    d1.sqlite.exec("INSERT INTO projects (id, name, description, owner_id, created_at) VALUES ('p2', 'Other', 'd', 'x', '2026-01-01')");
    for (const [doc, project, userId] of [["d1", "p1", "user-1"], ["d2", "p1", "user-1"], ["d1", "p1", "user-2"], ["d3", "p2", "user-1"]]) {
      d1.sqlite.prepare("INSERT OR IGNORE INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES (?, 't', ?, 'x', '2026-01-01', '2026-01-01')").run(doc, project);
      d1.sqlite.prepare("INSERT INTO doc_shares (id, doc_id, user_id, project_id, granted_by, created_at, permission) VALUES (?, ?, ?, ?, 'x', '2026-01-01', 'edit')").run(`${doc}-${userId}`, doc, userId, project);
    }
    const shares = () => d1.sqlite.prepare("SELECT id FROM doc_shares ORDER BY id").all().map(r => r.id);

    expect((await call(env, "DELETE", "/pending-invites/mine?type=org")).status).toBe(200);
    expect((await call(env, "DELETE", "/pending-invites/theirs")).status).toBe(404);
    expect(shares()).toEqual(["d1-user-1", "d1-user-2", "d2-user-1", "d3-user-1"]);

    expect((await call(env, "DELETE", "/pending-invites/mine")).status).toBe(200);
    expect(shares()).toEqual(["d1-user-2", "d3-user-1"]);
  });

  it.each(["", "?type=org"])("404s on another user's invite%s and leaves it alone", async (query) => {
    expect((await call(env, "POST", `/pending-invites/theirs/accept${query}`)).status).toBe(404);
    expect((await call(env, "DELETE", `/pending-invites/theirs${query}`)).status).toBe(404);
    expect(invites()).toEqual(UNTOUCHED);
  });
});

describe("handlePendingInvites routing", () => {
  it.each([["GET", "/pending-invites/mine"], ["PUT", "/pending-invites"]])("404s %s %s and changes nothing", async (method, path) => {
    expect((await call(env, method, path)).status).toBe(404);
    expect(invites()).toEqual(UNTOUCHED);
  });
});
