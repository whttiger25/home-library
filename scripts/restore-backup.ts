// Turn a backup back into a working catalog, and check that it is one.
//
//   npm run backup:check                      newest backup, downloaded from Cloudflare
//   npm run backup:check -- <folder>          a backup already downloaded (its .json files)
//   npm run backup:check -- <folder> out.sql  also write the SQL that fills a new, empty database
//
// It never touches the live database: the backup is rebuilt in memory from migrations/ and checked
// there. To really restore, see "Restoring a backup" in README.md.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

type Row = Record<string, string | number | null>;
/** Rows by table, in the order they were saved (a table comes after the ones it refers to). */
export type Backup = Map<string, Row[]>;

const root = join(fileURLToPath(import.meta.url), '..', '..');
const quoteName = (n: string) => `"${n.replaceAll('"', '""')}"`;

/** Read a backup's folder. Refuses one that isn't complete. */
export function readBackup(folder: string): Backup {
  const read = <T>(name: string) => JSON.parse(readFileSync(join(folder, name), 'utf8')) as T;
  const { tables } = read<{ tables: string[] }>('manifest.json'); // written last, so a run without one is unfinished
  return new Map(tables.map((t) => [t, read<Row[]>(`${t}.json`)]));
}

/** An empty database with the app's own tables. */
export function emptyDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(join(root, 'migrations')).sort()) db.exec(readFileSync(join(root, 'migrations', f), 'utf8'));
  return db;
}

/**
 * Fill an empty database from a backup. The tables are saved one after another, so a change made
 * during a backup can leave a row pointing to one that wasn't saved yet; such rows are left out and
 * reported, since a database refuses them.
 */
export function restore(backup: Backup, db = emptyDatabase()): { db: DatabaseSync; leftOut: { table: string; rowid: number; missing: string }[] } {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  for (const [table, rows] of backup) {
    for (const row of rows) {
      // Column by column: a backup from before a column was added simply doesn't have it.
      const cols = Object.keys(row);
      db.prepare(`INSERT OR REPLACE INTO ${quoteName(table)} (${cols.map(quoteName).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => row[c]));
    }
  }
  const leftOut: { table: string; rowid: number; missing: string }[] = [];
  for (;;) {
    const bad = db.prepare('PRAGMA foreign_key_check').all() as { table: string; rowid: number; parent: string }[];
    if (!bad.length) break;
    for (const b of bad) {
      const gone = db.prepare(`DELETE FROM ${quoteName(b.table)} WHERE rowid = ?`).run(b.rowid);
      if (gone.changes) leftOut.push({ table: b.table, rowid: b.rowid, missing: b.parent });
    }
  }
  db.exec('COMMIT');
  db.exec('PRAGMA foreign_keys = ON');
  const ok = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
  if (ok !== 'ok') throw new Error(`the rebuilt database is damaged: ${ok}`);
  return { db, leftOut };
}

function literal(v: unknown): string {
  if (v == null) return 'NULL';
  return typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`;
}

/** The SQL that fills a new, empty database (migrations applied) with the restored catalog. */
export function toSql(db: DatabaseSync, tables: Iterable<string>): string {
  const out: string[] = [];
  for (const t of tables) {
    for (const row of db.prepare(`SELECT * FROM ${quoteName(t)}`).all()) {
      const cols = Object.keys(row);
      const sql = `INSERT INTO ${quoteName(t)} (${cols.map(quoteName).join(', ')}) VALUES (${cols.map((c) => literal(row[c])).join(', ')});`;
      if (Buffer.byteLength(sql) > 100_000) throw new Error(`a row of ${t} is too long for D1 (100 KB a statement)`);
      out.push(sql);
    }
  }
  return `${out.join('\n')}\n`;
}

/** Download the newest backup with wrangler (reads only). Returns its folder. */
function download(): string {
  const wrangler = (...args: string[]) => {
    try {
      return execFileSync('npx', ['wrangler', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const { stdout, stderr } = e as { stdout?: string; stderr?: string };
      console.error(`Cloudflare didn't answer as expected:\n${stdout ?? ''}${stderr ?? ''}`);
      process.exit(1);
    }
  };
  const out = wrangler('d1', 'execute', 'home-library', '--remote', '--json', '--command', "SELECT value FROM settings WHERE key = 'last_backup_key'");
  const key = (JSON.parse(out) as { results: { value: string }[] }[])[0]?.results[0]?.value;
  if (!key?.endsWith('/')) throw new Error('no complete backup found');
  console.log(`Downloading ${key}`);
  const folder = mkdtempSync(join(tmpdir(), 'home-library-backup-'));
  const get = (name: string) => wrangler('r2', 'object', 'get', `home-library-photos/${key}${name}`, '--remote', '--file', join(folder, name));
  get('manifest.json');
  const { tables } = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8')) as { tables: string[] };
  for (const t of tables) get(`${t}.json`);
  return folder;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [folder = download(), out] = process.argv.slice(2);
  const backup = readBackup(folder);
  const { db, leftOut } = restore(backup);
  for (const [t, rows] of backup) {
    const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${quoteName(t)}`).get() as { n: number }).n;
    console.log(`${t.padEnd(16)} ${String(rows.length).padStart(6)} saved  ${String(n).padStart(6)} restored`);
  }
  for (const l of leftOut) console.log(`left out: ${l.table} row ${l.rowid} (refers to a row of ${l.missing} that isn't in the backup)`);
  const sql = toSql(db, backup.keys());
  if (out) writeFileSync(out, sql);
  console.log(`${leftOut.length ? 'Restored, with the rows above left out.' : 'Restored completely.'} Files: ${folder}${out ? `; SQL: ${out}` : ''}`);
}
