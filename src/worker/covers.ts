// Book covers kept in our own R2 storage.
//
// Matched books get a cover address from Open Library or Google Books. A background job copies
// that image into R2 (for Open Library, both the normal and the large size), so covers keep
// working if those services are slow or down, and the cover grid can use a sharp image. Until a
// copy exists, or if copying fails, the app falls back to the original address.
//
// A cover photo taken in Deeper look is kept too, and becomes the cover of the book chosen from
// it when the databases have no cover for that book.
import { authorSimilarity, titleSimilarity } from '../shared/text';
import type { Candidate } from '../shared/types';
import { all, first, parseJson, run } from './db';
import type { Env } from './env';
import { gbSearch, getJson, lookupIsbn, olSearch, scoreCandidate } from './metadata';

/** SQL columns giving the cover to show (our copy if we have one) and a larger one for the grid. */
export const COVER_COLS = `CASE WHEN w.cover_key LIKE 'covers/%' THEN '/api/img/' || w.cover_key WHEN w.cover_key = 'blank' THEN NULL ELSE w.cover_url END AS cover_url,
         CASE WHEN w.cover_large_key LIKE 'covers/%' THEN '/api/img/' || w.cover_large_key
              WHEN w.cover_key LIKE 'covers/%' THEN '/api/img/' || w.cover_key END AS cover_large`;

const UA = { 'User-Agent': 'home-library-app/0.1 (personal home library catalog)' };
/** Covers copied per job. Each needs up to ~4 outside requests (two sizes, each may redirect). */
const PER_JOB = 6;
/** A real cover is more than a few hundred bytes; Open Library answers unknown ids with a 1×1 GIF. */
const MIN_BYTES = 1000;

/** Prefix for cover photos from Deeper look. Unused ones are removed by the weekly job. */
export const PHOTO_COVER_PREFIX = 'covers/photo-';
export const isPhotoCoverKey = (k: unknown): k is string => typeof k === 'string' && /^covers\/photo-[0-9a-f-]{36}\.jpg$/.test(k);

type Fetched = { body: ArrayBuffer; type: string; width: number | null } | 'missing' | 'unreachable';

/**
 * Width of a JPEG from its header (no decoding, so it costs almost no CPU), or null if the file
 * isn't a JPEG we can read.
 */
export function jpegWidth(buf: ArrayBuffer): number | null {
  const b = new Uint8Array(buf);
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    // Start-of-frame markers (baseline, progressive, …) hold the size; C4/C8/CC are not frames.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return (b[i + 7] << 8) | b[i + 8];
    i += 2 + len;
  }
  return null;
}

/**
 * Google cover links to try, best first: without the fake page curl, and asking for a bigger
 * image (Google's links default to a 128-pixel thumbnail). Not every book has every size.
 */
export function googleVariants(url: string): string[] {
  const u = new URL(url);
  u.searchParams.delete('edge');
  const variant = (f: (p: URLSearchParams) => void) => {
    const v = new URL(u);
    f(v.searchParams);
    return v.toString();
  };
  return [variant((p) => p.set('fife', 'w600-h900')), variant((p) => p.set('zoom', '0')), u.toString()];
}

/** Covers are only ever fetched from the book databases (Open Library's images live on archive.org). */
export function isCoverHost(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname;
    return (
      h === 'covers.openlibrary.org' ||
      h === 'archive.org' ||
      h.endsWith('.archive.org') ||
      h === 'books.google.com' ||
      h === 'books.googleusercontent.com' ||
      h.endsWith('.googleusercontent.com')
    );
  } catch {
    return false;
  }
}

/** No cover is anywhere near this big; anything larger isn't a cover (and would waste the Worker's memory). */
const MAX_BYTES = 5_000_000;

async function fetchImage(url: string): Promise<Fetched> {
  try {
    // Follow redirects by hand, and only to the book databases' own hosts.
    let r: Response | null = null;
    let at = url;
    for (let hop = 0; hop < 4; hop++) {
      if (!isCoverHost(at)) return 'missing';
      r = await fetch(at, { headers: UA, redirect: 'manual', signal: AbortSignal.timeout(10000) });
      const next = r.status >= 300 && r.status < 400 ? r.headers.get('Location') : null;
      if (!next) break;
      at = new URL(next, at).toString();
      r = null;
    }
    if (!r) return 'unreachable'; // too many redirects
    if (r.status === 404 || r.status === 410) return 'missing';
    if (!r.ok) return 'unreachable';
    const type = r.headers.get('Content-Type') ?? '';
    if (!type.startsWith('image/')) return 'missing';
    if (Number(r.headers.get('Content-Length') ?? 0) > MAX_BYTES) return 'missing';
    const body = await r.arrayBuffer();
    if (body.byteLength > MAX_BYTES) return 'missing';
    return body.byteLength < MIN_BYTES ? 'missing' : { body, type, width: jpegWidth(body) };
  } catch {
    return 'unreachable';
  }
}

/** The source's sizes for a cover address: [normal, large]. */
export function coverSizes(url: string): { source: string; normal: string; large: string | null } {
  const ol = /^(https:\/\/covers\.openlibrary\.org\/b\/id\/\d+)-[SML]\.jpg$/.exec(url);
  if (ol) return { source: 'openlibrary', normal: `${ol[1]}-M.jpg`, large: `${ol[1]}-L.jpg` };
  if (/^https:\/\/books\.google(usercontent)?\.com\//.test(url)) return { source: 'googlebooks', normal: url, large: null };
  return { source: 'other', normal: url, large: null };
}

/**
 * The largest real cover among Google's variants. Only JPEGs count: Google answers sizes it
 * doesn't have with a small "image not available" picture in another format.
 */
async function bestGoogleImage(url: string): Promise<Fetched> {
  let best: Fetched = 'missing';
  for (const v of googleVariants(url)) {
    const got = await fetchImage(v);
    if (got === 'unreachable' && best === 'missing') best = 'unreachable';
    if (typeof got === 'string' || got.width == null) continue;
    if (typeof best === 'string' || got.width > (best.width ?? 0)) best = got;
    if (got.width >= 400) break; // big enough for the grid
  }
  return best;
}

const ext = (type: string) => (type.includes('png') ? 'png' : type.includes('gif') ? 'gif' : type.includes('webp') ? 'webp' : 'jpg');

/** Copy one work's cover into R2 and record it. */
async function copyCover(env: Env, work: { id: number; cover_url: string }): Promise<void> {
  const sizes = coverSizes(work.cover_url);
  // Only copy from the book databases we use, never an arbitrary address.
  if (sizes.source === 'other') {
    await run(env.DB, "UPDATE works SET cover_key = 'none' WHERE id = ?", work.id);
    return;
  }
  const normal = sizes.source === 'googlebooks' ? await bestGoogleImage(sizes.normal) : await fetchImage(sizes.normal);
  if (typeof normal === 'string') {
    await run(env.DB, 'UPDATE works SET cover_key = ? WHERE id = ?', normal === 'missing' ? 'none' : 'retry', work.id);
    return;
  }
  // Keys are never reused, so phones can cache covers for good.
  const stamp = `${work.id}-${Date.now()}`;
  const key = `covers/w${stamp}.${ext(normal.type)}`;
  await env.PHOTOS.put(key, normal.body, { httpMetadata: { contentType: normal.type } });
  let largeKey: string | null = null;
  if (sizes.large) {
    const large = await fetchImage(sizes.large);
    if (typeof large !== 'string') {
      largeKey = `covers/w${stamp}-L.${ext(large.type)}`;
      await env.PHOTOS.put(largeKey, large.body, { httpMetadata: { contentType: large.type } });
    }
  }
  // Only record it if nothing else (e.g. a cover photo) was set meanwhile.
  const r = await env.DB.prepare("UPDATE works SET cover_key = ?, cover_large_key = ?, cover_from = ? WHERE id = ? AND cover_key = 'pending'")
    .bind(key, largeKey, sizes.source, work.id)
    .run();
  if (!r.meta.changes) await env.PHOTOS.delete([key, ...(largeKey ? [largeKey] : [])]);
}

/**
 * Copy the next few covers that haven't been copied yet, then queue another round if more are
 * waiting. Works are claimed first ('pending'), so rounds running side by side never copy the
 * same cover twice.
 */
export async function copyCovers(env: Env): Promise<{ copied: number; more: boolean }> {
  const claimed = await all<{ id: number; cover_url: string }>(
    env.DB,
    `UPDATE works SET cover_key = 'pending'
      WHERE id IN (SELECT id FROM works WHERE cover_key IS NULL AND cover_url IS NOT NULL ORDER BY id LIMIT ${PER_JOB})
      RETURNING id, cover_url`,
  );
  for (const w of claimed) {
    try {
      await copyCover(env, w);
    } catch (e) {
      console.error(`cover copy for work ${w.id} failed:`, e instanceof Error ? e.message : e);
      await run(env.DB, "UPDATE works SET cover_key = 'retry' WHERE id = ? AND cover_key = 'pending'", w.id);
    }
  }
  const more = await first<{ n: number }>(env.DB, 'SELECT COUNT(*) AS n FROM works WHERE cover_key IS NULL AND cover_url IS NOT NULL');
  if (claimed.length) await kickCovers(env); // the next few, or on to searching for missing covers
  return { copied: claimed.length, more: (more?.n ?? 0) > 0 };
}

/** Start copying any covers that are waiting, or else searching for missing ones (no-op when there's nothing to do). */
export async function kickCovers(env: Env): Promise<void> {
  const waiting = await first<{ n: number }>(env.DB, 'SELECT COUNT(*) AS n FROM works WHERE cover_key IS NULL AND cover_url IS NOT NULL');
  if ((waiting?.n ?? 0) > 0) {
    await env.JOBS.send({ type: 'covers' });
    return;
  }
  const unsearched = await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM works WHERE cover_searched_at IS NULL AND ${MISSING}`);
  if ((unsearched?.n ?? 0) > 0) await env.JOBS.send({ type: 'cover_search' });
}

// ------------------------------------------------------------------ finding missing covers

/** Books with no cover to show: none from the databases, or one that was missing or blank (never your own photo). */
// COALESCE: a NULL cover_key must count as "no" here, not SQL's "unknown".
const MISSING = "(cover_url IS NULL OR COALESCE(cover_key, '') IN ('none', 'blank')) AND COALESCE(cover_key, '') NOT LIKE 'covers/%'";
const SEARCH_PER_JOB = 3; // each search makes up to ~11 outside requests; the free plan allows 50 per job

type SearchWork = { id: number; title: string; authors: string; isbn: string | null; ol_key: string | null; language: string | null; cover_url: string | null };

/**
 * Look for a cover for a book that has none, beyond the one record it was matched to:
 * 1. by ISBN (Open Library's edition records, then Google Books),
 * 2. other editions of the same Open Library work (a reprint often has a cover),
 * 3. a title + author search, accepting only a near-exact title with the same author, so a
 *    different book with a similar name can't lend its cover.
 * Returns a cover address, or null.
 */
export async function findMissingCover(w: SearchWork): Promise<string | null> {
  const authors = parseJson<string[]>(w.authors, []);
  const usable = (url: string | null | undefined): url is string => !!url && url !== w.cover_url; // not the one that failed
  if (w.isbn) {
    for (const c of await lookupIsbn(w.isbn)) if (usable(c.cover_url)) return c.cover_url;
  }
  if (w.ol_key && /^\/works\/OL\d+W$/.test(w.ol_key)) {
    const eds = await getJson<{ entries?: { covers?: number[] }[] }>(`https://openlibrary.org${w.ol_key}/editions.json?limit=50`);
    const id = eds?.entries?.flatMap((e) => e.covers ?? []).find((n) => n > 0);
    if (id && usable(`https://covers.openlibrary.org/b/id/${id}-M.jpg`)) return `https://covers.openlibrary.org/b/id/${id}-M.jpg`;
  }
  const read = { title: w.title, author: authors[0] ?? null, language: w.language };
  const found: Candidate[] = [...(await olSearch(w.title, authors[0], w.language ?? undefined)), ...(await gbSearch(w.title, authors[0], w.language === 'es' ? 'es' : undefined))];
  const sameBook = (c: Candidate) =>
    titleSimilarity(w.title, c.title) >= 0.9 &&
    scoreCandidate(read, c) >= 0.9 &&
    (authors.length === 0 ? titleSimilarity(w.title, c.title) >= 0.97 : authorSimilarity(authors[0], c.authors) === 1);
  const best = found.filter((c) => usable(c.cover_url) && sameBook(c)).sort((a, b) => scoreCandidate(read, b) - scoreCandidate(read, a))[0];
  return best?.cover_url ?? null;
}

/** Search for covers for the next few books that have none, then queue the next round or the copying. */
export async function searchCovers(env: Env): Promise<{ searched: number; found: number }> {
  const claimed = await all<SearchWork>(
    env.DB,
    `UPDATE works SET cover_searched_at = 'searching'
      WHERE id IN (SELECT id FROM works WHERE cover_searched_at IS NULL AND ${MISSING} ORDER BY id LIMIT ${SEARCH_PER_JOB})
      RETURNING id, title, authors, isbn, ol_key, language, cover_url`,
  );
  let found = 0;
  for (const w of claimed) {
    let url: string | null = null;
    try {
      url = await findMissingCover(w);
    } catch (e) {
      console.error(`cover search for work ${w.id} failed:`, e instanceof Error ? e.message : e);
    }
    if (url) {
      // The new address goes through the normal copy (and blank check) like any other cover.
      const r = await env.DB.prepare(
        `UPDATE works SET cover_url = ?, cover_key = NULL, cover_large_key = NULL, cover_from = NULL, cover_searched_at = datetime('now')
          WHERE id = ? AND ${MISSING}`,
      )
        .bind(url, w.id)
        .run();
      if (r.meta.changes) found++;
    } else {
      await run(env.DB, "UPDATE works SET cover_searched_at = datetime('now') WHERE id = ?", w.id);
    }
  }
  if (claimed.length) await kickCovers(env); // copy what was found, or search the next few
  return { searched: claimed.length, found };
}

/** True when the book has a cover to show (from the databases, still being copied, or your photo). */
export async function hasCover(db: D1Database, workId: number): Promise<boolean> {
  const w = await first<{ ok: number }>(db, `SELECT NOT (${MISSING}) AS ok FROM works WHERE id = ?`, workId);
  return Boolean(w?.ok);
}

/** Search again for every book still without a cover (e.g. after the databases have added some). */
export async function researchMissingCovers(env: Env): Promise<void> {
  await run(env.DB, `UPDATE works SET cover_searched_at = NULL WHERE ${MISSING}`);
  await kickCovers(env);
}

// ------------------------------------------------------------------ your own cover photos

/**
 * Use a photo you took as a book's cover (Find › No cover, or the book page). Replaces whatever
 * cover it had; "Remove my photo" goes back to the database cover.
 */
export async function setPhotoCover(env: Env, workId: number, body: ArrayBuffer): Promise<string> {
  const old = await first<{ cover_key: string | null; cover_large_key: string | null }>(env.DB, 'SELECT cover_key, cover_large_key FROM works WHERE id = ?', workId);
  if (!old) throw new Error('book not found');
  const key = `${PHOTO_COVER_PREFIX}${crypto.randomUUID()}.jpg`;
  await env.PHOTOS.put(key, body, { httpMetadata: { contentType: 'image/jpeg' } });
  await run(env.DB, "UPDATE works SET cover_key = ?, cover_large_key = NULL, cover_from = 'photo' WHERE id = ?", key, workId);
  const stale = [old.cover_key, old.cover_large_key].filter((k): k is string => !!k && k.startsWith('covers/'));
  if (stale.length) await env.PHOTOS.delete(stale);
  return key;
}

/** Remove your cover photo: the book goes back to its database cover (copied again), if it has one. */
export async function removePhotoCover(env: Env, workId: number): Promise<boolean> {
  const w = await first<{ cover_key: string | null }>(env.DB, "SELECT cover_key FROM works WHERE id = ? AND cover_from = 'photo'", workId);
  if (!w) return false;
  await run(env.DB, 'UPDATE works SET cover_key = NULL, cover_large_key = NULL, cover_from = NULL WHERE id = ?', workId);
  if (w.cover_key?.startsWith('covers/')) await env.PHOTOS.delete(w.cover_key);
  await kickCovers(env);
  return true;
}

/**
 * A cover photo from Deeper look becomes the work's cover when it has none of its own: no cover
 * address from the databases, or one whose image turned out to be missing.
 */
export async function usePhotoCover(db: D1Database, workId: number, key: unknown): Promise<boolean> {
  if (!isPhotoCoverKey(key)) return false;
  const r = await db
    .prepare(
      `UPDATE works SET cover_key = ?, cover_large_key = NULL, cover_from = 'photo'
        WHERE id = ? AND (cover_url IS NULL OR cover_key IN ('none', 'blank')) AND (cover_key IS NULL OR cover_key IN ('none', 'retry', 'blank'))`,
    )
    .bind(key, workId)
    .run();
  return Boolean(r.meta.changes);
}

/** Weekly upkeep: retry covers that were unreachable, resume stuck ones, remove unused cover photos. */
export async function coverUpkeep(env: Env): Promise<void> {
  await run(env.DB, "UPDATE works SET cover_key = NULL WHERE cover_key IN ('retry', 'pending')");
  await run(env.DB, "UPDATE works SET cover_searched_at = NULL WHERE cover_searched_at = 'searching'");
  await kickCovers(env);
  const used = new Set(
    (await all<{ cover_key: string }>(env.DB, `SELECT cover_key FROM works WHERE cover_key LIKE '${PHOTO_COVER_PREFIX}%'`)).map((r) => r.cover_key),
  );
  const cutoff = Date.now() - 2 * 24 * 3600 * 1000;
  let cursor: string | undefined;
  do {
    const page = await env.PHOTOS.list({ prefix: PHOTO_COVER_PREFIX, cursor });
    const stale = page.objects.filter((o) => !used.has(o.key) && o.uploaded.getTime() < cutoff).map((o) => o.key);
    if (stale.length) await env.PHOTOS.delete(stale);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

/**
 * A copied cover the app found to be blank (e.g. Google's scan of an empty first page): stop
 * showing it, so the book gets a plain tile, or a cover photo if one is taken. Only covers copied
 * from the databases can be marked, never your own photos.
 */
export async function markBlank(env: Env, workId: number): Promise<boolean> {
  const w = await first<{ cover_key: string | null; cover_large_key: string | null }>(
    env.DB,
    "SELECT cover_key, cover_large_key FROM works WHERE id = ? AND cover_key LIKE 'covers/w%'",
    workId,
  );
  if (!w) return false;
  await run(env.DB, "UPDATE works SET cover_key = 'blank', cover_large_key = NULL WHERE id = ?", workId);
  await env.PHOTOS.delete([w.cover_key!, ...(w.cover_large_key ? [w.cover_large_key] : [])]);
  return true;
}

/** Counts for Settings. */
export async function coverStatus(db: D1Database) {
  const rows = await all<{ state: string; n: number }>(
    db,
    `SELECT CASE WHEN cover_key LIKE 'covers/photo-%' THEN 'photo'
                 WHEN cover_key LIKE 'covers/%' THEN 'copied'
                 WHEN (cover_url IS NULL OR cover_key IN ('none', 'blank')) AND cover_searched_at = 'searching' THEN 'searching'
                 WHEN (cover_url IS NULL OR cover_key IN ('none', 'blank')) AND cover_searched_at IS NULL THEN 'unsearched'
                 WHEN cover_url IS NULL THEN 'no_cover'
                 WHEN cover_key IS NULL OR cover_key = 'pending' THEN 'waiting'
                 WHEN cover_key = 'retry' THEN 'retry'
                 ELSE 'missing' END AS state, COUNT(*) AS n
       FROM works GROUP BY state`,
  );
  return Object.fromEntries(rows.map((r) => [r.state, r.n])) as Partial<Record<'copied' | 'photo' | 'waiting' | 'retry' | 'missing' | 'no_cover' | 'searching' | 'unsearched', number>>;
}
