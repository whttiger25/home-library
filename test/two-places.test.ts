// "Recorded in two places": a book photographed on a new bookcase while the old bookcase still lists it.
import { beforeEach, describe, expect, it } from 'vitest';
import { twoPlaces } from '../src/worker/routes/find';
import { fakeD1 } from './fake-d1';

describe('books recorded in two places', () => {
  let db: D1Database;
  const exec = (sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).run();

  beforeEach(async () => {
    db = fakeD1();
    await exec("INSERT INTO rooms (id, name) VALUES (1, 'Study')");
    await exec("INSERT INTO bookcases (id, room_id, name) VALUES (1, 1, 'Tall case'), (2, 1, 'Desk case')");
    await exec('INSERT INTO shelves (id, bookcase_id, idx) VALUES (11, 1, 1), (12, 1, 2), (21, 2, 1)');
    await exec("INSERT INTO works (id, title, authors, norm_key) VALUES (1, 'Owl Moon', '[]', 'owl moon')");
  });
  const copy = (id: number, created: string, extra = '') => exec(`INSERT INTO copies (id, work_id, created_at${extra ? ', separate_copy' : ''}) VALUES (?, 1, ?${extra ? ', 1' : ''})`, id, created);
  const seen = (copyId: number, shelf: number, at: string, current = 1) =>
    exec("INSERT INTO placements (shelf_id, copy_id, match_state, current, seen_at) VALUES (?, ?, 'matched', ?, ?)", shelf, copyId, current, at);

  it('flags a book seen on a new bookcase while the old one, not rescanned since, still lists it', async () => {
    await copy(1, '2026-11-01 10:00:00');
    await seen(1, 11, '2026-11-01 10:00:00');
    await copy(2, '2026-11-20 10:00:00'); // photographed on the Desk case
    await seen(2, 21, '2026-11-20 10:00:00');
    expect(await twoPlaces(db)).toEqual([{ copy_id: 2, original_copy_id: 1 }]);
  });

  it('not once answered "No, I have two"', async () => {
    await copy(1, '2026-11-01 10:00:00');
    await seen(1, 11, '2026-11-01 10:00:00');
    await copy(2, '2026-11-20 10:00:00', 'separate');
    await seen(2, 21, '2026-11-20 10:00:00');
    expect(await twoPlaces(db)).toEqual([]);
  });

  it('not when the old bookcase was photographed since and the book was still there: two books', async () => {
    await copy(1, '2026-11-01 10:00:00');
    await seen(1, 11, '2026-11-01 10:00:00', 0);
    await seen(1, 11, '2026-11-25 10:00:00'); // rescanned after copy 2 turned up
    await copy(2, '2026-11-20 10:00:00');
    await seen(2, 21, '2026-11-20 10:00:00');
    expect(await twoPlaces(db)).toEqual([]);
  });

  it('not two copies on one bookcase (seen together), nor a copy that is on no shelf', async () => {
    await copy(1, '2026-11-01 10:00:00');
    await seen(1, 11, '2026-11-01 10:00:00');
    await copy(2, '2026-11-20 10:00:00');
    await seen(2, 12, '2026-11-20 10:00:00'); // other shelf, same bookcase
    await copy(3, '2026-11-21 10:00:00');
    await seen(3, 21, '2026-11-21 10:00:00', 0); // no longer on a shelf
    expect(await twoPlaces(db)).toEqual([]);
  });
});
