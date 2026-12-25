import { describe, it, expect } from "vitest";
import { createSqliteD1 } from "../test/sqliteD1";
import { instrument, type D1Call } from "../test/instrumentD1";
import type { Session } from "../lib";
import type { Env } from "../index";
import { handleMembers } from "./members";
import { handleOrganizations } from "./organizations";

// The site and org member lists, through the real handlers on real SQLite.
// SQLite allows far more bound values than D1's 100, so the tests record how
// many each statement binds instead of relying on it to fail.
const D1_MAX_BOUND_VALUES = 100;
const DAY = 86_400_000;

type ListItem = { userId: string; personalPlan: string; personalPlanStyle: string | null } & Record<string, unknown>;

const LISTS = [
  { kind: "site", table: "project_members", scope: "project_id", idField: "projectId", handler: handleMembers, path: "/projects/x1/members" },
  { kind: "org", table: "organization_members", scope: "organization_id", idField: "organizationId", handler: handleOrganizations, path: "/organizations/x1/members" },
] as const;

function setup(list: typeof LISTS[number]) {
  const { db, sqlite } = createSqliteD1();
  const calls: D1Call[] = [];
  const bound: number[] = [];
  const counting = {
    prepare: (sql: string) => {
      const stmt = db.prepare(sql);
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...args: unknown[]) => { bound.push(args.length); return bind(...args); };
      return stmt;
    },
    batch: db.batch.bind(db),
  } as unknown as D1Database;
  const env = { DB: instrument(counting, calls) } as unknown as Env;

  sqlite.exec(`
    INSERT INTO projects (id, name, owner_id, created_at) VALUES ('x1', 'Site', 'owner', '2026-01-01');
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('x1', 'Org', 'owner', '2026-01-01');
  `);

  const addUser = (id: string) => sqlite.prepare(
    "INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES (?, ?, ?, '2026-01-01', 0, 0)",
  ).run(id, `${id}@example.com`, id);
  const addMember = (id: string, createdAt: string, opts: { role?: string; accepted?: number; mirrored?: boolean } = {}) => {
    if (opts.mirrored !== false) addUser(id);
    sqlite.prepare(
      `INSERT INTO ${list.table} (id, ${list.scope}, user_id, email, name, role, invited_by, created_at, accepted)
       VALUES (?, 'x1', ?, ?, ?, ?, 'owner', ?, ?)`,
    ).run(`m-${id}`, id, `${id}@example.com`, `Name ${id}`, opts.role ?? "viewer", createdAt, opts.accepted ?? 1);
  };
  const satellite = (table: "user_billing" | "user_preferences", userId: string, cols: Record<string, string | number>) => {
    const names = Object.keys(cols);
    sqlite.prepare(`INSERT INTO ${table} (user_id, ${names.join(", ")}) VALUES (?${", ?".repeat(names.length)})`)
      .run(userId, ...Object.values(cols));
  };

  const get = async (userId: string) => {
    calls.length = 0;
    bound.length = 0;
    const url = new URL(`http://localhost${list.path}`);
    const res = await list.handler(new Request(url), env, { userId, email: `${userId}@example.com` } as unknown as Session, url);
    const body = (await res.json()) as { data: ListItem[] };
    return { status: res.status, data: body.data };
  };
  return { get, calls, bound, addMember, satellite };
}

describe.each(LISTS)("$kind member list", (list) => {
  it("resolves each member's plan and keeps the order, fields and pending invites", async () => {
    const t = setup(list);
    const now = Date.now();
    // Inserted out of order: the list is oldest first.
    t.addMember("pending", "2026-01-09", { accepted: 0, role: "editor" });
    t.addMember("owner", "2026-01-01", { role: "owner" });
    t.addMember("granted", "2026-01-02");
    t.addMember("paid", "2026-01-03");
    t.addMember("cancelling", "2026-01-04");
    t.addMember("cancelled", "2026-01-05");
    t.addMember("expired", "2026-01-06");
    t.addMember("expired-paid", "2026-01-07");
    t.addMember("unmirrored", "2026-01-08", { mirrored: false });

    t.satellite("user_billing", "granted", { granted_plan: "ink", granted_plan_expires_at: now + DAY, granted_plan_reason: "secret-reason" });
    t.satellite("user_preferences", "granted", { personal_plan_style: "aurora" });
    t.satellite("user_billing", "paid", { personal_plan: "ink", personal_plan_status: "active", stripe_customer_id: "cus_secret" });
    t.satellite("user_preferences", "paid", { personal_plan_style: "not-a-style", personal_presence_color: "#123456" });
    t.satellite("user_billing", "cancelling", { personal_plan: "ink", personal_plan_status: "active", personal_plan_cancel_at: now + DAY });
    t.satellite("user_preferences", "cancelling", { personal_plan_style: "ember" });
    t.satellite("user_billing", "cancelled", { personal_plan: "ink", personal_plan_status: "canceled" });
    t.satellite("user_preferences", "cancelled", { personal_plan_style: "ember" });
    t.satellite("user_billing", "expired", { granted_plan: "ink", granted_plan_expires_at: now - DAY });
    t.satellite("user_preferences", "expired", { personal_plan_style: "mono" });
    t.satellite("user_billing", "expired-paid", { granted_plan: "ink", granted_plan_expires_at: now - DAY, personal_plan: "ink", personal_plan_status: "past_due" });
    t.satellite("user_billing", "pending", { granted_plan: "ink" });
    t.satellite("user_preferences", "pending", { personal_plan_style: "mono" });

    const { status, data } = await t.get("owner");
    expect(status).toBe(200);
    const item = (id: string, day: number, plan: string, style: string | null, over = {}) => ({
      id: `m-${id}`, [list.idField]: "x1", userId: id, email: `${id}@example.com`, name: `Name ${id}`,
      role: "viewer", accepted: true, invitedBy: "owner", createdAt: `2026-01-0${day}`,
      personalPlan: plan, personalPlanStyle: style, ...over,
    });
    // toStrictEqual: no extra field (billing ids, grant reason, dates) may appear.
    expect(data).toStrictEqual([
      item("owner", 1, "free", null, { role: "owner" }),
      item("granted", 2, "ink", "aurora"),
      item("paid", 3, "ink", null),
      item("cancelling", 4, "ink", "ember"),
      item("cancelled", 5, "free", null),
      item("expired", 6, "free", null),
      item("expired-paid", 7, "ink", null),
      item("unmirrored", 8, "free", null),
      item("pending", 9, "ink", "mono", { role: "editor", accepted: false }),
    ]);
  });

  it("lists 150 members and invites without nearing D1's bound-value limit", async () => {
    const t = setup(list);
    t.addMember("owner", "2026-01-01T00:00:00", { role: "owner" });
    for (let i = 1; i < 150; i++) {
      t.addMember(`u${i}`, `2026-01-02T00:00:${String(i).padStart(3, "0")}`, { accepted: i % 3 ? 1 : 0 });
    }
    t.satellite("user_billing", "u149", { granted_plan: "ink" });

    const { status, data } = await t.get("owner");
    expect(status).toBe(200);
    expect(data.map(m => m.userId)).toEqual(["owner", ...Array.from({ length: 149 }, (_, i) => `u${i + 1}`)]);
    expect(data[149].personalPlan).toBe("ink");
    expect(Math.max(...t.bound)).toBeLessThanOrEqual(D1_MAX_BOUND_VALUES);
  });

  it("reads the list in one trip, after the access check", async () => {
    const t = setup(list);
    t.addMember("owner", "2026-01-01", { role: "owner" });
    t.addMember("viewer", "2026-01-02");

    expect((await t.get("owner")).status).toBe(200);
    expect(t.calls).toHaveLength(2);

    // Refused callers never reach the list or anyone's plan.
    for (const [caller, status] of [["viewer", 403], ["stranger", 404]] as const) {
      expect((await t.get(caller)).status).toBe(status);
      expect(t.calls).toHaveLength(1);
      expect(t.calls[0].sql[0]).not.toContain("user_billing");
    }
  });
});

it("returns an empty site list when an org admin opens a site with no direct members", async () => {
  const { db, sqlite } = createSqliteD1();
  sqlite.exec(`
    INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('o1', 'Org', 'boss', '2026-01-01');
    INSERT INTO organization_members (id, organization_id, user_id, email, name, role, invited_by, created_at, accepted)
      VALUES ('om1', 'o1', 'boss', 'boss@example.com', 'Boss', 'admin', 'boss', '2026-01-01', 1);
    INSERT INTO projects (id, name, owner_id, created_at, organization_id) VALUES ('p1', 'Site', 'boss', '2026-01-01', 'o1');
  `);
  const url = new URL("http://localhost/projects/p1/members");
  const res = await handleMembers(new Request(url), { DB: db } as unknown as Env, { userId: "boss", email: "boss@example.com" } as unknown as Session, url);
  expect(res.status).toBe(200);
  expect(((await res.json()) as { data: unknown[] }).data).toEqual([]);
});
