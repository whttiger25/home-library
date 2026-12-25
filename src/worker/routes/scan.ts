// Scanning: parse the description, upload the photo, detect shelves, receive crops, start reading.
import { Hono } from 'hono';
import { z } from 'zod';
import { normalizeShelves, planCrops } from '../../shared/geometry';
import { isPart, type Part } from '../../shared/overlap';
import type { PhotoProgress } from '../../shared/types';
import { hasPersonal, recomputePositions } from '../books';
import { callClaude, imageBlock } from '../claude';
import { all, ensureShelves, first, inIds, insertId, jsonIds, parseJson, run } from '../db';
import type { Env } from '../env';
import { queueMatching, queueSections, resumeReading } from '../pipeline';
import { LayoutSchema, ParseScopeSchema, layoutPrompt, parseScopePrompt } from '../prompts';

export const scan = new Hono<{ Bindings: Env }>();

const baseUrl = (url: string) => new URL(url).origin;

scan.post('/scan/parse', async (c) => {
  const { description } = z.object({ description: z.string().trim().min(1).max(500) }).parse(await c.req.json());
  const rooms = await all<{ id: number; name: string }>(c.env.DB, 'SELECT id, name FROM rooms');
  const bookcases = await all<{ id: number; room_id: number; name: string }>(c.env.DB, 'SELECT id, room_id, name FROM bookcases');
  const lib = rooms.map((r) => ({ id: r.id, name: r.name, bookcases: bookcases.filter((b) => b.room_id === r.id).map(({ id, name }) => ({ id, name })) }));
  const prompt = parseScopePrompt(description, lib);
  const result = await callClaude(c.env, {
    purpose: 'parse_description',
    schema: ParseScopeSchema,
    system: prompt.system,
    content: [{ type: 'text', text: prompt.text }],
    effort: 'low',
    maxTokens: 4000,
  });
  // Never trust ids blindly: they must exist and belong together.
  const room = result.room_id ? rooms.find((r) => r.id === result.room_id) : undefined;
  const bc = result.bookcase_id ? bookcases.find((b) => b.id === result.bookcase_id && b.room_id === room?.id) : undefined;
  return c.json({
    ...result,
    room_id: room?.id ?? null,
    room_name: room?.name ?? result.room_name,
    bookcase_id: bc?.id ?? null,
    bookcase_name: bc?.name ?? result.bookcase_name,
    shelves: result.whole_bookcase ? [] : [...new Set(result.shelves.filter((s) => s >= 1))].sort((a, b) => a - b),
    part: result.part,
  });
});

/**
 * Insert a photo with an id that has never been used before. SQLite would otherwise hand a
 * deleted newest photo's id to the next one, and its stored images live under that id.
 */
async function insertPhoto(db: D1Database, bookcaseId: number, scope: string, part: Part, description: string | null, width: number, height: number): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await first<{ next: number }>(
      db,
      "SELECT MAX(COALESCE((SELECT MAX(id) FROM photos), 0), COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'last_photo_id'), 0)) + 1 AS next",
    );
    const id = row!.next;
    try {
      await db.batch([
        db
          .prepare("INSERT INTO photos (id, bookcase_id, scope, part, description, key_work, width, height, status) VALUES (?, ?, ?, ?, ?, '', ?, ?, 'uploaded')")
          .bind(id, bookcaseId, scope, part, description, width, height),
        db.prepare("INSERT INTO settings (key, value) VALUES ('last_photo_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(id)),
      ]);
      return id;
    } catch (e) {
      // Another upload took this id at the same moment: try the next one.
      if (attempt === 4) throw e;
    }
  }
  throw new Error('could not allocate a photo id');
}

async function resolveBookcase(db: D1Database, f: Record<string, string>): Promise<number> {
  let roomId = Number(f.room_id) || null;
  if (!roomId) {
    const name = (f.room_name ?? '').trim();
    if (!name) throw new Error('room is required');
    roomId = (await first<{ id: number }>(db, 'SELECT id FROM rooms WHERE name = ?', name))?.id ?? (await insertId(db, 'INSERT INTO rooms (name) VALUES (?)', name));
  }
  let bookcaseId = Number(f.bookcase_id) || null;
  if (bookcaseId) {
    const ok = await first(db, 'SELECT id FROM bookcases WHERE id = ? AND room_id = ?', bookcaseId, roomId);
    if (!ok) bookcaseId = null;
  }
  if (!bookcaseId) {
    const name = (f.bookcase_name ?? '').trim();
    if (!name) throw new Error('bookcase is required');
    bookcaseId =
      (await first<{ id: number }>(db, 'SELECT id FROM bookcases WHERE room_id = ? AND name = ?', roomId, name))?.id ??
      (await insertId(db, 'INSERT INTO bookcases (room_id, name) VALUES (?, ?)', roomId, name));
  }
  return bookcaseId;
}

scan.post('/photos', async (c) => {
  const form = await c.req.formData();
  const fields: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === 'string') fields[k] = v;
  const work = form.get('work');
  const original = form.get('original');
  if (!(work instanceof File)) return c.json({ error: 'work image missing' }, 400);
  const width = Number(fields.width);
  const height = Number(fields.height);
  if (!width || !height) return c.json({ error: 'width/height missing' }, 400);

  const bookcaseId = await resolveBookcase(c.env.DB, fields);
  const shelves = parseJson<number[]>(fields.shelves, []).filter((n) => Number.isInteger(n) && n >= 1);
  const scope = fields.whole === 'true' || shelves.length === 0 ? 'all' : shelves;

  const part: Part = isPart(fields.part) ? fields.part : 'whole';
  const id = await insertPhoto(c.env.DB, bookcaseId, JSON.stringify(scope), part, fields.description ?? null, width, height);
  const keyWork = `photos/${id}/work.jpg`;
  await c.env.PHOTOS.put(keyWork, work.stream(), { httpMetadata: { contentType: 'image/jpeg' } });
  let keyOriginal: string | null = null;
  if (original instanceof File && original.size > 0) {
    keyOriginal = `photos/${id}/original${original.type === 'image/png' ? '.png' : '.jpg'}`;
    await c.env.PHOTOS.put(keyOriginal, original.stream(), { httpMetadata: { contentType: original.type || 'image/jpeg' } });
  }
  await run(c.env.DB, 'UPDATE photos SET key_work = ?, key_original = ? WHERE id = ?', keyWork, keyOriginal, id);
  return c.json({ id, bookcase_id: bookcaseId });
});

scan.post('/photos/:id/layout', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const photo = await first<{
    id: number; bookcase_id: number; scope: string; part: string; key_work: string; width: number; height: number; status: string; description: string | null;
  }>(db, 'SELECT * FROM photos WHERE id = ?', id);
  if (!photo) return c.json({ error: 'not found' }, 404);
  if (photo.status !== 'uploaded' && photo.status !== 'layout_done') return c.json({ error: `photo is already ${photo.status}` }, 409);

  const bc = await first<{ name: string; room: string }>(
    db,
    'SELECT b.name, r.name AS room FROM bookcases b JOIN rooms r ON r.id = b.room_id WHERE b.id = ?',
    photo.bookcase_id,
  );
  const scope = parseJson<'all' | number[]>(photo.scope, 'all');
  const scopeText =
    scope === 'all'
      ? `the whole of "${bc?.name}" in "${bc?.room}". Return every shelf row.`
      : `only shelf ${scope.join(', ')} (counted from the top) of "${bc?.name}" in "${bc?.room}". Return only ${scope.length === 1 ? 'that shelf row' : `those ${scope.length} shelf rows`}, ignoring partial rows of other shelves at the image edges.`;

  const partText =
    photo.part === 'left' || photo.part === 'right'
      ? ` The photo shows only the ${photo.part} part of the shelf width; the rest is in another photo. Rows will run off the ${photo.part === 'left' ? 'right' : 'left'} edge of the image — that is expected.`
      : '';
  const prompt = layoutPrompt(photo.width, photo.height, `${scopeText}${partText}${photo.description ? ` (their words: "${photo.description}")` : ''}`);
  const layout = await callClaude(c.env, {
    purpose: 'layout',
    schema: LayoutSchema,
    system: prompt.system,
    content: [await imageBlock(c.env, baseUrl(c.req.url), photo.key_work), { type: 'text', text: prompt.text }],
    effort: 'medium',
    maxTokens: 8000,
  });
  if (layout.shelves.length === 0) {
    await run(db, "UPDATE photos SET status = 'failed', error = ?, layout = ? WHERE id = ?", 'No shelves with books found in this photo', JSON.stringify(layout), id);
    return c.json({ error: 'No shelves with books were found in this photo. Try again closer, with less glare.' }, 422);
  }

  const indexes = scope === 'all' ? layout.shelves.map((_, i) => i + 1) : scope;
  const regions = normalizeShelves(layout.shelves, photo.width, photo.height, indexes);
  await ensureShelves(db, photo.bookcase_id, Math.max(...regions.map((r) => r.idx)));

  // Crop plan is expressed in normalized coordinates; the phone crops its full-resolution original.
  const origW = Number(c.req.query('orig_w')) || photo.width;
  const origH = Number(c.req.query('orig_h')) || photo.height;
  const plans = planCrops(regions, origW, origH);

  await run(db, 'DELETE FROM photo_crops WHERE photo_id = ?', id);
  const crops = [];
  for (const p of plans) {
    const cropId = await insertId(
      db,
      'INSERT INTO photo_crops (photo_id, shelf_idx, seg, x, y, w, h, own_x0, own_x1) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, p.shelf_idx, p.seg, p.x, p.y, p.w, p.h, p.own_x0, p.own_x1,
    );
    crops.push({ id: cropId, ...p });
  }
  await run(db, "UPDATE photos SET status = 'layout_done', layout = ?, error = NULL, updated_at = datetime('now') WHERE id = ?", JSON.stringify(layout), id);
  return c.json({ crops, quality: layout.photo_quality, quality_notes: layout.quality_notes, shelves: regions });
});

scan.put('/photos/:id/crops/:cropId', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const cropId = Number(c.req.param('cropId'));
  const w = Number(c.req.query('w'));
  const h = Number(c.req.query('h'));
  if (!w || !h) return c.json({ error: 'w/h missing' }, 400);
  const crop = await first<{ status: string; photo_status: string }>(
    db,
    'SELECT c.status, p.status AS photo_status FROM photo_crops c JOIN photos p ON p.id = c.photo_id WHERE c.id = ? AND c.photo_id = ?',
    cropId,
    id,
  );
  if (!crop) return c.json({ error: 'not found' }, 404);
  // Sent again after reading began (the phone missed our reply): it's already here, and resetting it
  // would leave the photo waiting for a section nobody is reading.
  if (crop.photo_status !== 'layout_done') return c.json({ ok: true });
  const key = `photos/${id}/crop-${cropId}.jpg`;
  await c.env.PHOTOS.put(key, c.req.raw.body!, { httpMetadata: { contentType: 'image/jpeg' } });
  await run(db, "UPDATE photo_crops SET key = ?, px_w = ?, px_h = ?, status = 'uploaded' WHERE id = ?", key, w, h, cropId);

  const left = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM photo_crops WHERE photo_id = ? AND status = 'planned'", id);
  if ((left?.n ?? 0) === 0) {
    // Exactly one request flips the photo to 'reading' and enqueues the work.
    const flipped = await run(db, "UPDATE photos SET status = 'reading', updated_at = datetime('now') WHERE id = ? AND status = 'layout_done'", id);
    if (flipped.meta.changes > 0) {
      const toRead = await all<{ id: number }>(db, "SELECT id FROM photo_crops WHERE photo_id = ? AND status = 'uploaded'", id);
      try {
        await queueSections(c.env, toRead.map((r) => r.id), baseUrl(c.req.url));
      } catch (e) {
        // Not queued: step back, so the phone's next try starts the reading.
        await run(db, "UPDATE photos SET status = 'layout_done' WHERE id = ? AND status = 'reading'", id);
        throw e;
      }
    }
  }
  return c.json({ ok: true });
});

/**
 * SQL: a photo (alias p) still "reading" though nothing has happened for 20 minutes, e.g. a job was
 * lost. A section takes a minute or two to read, so the app then offers Retry.
 */
const STALLED = `p.status = 'reading' AND p.updated_at < datetime('now', '-20 minutes')
      AND NOT EXISTS (SELECT 1 FROM placements a WHERE a.photo_id = p.id AND a.seen_at >= datetime('now', '-20 minutes'))`;

const PROGRESS_SQL = `
  SELECT p.id, p.bookcase_id, b.name AS bookcase, r.name AS room, p.description, p.status, p.error, p.width, p.height, p.created_at, p.part,
    (SELECT COUNT(*) FROM photo_crops WHERE photo_id = p.id) AS crops_total,
    (SELECT COUNT(*) FROM photo_crops WHERE photo_id = p.id AND status != 'planned') AS crops_uploaded,
    (SELECT COUNT(*) FROM photo_crops WHERE photo_id = p.id AND status IN ('done','failed')) AS crops_done,
    (SELECT COUNT(*) FROM placements WHERE photo_id = p.id AND crop_id IS NOT NULL AND match_state NOT IN ('not_book', 'duplicate')) AS spines,
    (SELECT COUNT(*) FROM placements WHERE photo_id = p.id AND match_state = 'duplicate') AS duplicates,
    (SELECT COUNT(*) FROM placements WHERE photo_id = p.id AND crop_id IS NOT NULL AND match_state = 'matched') AS matched,
    (SELECT COUNT(*) FROM placements WHERE photo_id = p.id AND match_state = 'review') AS review,
    (SELECT COUNT(*) FROM placements WHERE photo_id = p.id AND match_state = 'pending' AND current = 1) AS pending,
    (SELECT COUNT(*) FROM placements WHERE retired_by_photo = p.id) AS replaced,
    (${STALLED}) AS stalled
  FROM photos p JOIN bookcases b ON b.id = p.bookcase_id JOIN rooms r ON r.id = b.room_id`;

scan.get('/photos', async (c) => {
  const limit = Math.min(Number(c.req.query('limit')) || 20, 100);
  const rows = await all<PhotoProgress>(c.env.DB, `${PROGRESS_SQL} ORDER BY p.id DESC LIMIT ?`, limit);
  return c.json({ photos: rows });
});

scan.get('/photos/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const photo = await first<PhotoProgress & { scope: string }>(c.env.DB, `${PROGRESS_SQL.replace('p.created_at,', 'p.created_at, p.scope,')} WHERE p.id = ?`, id);
  if (!photo) return c.json({ error: 'not found' }, 404);
  const crops = await all(c.env.DB, 'SELECT id, shelf_idx, seg, x, y, w, h, status, error FROM photo_crops WHERE photo_id = ? ORDER BY shelf_idx, seg', id);
  const keys = await first<{ key_work: string; key_original: string | null }>(c.env.DB, 'SELECT key_work, key_original FROM photos WHERE id = ?', id);
  return c.json({ photo: { ...photo, scope: parseJson(photo.scope, 'all') }, crops, keys });
});

/** Retry a photo: re-run failed crops, pick up one that got stuck, or tell the app to redo the layout step. */
scan.post('/photos/:id/retry', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const photo = await first<{ status: string; stalled: number }>(db, `SELECT p.status, (${STALLED}) AS stalled FROM photos p WHERE p.id = ?`, id);
  if (!photo) return c.json({ error: 'not found' }, 404);
  const crops = await all<{ id: number; status: string; key: string | null }>(db, 'SELECT id, status, key FROM photo_crops WHERE photo_id = ?', id);
  const failed = crops.filter((x) => x.status === 'failed' && x.key);
  if (crops.length === 0 || crops.some((x) => x.status === 'planned')) {
    await run(db, "UPDATE photos SET status = 'uploaded', error = NULL WHERE id = ?", id);
    return c.json({ next: 'layout' });
  }
  if (failed.length === 0 && !photo.stalled) return c.json({ next: 'none' });
  await run(db, `UPDATE photo_crops SET status = 'uploaded', error = NULL WHERE ${inIds('id')}`, jsonIds(failed.map((f) => f.id)));
  await run(db, "UPDATE photos SET status = 'reading', error = NULL, updated_at = datetime('now') WHERE id = ?", id);
  if (photo.stalled) await resumeReading(c.env, id, baseUrl(c.req.url)); // the failed sections too
  else await queueSections(c.env, failed.map((f) => f.id), baseUrl(c.req.url));
  return c.json({ next: 'reading' });
});

/** Delete a photo and everything it added (e.g. wrong bookcase chosen). */
scan.delete('/photos/:id', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const copies = await all<{ copy_id: number }>(db, 'SELECT DISTINCT copy_id FROM placements WHERE photo_id = ? AND copy_id IS NOT NULL', id);
  const shelves = await all<{ shelf_id: number }>(db, 'SELECT DISTINCT shelf_id FROM placements WHERE photo_id = ? OR retired_by_photo = ?', id, id);
  // Spines this photo replaced before they were matched: they go back in the queue below.
  const unmatched = (await all<{ id: number }>(db, "SELECT id FROM placements WHERE retired_by_photo = ? AND match_state = 'pending'", id)).map((r) => r.id);
  await db.batch([
    db.prepare('DELETE FROM comparison_runs WHERE comparison_id IN (SELECT id FROM comparisons WHERE photo_id = ?)').bind(id),
    db.prepare('DELETE FROM comparisons WHERE photo_id = ?').bind(id),
    db.prepare('DELETE FROM review_items WHERE photo_id = ?').bind(id),
    db.prepare('DELETE FROM placements WHERE photo_id = ? AND crop_id IS NOT NULL').bind(id),
    // Hand-added books only borrowed this photo for their highlight; keep them, drop the marker.
    db.prepare('UPDATE placements SET photo_id = NULL, bbox = NULL WHERE photo_id = ?').bind(id),
    // Spines that were waiting for review when this photo replaced them are waiting again.
    db
      .prepare(
        `UPDATE review_items SET state = 'open', resolution = NULL, resolved_at = NULL
          WHERE state = 'resolved' AND resolution = 'superseded by a newer photo'
            AND placement_id IN (SELECT id FROM placements WHERE retired_by_photo = ? AND match_state = 'review')`,
      )
      .bind(id),
    // Undo what this photo replaced: earlier sightings become current again, unless the book has
    // since been seen somewhere else (e.g. moved to another bookcase).
    db
      .prepare(
        `UPDATE placements SET current = 1, retired_by_photo = NULL
          WHERE retired_by_photo = ?
            AND (copy_id IS NULL OR NOT EXISTS (SELECT 1 FROM placements x WHERE x.copy_id = placements.copy_id AND x.current = 1))`,
      )
      .bind(id),
    db.prepare('UPDATE placements SET retired_by_photo = NULL WHERE retired_by_photo = ?').bind(id),
    db.prepare('DELETE FROM photo_crops WHERE photo_id = ?').bind(id),
    db.prepare('DELETE FROM photos WHERE id = ?').bind(id),
  ]);
  // Remove copies that now have no sighting at all and no personal data, then unused works.
  for (const { copy_id } of copies) {
    await run(
      db,
      `DELETE FROM copies WHERE id = ? AND NOT EXISTS (SELECT 1 FROM placements WHERE copy_id = copies.id)
         AND NOT ${hasPersonal('copies')}`,
      copy_id,
    );
  }
  await run(db, 'DELETE FROM works WHERE NOT EXISTS (SELECT 1 FROM copies WHERE work_id = works.id)');
  await recomputePositions(db, shelves.map((s) => s.shelf_id));
  if (unmatched.length) await queueMatching(c.env, unmatched);
  const listed = await c.env.PHOTOS.list({ prefix: `photos/${id}/` });
  if (listed.objects.length) await c.env.PHOTOS.delete(listed.objects.map((o) => o.key));
  return c.json({ ok: true });
});
