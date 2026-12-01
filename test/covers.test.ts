// Cover copies, tested against a real SQLite database (Node's built-in one, with the app's
// migrations) and fake R2 / queue / book-database servers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COVER_COLS, copyCovers, hasCover, isCoverHost, coverSizes, coverStatus, coverUpkeep, findMissingCover, googleVariants, jpegWidth, markBlank, removePhotoCover, searchCovers, setPhotoCover, usePhotoCover } from '../src/worker/covers';
import type { Env } from '../src/worker/env';
import { fakeD1 } from './fake-d1';

function fakeR2() {
  const store = new Map<string, { body: ArrayBuffer; type?: string; uploaded: Date }>();
  return {
    store,
    put: async (key: string, body: ArrayBuffer, o?: { httpMetadata?: { contentType?: string } }) => {
      store.set(key, { body, type: o?.httpMetadata?.contentType, uploaded: new Date() });
    },
    get: async (key: string) => store.get(key) ?? null,
    delete: async (keys: string | string[]) => [keys].flat().forEach((k) => store.delete(k)),
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, uploaded: v.uploaded })),
      truncated: false,
    }),
  };
}

/** A JPEG-shaped file of `bytes` bytes whose header says it is `width` pixels wide. */
function jpegBytes(bytes: number, width = 128): Uint8Array {
  const b = new Uint8Array(Math.max(bytes, 64));
  b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]); // start, then a 16-byte APP0 segment
  b.set([0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0xc8, width >> 8, width & 0xff], 2 + 2 + 16);
  return b;
}
const jpeg = (bytes: number, width = 128) => new Response(jpegBytes(bytes, width), { headers: { 'Content-Type': 'image/jpeg' } });

let env: Env;
let r2: ReturnType<typeof fakeR2>;
let sent: unknown[];
let fetched: string[];

async function addWork(title: string, cover_url: string | null): Promise<number> {
  const row = await env.DB.prepare('INSERT INTO works (title, authors, norm_key, cover_url) VALUES (?, ?, ?, ?) RETURNING id').bind(title, '[]', title, cover_url).first<{ id: number }>();
  return row!.id;
}
const work = (id: number) =>
  env.DB.prepare(`SELECT w.cover_key, w.cover_large_key, w.cover_from, ${COVER_COLS} FROM works w WHERE w.id = ?`).bind(id).first<Record<string, string | null>>();

beforeEach(() => {
  r2 = fakeR2();
  sent = [];
  fetched = [];
  env = { DB: fakeD1(), PHOTOS: r2, JOBS: { send: async (m: unknown) => void sent.push(m) } } as unknown as Env;
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    if (url.includes('/b/id/111-')) return jpeg(url.endsWith('-L.jpg') ? 60000 : 15000); // real cover, both sizes
    if (url.includes('/b/id/222-')) return new Response(new Uint8Array(43), { headers: { 'Content-Type': 'image/gif' } }); // unknown id: 1×1 GIF
    if (url.includes('/b/id/333-')) throw new TypeError('network down');
    if (url.includes('books.google.com') && url.includes('id=BIG')) {
      if (url.includes('edge=curl')) throw new Error('asked for the page curl');
      if (url.includes('fife=')) return jpeg(40000, 600); // the big size exists
      return jpeg(9000, 128);
    }
    if (url.includes('books.google.com') && url.includes('id=SMALL')) {
      if (url.includes('fife=') || url.includes('zoom=0')) return new Response(new Uint8Array(9000), { headers: { 'Content-Type': 'image/png' } }); // "image not available"
      return jpeg(9000, 128);
    }
    if (url.includes('books.google.com')) return jpeg(9000);
    return new Response('not found', { status: 404 });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('copying covers into our own storage', () => {
  it('copies both Open Library sizes and serves our copies', async () => {
    const id = await addWork('Matilda', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    await copyCovers(env);
    const w = await work(id);
    expect(w).toMatchObject({ cover_from: 'openlibrary' });
    expect(w!.cover_key).toMatch(/^covers\/w\d+-\d+\.jpg$/);
    expect(w!.cover_large_key).toMatch(/^covers\/w\d+-\d+-L\.jpg$/);
    expect(w!.cover_url).toBe(`/api/img/${w!.cover_key}`);
    expect(w!.cover_large).toBe(`/api/img/${w!.cover_large_key}`);
    expect(r2.store.get(w!.cover_large_key!)!.body.byteLength).toBe(60000);
  });

  it('copies a Google Books thumbnail (one size only)', async () => {
    const id = await addWork('Holes', 'https://books.google.com/books/content?id=x&printsec=frontcover&img=1&zoom=1');
    await copyCovers(env);
    const w = await work(id);
    expect(w).toMatchObject({ cover_from: 'googlebooks', cover_large_key: null });
    expect(w!.cover_large).toBe(w!.cover_url); // the grid uses the one copy
  });

  it('marks a cover the database doesn’t really have, and keeps showing the original address', async () => {
    const id = await addWork('Coraline', 'https://covers.openlibrary.org/b/id/222-M.jpg');
    await copyCovers(env);
    expect(await work(id)).toMatchObject({ cover_key: 'none', cover_url: 'https://covers.openlibrary.org/b/id/222-M.jpg', cover_large: null });
  });

  it('leaves an unreachable cover for a later retry', async () => {
    const id = await addWork('Wonder', 'https://covers.openlibrary.org/b/id/333-M.jpg');
    await copyCovers(env);
    expect((await work(id))!.cover_key).toBe('retry');
    expect(await coverStatus(env.DB)).toMatchObject({ retry: 1 });
  });

  it('never fetches from other sites', async () => {
    const id = await addWork('Odd', 'https://example.com/cover.jpg');
    await copyCovers(env);
    expect(fetched).toEqual([]);
    expect((await work(id))!.cover_key).toBe('none');
  });

  it('works through a big backlog a few at a time, queueing the next round', async () => {
    for (let i = 0; i < 9; i++) await addWork(`Book ${i}`, 'https://covers.openlibrary.org/b/id/111-M.jpg');
    const first = await copyCovers(env);
    expect(first).toEqual({ copied: 6, more: true });
    expect(sent).toEqual([{ type: 'covers' }]);
    const second = await copyCovers(env);
    expect(second).toEqual({ copied: 3, more: false });
    expect(sent).toHaveLength(1); // nothing left: no further round
    expect(await coverStatus(env.DB)).toEqual({ copied: 9 });
  });

  it('two rounds running at once never copy the same cover twice', async () => {
    for (let i = 0; i < 4; i++) await addWork(`Book ${i}`, 'https://covers.openlibrary.org/b/id/111-M.jpg');
    await Promise.all([copyCovers(env), copyCovers(env)]);
    expect(r2.store.size).toBe(8); // 4 books × 2 sizes, no extras
  });
});

describe('Google covers', () => {
  it('asks for a bigger image without the page curl, and keeps the biggest real one', async () => {
    const id = await addWork('Big', 'https://books.google.com/books/content?id=BIG&printsec=frontcover&img=1&zoom=1&edge=curl&source=gbs_api');
    await copyCovers(env);
    const w = await work(id);
    expect(w!.cover_from).toBe('googlebooks');
    expect(r2.store.get(w!.cover_key!)!.body.byteLength).toBe(40000);
    expect(fetched.filter((u) => u.includes('id=BIG'))).toHaveLength(1); // big enough: stopped trying
  });

  it('ignores Google’s “image not available” answers and falls back to the thumbnail', async () => {
    const id = await addWork('Small', 'https://books.google.com/books/content?id=SMALL&printsec=frontcover&img=1&zoom=1&edge=curl');
    await copyCovers(env);
    const w = await work(id);
    expect(r2.store.get(w!.cover_key!)!.body.byteLength).toBe(9000);
    expect(r2.store.get(w!.cover_key!)!.type).toBe('image/jpeg');
  });

  it('lists the variants best first, never with the curl', () => {
    const v = googleVariants('https://books.google.com/books/content?id=X&printsec=frontcover&img=1&zoom=1&edge=curl&source=gbs_api');
    expect(v.map((u) => new URL(u).searchParams.get('edge'))).toEqual([null, null, null]);
    expect(new URL(v[0]).searchParams.get('fife')).toBe('w600-h900');
    expect(new URL(v[1]).searchParams.get('zoom')).toBe('0');
    expect(new URL(v[2]).searchParams.get('zoom')).toBe('1');
  });

  it('reads a JPEG’s width from its header', () => {
    expect(jpegWidth(jpegBytes(100, 431).buffer as ArrayBuffer)).toBe(431);
    expect(jpegWidth(new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer)).toBe(null); // a PNG
  });
});

describe('blank covers', () => {
  it('a cover found blank stops being shown, and its copy is removed', async () => {
    const id = await addWork('Blank scan', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    await copyCovers(env);
    const before = await work(id);
    expect(await markBlank(env, id)).toBe(true);
    expect(await work(id)).toMatchObject({ cover_key: 'blank', cover_url: null, cover_large: null });
    expect(r2.store.has(before!.cover_key!)).toBe(false);
    expect(r2.store.has(before!.cover_large_key!)).toBe(false);
  });

  it('a cover photo can then replace it', async () => {
    const id = await addWork('Blank scan', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    await copyCovers(env);
    await markBlank(env, id);
    const photo = 'covers/photo-0f8fad5b-d9cb-469f-a165-70867728950e.jpg';
    expect(await usePhotoCover(env.DB, id, photo)).toBe(true);
    expect((await work(id))!.cover_url).toBe(`/api/img/${photo}`);
  });

  it('your own cover photos are never marked blank', async () => {
    const id = await addWork('Mine', null);
    await usePhotoCover(env.DB, id, 'covers/photo-0f8fad5b-d9cb-469f-a165-70867728950e.jpg');
    expect(await markBlank(env, id)).toBe(false);
  });

});

describe('cover photos from Deeper look', () => {
  const photo = 'covers/photo-0f8fad5b-d9cb-469f-a165-70867728950e.jpg';

  it('becomes the cover of a book the databases have no cover for', async () => {
    const id = await addWork('Frida, Pavo Real y yo', null);
    expect(await usePhotoCover(env.DB, id, photo)).toBe(true);
    expect(await work(id)).toMatchObject({ cover_key: photo, cover_from: 'photo', cover_url: `/api/img/${photo}` });
    expect(await coverStatus(env.DB)).toEqual({ photo: 1 });
  });

  it('is also used when the database cover turned out to be missing', async () => {
    const id = await addWork('Coraline', 'https://covers.openlibrary.org/b/id/222-M.jpg');
    await copyCovers(env);
    expect(await usePhotoCover(env.DB, id, photo)).toBe(true);
  });

  it('does not replace a real database cover', async () => {
    const id = await addWork('Matilda', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    expect(await usePhotoCover(env.DB, id, photo)).toBe(false);
    await copyCovers(env);
    expect((await work(id))!.cover_from).toBe('openlibrary');
  });

  it('ignores anything that isn’t one of our cover photo keys', async () => {
    const id = await addWork('Holes', null);
    expect(await usePhotoCover(env.DB, id, 'photos/5/work.jpg')).toBe(false);
    expect(await usePhotoCover(env.DB, id, '../secret')).toBe(false);
  });

  it('weekly upkeep removes unused old photos but keeps used and recent ones', async () => {
    const id = await addWork('Used', null);
    const used = 'covers/photo-11111111-1111-4111-8111-111111111111.jpg';
    const oldUnused = 'covers/photo-22222222-2222-4222-8222-222222222222.jpg';
    const recentUnused = 'covers/photo-33333333-3333-4333-8333-333333333333.jpg';
    for (const k of [used, oldUnused, recentUnused]) await r2.put(k, new ArrayBuffer(5000));
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600 * 1000);
    r2.store.get(used)!.uploaded = threeDaysAgo;
    r2.store.get(oldUnused)!.uploaded = threeDaysAgo;
    await usePhotoCover(env.DB, id, used);
    await coverUpkeep(env);
    expect([...r2.store.keys()].sort()).toEqual([used, recentUnused].sort());
  });

  it('weekly upkeep retries unreachable covers', async () => {
    const id = await addWork('Wonder', 'https://covers.openlibrary.org/b/id/333-M.jpg');
    await copyCovers(env);
    expect((await work(id))!.cover_key).toBe('retry');
    await coverUpkeep(env);
    expect((await work(id))!.cover_key).toBe(null);
    expect(sent).toContainEqual({ type: 'covers' });
  });
});

describe('cover sizes', () => {
  it('knows Open Library’s sizes', () => {
    expect(coverSizes('https://covers.openlibrary.org/b/id/42-M.jpg')).toEqual({
      source: 'openlibrary',
      normal: 'https://covers.openlibrary.org/b/id/42-M.jpg',
      large: 'https://covers.openlibrary.org/b/id/42-L.jpg',
    });
    expect(coverSizes('https://books.google.com/books/content?id=x').source).toBe('googlebooks');
    expect(coverSizes('https://books.google.com.evil.example/x').source).toBe('other');
  });
});

describe('finding missing covers', () => {
  const base = { id: 1, title: 'Frida, Pavo Real y yo', authors: '["Alexandra Wilson"]', isbn: null, ol_key: null, language: 'es', cover_url: null };
  const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { 'Content-Type': 'application/json' } });
  /** Fake book databases: `routes` maps a URL fragment to a JSON answer; everything else finds nothing. */
  const databases = (routes: Record<string, unknown>) =>
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url);
      for (const [k, v] of Object.entries(routes)) if (url.includes(k)) return json(v);
      if (url.includes('search.json')) return json({ docs: [] });
      if (url.includes('googleapis')) return json({ items: [] });
      return new Response('not found', { status: 404 });
    });

  it('1. by ISBN, from Open Library’s edition record', async () => {
    databases({ '/isbn/9780000000002.json': { title: 'Frida, Pavo Real y yo', covers: [555] } });
    expect(await findMissingCover({ ...base, isbn: '9780000000002' })).toBe('https://covers.openlibrary.org/b/id/555-M.jpg');
  });

  it('2. from another edition of the same work', async () => {
    databases({ '/works/OL7W/editions.json': { entries: [{ covers: [-1] }, {}, { covers: [777] }] } });
    expect(await findMissingCover({ ...base, ol_key: '/works/OL7W' })).toBe('https://covers.openlibrary.org/b/id/777-M.jpg');
  });

  it('3. by title and author, when both agree', async () => {
    databases({ 'search.json': { docs: [{ key: '/works/OL9W', title: 'Frida, Pavo Real y yo', author_name: ['Alexandra Wilson'], cover_i: 999 }] } });
    expect(await findMissingCover(base)).toBe('https://covers.openlibrary.org/b/id/999-M.jpg');
  });

  it('won’t borrow the cover of a same-titled book by someone else, or a spin-off', async () => {
    databases({
      'search.json': {
        docs: [
          { key: '/works/A', title: 'Frida, Pavo Real y yo', author_name: ['Someone Else'], cover_i: 1 },
          { key: '/works/B', title: 'Frida, Pavo Real y yo Sticker Book', author_name: ['Alexandra Wilson'], cover_i: 2 },
          { key: '/works/C', title: 'Frida', author_name: ['Alexandra Wilson'], cover_i: 3 },
        ],
      },
    });
    expect(await findMissingCover(base)).toBe(null);
  });

  it('won’t offer the same cover that already failed', async () => {
    databases({ 'search.json': { docs: [{ key: '/works/OL9W', title: 'Frida, Pavo Real y yo', author_name: ['Alexandra Wilson'], cover_i: 999 }] } });
    expect(await findMissingCover({ ...base, cover_url: 'https://covers.openlibrary.org/b/id/999-M.jpg' })).toBe(null);
  });

  it('searches books without covers, records what it found, then has it copied', async () => {
    databases({ 'search.json': { docs: [{ key: '/works/OL9W', title: 'Frida, Pavo Real y yo', author_name: ['Alexandra Wilson'], cover_i: 999 }] } });
    const found = await addWork('Frida, Pavo Real y yo', null);
    await env.DB.prepare('UPDATE works SET authors = ? WHERE id = ?').bind('["Alexandra Wilson"]', found).run();
    const notFound = await addWork('Hemma hos mig', null);
    const hasCover = await addWork('Matilda', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    expect(await coverStatus(env.DB)).toMatchObject({ unsearched: 2 });
    expect(await searchCovers(env)).toEqual({ searched: 2, found: 1 });
    const f = await env.DB.prepare('SELECT cover_url, cover_key, cover_searched_at FROM works WHERE id = ?').bind(found).first<Record<string, string>>();
    expect(f).toMatchObject({ cover_url: 'https://covers.openlibrary.org/b/id/999-M.jpg', cover_key: null });
    expect(f!.cover_searched_at).toMatch(/^\d{4}-/);
    const nf = await env.DB.prepare('SELECT cover_url, cover_searched_at FROM works WHERE id = ?').bind(notFound).first<Record<string, string>>();
    expect(nf!.cover_url).toBe(null);
    expect(nf!.cover_searched_at).toMatch(/^\d{4}-/); // not searched again until asked
    expect(sent).toContainEqual({ type: 'covers' }); // the found cover gets copied next
    expect((await env.DB.prepare('SELECT cover_searched_at FROM works WHERE id = ?').bind(hasCover).first<Record<string, string>>())!.cover_searched_at).toBe(null);
    expect(await searchCovers(env)).toEqual({ searched: 0, found: 0 }); // nothing left to search
  });
});

describe('your own cover photo for a book', () => {
  const photo = new ArrayBuffer(20000);

  it('replaces the database cover, and removing it brings that back', async () => {
    const id = await addWork('Matilda', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    await copyCovers(env);
    const dbCopy = await work(id);
    const key = await setPhotoCover(env, id, photo);
    expect(await work(id)).toMatchObject({ cover_key: key, cover_from: 'photo', cover_url: `/api/img/${key}`, cover_large: `/api/img/${key}` });
    expect(r2.store.has(dbCopy!.cover_key!)).toBe(false); // the old copy is removed
    expect(await removePhotoCover(env, id)).toBe(true);
    expect(r2.store.has(key)).toBe(false);
    expect((await work(id))!.cover_url).toBe('https://covers.openlibrary.org/b/id/111-M.jpg'); // shown from the source until re-copied
    expect(sent).toContainEqual({ type: 'covers' });
  });

  it('a second photo replaces the first', async () => {
    const id = await addWork('Hemma hos mig', null);
    const first = await setPhotoCover(env, id, photo);
    const second = await setPhotoCover(env, id, photo);
    expect(r2.store.has(first)).toBe(false);
    expect((await work(id))!.cover_key).toBe(second);
  });

  it('only your photos can be removed this way', async () => {
    const id = await addWork('Matilda', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    await copyCovers(env);
    expect(await removePhotoCover(env, id)).toBe(false);
  });
});

describe('does a book have a cover? (decides the review prompt)', () => {
  it('yes with a database cover (even before it is copied) or your photo; no when none, missing or blank', async () => {
    const db = await addWork('Matilda', 'https://covers.openlibrary.org/b/id/111-M.jpg');
    expect(await hasCover(env.DB, db)).toBe(true);
    const none = await addWork('Hemma hos mig', null);
    expect(await hasCover(env.DB, none)).toBe(false);
    await setPhotoCover(env, none, new ArrayBuffer(20000));
    expect(await hasCover(env.DB, none)).toBe(true);
    const missing = await addWork('Coraline', 'https://covers.openlibrary.org/b/id/222-M.jpg');
    await copyCovers(env);
    expect(await hasCover(env.DB, missing)).toBe(false);
    expect(await hasCover(env.DB, db)).toBe(true);
    await markBlank(env, db);
    expect(await hasCover(env.DB, db)).toBe(false);
  });
});

describe('cover copying stays on the book databases', () => {
  it('only those hosts count', () => {
    expect(isCoverHost('https://covers.openlibrary.org/b/id/1-M.jpg')).toBe(true);
    expect(isCoverHost('https://ia800100.us.archive.org/view_archive.php?x')).toBe(true);
    expect(isCoverHost('https://books.google.com/books/content?id=x')).toBe(true);
    expect(isCoverHost('https://books.google.com.evil.example/x')).toBe(false);
    expect(isCoverHost('http://covers.openlibrary.org/b/id/1-M.jpg')).toBe(false); // not https
    expect(isCoverHost('https://example.com/cover.jpg')).toBe(false);
  });

  it('follows Open Library’s redirect to archive.org, but not one anywhere else', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      fetched.push(url);
      expect(init?.redirect).toBe('manual');
      if (url.includes('/b/id/700-')) return new Response(null, { status: 302, headers: { Location: 'https://ia600.us.archive.org/c/700.jpg' } });
      if (url.includes('/b/id/701-')) return new Response(null, { status: 302, headers: { Location: 'https://tracker.example.com/c.jpg' } });
      if (url.includes('archive.org')) return jpeg(20000);
      return new Response('nope', { status: 500 });
    });
    const good = await addWork('Redirected', 'https://covers.openlibrary.org/b/id/700-M.jpg');
    const bad = await addWork('Elsewhere', 'https://covers.openlibrary.org/b/id/701-M.jpg');
    await copyCovers(env);
    expect((await work(good))!.cover_key).toMatch(/^covers\//);
    expect((await work(bad))!.cover_key).toBe('none');
    expect(fetched.some((u) => u.includes('example.com'))).toBe(false);
  });

  it('refuses anything far too big to be a cover', async () => {
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(10), { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '80000000' } }));
    const id = await addWork('Huge', 'https://covers.openlibrary.org/b/id/702-M.jpg');
    await copyCovers(env);
    expect((await work(id))!.cover_key).toBe('none');
  });
});
