// A backup really can be turned back into the catalog: saved by the app's own backup jobs, then
// rebuilt with scripts/restore-backup.ts.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyDatabase, readBackup, restore, toSql } from '../scripts/restore-backup';
import { BACKUP_TABLES, backupTable } from '../src/worker/backup';
import type { Env } from '../src/worker/env';
import { fakeD1 } from './fake-d1';

let env: Env;
let folder: string;
const STAMP = '2026-12-20T09-17-00-000Z';
const exec = (sql: string) => env.DB.prepare(sql).run();
const rows = async (table: string) => (await env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()).results;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'backup-test-'));
  const saved = new Set<string>();
  env = {
    DB: fakeD1(),
    PHOTOS: {
      put: async (key: string, body: string) => {
        saved.add(key);
        mkdirSync(dirname(join(folder, key)), { recursive: true });
        writeFileSync(join(folder, key), body);
      },
      list: async ({ prefix }: { prefix: string }) => ({ objects: [...saved].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
      delete: async () => {},
    },
  } as unknown as Env;
  // One of everything, with the text that is easiest to get wrong.
  await exec("INSERT INTO rooms (id, name) VALUES (1, 'Hannah''s room')");
  await exec("INSERT INTO bookcases (id, room_id, name) VALUES (1, 1, 'Tall case')");
  await exec('INSERT INTO shelves (id, bookcase_id, idx) VALUES (11, 1, 1)');
  await exec("INSERT INTO photos (id, bookcase_id, scope, key_work, width, height, status) VALUES (7, 1, '\"all\"', 'photos/7/work.jpg', 2000, 1500, 'ready')");
  await exec("INSERT INTO photo_crops (id, photo_id, shelf_idx, x, y, w, h, own_x0, own_x1, status) VALUES (70, 7, 1, 0, 0, 1, 1, 0, 1, 'done')");
  await exec("INSERT INTO works (id, title, authors, norm_key) VALUES (1, '¿Dónde está Spot?', '[\"Eric Hill\"]', 'donde esta spot|hill'), (2, 'Näktergalen; \"quoted\"', '[]', 'x|')");
  await exec("INSERT INTO copies (id, work_id, notes, est_value) VALUES (5, 1, 'Line one;\nline two -- it''s signed', 12.5), (6, 2, NULL, NULL)");
  await exec("INSERT INTO placements (id, copy_id, shelf_id, photo_id, crop_id, match_state) VALUES (1, 5, 11, 7, 70, 'matched')");
  await exec("INSERT INTO review_items (photo_id, placement_id, reason) VALUES (7, 1, 'Hard to read')");
  await exec("INSERT INTO settings (key, value) VALUES ('last_photo_id', '7')");
});
const backUp = async () => {
  for (const t of BACKUP_TABLES) await backupTable(env, STAMP, t);
  return join(folder, 'backups', STAMP);
};

describe('restoring a backup', () => {
  it('gives back every row of every table, unchanged', async () => {
    const before = new Map(await Promise.all(BACKUP_TABLES.map(async (t) => [t, await rows(t)] as const)));
    const { db, leftOut } = restore(readBackup(await backUp()));
    expect(leftOut).toEqual([]);
    for (const t of BACKUP_TABLES) expect(db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all(), t).toEqual(before.get(t));
    // And again through the SQL file that fills a new database.
    const fresh = emptyDatabase();
    fresh.exec(toSql(db, BACKUP_TABLES));
    for (const t of BACKUP_TABLES) expect(fresh.prepare(`SELECT * FROM ${t} ORDER BY 1`).all(), t).toEqual(before.get(t));
  });

  it('saves every table the app keeps', () => {
    const tables = (emptyDatabase().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    // Failed sign-ins only matter for 15 minutes.
    expect(tables.filter((t) => t !== 'login_attempts').sort()).toEqual([...BACKUP_TABLES].sort());
  });

  it('leaves out, and reports, a row that refers to one saved too early to include it', async () => {
    const backup = readBackup(await backUp());
    backup.get('copies')!.push({ id: 9, work_id: 99 });
    const { db, leftOut } = restore(backup);
    expect(leftOut).toEqual([{ table: 'copies', rowid: 9, missing: 'works' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM copies').get()).toEqual({ n: 2 });
  });

  it('takes a backup from before a column was added, and refuses an unfinished one', async () => {
    const dir = await backUp();
    const backup = readBackup(dir);
    for (const p of backup.get('placements')!) delete p.back_from;
    expect(restore(backup).db.prepare('SELECT back_from FROM placements').get()).toEqual({ back_from: null });
    expect(() => readBackup(dirname(dir))).toThrow(/manifest\.json/);
  });
});
