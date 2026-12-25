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
      bind: (...p: unknown[]) => {
        // Like D1: at most 100 bound values per query (plain SQLite allows far more).
        if (p.length > 100) throw new Error(`D1_ERROR: too many SQL variables (${p.length}; D1 allows 100)`);
        // Like D1: LIKE patterns of at most 50 bytes (plain SQLite allows 50,000).
        if (/\bLIKE \?/i.test(q) && p.some((v) => typeof v === 'string' && Buffer.byteLength(v) > 50)) throw new Error('D1_ERROR: LIKE or GLOB pattern too complex');
        params = p;
        return stmt;
      },
      all: async () => ({ results: sql.prepare(q).all(...(params as never[])) }),
      first: async () => sql.prepare(q).get(...(params as never[])) ?? null,
      run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...(params as never[])).changes) } }),
    };
    return stmt;
  };
  // Like D1's batch: the statements run in order, all or nothing.
  const batch = async (stmts: { run: () => Promise<unknown> }[]) => {
    sql.exec('BEGIN');
    try {
      const out = [];
      for (const st of stmts) out.push(await st.run());
      sql.exec('COMMIT');
      return out;
    } catch (e) {
      sql.exec('ROLLBACK');
      throw e;
    }
  };
  return { prepare, batch } as unknown as D1Database;
}
