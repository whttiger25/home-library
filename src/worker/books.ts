// Creating/finding works and copies, and linking a placement to a book.
import { shelfOrderKey, type Part } from '../shared/overlap';
import { normalizeTitle, workKey } from '../shared/text';
import type { Candidate } from '../shared/types';
import { all, first, insertId, run } from './db';

/** SQL: photo `a` was taken after photo `b` (aliases of photos). Taken in the same second: the later one sent. */
export const takenAfter = (a: string, b: string) => `(${a}.created_at > ${b}.created_at OR (${a}.created_at = ${b}.created_at AND ${a}.id > ${b}.id))`;

/**
 * SQL: when a sighting was made: when its photo was taken, or for a book placed by hand, when it was
 * placed. (seen_at is when the photo was read, which can be much later.) `p` is the placements alias.
 */
const sightedAt = (p: string) =>
  `COALESCE(CASE WHEN ${p}.crop_id IS NOT NULL THEN (SELECT sx.created_at FROM photos sx WHERE sx.id = ${p}.photo_id) END, ${p}.seen_at)`;

export async function findOrCreateWork(db: D1Database, c: Candidate): Promise<{ id: number; created: boolean }> {
  const key = workKey(c.title, c.authors);
  const existing =
    (c.ol_key && (await first<{ id: number }>(db, 'SELECT id FROM works WHERE ol_key = ?', c.ol_key))) ||
    (c.gb_id && (await first<{ id: number }>(db, 'SELECT id FROM works WHERE gb_id = ?', c.gb_id))) ||
    (await first<{ id: number }>(db, 'SELECT id FROM works WHERE norm_key = ?', key)) ||
    (await sameTitleIgnoringMissingAuthor(db, c));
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
 * The duplicate check keys on title + first author's surname, so a spine without an author (or a
 * hand-entered book without one) used to look like a different book. When one side has no author
 * and exactly one book in the catalog has that title, it's the same book.
 */
async function sameTitleIgnoringMissingAuthor(db: D1Database, c: Candidate): Promise<{ id: number } | null> {
  if (c.ol_key || c.gb_id) return null; // database records carry their own identity
  const title = normalizeTitle(c.title);
  if (!title) return null;
  // Keys starting with "title|" ("}" is the character after "|"). Not LIKE: D1 refuses LIKE patterns
  // over 50 characters, so adding a book with a long title used to fail.
  const same = await all<{ id: number; norm_key: string }>(db, 'SELECT id, norm_key FROM works WHERE norm_key >= ? AND norm_key < ?', `${title}|`, `${title}}`);
  if (same.length !== 1) return null;
  const noAuthorHere = (c.authors ?? []).every((a) => !a.trim());
  const noAuthorThere = same[0].norm_key.endsWith('|');
  return noAuthorHere || noAuthorThere ? { id: same[0].id } : null;
}

/**
 * Link a placement to a work. On a rescan, reuse the copy that was previously seen on the same
 * bookcase, or one that has gone missing from elsewhere, so notes and ratings survive and
 * moved books are not duplicated. A book marked given away, missing or loaned, or on the wishlist, is
 * here after all: the mark is cleared, and kept on the sighting (back_from) for Changes.
 */
export async function linkPlacement(db: D1Database, placementId: number, workId: number): Promise<number | null> {
  const p = await first<{ id: number; shelf_id: number; photo_id: number | null; part: Part | null; current: number; match_state: string }>(
    db,
    'SELECT id, shelf_id, photo_id, part, current, match_state FROM placements WHERE id = ?',
    placementId,
  );
  if (!p) throw new Error(`placement ${placementId} not found`);
  // Only a sighting still waiting to be matched (or in review) is linked. Something else may have
  // settled it meanwhile, e.g. the duplicate check dropped it, or another job matched it.
  if (!p.current || !LINKABLE.includes(p.match_state)) return null;

  // A copy of this work last seen on the same bookcase by an older photo (still current there, or no
  // longer placed anywhere), not yet claimed by this photo.
  const reuse = await first<{ copy_id: number; old_id: number; old_current: number; old_retired: number | null; newer_photo: number | null }>(
    db,
    `SELECT old.copy_id AS copy_id, old.id AS old_id, old.current AS old_current, old.retired_by_photo AS old_retired,
            -- set when that sighting is from a photo taken after this one (an old photo, read late)
            (SELECT n.id FROM photos n JOIN photos me ON me.id = ?
              WHERE old.current = 1 AND old.crop_id IS NOT NULL AND n.id = old.photo_id AND ${takenAfter('n', 'me')}) AS newer_photo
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
      -- Prefer: the copy last seen on this very shelf; then one that isn't on any shelf right now
      -- (it went missing, or was taken from here); only then one still recorded on another shelf
      -- of this bookcase, which may well still be there (e.g. a second copy of the same book).
      -- A copy you gave away comes last: a book you still have is likelier.
      ORDER BY (old.shelf_id = ? AND old.current = 1) DESC, (c.status = 'given_away'), (old.current = 0) DESC, (old.shelf_id = ?) DESC, old.seen_at DESC
      LIMIT 1`,
    p.photo_id ?? -1,
    p.shelf_id,
    workId,
    p.photo_id ?? -1,
    p.photo_id ?? -1,
    p.shelf_id,
    p.part === 'left' ? 'right' : p.part === 'right' ? 'left' : '-',
    p.shelf_id,
    p.shelf_id,
  );

  // A newer photo has this book on another shelf: that's where it is. This sighting is only history.
  if (reuse?.newer_photo) {
    const settled = await run(
      db,
      `UPDATE placements SET copy_id = ?, match_state = 'matched', current = 0, retired_by_photo = ?
        WHERE id = ? AND current = 1 AND match_state IN (${LINKABLE.map((s) => `'${s}'`).join(', ')})`,
      reuse.copy_id,
      reuse.newer_photo,
      placementId,
    );
    return settled.meta.changes ? reuse.copy_id : null;
  }

  // Otherwise: a copy of this work that isn't on any shelf right now (moved from another bookcase,
  // or marked missing / loaned and now back). Most recently seen first.
  const moved = reuse
    ? null
    : await first<{ copy_id: number }>(
        db,
        `SELECT c.id AS copy_id FROM copies c
          WHERE c.work_id = ? AND c.status IN ('on_shelf', 'missing', 'loaned', 'wishlist')
            AND NOT EXISTS (SELECT 1 FROM placements x WHERE x.copy_id = c.id AND x.current = 1)
            AND NOT EXISTS (SELECT 1 FROM placements mine WHERE mine.photo_id = ? AND mine.copy_id = c.id)
          ORDER BY (SELECT MAX(seen_at) FROM placements y WHERE y.copy_id = c.id) DESC
          LIMIT 1`,
        workId,
        p.photo_id ?? -1,
      );

  let copyId: number;
  let retired: { id: number; was: number | null } | null = null; // the sighting this one takes over from
  let created = false;
  if (reuse) {
    copyId = reuse.copy_id;
    // Only one still current: a book already off the shelf (e.g. given away) must stay off it if this
    // photo is deleted.
    if (reuse.old_current) {
      retired = { id: reuse.old_id, was: reuse.old_retired };
      await run(db, 'UPDATE placements SET current = 0, retired_by_photo = COALESCE(retired_by_photo, ?) WHERE id = ?', p.photo_id, reuse.old_id);
    }
  } else if (moved) {
    copyId = moved.copy_id;
  } else {
    copyId = await insertId(db, 'INSERT INTO copies (work_id) VALUES (?)', workId);
    created = true;
  }
  // Claim the sighting only if it's still waiting; if it was settled in the meantime, undo.
  const claimed = await run(
    db,
    `UPDATE placements SET copy_id = ?, match_state = 'matched' WHERE id = ? AND current = 1 AND match_state IN (${LINKABLE.map((s) => `'${s}'`).join(', ')})`,
    copyId,
    placementId,
  );
  if (!claimed.meta.changes) {
    if (created) await run(db, 'DELETE FROM copies WHERE id = ? AND NOT EXISTS (SELECT 1 FROM placements x WHERE x.copy_id = copies.id)', copyId);
    if (retired) await run(db, 'UPDATE placements SET current = 1, retired_by_photo = ? WHERE id = ?', retired.was, retired.id);
    return null;
  }
  // Two match jobs running side by side can pick the same copy for two sightings (two copies of a
  // book in one photo, matched in different batches). The later sighting takes a copy of its own.
  const clash = await first<{ id: number }>(db, 'SELECT id FROM placements WHERE copy_id = ? AND current = 1 AND id < ? LIMIT 1', copyId, placementId);
  if (clash) {
    const own = await insertId(db, 'INSERT INTO copies (work_id) VALUES (?)', workId);
    await run(db, 'UPDATE placements SET copy_id = ? WHERE id = ?', own, placementId);
    // (The older sighting both jobs retired stays retired: the earlier job's sighting replaced it.)
    return own;
  }
  // Seen on a shelf, so it's here: loaned, missing or given away no longer, nor still to be bought.
  const c = await first<{ status: string; wishlist: number }>(db, 'SELECT status, wishlist FROM copies WHERE id = ?', copyId);
  const was = c && ['given_away', 'missing', 'loaned'].includes(c.status) ? c.status : c?.wishlist || c?.status === 'wishlist' ? 'wishlist' : null;
  if (was) {
    await db.batch([
      db.prepare("UPDATE copies SET status = 'on_shelf', wishlist = 0, loaned_to = NULL, loaned_at = NULL, updated_at = datetime('now') WHERE id = ?").bind(copyId),
      db.prepare('UPDATE placements SET back_from = ? WHERE id = ?').bind(was, placementId),
    ]);
  }
  return copyId;
}

/** A book marked given away or missing: it's no longer on its shelf. */
export async function takeOffShelf(db: D1Database, copyId: number): Promise<void> {
  const shelves = await all<{ shelf_id: number }>(db, 'SELECT DISTINCT shelf_id FROM placements WHERE copy_id = ? AND current = 1', copyId);
  await run(db, 'UPDATE placements SET current = 0 WHERE copy_id = ? AND current = 1', copyId);
  await recomputePositions(db, shelves.map((s) => s.shelf_id));
}

/**
 * "It's back" / "Found it": the book goes back to the place it was taken from, so a mark made by
 * mistake is easily undone. Not if a photo has shown that shelf without it since: then nobody knows
 * where it is until it's next seen.
 */
export async function putBackOnShelf(db: D1Database, copyId: number): Promise<void> {
  const last = await first<{ id: number; shelf_id: number; current: number; retired_by_photo: number | null; seen_since: number }>(
    db,
    `SELECT p.id, p.shelf_id, p.current, p.retired_by_photo,
            EXISTS (SELECT 1 FROM photos n JOIN photo_crops c ON c.photo_id = n.id AND c.shelf_idx = s.idx AND c.status = 'done'
                     WHERE n.bookcase_id = s.bookcase_id AND n.status = 'ready' AND n.id != COALESCE(p.photo_id, -1) AND n.created_at > ${sightedAt('p')}
                       AND (n.part = 'whole' OR COALESCE(p.part, 'whole') = 'whole' OR n.part = p.part)) AS seen_since
       FROM placements p JOIN shelves s ON s.id = p.shelf_id
      WHERE p.copy_id = ? AND p.match_state NOT IN ('not_book', 'duplicate')
      ORDER BY p.current DESC, ${sightedAt('p')} DESC, p.photo_id DESC, p.id DESC LIMIT 1`,
    copyId,
  );
  if (!last || last.current || last.retired_by_photo || last.seen_since) return;
  await run(db, 'UPDATE placements SET current = 1 WHERE id = ?', last.id);
  await recomputePositions(db, [last.shelf_id]);
}

/**
 * Recompute a work's duplicate-check key (title + first author's surname) from its current title
 * and authors, e.g. after they were edited, so rescans and catalog matching find it by its
 * corrected title.
 */
export async function refreshWorkKey(db: D1Database, workId: number): Promise<void> {
  const w = await first<{ title: string; authors: string }>(db, 'SELECT title, authors FROM works WHERE id = ?', workId);
  if (!w) return;
  let authors: string[] = [];
  try {
    authors = JSON.parse(w.authors) as string[];
  } catch {
    /* keep [] */
  }
  await run(db, 'UPDATE works SET norm_key = ? WHERE id = ?', workKey(w.title, authors), workId);
}

/**
 * SQL: does this copy have details of its own that deleting or merging it would lose? (Notes,
 * rating, read status, loan, owner, condition, value, give-away decision, wishlist, tags, or a
 * "No, I have two" answer.) `c` is the copies table's alias.
 */
export const hasPersonal = (c: string) =>
  `(${c}.notes IS NOT NULL OR ${c}.rating IS NOT NULL OR ${c}.read_status IS NOT NULL OR ${c}.loaned_to IS NOT NULL OR ${c}.owner IS NOT NULL
    OR ${c}.condition IS NOT NULL OR ${c}.est_value IS NOT NULL OR ${c}.giveaway IS NOT NULL OR COALESCE(${c}.wishlist, 0) = 1
    OR COALESCE(${c}.separate_copy, 0) = 1 OR COALESCE(${c}.tags, '[]') NOT IN ('[]', ''))`;

/** Sighting states that can still be linked to a copy. */
const LINKABLE = ['pending', 'review'];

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
