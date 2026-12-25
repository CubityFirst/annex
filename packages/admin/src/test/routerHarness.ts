import { Hono } from "hono";
import { vi } from "vitest";

interface PreparedCall {
  sql: string;
  binds: unknown[];
}

/**
 * Queue-based D1 mock: each first()/all() takes the next queued result, each
 * run() the next queued meta.changes (default 1), and every executed statement
 * is captured with its binds. `db` is the mock itself, for tests that destructure.
 */
export function makeDb() {
  const firstQueue: unknown[] = [];
  const allQueue: unknown[][] = [];
  const runChanges: number[] = [];
  const calls: PreparedCall[] = [];
  const batches: PreparedCall[][] = [];

  function makeStmt(sql: string) {
    const call: PreparedCall = { sql, binds: [] };
    const stmt = {
      __call: call,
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
        return { meta: { changes: runChanges.shift() ?? 1 } };
      },
    };
    return stmt;
  }

  const db = {
    firstQueue,
    allQueue,
    runChanges,
    calls,
    batches,
    prepare: vi.fn((sql: string) => makeStmt(sql)),
    batch: vi.fn(async (stmts: Array<{ __call: PreparedCall }>) => {
      batches.push(stmts.map(s => s.__call));
      return stmts.map(() => ({ results: [], meta: { changes: 1 } }));
    }),
  };
  return { ...db, db };
}

export const session = { userId: "admin-1", email: "admin@example.com" };

/** Mounts an admin router behind a stand-in for the admin gate and returns its request function. */
export function routerRequest(router: Hono<any>, env: Record<string, unknown>) {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => {
    c.set("session", session);
    await next();
  });
  app.route("/", router);
  return (path: string, init?: RequestInit) => app.request(path, init, env as never);
}
