// Fixes from the full bug search: photos that could wait forever, undoing a rescan, long and
// untitled books, old photos' change summaries, renames, plans, and titles in other alphabets.
// Routes run on a real SQLite database (test/fake-d1.ts), which enforces D1's limits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildIndex, search } from '../src/shared/search';
import { authorSimilarity, normalize, titleSimilarity, workKey } from '../src/shared/text';
import type { CatalogBook } from '../src/worker/routes/find';
import { findOrCreateWork } from '../src/worker/books';
import { catalogCandidates } from '../src/worker/catalog';
import type { Env } from '../src/worker/env';
import { failJob, handleJob } from '../src/worker/pipeline';
import { books } from '../src/worker/routes/books';
import { catalogLine, find } from '../src/worker/routes/find';
import { library } from '../src/worker/routes/library';
import { organize } from '../src/worker/routes/organize';
import { scan } from '../src/worker/routes/scan';
import { fakeD1 } from './fake-d1';

let db: D1Database;
let env: Env;
type Sent = { type: string; placementIds?: number[]; cropId?: number };
let sent: Sent[];
let queueDown = false;
const exec = (sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).run();
const one = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).first<T>();
const json = (method: string, body?: unknown) => ({ method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(async () => {
  db = fakeD1();
  sent = [];
  queueDown = false;
  env = {
    DB: db,
    JOBS: {
      send: async (m: Sent) => void sent.push(m),
      sendBatch: async (ms: { body: Sent }[]) => {
        if (queueDown) throw new Error('queue unavailable');
        if (ms.length > 100) throw new Error('too many messages');
        sent.push(...ms.map((m) => m.body));
      },
    },
    PHOTOS: { put: async () => {}, list: async () => ({ objects: [] }), delete: async () => {} },
  } as unknown as Env;
  await exec("INSERT INTO rooms (id, name) VALUES (1, 'Study'), (2, 'Den')");
  await exec("INSERT INTO bookcases (id, room_id, name) VALUES (1, 1, 'Tall case'), (2, 1, 'Desk case')");
  await exec('INSERT INTO shelves (id, bookcase_id, idx) VALUES (11, 1, 1), (12, 1, 2), (21, 2, 1)');
  await exec("INSERT INTO works (id, title, authors, norm_key) VALUES (1, 'Owl Moon', '[\"Jane Yolen\"]', 'owl moon|yolen')");
});

const photo = (id: number, status: string, at = '2026-12-01 10:00:00', bookcase = 1) =>
  exec("INSERT INTO photos (id, bookcase_id, scope, key_work, width, height, status, part, created_at, updated_at) VALUES (?, ?, '\"all\"', 'k', 2000, 1500, ?, 'whole', ?, ?)", id, bookcase, status, at, at);
const crop = (id: number, photoId: number, status: string) =>
  exec("INSERT INTO photo_crops (id, photo_id, shelf_idx, x, y, w, h, own_x0, own_x1, status, key) VALUES (?, ?, 1, 0, 0, 1, 1, 0, 1, ?, 'c.jpg')", id, photoId, status);
const spine = (id: number, photoId: number, cropId: number, state: string, o: { title?: string; copy?: number; shelf?: number; current?: number; at?: string; retiredBy?: number } = {}) =>
  exec(
    "INSERT INTO placements (id, shelf_id, photo_id, crop_id, part, bbox, read_title, confidence, match_state, copy_id, current, seen_at, retired_by_photo) VALUES (?, ?, ?, ?, 'whole', ?, ?, 'high', ?, ?, ?, ?, ?)",
    id, o.shelf ?? 11, photoId, cropId, JSON.stringify({ x: id / 1000, y: 0.2, w: 0.01, h: 0.5 }), o.title ?? '', state, o.copy ?? null, o.current ?? 1, o.at ?? '2026-12-01 10:01:00', o.retiredBy ?? null,
  );
const status = async (id: number) => (await one<{ status: string }>('SELECT status FROM photos WHERE id = ?', id))?.status;

describe('a photo never waits forever', () => {
  it('finishes when its last books could not be looked up', async () => {
    await photo(7, 'reading');
    await crop(70, 7, 'done');
    await spine(1, 7, 70, 'pending', { title: 'Owl Moon' });
    await failJob(env, { type: 'match', placementIds: [1] }, 'lookup failed');
    expect(await one('SELECT match_state FROM placements WHERE id = 1')).toEqual({ match_state: 'review' });
    expect(await status(7)).toBe('ready');
  });

  it('finishes on a retry whose books were all settled the first time', async () => {
    await photo(7, 'reading');
    await crop(70, 7, 'done');
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 1)');
    await spine(1, 7, 70, 'matched', { copy: 5 });
    await handleJob(env, { type: 'match', placementIds: [1] });
    expect(await status(7)).toBe('ready');
  });

  it('does not wait for a spine a newer photo has replaced', async () => {
    await photo(7, 'reading');
    await crop(70, 7, 'done');
    await spine(1, 7, 70, 'pending', { title: 'Owl Moon', current: 0 });
    await handleJob(env, { type: 'match', placementIds: [1] });
    expect(await status(7)).toBe('ready');
    expect(await one('SELECT match_state, copy_id FROM placements WHERE id = 1')).toEqual({ match_state: 'pending', copy_id: null }); // left alone
  });

  it('one spine that fails does not hold up the others in its job', async () => {
    await photo(7, 'reading');
    await crop(70, 7, 'done');
    await spine(1, 7, 70, 'pending', { title: 'Strange Book' });
    await spine(2, 7, 70, 'pending', { title: 'Owl Moon' });
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ docs: [{ title: 42 }] }) }));
    await expect(handleJob(env, { type: 'match', placementIds: [1, 2] })).rejects.toThrow();
    vi.unstubAllGlobals();
    expect(await one('SELECT match_state FROM placements WHERE id = 2')).toEqual({ match_state: 'matched' });
    expect(await one('SELECT match_state FROM placements WHERE id = 1')).toEqual({ match_state: 'pending' }); // retried
  });

  it('one stuck because a job was lost can be retried after 20 quiet minutes, not before', async () => {
    await photo(7, 'reading');
    await crop(70, 7, 'uploaded');
    await crop(71, 7, 'done');
    await spine(1, 7, 71, 'pending', { title: 'Owl Moon' });
    const list = async () => ((await (await scan.request('/photos', {}, env)).json()) as { photos: { stalled: number }[] }).photos[0].stalled;
    expect(await list()).toBe(1);
    const r = await scan.request('/photos/7/retry', { method: 'POST' }, env);
    expect(await r.json()).toEqual({ next: 'reading' });
    expect(sent).toEqual([expect.objectContaining({ type: 'read_crop', cropId: 70 }), { type: 'match', placementIds: [1] }]);
    expect(await list()).toBe(0); // under way again
    sent.length = 0;
    expect(await (await scan.request('/photos/7/retry', { method: 'POST' }, env)).json()).toEqual({ next: 'none' });
    expect(sent).toEqual([]);
  });
});

describe('uploading shelf sections', () => {
  const put = (id: number) => scan.request(`/photos/7/crops/${id}?w=100&h=100`, { method: 'PUT', body: 'jpeg' }, env);

  it('one sent again after reading began changes nothing', async () => {
    await photo(7, 'reading');
    await crop(70, 7, 'done');
    expect((await put(70)).status).toBe(200);
    expect(await one('SELECT status FROM photo_crops WHERE id = 70')).toEqual({ status: 'done' });
  });

  it('if the reading could not be queued, sending the last one again starts it', async () => {
    await photo(7, 'layout_done');
    await crop(70, 7, 'planned');
    queueDown = true;
    expect((await put(70)).status).toBe(500);
    expect(await status(7)).toBe('layout_done');
    queueDown = false;
    expect((await put(70)).status).toBe(200);
    expect(await status(7)).toBe('reading');
    expect(sent.length).toBe(1);
  });
});

describe('deleting a photo undoes it', () => {
  it('spines that were waiting for review are waiting again, and unmatched ones are matched', async () => {
    await photo(7, 'ready');
    await crop(70, 7, 'done');
    await photo(8, 'ready', '2026-12-05 10:00:00');
    await crop(80, 8, 'done');
    await spine(1, 7, 70, 'review', { current: 0, retiredBy: 8 });
    await spine(2, 7, 70, 'pending', { current: 0, retiredBy: 8, title: 'Owl Moon' });
    await exec("INSERT INTO review_items (id, photo_id, placement_id, reason, state, resolution) VALUES (1, 7, 1, 'Hard to read', 'resolved', 'superseded by a newer photo')");
    expect((await scan.request('/photos/8', { method: 'DELETE' }, env)).status).toBe(200);
    expect(await one('SELECT current, retired_by_photo FROM placements WHERE id = 1')).toEqual({ current: 1, retired_by_photo: null });
    expect(await one('SELECT state, resolution FROM review_items WHERE id = 1')).toEqual({ state: 'open', resolution: null });
    expect(sent).toEqual([{ type: 'match', placementIds: [2] }]);
  });
});

describe('book lookups', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a Google Books entry without a title is skipped, instead of failing the lookup', async () => {
    const { findCandidates, lookupIsbn } = await import('../src/worker/metadata');
    vi.stubGlobal('fetch', async (url: string) =>
      new Response(JSON.stringify(url.includes('googleapis') ? { items: [{ id: 'x', volumeInfo: {} }, { id: 'y', volumeInfo: { title: 'Owl Moon', authors: ['Jane Yolen'] } }] } : { docs: [] })),
    );
    expect((await findCandidates({ title: 'Owl Moon', author: 'Yolen' })).map((c) => c.gb_id)).toEqual(['y']);
    expect((await lookupIsbn('9780399214578')).map((c) => c.gb_id)).toEqual(['y']);
  });

  it('a book with a very long title can be added, and found again', async () => {
    const title = 'The Extraordinarily Long and Winding Title of a Picture Book About a Very Small Snail';
    const a = await findOrCreateWork(db, { title, authors: ['Ann Author'], source: 'manual' });
    expect(a.created).toBe(true);
    expect(await findOrCreateWork(db, { title, authors: [], source: 'claude' })).toEqual({ id: a.id, created: false });
    const r = await books.request(`/books?q=${encodeURIComponent(title)}`, {}, env);
    expect(r.status).toBe(200);
  });
});

describe('titles in other alphabets', () => {
  it('stay different books, and can be found', async () => {
    expect(workKey('Война и мир', ['Лев Толстой'])).toBe('воина и мир|толстои');
    const a = await findOrCreateWork(db, { title: 'Война и мир', authors: ['Лев Толстой'], source: 'manual' });
    const b = await findOrCreateWork(db, { title: 'Мастер и Маргарита', authors: ['Михаил Булгаков'], source: 'manual' });
    expect(a.id).not.toBe(b.id);
    const c = await findOrCreateWork(db, { title: '三体', authors: ['刘慈欣'], source: 'manual' });
    expect((await catalogCandidates(db, { title: '三体' })).map((x) => x.work_id)).toEqual([c.id]);
    expect(search(buildIndex([{ id: 1, title: 'Война и мир', authors: ['Лев Толстой'] }]), 'Толстой').map((x) => x.id)).toEqual([1]);
  });

  it('Latin titles are normalised exactly as before, so stored keys still match', () => {
    const before = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
    for (const s of ['¿Dónde está el pingüino?', 'Mónica & Ñandú', 'Straße №5 — ½ price', '“Creolé” 2nd ed.', 'Tíntín: L’Étoile', 'I ❤️ You', 'Æsop', '100% (aprox.)']) expect(normalize(s)).toBe(before(s));
  });
});

describe('matching titles and authors', () => {
  it('a hyphen inside a word is not a subtitle dash', () => {
    expect(titleSimilarity('Spider', 'Spider-Man')).toBeLessThan(1);
    expect(titleSimilarity('Matilda', 'Matilda - A Novel')).toBe(1);
    expect(titleSimilarity('Matilda', 'Matilda: A Novel')).toBe(1);
  });
  it('very short surnames only match as whole words', () => {
    expect(authorSimilarity('Oliver Jeffers', ['Grace Li'])).toBeLessThan(0.6);
    expect(authorSimilarity('Li', ['Grace Li'])).toBe(1);
    expect(authorSimilarity('Donaldson/Scheffler', ['Julia Donaldson'])).toBe(1);
  });
  it('search shows results from the first letter typed', () => {
    const ix = buildIndex([{ id: 1, title: 'Harry Potter', authors: [] }, { id: 2, title: 'Harry Houdini', authors: [] }]);
    expect(search(ix, 'h').length).toBe(2);
    expect(search(ix, 'harry p').map((x) => x.id)).toEqual([1]);
  });
});

describe('what a photo changed', () => {
  it('for an older photo, looks only at what came before it', async () => {
    await photo(7, 'ready');
    await crop(70, 7, 'done');
    await photo(8, 'ready', '2026-12-05 10:00:00');
    await crop(80, 8, 'done');
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 1)');
    await spine(1, 7, 70, 'matched', { copy: 5, shelf: 11, current: 0 }); // first seen on shelf 1…
    await spine(2, 8, 80, 'matched', { copy: 5, shelf: 12, at: '2026-12-05 10:01:00' }); // …then moved to shelf 2
    const changes = async (id: number) => (await (await find.request(`/photos/${id}/changes`, {}, env)).json()) as { added: unknown[]; moved: { from: { shelf: number }; to: { shelf: number } }[] };
    const older = await changes(7);
    expect(older.added.length).toBe(1);
    expect(older.moved).toEqual([]);
    const newer = await changes(8);
    expect(newer.added).toEqual([]);
    expect(newer.moved[0]).toMatchObject({ from: { shelf: 1 }, to: { shelf: 2 } });
  });

  it('"Still here" on a book that was out on loan clears the loan; not if it has been seen elsewhere since', async () => {
    await photo(7, 'ready');
    await crop(70, 7, 'done');
    await exec("INSERT INTO copies (id, work_id, status, loaned_to, loaned_at) VALUES (5, 1, 'loaned', 'Sam', '2026-11-01')");
    await spine(1, 7, 70, 'matched', { copy: 5, current: 0, retiredBy: 7 });
    const here = () => find.request('/copies/5/not-seen', json('POST', { action: 'still_here', placement_id: 1 }), env);
    expect((await here()).status).toBe(200);
    expect(await one('SELECT status, loaned_to, loaned_at FROM copies WHERE id = 5')).toEqual({ status: 'on_shelf', loaned_to: null, loaned_at: null });
    await exec('UPDATE placements SET current = 0 WHERE id = 1');
    await spine(2, 7, 70, 'matched', { copy: 5, shelf: 21 });
    expect((await here()).status).toBe(409);
  });

  it('"Loaned" keeps the date the phone sends (already tomorrow in UTC on an American evening)', async () => {
    await exec("INSERT INTO copies (id, work_id) VALUES (5, 1)");
    const lend = (body: Record<string, unknown>) => find.request('/copies/5/not-seen', json('POST', { action: 'loaned', loaned_to: 'Sam', ...body }), env);
    expect((await lend({ loaned_at: '2026-12-24' })).status).toBe(200);
    expect(await one('SELECT status, loaned_at FROM copies WHERE id = 5')).toEqual({ status: 'loaned', loaned_at: '2026-12-24' });
    await lend({}); // a page opened before this change sends none
    expect(((await one('SELECT loaned_at FROM copies WHERE id = 5')) as { loaned_at: string }).loaned_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('Ask', () => {
  it('is told which books are not owned, or not here', () => {
    const b = { copy_id: 1, title: 'Owl Moon', authors: [], themes: [], tags: [], status: 'on_shelf', wishlist: false, location: null } as unknown as CatalogBook;
    expect(catalogLine({ ...b, status: 'given_away' })).toContain('given away, no longer owned');
    expect(catalogLine({ ...b, status: 'missing' })).toContain('missing');
    expect(catalogLine({ ...b, wishlist: true })).toContain('not owned');
    expect(catalogLine(b)).toContain('not on a shelf');
  });
});

describe('rooms and bookcases', () => {
  it('renaming to a name already in use says so', async () => {
    const r = await library.request('/rooms/2', json('PATCH', { name: 'study' }), env);
    expect(r.status).toBe(409);
    const b = await library.request('/bookcases/2', json('PATCH', { name: 'Tall case' }), env);
    expect(b.status).toBe(409);
    expect(((await b.json()) as { error: string }).error).toContain('already has a bookcase called');
    expect((await library.request('/bookcases/2', json('PATCH', { name: 'desk Case' }), env)).status).toBe(200); // its own name
    expect((await library.request('/bookcases/2', json('PATCH', { name: 'Tall case', room_id: 2 }), env)).status).toBe(200);
  });

  it('an empty bookcase that once held books can be deleted; the books stay', async () => {
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 1)');
    await exec("INSERT INTO placements (id, shelf_id, match_state, copy_id, current) VALUES (1, 21, 'matched', 5, 0), (2, 11, 'matched', 5, 1)");
    expect((await library.request('/bookcases/2', { method: 'DELETE' }, env)).status).toBe(200);
    expect(await one('SELECT COUNT(*) AS n FROM shelves WHERE bookcase_id = 2')).toEqual({ n: 0 });
    expect(await one('SELECT COUNT(*) AS n FROM placements WHERE copy_id = 5')).toEqual({ n: 1 });
  });
});

describe('the catalog as a spreadsheet', () => {
  it('opens in Excel with accents intact, and quotes line breaks', async () => {
    await exec("UPDATE works SET title = 'Mónica' WHERE id = 1");
    await exec("INSERT INTO copies (id, work_id, notes) VALUES (5, 1, 'one\r two')");
    const bytes = new Uint8Array(await (await books.request('/export.csv', {}, env)).arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('Mónica');
    expect(text).toContain('"one\r two"');
  });
});

describe('reorganisation plans', () => {
  const scheme = (bookcase_ids: number[]) => JSON.stringify([{ name: 'By author', summary: '', tradeoffs: '', sections: [{ label: 'All', filter: {}, sort: ['author'], bookcase_ids }] }]);
  const plan = (id: number, st: string, chosen: number | null = null, cases: number[] = []) => exec('INSERT INTO plans (id, status, schemes, chosen) VALUES (?, ?, ?, ?)', id, st, scheme(cases), chosen);
  const current = async () => (await (await organize.request('/plans/current', {}, env)).json()) as { plan: { id: number; done: string[] } | null; proposal: { id: number } | null };

  it('an old suggestion does not come back once a newer plan is finished', async () => {
    await plan(1, 'proposed');
    await plan(2, 'done', 0);
    expect((await current()).plan).toBe(null);
    await plan(3, 'proposed');
    expect((await current()).plan?.id).toBe(3);
  });

  it('two steps ticked at the same moment are both kept; unticking works', async () => {
    await plan(1, 'active', 0);
    const tick = (step: string, done: boolean) => organize.request(`/plans/1/steps/${step}`, json('POST', { done }), env);
    await Promise.all([tick('c11', true), tick('p11', true), tick('p11', true)]);
    expect((await current()).plan?.done.sort()).toEqual(['c11', 'p11']);
    await tick('c11', false);
    expect((await current()).plan?.done).toEqual(['p11']);
  });

  it('a suggestion for a bookcase deleted since still finds room for its books', async () => {
    await plan(1, 'proposed', null, [99]);
    await exec('INSERT INTO copies (id, work_id) VALUES (5, 1)');
    await exec("INSERT INTO placements (id, shelf_id, match_state, copy_id, current) VALUES (1, 11, 'matched', 5, 1)");
    expect((await organize.request('/plans/1/choose', json('POST', { index: 0 }), env)).status).toBe(200);
    const layout = JSON.parse((await one<{ layout: string }>('SELECT layout FROM plans WHERE id = 1'))!.layout) as { overflow: unknown[] };
    expect(layout.overflow).toEqual([]);
    expect((await organize.request('/plans/1/choose', json('POST', { index: 9 }), env)).status).toBe(404);
  });
});
