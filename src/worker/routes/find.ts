// Phase 2: the searchable catalog, spine colours, "Ask" in plain words, and rescan change summaries.
import { Hono } from 'hono';
import { z } from 'zod';
import { COLOR_NAMES } from '../../shared/color';
import { recomputePositions } from '../books';
import { callClaudeDetailed } from '../claude';
import { all, first, inIds, jsonIds, parseJson, run } from '../db';
import type { Env } from '../env';
import { AskSchema, askPrompt } from '../prompts';
import { COVER_COLS } from '../covers';

export const find = new Hono<{ Bindings: Env }>();

type CatalogRow = {
  copy_id: number; work_id: number; title: string; subtitle: string | null; authors: string; series: string | null;
  series_index: number | null; language: string | null; age_band: string | null; genre: string | null; fiction: number | null;
  themes: string; cover_url: string | null; cover_large: string | null; read_status: string | null; rating: number | null; notes: string | null; tags: string;
  owner: string | null; loaned_to: string | null; loaned_at: string | null; wishlist: number; status: string;
  placement_id: number | null; position: number | null; shelf_total: number | null; bbox: string | null; photo_id: number | null; seen_at: string | null;
  spine_color: string | null; shelf_id: number | null; shelf: number | null; bookcase_id: number | null; bookcase: string | null;
  room_id: number | null; room: string | null; last_seen: string | null;
};

const CATALOG_SQL = `
  SELECT c.id AS copy_id, w.id AS work_id, w.title, w.subtitle, w.authors, w.series, w.series_index, w.language, w.age_band,
         w.genre, w.fiction, w.themes, ${COVER_COLS},
         c.read_status, c.rating, c.notes, c.tags, c.owner, c.loaned_to, c.loaned_at, c.wishlist, c.status,
         p.id AS placement_id, p.position, st.shelf_total, p.bbox, p.photo_id, p.seen_at, p.spine_color,
         s.id AS shelf_id, s.idx AS shelf, b.id AS bookcase_id, b.name AS bookcase, r.id AS room_id, r.name AS room,
         (SELECT MAX(seen_at) FROM placements x WHERE x.copy_id = c.id) AS last_seen
    FROM copies c
    JOIN works w ON w.id = c.work_id
    LEFT JOIN placements p ON p.id = (SELECT id FROM placements y WHERE y.copy_id = c.id AND y.current = 1 ORDER BY y.seen_at DESC LIMIT 1)
    LEFT JOIN (SELECT shelf_id, MAX(position) AS shelf_total FROM placements WHERE current = 1 AND match_state NOT IN ('not_book', 'duplicate') GROUP BY shelf_id) st ON st.shelf_id = p.shelf_id
    LEFT JOIN shelves s ON s.id = p.shelf_id
    LEFT JOIN bookcases b ON b.id = s.bookcase_id
    LEFT JOIN rooms r ON r.id = b.room_id`;

async function loadCatalog(db: D1Database) {
  const rows = await all<CatalogRow>(db, `${CATALOG_SQL} ORDER BY w.title COLLATE NOCASE`);
  return rows.map((r) => ({
    copy_id: r.copy_id,
    work_id: r.work_id,
    title: r.title,
    subtitle: r.subtitle,
    authors: parseJson<string[]>(r.authors, []),
    series: r.series,
    series_index: r.series_index,
    language: r.language,
    age_band: r.age_band,
    genre: r.genre,
    fiction: r.fiction == null ? null : Boolean(r.fiction),
    themes: parseJson<string[]>(r.themes, []),
    cover_url: r.cover_url,
    cover_large: r.cover_large,
    read_status: r.read_status,
    rating: r.rating,
    notes: r.notes,
    tags: parseJson<string[]>(r.tags, []),
    owner: r.owner,
    loaned_to: r.loaned_to,
    loaned_at: r.loaned_at,
    wishlist: Boolean(r.wishlist),
    status: r.status,
    spine_color: r.spine_color,
    last_seen: r.last_seen,
    location: r.shelf_id
      ? {
          room_id: r.room_id!, room: r.room!, bookcase_id: r.bookcase_id!, bookcase: r.bookcase!, shelf_id: r.shelf_id, shelf: r.shelf!,
          position: r.position, shelf_total: r.shelf_total, photo_id: r.photo_id, bbox: parseJson(r.bbox, null), seen_at: r.seen_at!,
        }
      : null,
  }));
}
export type CatalogBook = Awaited<ReturnType<typeof loadCatalog>>[number];

/**
 * Books recorded in two places: a copy first seen on one bookcase while another copy of the same book
 * is still recorded on a different bookcase, whose shelf hasn't been photographed since. Most likely
 * the book moved and the old bookcase wasn't rescanned; possibly really two copies. Leaves out pairs
 * already answered "No, I have two" (separate_copy), and pairs on the same bookcase (a move within a
 * bookcase is linked automatically, so two there were seen together and are two books).
 */
export async function twoPlaces(db: D1Database): Promise<{ copy_id: number; original_copy_id: number }[]> {
  return all<{ copy_id: number; original_copy_id: number }>(
    db,
    `SELECT copy_id, original_copy_id FROM (
       SELECT n.id AS copy_id,
              (SELECT o.id FROM copies o
                 JOIN placements op ON op.copy_id = o.id AND op.current = 1
                 JOIN shelves os ON os.id = op.shelf_id
                WHERE o.work_id = n.work_id AND o.id < n.id AND o.status = 'on_shelf'
                  AND os.bookcase_id != ns.bookcase_id
                  -- not seen there since this copy turned up (if it was, they're two books)
                  AND op.seen_at <= n.created_at
                ORDER BY op.seen_at DESC LIMIT 1) AS original_copy_id
         FROM copies n
         JOIN placements np ON np.copy_id = n.id AND np.current = 1
         JOIN shelves ns ON ns.id = np.shelf_id
        WHERE n.separate_copy = 0 AND n.status = 'on_shelf'
        GROUP BY n.id)
     WHERE original_copy_id IS NOT NULL
     ORDER BY copy_id`,
  );
}

/** The whole catalog in one response; the app searches and filters it on the phone. */
find.get('/catalog', async (c) => {
  const books = await loadCatalog(c.env.DB);
  const review = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM review_items WHERE state != 'resolved'");
  return c.json({ books, review: review?.n ?? 0, two_places: await twoPlaces(c.env.DB), generated_at: new Date().toISOString() });
});

// ---------------------------------------------------------------- spine colours

/** Current sightings with a highlight box but no colour yet, grouped by photo for the browser to sample. */
find.get('/placements/needing-color', async (c) => {
  const rows = await all<{ id: number; photo_id: number; bbox: string }>(
    c.env.DB,
    `SELECT p.id, p.photo_id, p.bbox FROM placements p
      WHERE p.current = 1 AND p.spine_color IS NULL AND p.bbox IS NOT NULL AND p.photo_id IS NOT NULL AND p.crop_id IS NOT NULL
        AND p.match_state != 'not_book'
      ORDER BY p.photo_id LIMIT 1500`,
  );
  return c.json({ items: rows.map((r) => ({ ...r, bbox: JSON.parse(r.bbox) })) });
});

find.post('/placements/colors', async (c) => {
  const { items } = z
    .object({ items: z.array(z.object({ id: z.number().int(), color: z.enum(COLOR_NAMES) })).max(2000) })
    .parse(await c.req.json());
  for (let i = 0; i < items.length; i += 100) {
    await c.env.DB.batch(items.slice(i, i + 100).map((x) => c.env.DB.prepare('UPDATE placements SET spine_color = ? WHERE id = ?').bind(x.color, x.id)));
  }
  return c.json({ updated: items.length });
});

// ---------------------------------------------------------------- Ask

const AGE_LABEL: Record<string, string> = {
  board: 'age 0-3', picture: 'age 3-7', early_reader: 'age 5-8', chapter: 'age 7-10', middle_grade: 'age 8-12', ya: 'age 12+', adult: 'adult',
};

/** One compact line per book: everything "Ask" may need, and nothing else. */
export function catalogLine(b: CatalogBook): string {
  const parts = [
    `#${b.copy_id}`,
    b.title + (b.subtitle ? `: ${b.subtitle}` : ''),
    b.authors.join(', '),
    b.series ? `series ${b.series}${b.series_index ? ` #${b.series_index}` : ''}` : '',
    b.language ?? '',
    b.age_band ? AGE_LABEL[b.age_band] ?? b.age_band : '',
    b.genre ?? '',
    b.fiction === false ? 'nonfiction' : '',
    b.themes.length ? `themes ${b.themes.join('/')}` : '',
    b.tags.length ? `tags ${b.tags.join('/')}` : '',
    b.read_status ? `${b.read_status}` : '',
    b.spine_color ? `${b.spine_color} spine` : '',
    // Not owned, or not here: said first, so an old location or no location isn't mistaken for owning it.
    b.status === 'given_away' ? 'given away, no longer owned'
    : b.wishlist || b.status === 'wishlist' ? 'on the wishlist, not owned'
    : b.status === 'missing' ? 'missing'
    : b.status === 'loaned' ? `loaned to ${b.loaned_to ?? 'someone'}` : b.location ? `${b.location.room} > ${b.location.bookcase} > shelf ${b.location.shelf}` : 'not on a shelf',
  ];
  return parts.filter(Boolean).join(' | ');
}

find.post('/ask', async (c) => {
  const { question } = z.object({ question: z.string().trim().min(2).max(500) }).parse(await c.req.json());
  const books = await loadCatalog(c.env.DB);
  if (books.length === 0) return c.json({ answer: 'The catalog is empty — scan some shelves first.', matches: [], cost_usd: 0 });
  const prompt = askPrompt(books.map(catalogLine).join('\n'));
  const res = await callClaudeDetailed(c.env, {
    purpose: 'ask',
    schema: AskSchema,
    system: prompt.system,
    // The catalog block is cached, so follow-up questions are much cheaper.
    content: [
      { type: 'text', text: prompt.catalog, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: `Question: ${question}` },
    ],
    effort: 'low',
    maxTokens: 6000,
  });
  const byId = new Map(books.map((b) => [b.copy_id, b]));
  const matches = res.data.matches
    .filter((m) => byId.has(m.copy_id))
    .slice(0, 20)
    .map((m) => ({ ...byId.get(m.copy_id)!, why: m.why }));
  return c.json({ answer: res.data.answer, matches, cost_usd: res.costUsd, seconds: res.ms / 1000, model: res.model });
});

// ---------------------------------------------------------------- rescan changes

type Loc = { room: string; bookcase: string; shelf: number; position: number | null };

/** What a photo changed: books added, moved (with where from), back again, not seen again, and unchanged. */
find.get('/photos/:id/changes', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const photo = await first<{ id: number; created_at: string; bookcase_id: number; status: string }>(db, 'SELECT id, created_at, bookcase_id, status FROM photos WHERE id = ?', id);
  if (!photo) return c.json({ error: 'not found' }, 404);

  const LOC = `s.idx AS shelf, b.name AS bookcase, r.name AS room`;
  const JOINS = `JOIN shelves s ON s.id = p.shelf_id JOIN bookcases b ON b.id = s.bookcase_id JOIN rooms r ON r.id = b.room_id`;
  const seen = await all<{ placement_id: number; back_from: string | null; current: number; copy_id: number; work_id: number; separate_copy: number; title: string; position: number | null; shelf_id: number } & Loc>(
    db,
    `SELECT p.id AS placement_id, p.back_from, p.current, p.copy_id, c.work_id, c.separate_copy, w.title, p.position, p.shelf_id, ${LOC}
       FROM placements p ${JOINS} JOIN copies c ON c.id = p.copy_id JOIN works w ON w.id = c.work_id
      WHERE p.photo_id = ? AND p.crop_id IS NOT NULL AND p.copy_id IS NOT NULL
      ORDER BY s.idx, p.position`,
    id,
  );
  // The previous sighting of each copy before this photo's (never a later one: this may be an old photo).
  const prev = seen.length
    ? await all<{ placement_id: number; copy_id: number; shelf_id: number; position: number | null; seen_at: string } & Loc>(
        db,
        `SELECT p.id AS placement_id, p.copy_id, p.shelf_id, p.position, p.seen_at, ${LOC} FROM placements p ${JOINS}
          WHERE ${inIds('p.copy_id')} AND (p.photo_id IS NULL OR p.photo_id != ?)
          ORDER BY p.id DESC`,
        jsonIds(seen.map((s) => s.copy_id)),
        id,
      )
    : [];
  const seenAs = new Map(seen.map((s) => [s.copy_id, s.placement_id]));
  const prevByCopy = new Map<number, (typeof prev)[number]>();
  for (const p of prev) if (!prevByCopy.has(p.copy_id) && p.placement_id < seenAs.get(p.copy_id)!) prevByCopy.set(p.copy_id, p);

  const added: unknown[] = [];
  const moved: unknown[] = [];
  const cameBack: unknown[] = [];
  let unchanged = 0;
  for (const s of seen) {
    const before = prevByCopy.get(s.copy_id);
    const here = { room: s.room, bookcase: s.bookcase, shelf: s.shelf, position: s.position };
    if (s.back_from && s.back_from !== 'wishlist') cameBack.push({ copy_id: s.copy_id, title: s.title, was: s.back_from, from: before ?? null, to: here });
    else if (!before) added.push({ copy_id: s.copy_id, title: s.title, to: here });
    else if (before.shelf_id !== s.shelf_id) moved.push({ copy_id: s.copy_id, title: s.title, from: before, to: here });
    else unchanged++;
  }

  // Possible moves: a book this photo added while another copy of it is recorded on another shelf
  // (still there, if that shelf hasn't been rescanned yet). Same book moved, or really two copies?
  const possibleMoves: unknown[] = [];
  for (const s of seen) {
    if (prevByCopy.has(s.copy_id) || s.separate_copy || !s.current) continue; // only books this photo added, still there
    const other = await first<{ copy_id: number; current: number; shelf_id: number } & Loc>(
      db,
      `SELECT c.id AS copy_id, p.current, p.shelf_id, p.position, ${LOC}
         FROM copies c JOIN placements p ON p.id = (
                SELECT y.id FROM placements y WHERE y.copy_id = c.id AND (y.photo_id IS NULL OR y.photo_id != ?) ORDER BY y.current DESC, y.seen_at DESC LIMIT 1)
         ${JOINS}
        WHERE c.work_id = ? AND c.id != ? AND c.separate_copy = 0 AND c.status IN ('on_shelf', 'missing', 'loaned') AND p.shelf_id != ?
        ORDER BY p.current DESC, p.seen_at DESC LIMIT 1`,
      id,
      s.work_id,
      s.copy_id,
      s.shelf_id,
    );
    if (other)
      possibleMoves.push({
        copy_id: s.copy_id, // the copy this photo added
        original_copy_id: other.copy_id, // the one already in the catalog (keeps its notes)
        title: s.title,
        from: { room: other.room, bookcase: other.bookcase, shelf: other.shelf, position: other.position },
        from_still_recorded: Boolean(other.current),
        to: { room: s.room, bookcase: s.bookcase, shelf: s.shelf, position: s.position },
      });
  }

  // Sightings this photo replaced whose book wasn't seen anywhere since.
  const notSeen = await all<{ placement_id: number; copy_id: number; work_id: number; separate_copy: number; seen_at: string; title: string; status: string } & Loc>(
    db,
    `SELECT p.id AS placement_id, p.copy_id, c.work_id, c.separate_copy, p.seen_at, w.title, c.status, p.position, ${LOC}
       FROM placements p ${JOINS} JOIN copies c ON c.id = p.copy_id JOIN works w ON w.id = c.work_id
      WHERE p.retired_by_photo = ? AND NOT EXISTS (SELECT 1 FROM placements x WHERE x.copy_id = p.copy_id AND x.current = 1)
      ORDER BY s.idx, p.position`,
    id,
  );
  return c.json({
    photo,
    added,
    moved,
    back: cameBack,
    unchanged,
    possible_moves: possibleMoves,
    not_seen: await Promise.all(
      notSeen.map(async (n) => ({
        placement_id: n.placement_id,
        copy_id: n.copy_id,
        title: n.title,
        status: n.status,
        was: { room: n.room, bookcase: n.bookcase, shelf: n.shelf, position: n.position },
        // Another copy of this book, first seen elsewhere after this one was last seen: probably this book, moved.
        seen_elsewhere: n.separate_copy ? null : await seenElsewhere(db, n),
      })),
    ),
  });
});

async function seenElsewhere(db: D1Database, n: { copy_id: number; work_id: number; seen_at: string }) {
  const r = await first<{ copy_id: number; shelf: number; bookcase: string; room: string; position: number | null }>(
    db,
    `SELECT c.id AS copy_id, s.idx AS shelf, b.name AS bookcase, r.name AS room, p.position
       FROM copies c JOIN placements p ON p.copy_id = c.id AND p.current = 1
       JOIN shelves s ON s.id = p.shelf_id JOIN bookcases b ON b.id = s.bookcase_id JOIN rooms r ON r.id = b.room_id
      WHERE c.work_id = ? AND c.id != ? AND c.separate_copy = 0 AND c.created_at >= ?
      ORDER BY p.seen_at DESC LIMIT 1`,
    n.work_id,
    n.copy_id,
    n.seen_at,
  );
  return r ? { copy_id: r.copy_id, where: { room: r.room, bookcase: r.bookcase, shelf: r.shelf, position: r.position } } : null;
}

/**
 * "Yes, it moved": two copies of a book are one. Keeps the original copy (with its notes, rating,
 * loans) at the new location; the duplicate's sightings move onto it and the duplicate is removed.
 */
find.post('/copies/:id/merge', async (c) => {
  const db = c.env.DB;
  const keep = Number(c.req.param('id'));
  const { duplicate } = z.object({ duplicate: z.number().int() }).parse(await c.req.json());
  const both = await all<Record<string, unknown> & { id: number; work_id: number; tags: string }>(db, 'SELECT * FROM copies WHERE id IN (?, ?)', keep, duplicate);
  const k = both.find((x) => x.id === keep);
  const d = both.find((x) => x.id === duplicate);
  if (!k || !d || keep === duplicate) return c.json({ error: 'not found' }, 404);
  if (k.work_id !== d.work_id) return c.json({ error: 'These are different books.' }, 400);
  const shelves = (await all<{ shelf_id: number }>(db, 'SELECT DISTINCT shelf_id FROM placements WHERE copy_id IN (?, ?) AND current = 1', keep, duplicate)).map((r) => r.shelf_id);
  // The book is where the duplicate was seen: the original's old sighting is no longer current.
  // It's marked as retired by the photo that saw the book in its new place, so deleting that photo
  // puts the book back where it was.
  const seenNow = await first<{ photo_id: number | null }>(db, 'SELECT photo_id FROM placements WHERE copy_id = ? AND current = 1 ORDER BY seen_at DESC LIMIT 1', duplicate);
  // Anything noted only on the duplicate carries over; the original's own details win.
  const fill = ['read_status', 'rating', 'notes', 'owner', 'condition', 'est_value', 'giveaway'] as const;
  const tags = [...new Set([...parseJsonArr(k.tags), ...parseJsonArr(d.tags)])];
  // All or nothing: a half-done merge could leave the book on no shelf.
  await db.batch([
    ...(seenNow
      ? [db.prepare('UPDATE placements SET current = 0, retired_by_photo = COALESCE(retired_by_photo, ?) WHERE copy_id = ? AND current = 1').bind(seenNow.photo_id, keep)]
      : []),
    db.prepare('UPDATE placements SET copy_id = ? WHERE copy_id = ?').bind(keep, duplicate),
    db
      .prepare(`UPDATE copies SET ${fill.map((f) => `${f} = COALESCE(${f}, ?)`).join(', ')}, tags = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(...fill.map((f) => (d[f] as unknown) ?? null), JSON.stringify(tags), keep),
    // Seen on a shelf now, so it's here: not missing, out on loan or still to be bought.
    ...(seenNow ? [db.prepare("UPDATE copies SET status = 'on_shelf', wishlist = 0, loaned_to = NULL, loaned_at = NULL WHERE id = ?").bind(keep)] : []),
    db.prepare('DELETE FROM copies WHERE id = ?').bind(duplicate),
  ]);
  if (shelves.length) await recomputePositions(db, shelves);
  return c.json({ ok: true, copy_id: keep });
});

/**
 * "No, I have two": this (newer) copy is a second copy, so stop asking whether it's the other one
 * moved. Only this copy is marked: the original can still be recognised if it moves later.
 */
find.post('/copies/:id/separate', async (c) => {
  await run(c.env.DB, 'UPDATE copies SET separate_copy = 1 WHERE id = ?', Number(c.req.param('id')));
  return c.json({ ok: true });
});

function parseJsonArr(s: unknown): string[] {
  try {
    const v = JSON.parse(String(s ?? '[]'));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

/** Decide what happened to a book a rescan didn't see. */
find.post('/copies/:id/not-seen', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const body = z
    .discriminatedUnion('action', [
      z.object({ action: z.literal('given_away') }),
      z.object({ action: z.literal('missing') }),
      // The date comes from the phone: here it is already tomorrow on an American evening.
      z.object({ action: z.literal('loaned'), loaned_to: z.string().trim().min(1).max(100), loaned_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
      z.object({ action: z.literal('still_here'), placement_id: z.number().int() }),
    ])
    .parse(await c.req.json());
  if (body.action === 'still_here') {
    const p = await first<{ shelf_id: number }>(db, 'SELECT shelf_id FROM placements WHERE id = ? AND copy_id = ?', body.placement_id, id);
    if (!p) return c.json({ error: 'not found' }, 404);
    if (await first(db, 'SELECT id FROM placements WHERE copy_id = ? AND current = 1 AND id != ?', id, body.placement_id))
      return c.json({ error: 'This book has been seen on another shelf since.' }, 409);
    await run(db, "UPDATE placements SET current = 1, retired_by_photo = NULL WHERE id = ?", body.placement_id);
    await run(db, "UPDATE copies SET status = 'on_shelf', loaned_to = NULL, loaned_at = NULL, updated_at = datetime('now') WHERE id = ?", id);
    await recomputePositions(db, [p.shelf_id]);
  } else if (body.action === 'loaned') {
    await run(db, "UPDATE copies SET status = 'loaned', loaned_to = ?, loaned_at = COALESCE(?, date('now')), updated_at = datetime('now') WHERE id = ?", body.loaned_to, body.loaned_at ?? null, id);
  } else {
    await run(db, "UPDATE copies SET status = ?, updated_at = datetime('now') WHERE id = ?", body.action, id);
  }
  return c.json({ ok: true });
});
