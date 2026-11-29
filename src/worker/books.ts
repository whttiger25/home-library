// Creating/finding works and copies, and linking a placement to a book.
import { shelfOrderKey, type Part } from '../shared/overlap';
import { workKey } from '../shared/text';
import type { Candidate } from '../shared/types';
import { all, first, insertId, run } from './db';

export async function findOrCreateWork(db: D1Database, c: Candidate): Promise<{ id: number; created: boolean }> {
  const key = workKey(c.title, c.authors);
  const existing =
    (c.ol_key && (await first<{ id: number }>(db, 'SELECT id FROM works WHERE ol_key = ?', c.ol_key))) ||
    (c.gb_id && (await first<{ id: number }>(db, 'SELECT id FROM works WHERE gb_id = ?', c.gb_id))) ||
    (await first<{ id: number }>(db, 'SELECT id FROM works WHERE norm_key = ?', key));
  if (existing) {
    // Fill gaps from the new candidate without overwriting user edits.
    await run(
      db,
      `UPDATE works SET
         isbn = COALESCE(isbn, ?), cover_url = COALESCE(cover_url, ?), publish_year = COALESCE(publish_year, ?),
         ol_key = COALESCE(ol_key, ?), gb_id = COALESCE(gb_id, ?), language = COALESCE(language, ?)
       WHERE id = ?`,
      c.isbn ?? null,
      c.cover_url ?? null,
      c.publish_year ?? null,
      c.ol_key ?? null,
      c.gb_id ?? null,
      c.language ?? null,
      existing.id,
    );
    return { id: existing.id, created: false };
  }
  const id = await insertId(
    db,
    `INSERT INTO works (title, subtitle, language, authors, series, isbn, cover_url, subjects, publish_year, page_count, ol_key, gb_id, norm_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.title,
    c.subtitle ?? null,
    c.language ?? null,
    JSON.stringify(c.authors ?? []),
    c.series ?? null,
    c.isbn ?? null,
    c.cover_url ?? null,
    JSON.stringify(c.subjects ?? []),
    c.publish_year ?? null,
    c.page_count ?? null,
    c.ol_key ?? null,
    c.gb_id ?? null,
    key,
  );
  return { id, created: true };
}

/**
 * Link a placement to a work. On a rescan, reuse the copy that was previously seen on the same
 * bookcase, or one that has gone missing from elsewhere, so notes and ratings survive and
 * moved books are not duplicated.
 */
export async function linkPlacement(db: D1Database, placementId: number, workId: number): Promise<number> {
  const p = await first<{ id: number; shelf_id: number; photo_id: number | null; part: Part | null }>(
    db,
    'SELECT id, shelf_id, photo_id, part FROM placements WHERE id = ?',
    placementId,
  );
  if (!p) throw new Error(`placement ${placementId} not found`);

  // A copy of this work last seen on the same bookcase by an older photo (still current there, or no
  // longer placed anywhere), not yet claimed by this photo.
  const reuse = await first<{ copy_id: number; old_id: number }>(
    db,
    `SELECT old.copy_id AS copy_id, old.id AS old_id
       FROM placements old
       JOIN copies c ON c.id = old.copy_id
       JOIN shelves s_old ON s_old.id = old.shelf_id
       JOIN shelves s_new ON s_new.id = ?
      WHERE c.work_id = ? AND s_old.bookcase_id = s_new.bookcase_id
        AND (old.current = 1 OR NOT EXISTS (SELECT 1 FROM placements x WHERE x.copy_id = old.copy_id AND x.current = 1))
        AND (old.photo_id IS NULL OR old.photo_id != ?)
        AND NOT EXISTS (SELECT 1 FROM placements mine WHERE mine.photo_id = ? AND mine.copy_id = old.copy_id)
        -- a book seen right now in the other part of this same shelf is a different book, not this one
        AND NOT (old.current = 1 AND old.shelf_id = ? AND old.part IS NOT NULL AND old.part = ?)
      ORDER BY old.current DESC, (old.shelf_id = ?) DESC, old.seen_at DESC
      LIMIT 1`,
    p.shelf_id,
    workId,
    p.photo_id ?? -1,
    p.photo_id ?? -1,
    p.shelf_id,
    p.part === 'left' ? 'right' : p.part === 'right' ? 'left' : '-',
    p.shelf_id,
  );

  // Otherwise: a copy of this work that isn't on any shelf right now (moved from another bookcase,
  // or marked missing / loaned and now back). Most recently seen first.
  const moved = reuse
    ? null
    : await first<{ copy_id: number }>(
        db,
        `SELECT c.id AS copy_id FROM copies c
          WHERE c.work_id = ? AND c.status IN ('on_shelf', 'missing', 'loaned')
            AND NOT EXISTS (SELECT 1 FROM placements x WHERE x.copy_id = c.id AND x.current = 1)
            AND NOT EXISTS (SELECT 1 FROM placements mine WHERE mine.photo_id = ? AND mine.copy_id = c.id)
          ORDER BY (SELECT MAX(seen_at) FROM placements y WHERE y.copy_id = c.id) DESC
          LIMIT 1`,
        workId,
        p.photo_id ?? -1,
      );

  let copyId: number;
  if (reuse) {
    copyId = reuse.copy_id;
    await run(db, 'UPDATE placements SET current = 0, retired_by_photo = COALESCE(retired_by_photo, ?) WHERE id = ?', p.photo_id, reuse.old_id);
  } else if (moved) {
    copyId = moved.copy_id;
  } else {
    copyId = await insertId(db, 'INSERT INTO copies (work_id) VALUES (?)', workId);
  }
  // Seen on a shelf, so it's here (a loaned or missing book has come back).
  await run(
    db,
    "UPDATE copies SET status = 'on_shelf', loaned_to = NULL, loaned_at = NULL, updated_at = datetime('now') WHERE id = ? AND status IN ('missing', 'loaned')",
    copyId,
  );
  await run(db, "UPDATE placements SET copy_id = ?, match_state = 'matched' WHERE id = ?", copyId, placementId);
  return copyId;
}

/** Recompute left-to-right positions of everything currently on the given shelves. */
export async function recomputePositions(db: D1Database, shelfIds: number[]): Promise<void> {
  for (const sid of shelfIds) {
    const rows = await all<{ id: number; bbox: string | null; position: number | null; part: Part | null }>(
      db,
      "SELECT id, bbox, position, part FROM placements WHERE shelf_id = ? AND current = 1 AND match_state NOT IN ('not_book', 'duplicate')",
      sid,
    );
    const withBox = rows
      .map((r) => {
        const b = r.bbox ? (JSON.parse(r.bbox) as { x: number; w: number }) : null;
        // Left part first, then right part; a whole-width photo spans both.
        return { id: r.id, key: b ? shelfOrderKey(r.part, b.x + b.w / 2) : 10 + (r.position ?? 0) };
      })
      .sort((a, b) => a.key - b.key);
    if (withBox.length === 0) continue;
    await db.batch(withBox.map((r, i) => db.prepare('UPDATE placements SET position = ? WHERE id = ?').bind(i + 1, r.id)));
  }
}
