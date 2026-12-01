// A spine read twice where two sections of one photo overlap (the Owl Moon case on the Closet
// Bookcase), tested on the matching rule and on a real SQLite database.
import { beforeEach, describe, expect, it } from 'vitest';
import { sectionDuplicates } from '../src/shared/overlap';
import type { Env } from '../src/worker/env';
import { dedupeSections } from '../src/worker/pipeline';
import { fakeD1 } from './fake-d1';

// Real outlines from the Closet Bookcase, shelf 5 and shelf 4.
const owlMoonLoose = { x: 0.6263, y: 0.2269, w: 0.035, h: 0.4622 }; // section 23: spreads over three spines
const owlMoonTight = { x: 0.6407, y: 0.2281, w: 0.0193, h: 0.4576 }; // section 24: on the spine
const owlAtHome1 = { x: 0.3031, y: 0.6499, w: 0.0088, h: 0.3081 }; // two real copies, side by side
const owlAtHome2 = { x: 0.3118, y: 0.6499, w: 0.0067, h: 0.3081 };

describe('spines read twice by overlapping sections', () => {
  it('pairs the same title from two sections when the outlines cover the same spot', () => {
    expect(
      sectionDuplicates([
        { id: 1, crop_id: 23, bbox: owlMoonLoose, title: 'Owl Moon' },
        { id: 2, crop_id: 24, bbox: owlMoonTight, title: 'Owl moon' },
      ]),
    ).toEqual([[1, 2]]);
  });

  it('leaves real second copies alone: side by side, or read within one section', () => {
    const next = { ...owlAtHome2, x: owlAtHome1.x + owlAtHome1.w }; // touching, not overlapping
    expect(sectionDuplicates([{ id: 1, crop_id: 1, bbox: owlAtHome1, title: 'Owl at Home' }, { id: 2, crop_id: 2, bbox: next, title: 'Owl at Home' }])).toEqual([]);
    expect(sectionDuplicates([{ id: 1, crop_id: 17, bbox: owlMoonLoose, title: 'Owl Moon' }, { id: 2, crop_id: 17, bbox: owlMoonTight, title: 'Owl Moon' }])).toEqual([]);
  });

  it('needs the same title: different books with overlapping loose outlines are not paired', () => {
    expect(sectionDuplicates([{ id: 1, crop_id: 23, bbox: owlMoonLoose, title: 'Owl Moon' }, { id: 2, crop_id: 24, bbox: owlMoonTight, title: 'Make Way for Ducklings' }])).toEqual([]);
    expect(sectionDuplicates([{ id: 1, crop_id: 23, bbox: owlMoonLoose, title: '' }, { id: 2, crop_id: 24, bbox: owlMoonTight, title: '' }])).toEqual([]);
  });
});

describe('removing the double reading', () => {
  let db: D1Database;
  let env: Env;
  const exec = (sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).run();
  const one = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).first<T>();

  beforeEach(async () => {
    db = fakeD1();
    env = { DB: db } as unknown as Env;
    await exec("INSERT INTO rooms (id, name) VALUES (1, 'Hannah''s room')");
    await exec("INSERT INTO bookcases (id, room_id, name) VALUES (1, 1, 'Closet Bookcase')");
    await exec('INSERT INTO shelves (id, bookcase_id, idx) VALUES (5, 1, 5)');
    await exec("INSERT INTO photos (id, bookcase_id, scope, key_work, width, height, status, part) VALUES (7, 1, '\"all\"', 'k', 2000, 1500, 'ready', 'whole')");
    for (const [id, x0, x1] of [[23, 0, 0.64], [24, 0.64, 1]])
      await exec("INSERT INTO photo_crops (id, photo_id, shelf_idx, x, y, w, h, own_x0, own_x1, status) VALUES (?, 7, 5, ?, 0, 0.5, 1, ?, ?, 'done')", id, x0, x0, x1);
    await exec("INSERT INTO works (id, title, authors, norm_key) VALUES (1, 'Owl Moon', '[\"Jane Yolen\"]', 'owl moon|yolen')");
  });
  const sighting = (id: number, crop: number, bbox: object, copy: number | null, state: string) =>
    exec("INSERT INTO placements (id, shelf_id, photo_id, crop_id, part, bbox, read_title, match_state, copy_id, current) VALUES (?, 5, 7, ?, 'whole', ?, 'Owl Moon', ?, ?, 1)", id, crop, JSON.stringify(bbox), state, copy);

  it('while scanning: drops the unmatched extra before it reaches the catalog', async () => {
    await sighting(360, 23, owlMoonLoose, null, 'pending');
    await sighting(361, 24, owlMoonTight, null, 'pending');
    expect(await dedupeSections(env, 7, 5, 5)).toBe(1);
    expect(await one('SELECT match_state, current FROM placements WHERE id = 360')).toEqual({ match_state: 'duplicate', current: 0 }); // the looser outline
    expect(await one('SELECT match_state, current FROM placements WHERE id = 361')).toEqual({ match_state: 'pending', current: 1 });
  });

  it('Check for duplicates: merges two catalogued copies into the older one, on the tighter sighting', async () => {
    await exec('INSERT INTO copies (id, work_id) VALUES (360, 1), (361, 1)');
    await sighting(360, 23, owlMoonLoose, 360, 'matched');
    await sighting(361, 24, owlMoonTight, 361, 'matched');
    expect(await dedupeSections(env, 7, 5, 5)).toBe(0); // catalogued: only on request
    expect(await dedupeSections(env, 7, 5, 5, true)).toBe(1);
    expect(await one('SELECT COUNT(*) AS n FROM copies')).toEqual({ n: 1 });
    expect(await one('SELECT id FROM copies')).toEqual({ id: 360 }); // the older copy (its history is the book's)
    expect(await one('SELECT copy_id, current FROM placements WHERE id = 361')).toEqual({ copy_id: 360, current: 1 }); // on the tight outline
    expect(await dedupeSections(env, 7, 5, 5, true)).toBe(0); // safe to repeat
  });

  it('keeps the copy with your notes, whichever outline is looser', async () => {
    await exec("INSERT INTO copies (id, work_id, notes) VALUES (360, 1, 'from Grandma'), (361, 1, NULL)");
    await sighting(360, 23, owlMoonLoose, 360, 'matched');
    await sighting(361, 24, owlMoonTight, 361, 'matched');
    expect(await dedupeSections(env, 7, 5, 5, true)).toBe(1);
    expect(await one('SELECT id, notes FROM copies')).toEqual({ id: 360, notes: 'from Grandma' });
  });

  it('waits until every section of the shelf has been read', async () => {
    await exec("UPDATE photo_crops SET status = 'uploaded' WHERE id = 24");
    await sighting(360, 23, owlMoonLoose, null, 'pending');
    await sighting(361, 24, owlMoonTight, null, 'pending');
    expect(await dedupeSections(env, 7, 5, 5)).toBe(0);
  });
});
