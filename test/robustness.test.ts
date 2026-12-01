// Fixes from the code review: sightings settled while a job was busy, sections that finish out of
// order or fail, D1's 100-value limit, edited titles, and books left unclassified. All run on a
// real SQLite database (test/fake-d1.ts), which enforces D1's limit too.
import { beforeEach, describe, expect, it } from 'vitest';
import { findOrCreateWork, linkPlacement, refreshWorkKey } from '../src/worker/books';
import { catalogCandidates } from '../src/worker/catalog';
import { all, inIds, jsonIds } from '../src/worker/db';
import type { Env } from '../src/worker/env';
import { classifyUnclassified, failJob, handleJob } from '../src/worker/pipeline';
import { fakeD1 } from './fake-d1';

let db: D1Database;
let env: Env;
let sent: { type: string; placementIds?: number[]; workIds?: number[] }[];
const exec = (sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).run();
const one = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).first<T>();

beforeEach(async () => {
  db = fakeD1();
  sent = [];
  env = { DB: db, JOBS: { send: async (m: (typeof sent)[number]) => void sent.push(m) } } as unknown as Env;
  await exec("INSERT INTO rooms (id, name) VALUES (1, 'Hannah''s room')");
  await exec("INSERT INTO bookcases (id, room_id, name) VALUES (1, 1, 'Closet Bookcase')");
  await exec('INSERT INTO shelves (id, bookcase_id, idx) VALUES (5, 1, 5)');
  await exec("INSERT INTO photos (id, bookcase_id, scope, key_work, width, height, status, part) VALUES (7, 1, '\"all\"', 'k', 2000, 1500, 'reading', 'whole')");
  await exec("INSERT INTO photo_crops (id, photo_id, shelf_idx, x, y, w, h, own_x0, own_x1, status) VALUES (23, 7, 5, 0, 0, 0.5, 1, 0, 0.5, 'done'), (24, 7, 5, 0.5, 0, 0.5, 1, 0.5, 1, 'done')");
  await exec("INSERT INTO works (id, title, authors, norm_key) VALUES (1, 'Owl Moon', '[\"Jane Yolen\"]', 'owl moon|yolen')");
});

const sighting = (id: number, crop: number, x: number, w: number, state: string, title = 'Owl Moon') =>
  exec(
    "INSERT INTO placements (id, shelf_id, photo_id, crop_id, part, bbox, read_title, match_state, current) VALUES (?, 5, 7, ?, 'whole', ?, ?, ?, 1)",
    id,
    crop,
    JSON.stringify({ x, y: 0.2, w, h: 0.5 }),
    title,
    state,
  );

describe('a sighting settled while a job was busy is not linked', () => {
  it('refuses a sighting the duplicate check already dropped, and creates no copy', async () => {
    await sighting(1, 23, 0.6, 0.03, 'duplicate');
    await exec('UPDATE placements SET current = 0 WHERE id = 1');
    expect(await linkPlacement(db, 1, 1)).toBe(null);
    expect(await one('SELECT COUNT(*) AS n FROM copies')).toEqual({ n: 0 });
  });

  it('if it is dropped at the last moment, undoes the new copy', async () => {
    await sighting(1, 23, 0.6, 0.03, 'pending');
    // The duplicate check runs between choosing a copy and claiming the sighting.
    const racing = {
      prepare(q: string) {
        const stmt = db.prepare(q);
        if (!q.includes("SET copy_id = ?, match_state = 'matched'")) return stmt;
        return {
          bind: (...p: unknown[]) => {
            const bound = stmt.bind(...p);
            return {
              ...bound,
              run: async () => {
                await exec("UPDATE placements SET match_state = 'duplicate', current = 0 WHERE id = 1");
                return bound.run();
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    expect(await linkPlacement(racing, 1, 1)).toBe(null);
    expect(await one('SELECT COUNT(*) AS n FROM copies')).toEqual({ n: 0 });
    expect(await one('SELECT match_state, copy_id FROM placements WHERE id = 1')).toEqual({ match_state: 'duplicate', copy_id: null });
  });

  it('still links a waiting sighting normally', async () => {
    await sighting(1, 23, 0.6, 0.03, 'pending');
    const copy = await linkPlacement(db, 1, 1);
    expect(copy).toBeGreaterThan(0);
    expect(await one('SELECT match_state, copy_id FROM placements WHERE id = 1')).toEqual({ match_state: 'matched', copy_id: copy });
    expect(await linkPlacement(db, 1, 1)).toBe(null); // a second job for the same sighting does nothing
    expect(await one('SELECT COUNT(*) AS n FROM copies')).toEqual({ n: 1 });
  });
});

describe('after a shelf section is read', () => {
  it('a retried job that finds the section done still queues its books, instead of leaving the photo waiting', async () => {
    await sighting(1, 23, 0.1, 0.03, 'pending', 'Make Way for Ducklings');
    await handleJob(env, { type: 'read_crop', cropId: 23, baseUrl: 'http://x' });
    expect(sent).toContainEqual({ type: 'match', placementIds: [1] });
  });

  it('runs the duplicate check even when the last section read had no books', async () => {
    await sighting(360, 23, 0.6263, 0.035, 'pending'); // Owl Moon read by both sections at their seam
    await sighting(361, 24, 0.6407, 0.0193, 'pending');
    // An empty end of the shelf is the last section to finish: it found no books of its own.
    await exec("INSERT INTO photo_crops (id, photo_id, shelf_idx, x, y, w, h, own_x0, own_x1, status) VALUES (25, 7, 5, 0.9, 0, 0.1, 1, 0.99, 1, 'done')");
    await handleJob(env, { type: 'read_crop', cropId: 25, baseUrl: 'http://x' });
    expect(await one('SELECT match_state FROM placements WHERE id = 360')).toEqual({ match_state: 'duplicate' }); // the looser outline
    expect(await one('SELECT match_state FROM placements WHERE id = 361')).toEqual({ match_state: 'pending' });
  });

  it('runs it when the last section failed for good, too', async () => {
    await sighting(360, 23, 0.6263, 0.035, 'pending');
    await sighting(361, 24, 0.6407, 0.0193, 'pending');
    await exec('INSERT INTO photo_crops (id, photo_id, shelf_idx, x, y, w, h, own_x0, own_x1, status) VALUES (25, 7, 5, 0.9, 0, 0.1, 1, 0.99, 1, \'uploaded\')');
    await failJob(env, { type: 'read_crop', cropId: 25, baseUrl: 'http://x' }, 'model overloaded');
    expect(await one('SELECT match_state FROM placements WHERE id = 360')).toEqual({ match_state: 'duplicate' });
  });
});

describe("D1's limit of 100 values per query", () => {
  it('the test database enforces it, like D1', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => i + 1);
    await expect(all(db, `SELECT id FROM works WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids)).rejects.toThrow(/too many SQL variables/);
  });

  it('id lists of any length go in as one value', async () => {
    for (let i = 2; i <= 300; i++) await exec("INSERT INTO works (id, title, authors, norm_key) VALUES (?, ?, '[]', ?)", i, `Book ${i}`, `book ${i}|`);
    const ids = Array.from({ length: 250 }, (_, i) => i + 1);
    expect((await all(db, `SELECT id FROM works WHERE ${inIds('id')}`, jsonIds(ids))).length).toBe(250);
  });
});

describe('editing a title or author', () => {
  it('updates the duplicate-check key, so a rescan finds the book under its corrected title', async () => {
    const id = (await findOrCreateWork(db, { title: 'Frida Pavo Rel', authors: [], source: 'manual' })).id; // misread, entered by hand
    await exec('UPDATE works SET title = ? WHERE id = ?', 'Frida, Pavo Real y yo', id); // corrected on the book page
    await refreshWorkKey(db, id);
    expect((await catalogCandidates(db, { title: 'Frida, Pavo Real y yo', author: '' }))[0]?.work_id).toBe(id);
    expect((await findOrCreateWork(db, { title: 'Frida, Pavo Real y yo', authors: [], source: 'claude' })).id).toBe(id);
  });
});

describe('books left unclassified', () => {
  it('are queued again by the weekly job, in batches', async () => {
    for (let i = 2; i <= 45; i++) await exec("INSERT INTO works (id, title, authors, norm_key, classified) VALUES (?, ?, '[]', ?, 0)", i, `Book ${i}`, `book ${i}|`);
    await exec('UPDATE works SET classified = 1 WHERE id = 1');
    expect(await classifyUnclassified(env)).toBe(44);
    expect(sent.map((m) => m.workIds?.length)).toEqual([20, 20, 4]);
  });
});

describe('two match jobs picking the same copy at the same moment', () => {
  it('the later sighting takes a copy of its own, so neither physical copy is lost', async () => {
    // Copy 50 of Owl Moon is on no shelf right now (it went missing), so both jobs pick it.
    await exec('INSERT INTO copies (id, work_id) VALUES (50, 1)');
    await exec("INSERT INTO shelves (id, bookcase_id, idx) VALUES (9, 1, 9)");
    await exec("INSERT INTO placements (id, shelf_id, photo_id, part, bbox, match_state, copy_id, current) VALUES (5, 9, NULL, 'whole', NULL, 'matched', 50, 0)");
    await sighting(10, 23, 0.1, 0.02, 'pending');
    await sighting(11, 24, 0.7, 0.02, 'pending');
    // Job A links sighting 10 to copy 50 just before job B saves sighting 11.
    const racing = {
      prepare(q: string) {
        const stmt = db.prepare(q);
        if (!q.includes("SET copy_id = ?, match_state = 'matched'")) return stmt;
        return {
          bind: (...p: unknown[]) => {
            const bound = stmt.bind(...p);
            return {
              ...bound,
              run: async () => {
                await exec("UPDATE placements SET copy_id = 50, match_state = 'matched' WHERE id = 10");
                return bound.run();
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const b = await linkPlacement(racing, 11, 1);
    expect(b).not.toBe(50);
    expect(await one('SELECT copy_id FROM placements WHERE id = 10')).toEqual({ copy_id: 50 });
    expect(await one('SELECT copy_id FROM placements WHERE id = 11')).toEqual({ copy_id: b });
  });
});

describe('the review queue', () => {
  it('a sighting dropped as a duplicate, or replaced, never reappears in review', async () => {
    await sighting(1, 23, 0.1, 0.02, 'duplicate');
    await exec('UPDATE placements SET current = 0 WHERE id = 1');
    await failJob(env, { type: 'match', placementIds: [1] }, 'lookup failed');
    expect(await one('SELECT match_state FROM placements WHERE id = 1')).toEqual({ match_state: 'duplicate' });
    expect(await one('SELECT COUNT(*) AS n FROM review_items')).toEqual({ n: 0 });
    // A sighting still waiting does go to review.
    await sighting(2, 23, 0.3, 0.02, 'pending');
    await failJob(env, { type: 'match', placementIds: [2] }, 'lookup failed');
    expect(await one('SELECT COUNT(*) AS n FROM review_items WHERE placement_id = 2')).toEqual({ n: 1 });
  });
});

describe('Check for duplicates with two catalogued copies', () => {
  const owlMoonLoose = { x: 0.6263, y: 0.2, w: 0.035, h: 0.5 };
  const owlMoonTight = { x: 0.6407, y: 0.2, w: 0.0193, h: 0.5 };
  const seen = (id: number, crop: number, bbox: object, copy: number) =>
    exec("INSERT INTO placements (id, shelf_id, photo_id, crop_id, part, bbox, read_title, match_state, copy_id, current, seen_at) VALUES (?, 5, 7, ?, 'whole', ?, 'Owl Moon', 'matched', ?, 1, datetime('now'))", id, crop, JSON.stringify(bbox), copy);

  it('keeps the older copy, with its earlier sightings, rather than leaving it on no shelf', async () => {
    await exec('INSERT INTO copies (id, work_id) VALUES (30, 1), (31, 1)');
    await exec("INSERT INTO shelves (id, bookcase_id, idx) VALUES (9, 1, 9)");
    await exec("INSERT INTO placements (id, shelf_id, part, match_state, copy_id, current) VALUES (99, 9, 'whole', 'matched', 30, 0)"); // copy 30's history
    await seen(360, 23, owlMoonLoose, 30); // the older copy has the looser outline
    await seen(361, 24, owlMoonTight, 31);
    const { dedupeSections } = await import('../src/worker/pipeline');
    expect(await dedupeSections(env, 7, 5, 5, true)).toBe(1);
    expect(await all(db, 'SELECT id FROM copies')).toEqual([{ id: 30 }]);
    expect(await one('SELECT copy_id, current FROM placements WHERE id = 361')).toEqual({ copy_id: 30, current: 1 }); // tight outline, older copy
    expect(await one('SELECT copy_id FROM placements WHERE id = 99')).toEqual({ copy_id: 30 });
  });

  it('a copy with tags or an owner counts as having details: it is the one kept', async () => {
    await exec("INSERT INTO copies (id, work_id, tags) VALUES (30, 1, '[]'), (31, 1, '[\"signed\"]')");
    await seen(360, 23, owlMoonLoose, 30);
    await seen(361, 24, owlMoonTight, 31);
    const { dedupeSections } = await import('../src/worker/pipeline');
    expect(await dedupeSections(env, 7, 5, 5, true)).toBe(1);
    expect(await all(db, 'SELECT id, tags FROM copies')).toEqual([{ id: 31, tags: '["signed"]' }]);
  });
});

describe('backups', () => {
  const store = new Map<string, { body: string; uploaded: Date }>();
  let jobs: { stamp: string; table: string }[];
  beforeEach(() => {
    store.clear();
    jobs = [];
    env = {
      DB: db,
      JOBS: { sendBatch: async (ms: { body: { stamp: string; table: string } }[]) => void jobs.push(...ms.map((m) => m.body)) },
      PHOTOS: {
        put: async (k: string, body: string) => void store.set(k, { body, uploaded: new Date() }),
        list: async ({ prefix }: { prefix: string }) => ({ objects: [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key })), truncated: false }),
        delete: async (keys: string[]) => keys.forEach((k) => store.delete(k)),
      },
    } as unknown as Env;
  });

  it('saves each table in its own job, and counts the run only once every table is saved', async () => {
    const { startBackup, backupTable, backupStatus, BACKUP_TABLES } = await import('../src/worker/backup');
    const stamp = await startBackup(env);
    expect(jobs.length).toBe(BACKUP_TABLES.length);
    for (const j of jobs.slice(0, -1)) await backupTable(env, j.stamp, j.table);
    expect((await backupStatus(env)).last_at).toBe(null); // not finished: still no backup
    expect(store.has(`backups/${stamp}/manifest.json`)).toBe(false);
    await backupTable(env, jobs.at(-1)!.stamp, jobs.at(-1)!.table);
    expect((await backupStatus(env)).last_at).not.toBe(null);
    expect(JSON.parse(store.get(`backups/${stamp}/works.json`)!.body)).toEqual([{ id: 1, title: 'Owl Moon', authors: '["Jane Yolen"]', norm_key: 'owl moon|yolen' }].map((w) => expect.objectContaining(w)));
    await expect(backupTable(env, stamp, 'secrets; DROP TABLE works')).rejects.toThrow(/bad backup job/);
  });

  it('keeps the newest 8 complete runs (and older single-file backups count), never deleting a run in progress', async () => {
    const { backupTable, BACKUP_TABLES } = await import('../src/worker/backup');
    store.set('backups/2026-11-01.json', { body: '{}', uploaded: new Date() }); // the old single-file kind
    for (let d = 2; d <= 9; d++) {
      const s = `2026-11-0${d}T09-17-00-000Z`;
      for (const t of [...BACKUP_TABLES, 'manifest']) store.set(`backups/${s}/${t}.json`, { body: '[]', uploaded: new Date() });
    }
    store.set('backups/2026-11-30T09-17-00-000Z/rooms.json', { body: '[]', uploaded: new Date() }); // an unfinished run
    const stamp = '2026-12-06T09-17-00-000Z';
    for (const t of BACKUP_TABLES) await backupTable(env, stamp, t);
    const runs = [...new Set([...store.keys()].map((k) => k.split('/').slice(0, 2).join('/')))].sort();
    expect(runs).toEqual([
      ...[3, 4, 5, 6, 7, 8, 9].map((d) => `backups/2026-11-0${d}T09-17-00-000Z`),
      'backups/2026-11-30T09-17-00-000Z', // in progress (or abandoned): left alone
      `backups/${stamp}`,
    ]);
  });
});
