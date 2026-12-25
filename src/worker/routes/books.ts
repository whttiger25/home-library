// Catalog: list, detail, edit, manual add, CSV export.
import { Hono } from 'hono';
import { z } from 'zod';
import { AGE_BAND_IDS, SIZE_CLASSES, type Candidate } from '../../shared/types';
import { putBackOnShelf, recomputePositions, refreshWorkKey, takeOffShelf } from '../books';
import { all, first, insertId, parseJson, run } from '../db';
import type { Env } from '../env';
import { CandidateBody, workFor } from './review';
import { COVER_COLS, kickCovers, removePhotoCover, setPhotoCover, usePhotoCover } from '../covers';

export const books = new Hono<{ Bindings: Env }>();

const LIST_SQL = `
  SELECT c.id AS copy_id, w.id AS work_id, w.title, w.authors, w.series, w.series_index, w.language, w.age_band, w.genre,
         ${COVER_COLS}, c.status,
         p.id AS placement_id, p.position, st.shelf_total, p.bbox, p.photo_id, p.seen_at,
         s.id AS shelf_id, s.idx AS shelf, b.id AS bookcase_id, b.name AS bookcase, r.id AS room_id, r.name AS room
    FROM copies c
    JOIN works w ON w.id = c.work_id
    LEFT JOIN placements p ON p.copy_id = c.id AND p.current = 1
    LEFT JOIN (SELECT shelf_id, MAX(position) AS shelf_total FROM placements WHERE current = 1 AND match_state NOT IN ('not_book', 'duplicate') GROUP BY shelf_id) st ON st.shelf_id = p.shelf_id
    LEFT JOIN shelves s ON s.id = p.shelf_id
    LEFT JOIN bookcases b ON b.id = s.bookcase_id
    LEFT JOIN rooms r ON r.id = b.room_id`;

type ListRow = {
  copy_id: number; work_id: number; title: string; authors: string; series: string | null; series_index: number | null;
  language: string | null; age_band: string | null; genre: string | null; cover_url: string | null; cover_large: string | null; status: string;
  placement_id: number | null; position: number | null; shelf_total: number | null; bbox: string | null; photo_id: number | null; seen_at: string | null;
  shelf_id: number | null; shelf: number | null; bookcase_id: number | null; bookcase: string | null; room_id: number | null; room: string | null;
};

function toSummary(r: ListRow) {
  return {
    copy_id: r.copy_id,
    work_id: r.work_id,
    title: r.title,
    authors: parseJson<string[]>(r.authors, []),
    series: r.series,
    series_index: r.series_index,
    language: r.language,
    age_band: r.age_band,
    genre: r.genre,
    cover_url: r.cover_url,
    cover_large: r.cover_large,
    status: r.status,
    location: r.shelf_id
      ? {
          room_id: r.room_id!, room: r.room!, bookcase_id: r.bookcase_id!, bookcase: r.bookcase!, shelf_id: r.shelf_id,
          shelf: r.shelf!, position: r.position, shelf_total: r.shelf_total, photo_id: r.photo_id, bbox: parseJson(r.bbox, null), seen_at: r.seen_at!,
        }
      : null,
  };
}

books.get('/books', async (c) => {
  const q = (c.req.query('q') ?? '').trim();
  const where: string[] = [];
  const params: unknown[] = [];
  if (q) {
    // Not LIKE: D1 refuses LIKE patterns over 50 characters.
    const has = (col: string) => `instr(lower(${col}), lower(?)) > 0`;
    where.push(`(${has('w.title')} OR ${has('w.authors')} OR ${has("COALESCE(w.series, '')")})`);
    params.push(q, q, q);
  }
  for (const [param, col] of [['room_id', 'r.id'], ['bookcase_id', 'b.id']] as const) {
    const v = Number(c.req.query(param));
    if (v) {
      where.push(`${col} = ?`);
      params.push(v);
    }
  }
  const lang = c.req.query('language');
  if (lang) {
    where.push('w.language = ?');
    params.push(lang);
  }
  const sort = c.req.query('sort');
  const order =
    sort === 'author'
      ? "json_extract(w.authors, '$[0]') COLLATE NOCASE, w.title COLLATE NOCASE"
      : sort === 'location'
        ? 'r.name, b.name, s.idx, p.position'
        : 'w.title COLLATE NOCASE';
  const rows = await all<ListRow>(c.env.DB, `${LIST_SQL} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT 3000`, ...params);
  return c.json({ books: rows.map(toSummary) });
});

books.get('/books/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const row = await first<ListRow>(c.env.DB, `${LIST_SQL} WHERE c.id = ?`, id);
  if (!row) return c.json({ error: 'not found' }, 404);
  const work = await first<Record<string, unknown>>(c.env.DB, 'SELECT * FROM works WHERE id = ?', row.work_id);
  const copy = await first<Record<string, unknown>>(c.env.DB, 'SELECT * FROM copies WHERE id = ?', id);
  const photo = row.photo_id
    ? await first<{ id: number; width: number; height: number; created_at: string }>(c.env.DB, 'SELECT id, width, height, created_at FROM photos WHERE id = ?', row.photo_id)
    : null;
  const crop = row.placement_id
    ? await first<{ key: string; x: number; y: number; w: number; h: number; px_w: number; px_h: number }>(
        c.env.DB,
        'SELECT pc.key, pc.x, pc.y, pc.w, pc.h, pc.px_w, pc.px_h FROM placements p JOIN photo_crops pc ON pc.id = p.crop_id WHERE p.id = ? AND pc.key IS NOT NULL',
        row.placement_id,
      )
    : null;
  const history = await all(
    c.env.DB,
    `SELECT p.seen_at, p.current, s.idx AS shelf, b.name AS bookcase, r.name AS room
       FROM placements p JOIN shelves s ON s.id = p.shelf_id JOIN bookcases b ON b.id = s.bookcase_id JOIN rooms r ON r.id = b.room_id
      WHERE p.copy_id = ? ORDER BY p.seen_at DESC LIMIT 10`,
    id,
  );
  return c.json({
    summary: toSummary(row),
    work: work && { ...work, authors: parseJson(work.authors, []), subjects: parseJson(work.subjects, []), themes: parseJson(work.themes, []) },
    copy: copy && { ...copy, tags: parseJson(copy.tags, []) },
    photo,
    crop,
    history,
  });
});

const BookPatch = z.object({
  // work fields
  title: z.string().trim().min(1).optional(),
  subtitle: z.string().nullish(),
  authors: z.array(z.string()).optional(),
  series: z.string().nullish(),
  series_index: z.number().nullish(),
  language: z.string().nullish(),
  genre: z.string().nullish(),
  fiction: z.boolean().nullish(),
  themes: z.array(z.string()).optional(),
  age_band: z.enum(AGE_BAND_IDS).nullish(),
  size_class: z.enum(SIZE_CLASSES).nullish(),
  isbn: z.string().nullish(),
  // copy fields
  read_status: z.enum(['unread', 'reading', 'read']).nullish(),
  rating: z.number().int().min(1).max(5).nullish(),
  notes: z.string().max(4000).nullish(),
  tags: z.array(z.string()).optional(),
  owner: z.string().nullish(),
  loaned_to: z.string().nullish(),
  loaned_at: z.string().nullish(),
  condition: z.string().nullish(),
  est_value: z.number().nullish(),
  wishlist: z.boolean().optional(),
  status: z.enum(['on_shelf', 'loaned', 'missing', 'given_away', 'wishlist']).optional(),
});

const WORK_FIELDS = ['title', 'subtitle', 'authors', 'series', 'series_index', 'language', 'genre', 'fiction', 'themes', 'age_band', 'size_class', 'isbn'] as const;
const COPY_FIELDS = ['read_status', 'rating', 'notes', 'tags', 'owner', 'loaned_to', 'loaned_at', 'condition', 'est_value', 'wishlist', 'status'] as const;

function dbValue(v: unknown): unknown {
  if (Array.isArray(v)) return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v ?? null;
}

books.patch('/books/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const body = BookPatch.parse(await c.req.json());
  const copy = await first<{ work_id: number; status: string }>(c.env.DB, 'SELECT work_id, status FROM copies WHERE id = ?', id);
  if (!copy) return c.json({ error: 'not found' }, 404);
  const gone = (s: string | undefined) => s === 'given_away' || s === 'missing';
  const found = body.status === 'on_shelf' && gone(copy.status);
  if (found) body.loaned_to = body.loaned_at = null; // it's here, so nobody has it
  const w = WORK_FIELDS.filter((k) => k in body);
  if (w.length) {
    await run(c.env.DB, `UPDATE works SET ${w.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...w.map((k) => dbValue(body[k])), copy.work_id);
    // A corrected title or author must be what rescans and catalog matching look for.
    if (w.some((k) => k === 'title' || k === 'authors')) await refreshWorkKey(c.env.DB, copy.work_id);
  }
  const cp = COPY_FIELDS.filter((k) => k in body);
  if (cp.length) {
    await run(
      c.env.DB,
      `UPDATE copies SET ${cp.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`,
      ...cp.map((k) => dbValue(body[k])),
      id,
    );
  }
  if (gone(body.status)) await takeOffShelf(c.env.DB, id);
  else if (found) await putBackOnShelf(c.env.DB, id);
  return c.json({ ok: true });
});

books.delete('/books/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const shelves = await all<{ shelf_id: number }>(c.env.DB, 'SELECT DISTINCT shelf_id FROM placements WHERE copy_id = ? AND current = 1', id);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE placements SET copy_id = NULL, current = 0, match_state = 'not_book' WHERE copy_id = ?").bind(id),
    c.env.DB.prepare('DELETE FROM copies WHERE id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM works WHERE NOT EXISTS (SELECT 1 FROM copies WHERE work_id = works.id)'),
  ]);
  await recomputePositions(c.env.DB, shelves.map((s) => s.shelf_id));
  return c.json({ ok: true });
});

/**
 * Add one book by hand and place it on a shelf. `position` is 1-based from the left; the app
 * places an approximate marker between its neighbours so "Show me" still works.
 */
books.post('/books', async (c) => {
  const body = z
    .object({ candidate: CandidateBody, shelf_id: z.number().int().nullish(), position: z.number().int().min(1).nullish() })
    .parse(await c.req.json());
  const db = c.env.DB;
  const w = await workFor(db, body.candidate as Candidate);
  if (!w) return c.json({ error: 'That book is no longer in the catalog.' }, 404);
  await usePhotoCover(db, w.id, body.candidate.photo_cover);
  c.executionCtx.waitUntil(kickCovers(c.env));
  const copyId = await insertId(db, 'INSERT INTO copies (work_id) VALUES (?)', w.id);
  if (body.shelf_id) {
    const onShelf = await all<{ id: number; position: number | null; bbox: string | null; photo_id: number | null; part: string | null }>(
      db,
      "SELECT id, position, bbox, photo_id, part FROM placements WHERE shelf_id = ? AND current = 1 AND match_state NOT IN ('not_book', 'duplicate') ORDER BY position",
      body.shelf_id,
    );
    const pos = Math.min(body.position ?? onShelf.length + 1, onShelf.length + 1);
    const left = onShelf[pos - 2];
    const right = onShelf[pos - 1];
    const lb = parseJson<{ x: number; y: number; w: number; h: number } | null>(left?.bbox, null);
    const rb = parseJson<{ x: number; y: number; w: number; h: number } | null>(right?.bbox, null);
    let bbox: string | null = null;
    let photoId: number | null = null;
    let part: string | null = null;
    // Place the marker against one neighbour, in that neighbour's photo (they may be in different
    // photos when a shelf was photographed in two parts).
    const refRow = lb ? left : right;
    const ref = lb ?? rb;
    if (ref && refRow) {
      const sameFrame = lb && rb && left!.photo_id === right!.photo_id;
      const x = sameFrame ? (lb!.x + lb!.w + rb!.x) / 2 : lb ? lb.x + lb.w + 0.002 : rb!.x - 0.004;
      bbox = JSON.stringify({ x: Math.max(0, x - 0.002), y: ref.y, w: 0.004, h: ref.h });
      photoId = refRow.photo_id;
      part = refRow.part;
    }
    await run(
      db,
      "INSERT INTO placements (copy_id, shelf_id, photo_id, part, position, bbox, confidence, match_state, current) VALUES (?, ?, ?, ?, ?, ?, 'high', 'matched', 1)",
      copyId,
      body.shelf_id,
      photoId,
      part,
      bbox ? null : pos + 0.5,
      bbox,
    );
    await recomputePositions(db, [body.shelf_id]);
  }
  if (w.created) await c.env.JOBS.send({ type: 'classify', workIds: [w.id] });
  return c.json({ copy_id: copyId, work_id: w.id });
});

function csvCell(v: unknown): string {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

books.get('/export.csv', async (c) => {
  const giveaway = c.req.query('giveaway') === '1';
  const rows = await all<ListRow & Record<string, unknown>>(
    c.env.DB,
    `${LIST_SQL.replace(', c.status,', ', c.status, w.isbn, w.publish_year, w.themes, c.read_status, c.rating, c.notes, c.owner, c.loaned_to,')}
     ${giveaway ? "WHERE c.giveaway = 'give' AND c.status != 'given_away'" : ''} ORDER BY r.name, b.name, s.idx, p.position`,
  );
  const header = ['title', 'authors', 'series', 'series_index', 'language', 'age_band', 'genre', 'themes', 'isbn', 'publish_year', 'room', 'bookcase', 'shelf', 'position', 'status', 'read_status', 'rating', 'owner', 'loaned_to', 'notes'];
  const lines = [header.join(',')];
  for (const r of rows) {
    const authors = parseJson<string[]>(r.authors, []).join('; ');
    const themes = parseJson<string[]>(r.themes as string, []).join('; ');
    lines.push(
      [r.title, authors, r.series, r.series_index, r.language, r.age_band, r.genre, themes, r.isbn, r.publish_year, r.room, r.bookcase, r.shelf, r.position, r.status, r.read_status, r.rating, r.owner, r.loaned_to, r.notes]
        .map(csvCell)
        .join(','),
    );
  }
  // The mark in front tells Excel the file is UTF-8; without it, accents come out garbled.
  return new Response(`\ufeff${lines.join('\n')}`, {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="home-library-${giveaway ? 'give-away-' : ''}${new Date().toISOString().slice(0, 10)}.csv"` },
  });
});

/** Use a photo you took (JPEG, cropped on the phone) as this book's cover. */
books.post('/books/:id/cover', async (c) => {
  const copy = await first<{ work_id: number }>(c.env.DB, 'SELECT work_id FROM copies WHERE id = ?', Number(c.req.param('id')));
  if (!copy) return c.json({ error: 'not found' }, 404);
  if (!(c.req.header('Content-Type') ?? '').startsWith('image/jpeg')) return c.json({ error: 'Send the cover as a JPEG.' }, 400);
  const body = await c.req.arrayBuffer();
  if (body.byteLength < 1000 || body.byteLength > 5_000_000) return c.json({ error: 'That photo is too small or too large.' }, 400);
  const key = await setPhotoCover(c.env, copy.work_id, body);
  return c.json({ ok: true, cover_url: `/api/img/${key}` });
});

/** Remove your cover photo, going back to the database cover if there is one. */
books.delete('/books/:id/cover', async (c) => {
  const copy = await first<{ work_id: number }>(c.env.DB, 'SELECT work_id FROM copies WHERE id = ?', Number(c.req.param('id')));
  if (!copy) return c.json({ error: 'not found' }, 404);
  return c.json({ ok: await removePhotoCover(c.env, copy.work_id) });
});
