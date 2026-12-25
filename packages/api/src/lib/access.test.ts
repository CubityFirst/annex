import { describe, it, expect, beforeEach } from "vitest";
import { createSqliteD1, type SqliteD1 } from "../test/sqliteD1";
import { resolveAccess, resolveRole } from "./access";

// Site p1 belongs to org o1; each test adds the caller's memberships.
let d1: SqliteD1;

beforeEach(() => {
  d1 = createSqliteD1();
  d1.sqlite.exec(`
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'x', '2026-01-01');
    INSERT INTO projects (id, name, owner_id, organization_id, created_at) VALUES ('p1', 'Site', 'x', 'o1', '2026-01-01');
  `);
});

function addDirect(role: string, accepted = 1) {
  d1.sqlite.prepare(
    "INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES ('pm', 'p1', 'user-1', 'e', 'DirectName', ?, 'x', '2026-01-01', ?)",
  ).run(role, accepted);
}
function addOrg(role: string, accepted = 1) {
  d1.sqlite.prepare(
    "INSERT INTO organization_members (id, organization_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES ('om', 'o1', 'user-1', 'e', 'OrgName', ?, 'x', '2026-01-01', ?)",
  ).run(role, accepted);
}

describe("resolveAccess (effective per-site role = max of direct vs org)", () => {
  it.each([
    { direct: "editor", org: null, role: "editor", source: "project" },
    { direct: null, org: "admin", role: "admin", source: "org" },
    { direct: "viewer", org: "admin", role: "admin", source: "org" },
    { direct: "owner", org: "editor", role: "owner", source: "project" },
    // Equal rank resolves to org (identical effect).
    { direct: "admin", org: "admin", role: "admin", source: "org" },
    // LOAD-BEARING: org trickle-down lifts the user out of the per-doc-share 'limited' gate.
    { direct: "limited", org: "viewer", role: "viewer", source: "org" },
    { direct: "limited", org: null, role: "limited", source: "project" },
  ])("direct $direct + org $org → $role via $source", async ({ direct, org, role, source }) => {
    if (direct) addDirect(direct);
    if (org) addOrg(org);
    expect(await resolveAccess(d1.db, "p1", "user-1")).toEqual({
      role, source, projectRole: direct, orgRole: org, name: source === "org" ? "OrgName" : "DirectName",
    });
  });

  it("ignores pending invites, direct and org", async () => {
    addDirect("owner", 0);
    addOrg("admin", 0);
    expect(await resolveAccess(d1.db, "p1", "user-1")).toBeNull();
  });

  it("returns null for a missing project and for a user with no membership", async () => {
    addDirect("editor");
    addOrg("editor");
    expect(await resolveAccess(d1.db, "missing", "user-1")).toBeNull();
    expect(await resolveAccess(d1.db, "p1", "stranger")).toBeNull();
  });

  it("name falls back to userId when the winning side's name is null", async () => {
    const row = { project_role: null, project_name: null, org_role: "viewer", org_name: null };
    const db = { prepare: () => ({ bind: () => ({ first: async () => row }) }) } as unknown as D1Database;
    expect((await resolveAccess(db, "p1", "user-1"))?.name).toBe("user-1");
  });
});

describe("resolveRole (role-only convenience)", () => {
  it("returns the effective role string, or null without access", async () => {
    addDirect("viewer");
    addOrg("editor");
    expect(await resolveRole(d1.db, "p1", "user-1")).toBe("editor");
    expect(await resolveRole(d1.db, "p1", "stranger")).toBeNull();
  });
});
