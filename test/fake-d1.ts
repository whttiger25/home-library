// A real SQLite database (Node's built-in one) loaded with the app's migrations, behind just
// enough of Cloudflare D1's interface for the app's helpers. Used by tests of database code.
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

/** Just enough of D1 for the app's helpers, on top of SQLite. */
export function fakeD1(): D1Database {
  const sql = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) sql.exec(readFileSync(`migrations/${f}`, 'utf8'));
  const prepare = (q: string) => {
    let params: unknown[] = [];
    const stmt = {
      bind: (...p: unknown[]) => ((params = p), stmt),
      all: async () => ({ results: sql.prepare(q).all(...(params as never[])) }),
      first: async () => sql.prepare(q).get(...(params as never[])) ?? null,
      run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...(params as never[])).changes) } }),
    };
    return stmt;
  };
  return { prepare } as unknown as D1Database;
}
