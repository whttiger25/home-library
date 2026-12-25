// Photos that overlap in time or arrive out of order, and books that come back after being marked
// given away, missing, loaned or wanted. Routes and jobs run on a real SQLite database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Job } from '../src/worker/env';
import { handleJob, maybeFinishPhoto } from '../src/worker/pipeline';
import { books } from '../src/worker/routes/books';
import { find } from '../src/worker/routes/find';
import { organize } from '../src/worker/routes/organize';
import { scan } from '../src/worker/routes/scan';
import { fakeD1 } from './fake-d1';

let db: D1Database;
let env: Env;
let sent: Job[];
const exec = (sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).run();
const one = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).first<T>();
const list = async <T>(sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p).all<T>()).results;
const json = (method: string, body?: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

afterEach(() => vi.unstubAllGlobals());
beforeEach(async () => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 })); // the book databases know nothing
  db = fakeD1();
  sent = [];
  env = {
    DB: db,
    JOBS: { send: async (m: Job) => void sent.push(m), sendBatch: async (ms: { body: Job }[]) => void sent.push(...ms.map((m) => m.body)) },
    PHOTOS: { put: async () => {}, list: async () => ({ objects: [] }), delete: async () => {} },
  } as unknown as Env;
  await exec("INSERT INTO rooms (id, name) VALUES (1, 'Study')");
  await exec("INSERT INTO bookcases (id, room_id, name) VALUES (1, 1, 'Tall case'), (2, 1, 'Desk case')");
  await exec('INSERT INTO shelves (id, bookcase_id, idx) VALUES (11, 1, 1), (12, 1, 2), (21, 2, 1)');
  await exec(`INSERT INTO works (id, title, authors, norm_key, age_band, classified) VALUES
    (1, 'Owl Moon', '["Jane Yolen"]', 'owl moon|yolen', 'board', 1), (2, 'Frog and Toad', '["Arnold Lobel"]', 'frog and toad|lobel', 'board', 1)`);
});

/** A photo taken `ago` minutes ago that began reading `began` minutes ago, with one section per shelf. */
async function photo(id: number, o: { status?: string; ago: number; began?: number; shelves?: number[]; part?: string; crops?: string; scope?: string; bookcase?: number }) {
  await exec(
    `INSERT INTO photos (id, bookcase_id, scope, key_work, width, height, status, part, created_at, updated_at)
     VALUES (?, ?, ?, 'k', 2000, 1500, ?, ?, datetime('now', ?), datetime('now', ?))`,
    id, o.bookcase ?? 1, o.scope ?? '"all"', o.status ?? 'reading', o.part ?? 'whole', `-${o.ago} minutes`, `-${o.began ?? o.ago} minutes`,
  );
  for (const s of o.shelves ?? [1])
    await exec("INSERT INTO photo_crops (id, photo_id, shelf_idx, x, y, w, h, own_x0, own_x1, status, key) VALUES (?, ?, ?, 0, 0, 1, 1, 0, 1, ?, 'c.jpg')", id * 10 + s, id, s, o.crops ?? 'done');
}
const OWL = ['Owl Moon', 'Jane Yolen'];
const FROG = ['Frog and Toad', 'Arnold Lobel'];
/** A spine read from a photo's section, waiting to be matched unless said otherwise. */
const spine = (id: number, photoId: number, [title, author]: string[], o: { shelf?: number; x?: number; copy?: number; state?: string; current?: number; retiredBy?: number; part?: string } = {}) =>
  exec(
    `INSERT INTO placements (id, shelf_id, photo_id, crop_id, part, bbox, read_title, read_author, confidence, match_state, copy_id, current, retired_by_photo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'high', ?, ?, ?, ?)`,
    id, 10 + (o.shelf ?? 1), photoId, photoId * 10 + (o.shelf ?? 1), o.part ?? 'whole', JSON.stringify({ x: o.x ?? 0.1, y: 0.2, w: 0.01, h: 0.5 }),
    title, author, o.state ?? (o.copy ? 'matched' : 'pending'), o.copy ?? null, o.current ?? 1, o.retiredBy ?? null,
  );
/** Run the queue until it's empty. */
async function work() {
  for (let i = 0; sent.length; i++) {
    if (i > 50) throw new Error('jobs never end');
    const job = sent.shift()!;
    if (job.type !== 'classify') await handleJob(env, job); // (classifying asks Claude)
  }
}
const readAgain = (cropId: number) => handleJob(env, { type: 'read_crop', cropId, baseUrl: 'https://x' }); // already read: does what follows reading
const status = async (id: number) => (await one<{ status: string }>('SELECT status FROM photos WHERE id = ?', id))?.status;
const progress = async (id: number) => ((await (await scan.request('/photos', {}, env)).json()) as { photos: { id: number; waiting: number; stalled: number; left_to_newer: number; back: number }[] }).photos.find((p) => p.id === id)!;
const copies = () => list('SELECT id, work_id, status FROM copies ORDER BY id');
const place = (copy: number) => one<{ shelf_id: number; photo_id: number }>('SELECT shelf_id, photo_id FROM placements WHERE copy_id = ? AND current = 1', copy);
const changes = async (id: number) => (await (await find.request(`/photos/${id}/changes`, {}, env)).json()) as Record<'added' | 'moved' | 'back' | 'not_seen', { copy_id: number; was?: unknown }[]> & { unchanged: number };

describe('two photos of the same shelf, sent close together', () => {
  beforeEach(async () => {
    await photo(7, { ago: 3 });
    await photo(8, { ago: 2 });
    await spine(1, 7, OWL);
    await spine(2, 8, OWL);
  });

  it('are matched one after the other, so the book is added once', async () => {
    await readAgain(81);
    expect(sent).toEqual([]); // the second waits
    expect(await progress(8)).toMatchObject({ waiting: 1, stalled: 0 });
    expect(await progress(7)).toMatchObject({ waiting: 0 });
    await readAgain(71);
    await work();
    expect([await status(7), await status(8)]).toEqual(['ready', 'ready']);
    expect(await copies()).toHaveLength(1);
    expect(await place(1)).toEqual({ shelf_id: 11, photo_id: 8 });
    expect((await changes(8)).unchanged).toBe(1);
  });

  it('even when taken in the same second, whichever is read first', async () => {
    await exec("UPDATE photos SET created_at = '2026-12-25 08:00:00', updated_at = '2026-12-25 08:00:05'");
    await exec("UPDATE photos SET updated_at = datetime('now')");
    await readAgain(81);
    await readAgain(71);
    await work();
    expect([await status(7), await status(8)]).toEqual(['ready', 'ready']);
    expect(await copies()).toHaveLength(1);
    expect(await place(1)).toEqual({ shelf_id: 11, photo_id: 8 });
  });

  it('the second starts when the first is deleted, or has stalled', async () => {
    await readAgain(81);
    await scan.request('/photos/7', { method: 'DELETE' }, env);
    await work();
    expect(await status(8)).toBe('ready');
    await photo(9, { ago: 90 });
    await exec("UPDATE placements SET seen_at = datetime('now', '-80 minutes')");
    await spine(3, 9, FROG);
    await exec("UPDATE placements SET seen_at = datetime('now', '-80 minutes') WHERE id = 3");
    await photo(10, { ago: 1 });
    await spine(4, 10, FROG);
    await readAgain(101);
    expect(sent).toHaveLength(1);
  });

  it('different shelves, bookcases, or the two halves of a shelf do not wait', async () => {
    await photo(9, { ago: 1, shelves: [2] });
    await spine(3, 9, FROG, { shelf: 2 });
    await readAgain(92);
    expect(sent.splice(0)).toHaveLength(1);
    await photo(10, { ago: 1, bookcase: 2 });
    await spine(4, 10, FROG);
    await readAgain(101);
    expect(sent.splice(0)).toHaveLength(1);
    await exec("UPDATE photos SET part = 'left' WHERE id = 7");
    await exec("UPDATE photos SET part = 'right' WHERE id = 8");
    await readAgain(81);
    expect(sent).toHaveLength(1);
  });

  it('a book only the first photo shows is no longer on the shelf', async () => {
    await spine(3, 7, FROG, { x: 0.5 });
    await readAgain(71);
    await readAgain(81);
    await work();
    expect(await list('SELECT title FROM works w JOIN copies c ON c.work_id = w.id JOIN placements p ON p.copy_id = c.id AND p.current = 1')).toEqual([{ title: 'Owl Moon' }]);
    expect((await changes(8)).not_seen).toHaveLength(1);
  });
});

describe('an older photo, read after a newer one', () => {
  const retry = async (id: number) => (await (await scan.request(`/photos/${id}/retry`, { method: 'POST' }, env)).json()) as { next: string; note?: string };

  it('is not read again when the newer photo shows all it would', async () => {
    await photo(7, { status: 'failed', ago: 60, crops: 'failed' });
    await photo(8, { status: 'ready', ago: 30 });
    expect(await retry(7)).toMatchObject({ next: 'not_needed', note: expect.stringMatching(/newer photo/) });
    expect(sent).toEqual([]);
    expect(await status(7)).toBe('failed');
  });

  it('is read only for the shelves the newer photo does not show', async () => {
    await photo(7, { status: 'failed', ago: 60, crops: 'failed', shelves: [1, 2] });
    await photo(8, { status: 'ready', ago: 30, shelves: [2] });
    expect(await retry(7)).toMatchObject({ next: 'reading', note: expect.stringMatching(/shelf 2\b/) });
    expect(sent).toEqual([expect.objectContaining({ type: 'read_crop', cropId: 71 })]);
  });

  it('one still to be laid out is refused before anything is paid for', async () => {
    await photo(7, { status: 'uploaded', ago: 60, shelves: [], scope: '[1]' });
    await photo(8, { status: 'ready', ago: 30 });
    expect((await retry(7)).next).toBe('not_needed');
    expect((await scan.request('/photos/7/layout', { method: 'POST' }, env)).status).toBe(409);
    expect(await status(7)).toBe('failed');
    // A newer photo of only half the shelf doesn't replace all of it.
    await exec("UPDATE photos SET part = 'left' WHERE id = 8");
    expect((await retry(7)).next).toBe('layout');
  });

  it('leaves the shelf to the newer photo; deleting that one brings its books back', async () => {
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 1)');
    await photo(8, { status: 'ready', ago: 30 });
    await spine(1, 8, OWL, { copy: 5 });
    await photo(7, { ago: 60, began: 1 }); // taken first, read last
    await spine(2, 7, FROG);
    await readAgain(71);
    await work();
    expect(await status(7)).toBe('ready');
    expect(await copies()).toHaveLength(1);
    expect(await place(5)).toEqual({ shelf_id: 11, photo_id: 8 });
    expect((await progress(7)).left_to_newer).toBe(1);
    await scan.request('/photos/8', { method: 'DELETE' }, env);
    await work();
    expect(await list('SELECT w.title, p.photo_id FROM placements p JOIN copies c ON c.id = p.copy_id JOIN works w ON w.id = c.work_id WHERE p.current = 1')).toEqual([{ title: 'Frog and Toad', photo_id: 7 }]);
  });

  it('a newer photo of the left half only replaces that half', async () => {
    await photo(8, { status: 'ready', ago: 30, part: 'left' });
    await photo(7, { ago: 60, began: 1 });
    await spine(2, 7, OWL, { x: 0.2 });
    await spine(3, 7, FROG, { x: 0.8 });
    await readAgain(71);
    await work();
    expect(await list('SELECT id FROM placements WHERE current = 1')).toEqual([{ id: 3 }]);
  });

  it('does not take a book back from the shelf where the newer photo shows it', async () => {
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 1)');
    await photo(8, { status: 'ready', ago: 30, shelves: [2] });
    await spine(1, 8, OWL, { copy: 5, shelf: 2 });
    await photo(7, { ago: 60, began: 1 });
    await spine(2, 7, OWL);
    await readAgain(71);
    await work();
    expect(await copies()).toHaveLength(1);
    expect(await place(5)).toEqual({ shelf_id: 12, photo_id: 8 });
    expect(await one('SELECT copy_id, current, retired_by_photo FROM placements WHERE id = 2')).toEqual({ copy_id: 5, current: 0, retired_by_photo: 8 });
  });

  it('read just before the newer one, is still replaced by it', async () => {
    // Its books were read (seen_at) after the newer photo was taken.
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 2)');
    await photo(7, { status: 'ready', ago: 60 });
    await spine(1, 7, FROG, { copy: 5 });
    await photo(8, { ago: 5 });
    await maybeFinishPhoto(env, 8);
    expect(await place(5)).toBeNull();
  });
});

describe('a photo kept on the phone and sent later', () => {
  const send = async (over: Record<string, string> = {}) => {
    const form = new FormData();
    for (const [k, v] of Object.entries({ width: '2000', height: '1500', room_id: '1', room_name: 'Study', bookcase_id: '1', bookcase_name: 'Tall case', shelves: '[1]', client_id: '0b8f4a52-6c39-4a7e-9d51-2f1a7c3e8b10', ...over })) form.set(k, v);
    form.set('work', new File(['jpeg'], 'work.jpg', { type: 'image/jpeg' }));
    return (await (await scan.request('/photos', { method: 'POST', body: form }, env)).json()) as { id: number; bookcase_id: number; status: string };
  };

  it('sent twice, is one photo', async () => {
    const a = await send();
    expect(a.status).toBe('uploaded');
    await exec("UPDATE photos SET status = 'reading' WHERE id = ?", a.id);
    expect(await send()).toMatchObject({ id: a.id, status: 'reading' });
    // The first try stopped before the image was stored: carry on with the same photo.
    await exec("UPDATE photos SET status = 'uploaded', key_work = '' WHERE id = ?", a.id);
    expect(await send()).toMatchObject({ id: a.id, status: 'uploaded' });
    expect(await one('SELECT COUNT(*) AS n, MAX(key_work) AS k FROM photos')).toEqual({ n: 1, k: `photos/${a.id}/work.jpg` });
    expect((await send({ client_id: '' })).id).not.toBe(a.id);
  });

  it('counts as taken when it was taken', async () => {
    const { id } = await send({ waited_ms: String(2 * 3600_000) });
    const age = await one<{ h: number }>("SELECT ROUND((julianday('now') - julianday(created_at)) * 24, 1) AS h FROM photos WHERE id = ?", id);
    expect(age!.h).toBe(2);
    const odd = await send({ client_id: '', waited_ms: '-5000' });
    expect(await one("SELECT created_at <= datetime('now') AS ok FROM photos WHERE id = ?", odd.id)).toEqual({ ok: 1 });
  });

  it('for a room deleted meanwhile, goes by the names', async () => {
    const { bookcase_id } = await send({ room_id: '99', bookcase_id: '98', room_name: 'Attic', bookcase_name: 'Trunk' });
    expect(await one('SELECT b.name, r.name AS room FROM bookcases b JOIN rooms r ON r.id = b.room_id WHERE b.id = ?', bookcase_id)).toEqual({ name: 'Trunk', room: 'Attic' });
  });
});

describe('a book seen again after being marked otherwise', () => {
  const rescan = async () => {
    await photo(8, { ago: 5 });
    await spine(2, 8, OWL);
    await readAgain(81);
    await work();
  };
  beforeEach(() => photo(7, { status: 'ready', ago: 600 }));

  it('given away: back on the shelf and listed; deleting the photo puts the mark back', async () => {
    await exec("INSERT INTO copies (id, work_id, notes) VALUES (5, 1, 'signed')");
    await spine(1, 7, OWL, { copy: 5 });
    await books.request('/books/5', json('PATCH', { status: 'given_away' }), env);
    expect(await place(5)).toBeNull();
    await rescan();
    expect(await copies()).toEqual([{ id: 5, work_id: 1, status: 'on_shelf' }]);
    const c = await changes(8);
    expect(c.back).toEqual([expect.objectContaining({ copy_id: 5, was: 'given_away' })]);
    expect([c.added, c.moved, c.unchanged]).toEqual([[], [], 0]);
    expect((await progress(8)).back).toBe(1);
    await scan.request('/photos/8', { method: 'DELETE' }, env);
    expect(await one('SELECT status, notes FROM copies WHERE id = 5')).toEqual({ status: 'given_away', notes: 'signed' });
    expect(await place(5)).toBeNull();
  });

  it('given away, then on two new photos: deleting the first leaves it on its shelf', async () => {
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 1)');
    await spine(1, 7, OWL, { copy: 5 });
    await books.request('/books/5', json('PATCH', { status: 'given_away' }), env);
    await photo(8, { ago: 5 });
    await photo(9, { ago: 4 });
    await spine(2, 9, OWL); // the second photo's spines are read first
    await spine(3, 8, OWL);
    await readAgain(91);
    await readAgain(81);
    await work();
    expect(await place(5)).toEqual({ shelf_id: 11, photo_id: 9 });
    expect((await changes(8)).back).toHaveLength(1);
    await scan.request('/photos/8', { method: 'DELETE' }, env);
    expect(await one('SELECT status FROM copies WHERE id = 5')).toEqual({ status: 'on_shelf' });
    expect(await place(5)).toEqual({ shelf_id: 11, photo_id: 9 });
  });

  it('a copy you still have is preferred to one you gave away', async () => {
    await exec("INSERT INTO copies (id, work_id, status) VALUES (5, 1, 'given_away'), (6, 1, 'on_shelf')");
    await spine(1, 7, OWL, { copy: 5, current: 0 });
    await exec("INSERT INTO placements (id, copy_id, shelf_id, match_state, seen_at) VALUES (9, 6, 12, 'matched', datetime('now', '-9 hours'))");
    await rescan();
    expect((await place(6))?.shelf_id).toBe(11);
    expect(await one('SELECT status FROM copies WHERE id = 5')).toEqual({ status: 'given_away' });
  });

  it('on the wishlist: bought, so no longer wanted; deleting the photo keeps the wish', async () => {
    await exec('INSERT INTO copies (id, work_id, wishlist) VALUES (5, 1, 1)');
    await rescan();
    expect(await one('SELECT wishlist FROM copies WHERE id = 5')).toEqual({ wishlist: 0 });
    expect(await place(5)).toEqual({ shelf_id: 11, photo_id: 8 });
    expect((await changes(8)).added).toHaveLength(1);
    await scan.request('/photos/8', { method: 'DELETE' }, env);
    expect(await one('SELECT wishlist FROM copies WHERE id = 5')).toEqual({ wishlist: 1 });
  });
});

describe('the same book, moved', () => {
  it('merging into one from the wishlist unticks it', async () => {
    await photo(8, { status: 'ready', ago: 5 });
    await exec('INSERT INTO copies (id, work_id, wishlist) VALUES (5, 1, 1), (6, 1, 0)');
    await spine(2, 8, OWL, { copy: 6 });
    await find.request('/copies/5/merge', json('POST', { duplicate: 6 }), env);
    expect(await one('SELECT status, wishlist FROM copies WHERE id = 5')).toEqual({ status: 'on_shelf', wishlist: 0 });
    expect(await place(5)).toEqual({ shelf_id: 11, photo_id: 8 });
  });
});

describe('given away or missing, from the book page', () => {
  const mark = (status: string) => books.request('/books/5', json('PATCH', { status }), env);
  beforeEach(async () => {
    await photo(7, { status: 'ready', ago: 600 });
    await exec("INSERT INTO copies (id, work_id, status, loaned_to) VALUES (5, 1, 'loaned', 'Sam'), (6, 2, 'on_shelf', NULL)");
    await spine(1, 7, OWL, { copy: 5, x: 0.1 });
    await spine(2, 7, FROG, { copy: 6, x: 0.5 });
  });

  it('takes it off its shelf, and "Found it" puts it back in its place', async () => {
    await mark('missing');
    expect(await place(5)).toBeNull();
    expect(await one('SELECT position FROM placements WHERE id = 2')).toEqual({ position: 1 });
    await mark('on_shelf');
    expect(await place(5)).toEqual({ shelf_id: 11, photo_id: 7 });
    expect(await list('SELECT position FROM placements ORDER BY id')).toEqual([{ position: 1 }, { position: 2 }]);
    expect(await one('SELECT status, loaned_to FROM copies WHERE id = 5')).toEqual({ status: 'on_shelf', loaned_to: null });
  });

  it('goes by the newest photo, not the one read last', async () => {
    await photo(8, { status: 'ready', ago: 5 });
    await exec('UPDATE placements SET current = 0, retired_by_photo = 8 WHERE id = 1');
    await spine(3, 8, OWL, { copy: 5 });
    await exec("UPDATE placements SET seen_at = datetime('now', '-3 minutes') WHERE id = 3");
    await mark('given_away');
    await mark('on_shelf');
    expect(await place(5)).toEqual({ shelf_id: 11, photo_id: 8 });
  });

  it('not once a photo has shown the shelf without it', async () => {
    await mark('given_away');
    await photo(8, { status: 'ready', ago: 5 });
    await mark('on_shelf');
    expect(await place(5)).toBeNull();
    expect(await one('SELECT status FROM copies WHERE id = 5')).toEqual({ status: 'on_shelf' });
  });

  it('other edits leave the shelf alone', async () => {
    await books.request('/books/5', json('PATCH', { rating: 4 }), env);
    expect(await place(5)).not.toBeNull();
  });
});

describe('Outgrown', () => {
  it('leaves out books you only want', async () => {
    await exec("INSERT INTO settings (key, value) VALUES ('child', ?)", JSON.stringify({ name: 'H', birth_month: '2015-01' }));
    await exec('INSERT INTO copies (id, work_id, wishlist) VALUES (5, 1, 1), (6, 2, 0)');
    await exec("UPDATE copies SET giveaway = 'give'");
    const r = (await (await organize.request('/outgrown', {}, env)).json()) as { books: { copy_id: number }[] };
    expect(r.books.map((b) => b.copy_id)).toEqual([6]);
  });
});
