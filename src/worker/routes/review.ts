// Review queue and the fallbacks (cover photo, barcode, ISBN) used by review and manual add.
import { Hono } from 'hono';
import { z } from 'zod';
import { outlinesOverlap } from '../../shared/compare';
import type { Rect } from '../../shared/geometry';
import { cleanIsbn } from '../../shared/text';
import type { Candidate } from '../../shared/types';
import { findOrCreateWork, linkPlacement, recomputePositions } from '../books';
import { hasCover, kickCovers, PHOTO_COVER_PREFIX, usePhotoCover } from '../covers';
import { callClaude, imageBlock } from '../claude';
import { all, first, inIds, jsonIds, parseJson, run } from '../db';
import type { Env } from '../env';
import { findCandidates, lookupIsbn, takeSourceStatus } from '../metadata';
import { CoverSchema, coverPrompt } from '../prompts';
import { catalogCandidates } from '../catalog';

export const review = new Hono<{ Bindings: Env }>();

export const CandidateBody = z.object({
  title: z.string().trim().min(1),
  subtitle: z.string().nullish(),
  authors: z.array(z.string()).default([]),
  isbn: z.string().nullish(),
  cover_url: z.string().nullish(),
  photo_cover: z.string().nullish(),
  publish_year: z.number().nullish(),
  language: z.string().nullish(),
  subjects: z.array(z.string()).optional(),
  series: z.string().nullish(),
  page_count: z.number().nullish(),
  ol_key: z.string().nullish(),
  gb_id: z.string().nullish(),
  source: z.enum(['openlibrary', 'googlebooks', 'claude', 'manual', 'catalog']).default('manual'),
  work_id: z.number().int().optional(),
  score: z.number().optional(),
});

review.get('/review', async (c) => {
  const state = c.req.query('state') === 'deeper' ? 'deeper' : 'open';
  const rows = await all<Record<string, unknown> & { candidates: string; bbox: string | null; authors?: string }>(
    c.env.DB,
    `SELECT ri.id, ri.reason, ri.candidates, ri.state, ri.created_at, ri.placement_id,
            p.bbox, p.read_title, p.read_author, p.spine_text, p.confidence, p.read_language, p.read_notes, p.photo_id, p.shelf_id, p.position,
            (SELECT MAX(x.position) FROM placements x WHERE x.shelf_id = p.shelf_id AND x.current = 1 AND x.match_state NOT IN ('not_book', 'duplicate')) AS shelf_total,
            ph.width AS photo_w, ph.height AS photo_h,
            pc.key AS crop_key, pc.x AS crop_x, pc.y AS crop_y, pc.w AS crop_w, pc.h AS crop_h, pc.px_w AS crop_px_w, pc.px_h AS crop_px_h,
            s.idx AS shelf, b.id AS bookcase_id, b.name AS bookcase, r.name AS room
       FROM review_items ri
       JOIN placements p ON p.id = ri.placement_id
       JOIN shelves s ON s.id = p.shelf_id JOIN bookcases b ON b.id = s.bookcase_id JOIN rooms r ON r.id = b.room_id
       LEFT JOIN photos ph ON ph.id = p.photo_id
       LEFT JOIN photo_crops pc ON pc.id = p.crop_id
      WHERE ri.state = ? ORDER BY ri.photo_id, s.idx, p.position LIMIT 200`,
    state,
  );
  const counts = await all<{ state: string; n: number }>(c.env.DB, "SELECT state, COUNT(*) AS n FROM review_items WHERE state != 'resolved' GROUP BY state");

  // Identified books whose outline mostly covers the same spot as an item's: the item may be part
  // of that book (e.g. its cover, seen beside its spine) rather than a book of its own.
  const photoIds = [...new Set(rows.map((r) => r.photo_id).filter((x): x is number => typeof x === 'number'))];
  const neighbours = photoIds.length
    ? await all<{ id: number; photo_id: number; shelf_id: number; bbox: string; title: string }>(
        c.env.DB,
        `SELECT p.id, p.photo_id, p.shelf_id, p.bbox, w.title FROM placements p JOIN copies cp ON cp.id = p.copy_id JOIN works w ON w.id = cp.work_id
          WHERE p.current = 1 AND p.match_state = 'matched' AND p.bbox IS NOT NULL AND ${inIds('p.photo_id')}`,
        jsonIds(photoIds),
      )
    : [];
  // Outlines parsed once, grouped by photo and shelf, so each item only looks at its own shelf.
  const byShelf = new Map<string, { id: number; box: Rect; title: string }[]>();
  for (const n of neighbours) {
    const k = `${n.photo_id}|${n.shelf_id}`;
    byShelf.set(k, [...(byShelf.get(k) ?? []), { id: n.id, box: JSON.parse(n.bbox) as Rect, title: n.title }]);
  }
  const overlapsFor = (r: (typeof rows)[number]): string[] => {
    const box = parseJson<Rect | null>(r.bbox, null);
    if (!box) return [];
    return (byShelf.get(`${r.photo_id}|${r.shelf_id}`) ?? []).filter((n) => n.id !== r.placement_id && outlinesOverlap(box, n.box)).map((n) => n.title);
  };
  return c.json({
    items: frontFirst(
      rows.map(({ crop_key, crop_x, crop_y, crop_w, crop_h, crop_px_w, crop_px_h, ...r }) => ({
        ...r,
        candidates: parseJson<Candidate[]>(r.candidates, []),
        bbox: parseJson(r.bbox, null),
        overlaps: overlapsFor(r),
        // No title at all: only pulling the book off the shelf will identify it.
        unreadable: !String(r.read_title ?? '').trim(),
        crop: crop_key ? { key: crop_key, x: crop_x, y: crop_y, w: crop_w, h: crop_h, px_w: crop_px_w, px_h: crop_px_h } : null,
      })),
    ),
    counts: Object.fromEntries(counts.map((x) => [x.state, x.n])),
  });
});

/**
 * Likely false items first: an outline that mostly covers an identified book is usually part of
 * that book (its cover beside its spine), cleared with one tap on Not a book. Otherwise shelf order.
 */
function frontFirst<T extends { overlaps: string[] }>(items: T[]): T[] {
  return [...items.filter((i) => i.overlaps.length > 0), ...items.filter((i) => i.overlaps.length === 0)];
}

/** Move several unsure items to Deeper look at once (the pull list). */
review.post('/review/deeper', async (c) => {
  const { ids } = z.object({ ids: z.array(z.number().int()).min(1).max(200) }).parse(await c.req.json());
  const r = await c.env.DB.prepare(`UPDATE review_items SET state = 'deeper' WHERE state = 'open' AND ${inIds('id')}`)
    .bind(jsonIds(ids))
    .run();
  return c.json({ moved: r.meta.changes });
});

/** The work a chosen candidate stands for: an existing catalog book (work_id), or found/created from the candidate. */
export async function workFor(db: D1Database, c: Candidate): Promise<{ id: number; created: boolean } | null> {
  if (c.work_id != null) {
    const w = await first<{ id: number }>(db, 'SELECT id FROM works WHERE id = ?', c.work_id);
    return w ? { id: w.id, created: false } : null;
  }
  return findOrCreateWork(db, c);
}

async function resolveItem(env: Env, itemId: number, resolution: string) {
  await run(env.DB, "UPDATE review_items SET state = 'resolved', resolution = ?, resolved_at = datetime('now') WHERE id = ?", resolution, itemId);
}

review.post('/review/:id/resolve', async (c) => {
  const id = Number(c.req.param('id'));
  const body = z
    .discriminatedUnion('action', [
      z.object({ action: z.literal('accept'), candidate: CandidateBody }),
      z.object({ action: z.literal('not_book') }),
      z.object({ action: z.literal('deeper') }),
      z.object({ action: z.literal('reopen') }),
    ])
    .parse(await c.req.json());
  const item = await first<{ id: number; placement_id: number; state: string; current: number | null; match_state: string | null }>(
    c.env.DB,
    'SELECT ri.id, ri.placement_id, ri.state, p.current, p.match_state FROM review_items ri LEFT JOIN placements p ON p.id = ri.placement_id WHERE ri.id = ?',
    id,
  );
  if (!item) return c.json({ error: 'not found' }, 404);
  // The card may be out of date: settled in the background meanwhile (Look up again, a newer photo,
  // a duplicate). Acting on it then would bring it back or add the book twice.
  const stale = 'This one was already sorted out in the background. Showing the latest list.';
  if (item.state === 'resolved' || !item.current || item.match_state !== 'review') return c.json({ error: stale, code: 'stale' }, 409);

  if (body.action === 'deeper') {
    await run(c.env.DB, "UPDATE review_items SET state = 'deeper' WHERE id = ? AND state = 'open'", id);
    return c.json({ ok: true });
  }
  if (body.action === 'reopen') {
    await run(c.env.DB, "UPDATE review_items SET state = 'open' WHERE id = ? AND state = 'deeper'", id);
    return c.json({ ok: true });
  }
  if (body.action === 'not_book') {
    await run(c.env.DB, "UPDATE placements SET match_state = 'not_book' WHERE id = ?", item.placement_id);
    await resolveItem(c.env, id, 'not a book');
    const p = await first<{ shelf_id: number }>(c.env.DB, 'SELECT shelf_id FROM placements WHERE id = ?', item.placement_id);
    if (p) await recomputePositions(c.env.DB, [p.shelf_id]);
    return c.json({ ok: true });
  }

  const w = await workFor(c.env.DB, body.candidate as Candidate);
  if (!w) return c.json({ error: 'That book is no longer in the catalog.' }, 404);
  await usePhotoCover(c.env.DB, w.id, body.candidate.photo_cover);
  const copyId = await linkPlacement(c.env.DB, item.placement_id, w.id);
  if (copyId == null) return c.json({ error: stale, code: 'stale' }, 409);
  await resolveItem(c.env, id, `accepted: ${body.candidate.title}`);
  if (w.created) await c.env.JOBS.send({ type: 'classify', workIds: [w.id] });
  c.executionCtx.waitUntil(kickCovers(c.env));
  // No cover anywhere yet: the app offers to photograph it while it's in your hand.
  return c.json({ ok: true, copy_id: copyId, work_id: w.id, has_cover: await hasCover(c.env.DB, w.id) });
});

/** Search the book databases again for every open review item that has a readable title. */
review.post('/review/relookup', async (c) => {
  const rows = await all<{ id: number }>(
    c.env.DB,
    `SELECT ri.id FROM review_items ri JOIN placements p ON p.id = ri.placement_id
      WHERE ri.state = 'open' AND p.current = 1 AND p.match_state = 'review' AND TRIM(COALESCE(p.read_title, '')) != ''
      ORDER BY ri.id`,
  );
  const ids = rows.map((r) => r.id);
  const batches = [];
  for (let i = 0; i < ids.length; i += 6) batches.push({ body: { type: 'relookup' as const, reviewIds: ids.slice(i, i + 6) } });
  for (let i = 0; i < batches.length; i += 100) await c.env.JOBS.sendBatch(batches.slice(i, i + 100));
  return c.json({ queued: ids.length });
});

// ---------- lookups (used by review fallbacks and manual add) ----------

review.post('/lookup/isbn', async (c) => {
  const { isbn } = z.object({ isbn: z.string() }).parse(await c.req.json());
  const clean = cleanIsbn(isbn);
  if (!clean) return c.json({ error: 'That doesn’t look like a valid ISBN.' }, 400);
  takeSourceStatus();
  const candidates = await lookupIsbn(clean);
  return c.json({ candidates, isbn: clean, sources: takeSourceStatus() });
});

review.get('/lookup/search', async (c) => {
  const title = c.req.query('title') ?? '';
  const author = c.req.query('author') ?? '';
  const language = c.req.query('language') || null;
  if (!title.trim()) return c.json({ candidates: [] });
  takeSourceStatus();
  // Your own catalog first: the book may already be in it (e.g. one identified by hand before).
  const mine = await catalogCandidates(c.env.DB, { title, author, language });
  const candidates = await findCandidates({ title, author, language });
  return c.json({ candidates: [...mine, ...candidates], sources: takeSourceStatus() });
});

/** Identify a book from a cover photo (front or back). Body: image/jpeg. */
review.post('/lookup/cover', async (c) => {
  // Kept as a possible cover for the book chosen from it (unused ones are removed weekly).
  const key = `${PHOTO_COVER_PREFIX}${crypto.randomUUID()}.jpg`;
  await c.env.PHOTOS.put(key, c.req.raw.body!, { httpMetadata: { contentType: 'image/jpeg' } });
  const prompt = coverPrompt();
  const r = await callClaude(c.env, {
    purpose: 'identify_cover',
    schema: CoverSchema,
    system: prompt.system,
    content: [await imageBlock(c.env, new URL(c.req.url).origin, key), { type: 'text', text: prompt.text }],
    effort: 'medium',
    maxTokens: 4000,
  });
  const fromClaude: Candidate = {
    title: r.title,
    subtitle: r.subtitle || null,
    authors: r.authors,
    isbn: cleanIsbn(r.isbn),
    language: r.language || null,
    series: r.series || null,
    source: 'claude',
  };
  let candidates: Candidate[] = [];
  if (fromClaude.isbn) candidates = await lookupIsbn(fromClaude.isbn);
  if (candidates.length === 0 && r.title) candidates = await findCandidates({ title: r.title, author: r.authors[0], language: r.language });
  const withPhoto = [fromClaude, ...candidates].slice(0, 4).map((x) => ({ ...x, photo_cover: key }));
  return c.json({ identified: fromClaude, confidence: r.confidence, age_label: r.age_label, candidates: withPhoto });
});
