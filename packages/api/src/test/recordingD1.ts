// D1 stub that records every statement run (SQL + binds) and answers .first()
// with `firstRow`.
export function recordingD1(firstRow: (sql: string) => unknown) {
  const calls: { sql: string; binds: unknown[] }[] = [];
  const prepare = (sql: string) => {
    const call = { sql, binds: [] as unknown[] };
    const stmt = {
      bind: (...args: unknown[]) => { call.binds = args; return stmt; },
      first: async () => { calls.push(call); return firstRow(sql); },
      run: async () => { calls.push(call); return { meta: { changes: 1 } }; },
    };
    return stmt;
  };
  return { db: { prepare }, calls };
}
