// Rooms and bookcases.
import { Hono } from 'hono';
import { z } from 'zod';
import { recomputePositions } from '../books';
import { all, ensureShelves, first, insertId, parseJson, run } from '../db';
import { dedupeHalves, dedupeSections } from '../pipeline';
import type { Env } from '../env';
import { COVER_COLS } from '../covers';

export const library = new Hono<{ Bindings: Env }>();

library.get('/library', async (c) => {
  const db = c.env.DB;
  const rooms = await all<{ id: number; name: string; notes: string | null }>(db, 'SELECT id, name, notes FROM rooms ORDER BY name');
  const bookcases = await all<{
    id: number; room_id: number; name: string; shelf_count: number; notes: string | null; rules: string | null;
    books: number; review: number; last_photo_id: number | null;
  }>(
    db,
    `SELECT b.id, b.room_id, b.name, b.shelf_count, b.notes, b.rules,
       (SELECT COUNT(*) FROM placements p JOIN shelves s ON s.id = p.shelf_id
         WHERE s.bookcase_id = b.id AND p.current = 1 AND p.match_state = 'matched') AS books,
       (SELECT COUNT(*) FROM placements p JOIN shelves s ON s.id = p.shelf_id
         WHERE s.bookcase_id = b.id AND p.current = 1 AND p.match_state = 'review') AS review,
       (SELECT id FROM photos WHERE bookcase_id = b.id AND status = 'ready' ORDER BY id DESC LIMIT 1) AS last_photo_id
     FROM bookcases b ORDER BY b.name`,
  );
  return c.json({
    rooms: rooms.map((r) => ({ ...r, bookcases: bookcases.filter((b) => b.room_id === r.id) })),
  });
});

const RoomBody = z.object({ name: z.string().trim().min(1).max(80), notes: z.string().max(500).nullish() });

library.post('/rooms', async (c) => {
  const body = RoomBody.parse(await c.req.json());
  const existing = await first<{ id: number }>(c.env.DB, 'SELECT id FROM rooms WHERE name = ?', body.name);
  if (existing) return c.json({ id: existing.id, existed: true });
  const id = await insertId(c.env.DB, 'INSERT INTO rooms (name, notes) VALUES (?, ?)', body.name, body.notes ?? null);
  return c.json({ id });
});

library.patch('/rooms/:id', async (c) => {
  const body = RoomBody.partial().parse(await c.req.json());
  const id = Number(c.req.param('id'));
  if (body.name) {
    if (await first(c.env.DB, 'SELECT id FROM rooms WHERE name = ? AND id != ?', body.name, id)) return c.json({ error: `There is already a room called “${body.name}”.` }, 409);
    await run(c.env.DB, 'UPDATE rooms SET name = ? WHERE id = ?', body.name, id);
  }
  if (body.notes !== undefined) await run(c.env.DB, 'UPDATE rooms SET notes = ? WHERE id = ?', body.notes ?? null, id);
  return c.json({ ok: true });
});

library.delete('/rooms/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const n = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM bookcases WHERE room_id = ?', id);
  if ((n?.n ?? 0) > 0) return c.json({ error: 'Move or delete the bookcases in this room first.' }, 409);
  await run(c.env.DB, 'DELETE FROM rooms WHERE id = ?', id);
  return c.json({ ok: true });
});

const BookcaseBody = z.object({
  room_id: z.number().int(),
  name: z.string().trim().min(1).max(80),
  shelf_count: z.number().int().min(0).max(20).optional(),
  notes: z.string().max(1000).nullish(),
  rules: z.string().max(1000).nullish(),
});

library.post('/bookcases', async (c) => {
  const body = BookcaseBody.parse(await c.req.json());
  const existing = await first<{ id: number }>(c.env.DB, 'SELECT id FROM bookcases WHERE room_id = ? AND name = ?', body.room_id, body.name);
  if (existing) return c.json({ id: existing.id, existed: true });
  const id = await insertId(
    c.env.DB,
    'INSERT INTO bookcases (room_id, name, notes, rules) VALUES (?, ?, ?, ?)',
    body.room_id,
    body.name,
    body.notes ?? null,
    body.rules ?? null,
  );
  await ensureShelves(c.env.DB, id, body.shelf_count ?? 0);
  return c.json({ id });
});

library.patch('/bookcases/:id', async (c) => {
  const body = BookcaseBody.partial().parse(await c.req.json());
  const id = Number(c.req.param('id'));
  const db = c.env.DB;
  const now = await first<{ name: string; room_id: number }>(db, 'SELECT name, room_id FROM bookcases WHERE id = ?', id);
  if (!now) return c.json({ error: 'not found' }, 404);
  if (body.name !== undefined || body.room_id !== undefined) {
    const name = body.name ?? now.name;
    const roomId = body.room_id ?? now.room_id;
    if (!(await first(db, 'SELECT id FROM rooms WHERE id = ?', roomId))) return c.json({ error: 'That room no longer exists.' }, 404);
    if (await first(db, 'SELECT id FROM bookcases WHERE room_id = ? AND name = ? AND id != ?', roomId, name, id))
      return c.json({ error: `That room already has a bookcase called “${name}”.` }, 409);
    await run(db, 'UPDATE bookcases SET name = ?, room_id = ? WHERE id = ?', name, roomId, id);
  }
  if (body.notes !== undefined) await run(db, 'UPDATE bookcases SET notes = ? WHERE id = ?', body.notes ?? null, id);
  if (body.rules !== undefined) await run(db, 'UPDATE bookcases SET rules = ? WHERE id = ?', body.rules ?? null, id);
  if (body.shelf_count !== undefined) {
    await ensureShelves(db, id, body.shelf_count);
    await run(db, 'UPDATE bookcases SET shelf_count = ? WHERE id = ?', body.shelf_count, id);
  }
  return c.json({ ok: true });
});

library.delete('/bookcases/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const n = await first<{ n: number }>(
    c.env.DB,
    'SELECT COUNT(*) AS n FROM placements p JOIN shelves s ON s.id = p.shelf_id WHERE s.bookcase_id = ? AND p.current = 1',
    id,
  );
  if ((n?.n ?? 0) > 0) return c.json({ error: 'This bookcase still has books. Delete its photos first.' }, 409);
  const photos = await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM photos WHERE bookcase_id = ?', id);
  if ((photos?.n ?? 0) > 0) return c.json({ error: 'Delete this bookcase’s photos first.' }, 409);
  // Old sightings here (no longer current) go with the bookcase; the books themselves stay.
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM placements WHERE shelf_id IN (SELECT id FROM shelves WHERE bookcase_id = ?)').bind(id),
    c.env.DB.prepare('DELETE FROM shelves WHERE bookcase_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM bookcases WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

library.get('/bookcases/:id', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const bookcase = await first<{ id: number; name: string; room_id: number; room: string; shelf_count: number; notes: string | null; rules: string | null }>(
    db,
    'SELECT b.*, r.name AS room FROM bookcases b JOIN rooms r ON r.id = b.room_id WHERE b.id = ?',
    id,
  );
  if (!bookcase) return c.json({ error: 'not found' }, 404);
  const shelves = await all<{ id: number; idx: number; height_class: string; capacity_est: number | null }>(
    db,
    'SELECT id, idx, height_class, capacity_est FROM shelves WHERE bookcase_id = ? ORDER BY idx',
    id,
  );
  const items = await all<{
    placement_id: number; shelf_id: number; position: number | null; copy_id: number | null; match_state: string;
    confidence: string | null; read_title: string | null; bbox: string | null; photo_id: number | null;
    title: string | null; authors: string | null; cover_url: string | null; language: string | null; age_band: string | null;
  }>(
    db,
    `SELECT p.id AS placement_id, p.shelf_id, p.position, p.copy_id, p.match_state, p.confidence, p.read_title, p.bbox, p.photo_id,
            w.title, w.authors, ${COVER_COLS}, w.language, w.age_band
       FROM placements p JOIN shelves s ON s.id = p.shelf_id
       LEFT JOIN copies c ON c.id = p.copy_id LEFT JOIN works w ON w.id = c.work_id
      WHERE s.bookcase_id = ? AND p.current = 1 AND p.match_state != 'not_book'
      ORDER BY s.idx, p.position`,
    id,
  );
  const photos = await all<{ id: number; width: number; height: number; status: string; scope: string; part: string; created_at: string }>(
    db,
    'SELECT id, width, height, status, scope, part, created_at FROM photos WHERE bookcase_id = ? ORDER BY id DESC LIMIT 20',
    id,
  );
  return c.json({
    bookcase,
    photos: photos.map((p) => ({ ...p, scope: parseJson(p.scope, 'all') })),
    shelves: shelves.map((s) => ({
      ...s,
      items: items
        .filter((i) => i.shelf_id === s.id)
        .map((i) => ({ ...i, authors: parseJson<string[]>(i.authors, []), bbox: parseJson(i.bbox, null) })),
    })),
  });
});

/**
 * For shelves photographed in a left and a right part: merge books that both photos counted.
 * Runs automatically for new photos; this also cleans up books already in the catalog.
 */
library.post('/bookcases/:id/dedupe-halves', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const shelves = await all<{ shelf_id: number; idx: number; left_photo: number | null }>(
    db,
    `SELECT s.id AS shelf_id, s.idx,
            (SELECT ph.id FROM photos ph WHERE ph.bookcase_id = s.bookcase_id AND ph.part = 'left'
               AND EXISTS (SELECT 1 FROM placements x WHERE x.photo_id = ph.id AND x.shelf_id = s.id AND x.current = 1)
             ORDER BY ph.id DESC LIMIT 1) AS left_photo
       FROM shelves s WHERE s.bookcase_id = ?`,
    id,
  );
  let removed = 0;
  for (const s of shelves) {
    // Spines read twice where a photo's sections overlap, in every photo currently on this shelf…
    const photos = await all<{ photo_id: number }>(db, 'SELECT DISTINCT photo_id FROM placements WHERE shelf_id = ? AND current = 1 AND photo_id IS NOT NULL', s.shelf_id);
    for (const ph of photos) removed += await dedupeSections(c.env, ph.photo_id, s.idx, s.shelf_id, true);
    // …and books in both the left and right photo of a split shelf.
    if (s.left_photo) removed += await dedupeHalves(c.env, s.left_photo, id, 'left', s.idx, s.shelf_id, true);
  }
  if (removed) await recomputePositions(db, shelves.map((s) => s.shelf_id));
  return c.json({ removed });
});
