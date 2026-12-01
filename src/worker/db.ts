// Small D1 helpers.

export async function all<T = Record<string, unknown>>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  const r = await db.prepare(sql).bind(...params).all<T>();
  return r.results ?? [];
}

export async function first<T = Record<string, unknown>>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

export async function run(db: D1Database, sql: string, ...params: unknown[]): Promise<D1Result> {
  return db.prepare(sql).bind(...params).run();
}

/** INSERT ... RETURNING id */
export async function insertId(db: D1Database, sql: string, ...params: unknown[]): Promise<number> {
  const row = await db.prepare(`${sql} RETURNING id`).bind(...params).first<{ id: number }>();
  if (!row) throw new Error('insert failed');
  return row.id;
}

export function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string' || !s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const r = await first<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', key);
  return r?.value ?? null;
}

export async function setSetting(db: D1Database, key: string, value: string): Promise<void> {
  await run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

/** Ensure shelves 1..n exist for a bookcase and the bookcase's shelf_count is at least n. */
export async function ensureShelves(db: D1Database, bookcaseId: number, n: number): Promise<void> {
  if (n <= 0) return;
  const stmts = [];
  for (let i = 1; i <= n; i++) {
    stmts.push(db.prepare('INSERT OR IGNORE INTO shelves (bookcase_id, idx) VALUES (?, ?)').bind(bookcaseId, i));
  }
  stmts.push(db.prepare('UPDATE bookcases SET shelf_count = MAX(shelf_count, ?) WHERE id = ?').bind(n, bookcaseId));
  await db.batch(stmts);
}

export async function shelfId(db: D1Database, bookcaseId: number, idx: number): Promise<number> {
  await run(db, 'INSERT OR IGNORE INTO shelves (bookcase_id, idx) VALUES (?, ?)', bookcaseId, idx);
  await run(db, 'UPDATE bookcases SET shelf_count = MAX(shelf_count, ?) WHERE id = ?', idx, bookcaseId);
  const r = await first<{ id: number }>(db, 'SELECT id FROM shelves WHERE bookcase_id = ? AND idx = ?', bookcaseId, idx);
  return r!.id;
}

/**
 * `column IN (...)` for any number of ids. D1 accepts at most 100 bound values per query, so a
 * list of ids goes in as one JSON array value (pair with `jsonIds(ids)`), unpacked by json_each.
 */
export const inIds = (column: string) => `${column} IN (SELECT value FROM json_each(?))`;
export const jsonIds = (ids: Iterable<number>) => JSON.stringify([...ids]);
