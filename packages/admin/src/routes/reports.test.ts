import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";

vi.mock("../audit", () => ({ writeAdminAudit: vi.fn() }));

import { reportsRouter } from "./reports";
import { writeAdminAudit } from "../audit";
import { decodeCursor, encodeCursor } from "../lib/cursor";
import { createSqliteD1 } from "../../../api/src/test/sqliteD1";

const session = { userId: "admin-1", email: "admin@example.com" };

interface PreparedCall {
  sql: string;
  binds: unknown[];
}

function makeDb() {
  const firstQueue: unknown[] = [];
  const allQueue: unknown[][] = [];
  const calls: PreparedCall[] = [];

  function makeStmt(sql: string) {
    const call: PreparedCall = { sql, binds: [] };
    const stmt = {
      bind: (...args: unknown[]) => {
        call.binds = args;
        return stmt;
      },
      first: async () => {
        calls.push(call);
        return firstQueue.shift() ?? null;
      },
      all: async () => {
        calls.push(call);
        return { results: allQueue.shift() ?? [] };
      },
      run: async () => {
        calls.push(call);
        return { meta: { changes: 1 } };
      },
    };
    return stmt;
  }

  const db = { prepare: vi.fn((sql: string) => makeStmt(sql)) };
  return { db, firstQueue, allQueue, calls };
}

function siteReport(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "rep-1",
    project_id: "proj-1",
    project_name: "Acme Docs",
    reporter_user_id: null,
    reporter_ip: "203.0.113.9",
    doc_id: null,
    doc_title: null,
    note: "spam",
    status: "open",
    created_at: "2026-07-01T00:00:00.000Z",
    status_changed_at: null,
    status_changed_by: null,
    ...overrides,
  };
}

function userReport(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "urep-1",
    reported_user_id: "user-bad",
    reporter_user_id: "user-good",
    reporter_ip: "203.0.113.9",
    note: "harassment",
    status: "open",
    created_at: "2026-07-01T00:00:00.000Z",
    status_changed_at: null,
    status_changed_by: null,
    ...overrides,
  };
}

function makeApp(env: Record<string, unknown>) {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => {
    c.set("session", session);
    await next();
  });
  app.route("/", reportsRouter);
  return (path: string, init?: RequestInit) => app.request(path, init, env as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /sites (list site reports)", () => {
  it("defaults to the current queue (open + acknowledged), newest first", async () => {
    const { db, allQueue, calls } = makeDb();
    allQueue.push([siteReport()]);

    const request = makeApp({ DB: db });
    const res = await request("/sites");
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; data: { reports: unknown[]; nextCursor: string | null } };
    expect(body.ok).toBe(true);
    expect(body.data.reports).toHaveLength(1);
    expect(body.data.nextCursor).toBeNull();

    expect(calls[0].sql).toContain("FROM site_reports");
    expect(calls[0].sql).toContain("r.status IN ('open', 'acknowledged')");
    expect(calls[0].sql).toContain("ORDER BY r.created_at DESC, r.id DESC");
    // Anonymous report -> no users lookup fired.
    expect(calls).toHaveLength(1);
  });

  it("resolves reporter identity from the users mirror for attributed reports", async () => {
    const { db, allQueue, calls } = makeDb();
    allQueue.push([siteReport({ reporter_user_id: "user-9" })]);
    allQueue.push([{ id: "user-9", email: "u@example.com", name: "Uma" }]);

    const request = makeApp({ DB: db });
    const res = await request("/sites");
    const body = await res.json() as { data: { reports: Array<{ reporter: unknown }> } };
    expect(body.data.reports[0].reporter).toEqual({ email: "u@example.com", name: "Uma" });
    expect(calls[1].sql).toContain("FROM users");
    expect(calls[1].binds).toEqual(["user-9"]);
  });

  it("filters by a concrete status and by projectId", async () => {
    const { db, allQueue, calls } = makeDb();
    allQueue.push([]);
    const request = makeApp({ DB: db });
    const res = await request("/sites?status=resolved&projectId=proj-1");
    expect(res.status).toBe(200);
    expect(calls[0].sql).toContain("r.status = ?");
    expect(calls[0].sql).toContain("r.project_id = ?");
    expect(calls[0].binds.slice(0, 2)).toEqual(["resolved", "proj-1"]);
  });

  it("rejects an unknown status filter", async () => {
    const { db } = makeDb();
    const request = makeApp({ DB: db });
    const res = await request("/sites?status=bogus");
    expect(res.status).toBe(400);
  });

  it("rejects an invalid cursor and pages with a valid one", async () => {
    const { db, allQueue, calls } = makeDb();
    allQueue.push([]);
    const request = makeApp({ DB: db });

    expect((await request("/sites?cursor=garbage")).status).toBe(400);

    const cursor = encodeCursor({ ts: "2026-07-01T00:00:00.000Z", id: "rep-9" });
    expect((await request(`/sites?cursor=${encodeURIComponent(cursor)}`)).status).toBe(200);
    expect(calls[0].binds).toContain("rep-9");
  });

  it("returns a nextCursor when a page overflows", async () => {
    const { db, allQueue } = makeDb();
    // 26 rows -> 25 returned + cursor pointing at the 25th.
    allQueue.push(Array.from({ length: 26 }, (_, i) => siteReport({ id: `rep-${i}` })));
    const request = makeApp({ DB: db });
    const body = await (await request("/sites")).json() as { data: { reports: unknown[]; nextCursor: string | null } };
    expect(body.data.reports).toHaveLength(25);
    expect(body.data.nextCursor).not.toBeNull();
  });
});

describe("GET /users (list user reports)", () => {
  it("resolves both the reported and reporting users' identities", async () => {
    const { db, allQueue, calls } = makeDb();
    allQueue.push([userReport()]);
    allQueue.push([
      { id: "user-bad", email: "bad@example.com", name: "Bad Actor" },
      { id: "user-good", email: "good@example.com", name: "Good Citizen" },
    ]);

    const request = makeApp({ DB: db });
    const res = await request("/users");
    expect(res.status).toBe(200);
    const body = await res.json() as { data: { reports: Array<{ reported: unknown; reporter: unknown }> } };
    expect(body.data.reports[0].reported).toEqual({ email: "bad@example.com", name: "Bad Actor" });
    expect(body.data.reports[0].reporter).toEqual({ email: "good@example.com", name: "Good Citizen" });

    expect(calls[0].sql).toContain("FROM user_reports");
    expect(calls[0].sql).toContain("r.status IN ('open', 'acknowledged')");
    // Both ids resolved in one chunk.
    expect(calls[1].sql).toContain("FROM users");
    expect(calls[1].binds).toEqual(["user-bad", "user-good"]);
  });

  it("filters to reports against one user via userId", async () => {
    const { db, allQueue, calls } = makeDb();
    allQueue.push([]);
    const request = makeApp({ DB: db });
    const res = await request("/users?userId=user-bad");
    expect(res.status).toBe(200);
    expect(calls[0].sql).toContain("r.reported_user_id = ?");
    expect(calls[0].binds[0]).toBe("user-bad");
  });

  it("leaves identities null for deleted accounts", async () => {
    const { db, allQueue } = makeDb();
    allQueue.push([userReport()]);
    allQueue.push([]); // neither user found

    const request = makeApp({ DB: db });
    const body = await (await request("/users")).json() as { data: { reports: Array<{ reported: unknown; reporter: unknown }> } };
    expect(body.data.reports[0].reported).toBeNull();
    expect(body.data.reports[0].reporter).toBeNull();
  });
});

describe("report lists on real SQLite", () => {
  function setup() {
    const { db, sqlite } = createSqliteD1();
    const addUser = (id: string, name: string) =>
      sqlite.prepare("INSERT INTO users (id, email, name, created_at, first_seen_at, synced_at) VALUES (?, ?, ?, '2026-01-01', 0, 0)")
        .run(id, `${id}@example.com`, name);
    addUser("good", "Good Citizen");
    addUser("bad", "Bad Actor");
    sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p-1', 'Acme', 'bad', '2026-01-01')").run();
    const addSiteReport = (id: string, reporter: string | null, createdAt: string) =>
      sqlite.prepare("INSERT INTO site_reports (id, project_id, reporter_user_id, reporter_ip, note, created_at) VALUES (?, 'p-1', ?, '203.0.113.9', 'spam', ?)")
        .run(id, reporter, createdAt);
    const addUserReport = (id: string, reported: string, reporter: string, createdAt: string) =>
      sqlite.prepare("INSERT INTO user_reports (id, reported_user_id, reporter_user_id, note, created_at) VALUES (?, ?, ?, 'rude', ?)")
        .run(id, reported, reporter, createdAt);
    const request = makeApp({ DB: db });
    const list = async (path: string) =>
      ((await (await request(path)).json()) as { data: { reports: Array<Record<string, unknown>>; nextCursor: string | null } }).data;
    return { addSiteReport, addUserReport, list };
  }

  it("returns exactly the documented site-report fields, with the reporter from the users mirror", async () => {
    const { addSiteReport, list } = setup();
    addSiteReport("r-anon", null, "2026-07-01 00:00:00");
    addSiteReport("r-known", "good", "2026-07-02 00:00:00");
    addSiteReport("r-gone", "deleted-user", "2026-07-03 00:00:00");
    const { reports } = await list("/sites");
    expect(reports.map(r => [r.id, r.reporter])).toEqual([
      ["r-gone", null],
      ["r-known", { email: "good@example.com", name: "Good Citizen" }],
      ["r-anon", null],
    ]);
    expect(reports[1]).toEqual({
      id: "r-known", project_id: "p-1", project_name: "Acme", reporter_user_id: "good", reporter_ip: "203.0.113.9",
      doc_id: null, doc_title: null, note: "spam", status: "open", created_at: "2026-07-02 00:00:00",
      status_changed_at: null, status_changed_by: null, reporter: { email: "good@example.com", name: "Good Citizen" },
    });
  });

  it("returns exactly the documented user-report fields, with both identities", async () => {
    const { addUserReport, list } = setup();
    addUserReport("ur-1", "bad", "good", "2026-07-02 00:00:00");
    addUserReport("ur-2", "deleted-user", "good", "2026-07-01 00:00:00");
    const { reports } = await list("/users");
    expect(reports[0]).toEqual({
      id: "ur-1", reported_user_id: "bad", reporter_user_id: "good", reporter_ip: null, note: "rude", status: "open",
      created_at: "2026-07-02 00:00:00", status_changed_at: null, status_changed_by: null,
      reported: { email: "bad@example.com", name: "Bad Actor" }, reporter: { email: "good@example.com", name: "Good Citizen" },
    });
    expect(reports[1]).toMatchObject({ reported: null, reporter: { name: "Good Citizen" } });
    expect((await list("/users?userId=bad")).reports.map(r => r.id)).toEqual(["ur-1"]);
  });

  it("pages with a cursor pointing at the last row shown", async () => {
    const { addSiteReport, list } = setup();
    for (let i = 0; i < 27; i++) addSiteReport(`r-${String(i).padStart(2, "0")}`, "good", "2026-07-01 00:00:00");
    const first = await list("/sites");
    expect(first.reports).toHaveLength(25);
    expect(decodeCursor(first.nextCursor!)).toEqual({ ts: "2026-07-01 00:00:00", id: "r-02" });
    const second = await list(`/sites?cursor=${first.nextCursor}`);
    expect(second.reports.map(r => r.id)).toEqual(["r-01", "r-00"]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("PATCH /sites/:id and /users/:id (triage)", () => {
  it("acknowledges an open site report and audits the transition with its target", async () => {
    const { db, firstQueue, calls } = makeDb();
    firstQueue.push({ id: "rep-1", status: "open", target: "proj-1" });

    const request = makeApp({ DB: db });
    const res = await request("/sites/rep-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "acknowledged" }),
    });
    expect(res.status).toBe(200);

    expect(calls[0].sql).toContain("FROM site_reports");
    expect(calls[0].sql).toContain("project_id AS target");
    const update = calls.find(c => c.sql.includes("UPDATE site_reports"));
    expect(update).toBeDefined();
    expect(update!.sql).toContain("status_changed_by = ?");
    expect(update!.binds).toEqual(["acknowledged", "admin-1", "rep-1"]);
    expect(writeAdminAudit).toHaveBeenCalledWith(
      expect.anything(), session, "report.status.update", "report", "rep-1",
      { kind: "site", target: "proj-1", from: "open", to: "acknowledged" },
    );
  });

  it("resolves a user report against the user_reports table", async () => {
    const { db, firstQueue, calls } = makeDb();
    firstQueue.push({ id: "urep-1", status: "acknowledged", target: "user-bad" });

    const request = makeApp({ DB: db });
    const res = await request("/users/urep-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(res.status).toBe(200);

    const update = calls.find(c => c.sql.includes("UPDATE user_reports"));
    expect(update).toBeDefined();
    expect(update!.binds).toEqual(["resolved", "admin-1", "urep-1"]);
    expect(writeAdminAudit).toHaveBeenCalledWith(
      expect.anything(), session, "report.status.update", "report", "urep-1",
      { kind: "user", target: "user-bad", from: "acknowledged", to: "resolved" },
    );
  });

  it("404s on an unknown report id without auditing", async () => {
    const { db } = makeDb();
    const request = makeApp({ DB: db });
    const res = await request("/sites/rep-missing", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(res.status).toBe(404);
    expect(writeAdminAudit).not.toHaveBeenCalled();
  });

  it("rejects an invalid target status", async () => {
    const { db, calls } = makeDb();
    const request = makeApp({ DB: db });
    const res = await request("/users/urep-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "deleted" }),
    });
    expect(res.status).toBe(400);
    expect(calls.length).toBe(0);
  });
});
