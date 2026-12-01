// Backups of the catalog to R2.
//
// Each table is saved by its own queue job, so no single run has to read and serialise the whole
// database (the free plan allows about 10 ms of CPU per run, and the catalog keeps growing). A run
// lives in its own folder, backups/<stamp>/, one JSON file per table plus manifest.json, written
// once every table is saved; only then does the run count as the latest backup. The newest 8 runs
// are kept. (Older single-file backups, backups/<date>.json, are kept and pruned the same way.)
import { all, getSetting, setSetting } from './db';
import type { Env } from './env';

export const BACKUP_TABLES = [
  'rooms', 'bookcases', 'shelves', 'photos', 'photo_crops', 'works', 'copies', 'placements',
  'review_items', 'settings', 'ai_usage', 'comparisons', 'comparison_runs', 'plans',
] as const;
export type BackupTable = (typeof BACKUP_TABLES)[number];
const BACKUPS_KEPT = 8;

/** A backup is overdue after 8 days: the weekly job plus a day's grace. */
export const BACKUP_STALE_DAYS = 8;

const isTable = (t: string): t is BackupTable => (BACKUP_TABLES as readonly string[]).includes(t);

/** Start a backup run: one queue job per table. Returns the run's folder name. */
export async function startBackup(env: Env): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-'); // e.g. 2026-12-06T09-17-00-123Z
  await env.JOBS.sendBatch(BACKUP_TABLES.map((table) => ({ body: { type: 'backup_table' as const, stamp, table } })));
  return stamp;
}

/** Save one table of a backup run; the last table to finish completes the run. */
export async function backupTable(env: Env, stamp: string, table: string): Promise<void> {
  if (!isTable(table) || !/^[0-9TZ-]+$/.test(stamp)) throw new Error(`bad backup job: ${stamp}/${table}`);
  const rows = await all(env.DB, `SELECT * FROM ${table}`); // table name is from the fixed list above
  await env.PHOTOS.put(`backups/${stamp}/${table}.json`, JSON.stringify(rows), { httpMetadata: { contentType: 'application/json' } });
  await finishBackupIfComplete(env, stamp);
}

async function finishBackupIfComplete(env: Env, stamp: string): Promise<void> {
  const prefix = `backups/${stamp}/`;
  const saved = new Set((await env.PHOTOS.list({ prefix })).objects.map((o) => o.key.slice(prefix.length)));
  if (!BACKUP_TABLES.every((t) => saved.has(`${t}.json`))) return; // other tables still to come
  if (saved.has('manifest.json')) return; // already completed (two last tables finished together)
  const done = new Date().toISOString();
  await env.PHOTOS.put(`${prefix}manifest.json`, JSON.stringify({ version: 2, created_at: done, tables: BACKUP_TABLES }), {
    httpMetadata: { contentType: 'application/json' },
  });
  // Recorded so the app can show it, and warn when backups stop.
  await setSetting(env.DB, 'last_backup_at', done);
  await setSetting(env.DB, 'last_backup_key', prefix);
  await pruneBackups(env);
}

/** Keep the newest runs (folders, or older single files), delete the rest. */
async function pruneBackups(env: Env): Promise<void> {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.PHOTOS.list({ prefix: 'backups/', cursor });
    keys.push(...page.objects.map((o) => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  // A run is "backups/<stamp>/" (complete only with a manifest) or a legacy "backups/<date>.json".
  const runOf = (k: string) => (k.slice('backups/'.length).includes('/') ? k.slice(0, k.indexOf('/', 'backups/'.length) + 1) : k);
  const runs = [...new Set(keys.map(runOf))];
  const complete = runs.filter((r) => !r.endsWith('/') || keys.includes(`${r}manifest.json`)).sort();
  const old = new Set(complete.slice(0, -BACKUPS_KEPT));
  const doomed = keys.filter((k) => old.has(runOf(k)));
  for (let i = 0; i < doomed.length; i += 1000) await env.PHOTOS.delete(doomed.slice(i, i + 1000));
}

/** When the last complete backup was made (null if never), and whether that's too long ago. */
export async function backupStatus(env: Env): Promise<{ last_at: string | null; key: string | null; stale: boolean }> {
  const last = await getSetting(env.DB, 'last_backup_at');
  const key = await getSetting(env.DB, 'last_backup_key');
  const stale = !last || Date.now() - Date.parse(last) > BACKUP_STALE_DAYS * 24 * 3600 * 1000;
  return { last_at: last, key, stale };
}
