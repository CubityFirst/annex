// Test helper: records every D1 round trip made through a (SQLite-backed) D1.

export interface D1Call { kind: "single" | "batch"; sql: string[] }

// Wraps the SQLite D1 stand-in so each direct statement execution and each
// batch() is logged as one round trip. An optional `gate` runs before each trip
// reaches the database: a pending promise holds the trip, a rejection fails it.
export function instrument(db: D1Database, calls: D1Call[], gate?: (call: D1Call) => Promise<void> | undefined): D1Database {
  type AnyStmt = D1PreparedStatement & { sql: string };
  const send = <T>(call: D1Call, execute: () => T): T => {
    calls.push(call);
    const held = gate?.(call);
    return held ? held.then(execute) as T : execute();
  };
  const wrap = (s: AnyStmt): AnyStmt => new Proxy(s, {
    get(target, key, receiver) {
      if (key === "bind") return (...args: unknown[]) => wrap(target.bind(...args) as AnyStmt);
      if (key === "first" || key === "all" || key === "run" || key === "raw") {
        return (...args: unknown[]) => send(
          { kind: "single", sql: [target.sql] },
          () => (target[key] as (...a: unknown[]) => unknown).apply(target, args),
        );
      }
      return Reflect.get(target, key, receiver);
    },
  });
  return {
    prepare: (sql: string) => wrap(db.prepare(sql) as AnyStmt),
    batch: (stmts: AnyStmt[]) => send({ kind: "batch", sql: stmts.map(s => s.sql) }, () => db.batch(stmts)),
  } as unknown as D1Database;
}
