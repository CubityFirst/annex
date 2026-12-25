// Test helper: records every D1 round trip made through a (SQLite-backed) D1.

export interface D1Call { kind: "single" | "batch"; sql: string[] }

// Wraps the SQLite D1 stand-in so each direct statement execution and each
// batch() is logged as one round trip.
export function instrument(db: D1Database, calls: D1Call[]): D1Database {
  type AnyStmt = D1PreparedStatement & { sql: string };
  const wrap = (s: AnyStmt): AnyStmt => new Proxy(s, {
    get(target, key, receiver) {
      if (key === "bind") return (...args: unknown[]) => wrap(target.bind(...args) as AnyStmt);
      if (key === "first" || key === "all" || key === "run" || key === "raw") {
        return (...args: unknown[]) => {
          calls.push({ kind: "single", sql: [target.sql] });
          return (target[key] as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return Reflect.get(target, key, receiver);
    },
  });
  return {
    prepare: (sql: string) => wrap(db.prepare(sql) as AnyStmt),
    batch: (stmts: AnyStmt[]) => {
      calls.push({ kind: "batch", sql: stmts.map(s => s.sql) });
      return db.batch(stmts);
    },
  } as unknown as D1Database;
}
