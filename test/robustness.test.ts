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
