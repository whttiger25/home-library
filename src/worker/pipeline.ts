// Background jobs: read a shelf crop -> match each spine to book data -> classify new books.
import { cropBoxToPhoto, ownsBox } from '../shared/geometry';
import { alignHalves, otherHalf, sectionDuplicates, type Part } from '../shared/overlap';
import type { Candidate } from '../shared/types';
import { findOrCreateWork, hasPersonal, linkPlacement, recomputePositions, takenAfter } from './books';
import { backupTable } from './backup';
import { copyCovers, kickCovers, searchCovers } from './covers';
import { AiNotConfiguredError, BudgetExceededError, callClaude, callClaudeDetailed, imageBlock } from './claude';
import type { Reading } from '../shared/compare';
import { isSpinePromptId, parseVariant, SPINE_PROMPT_SETTING } from '../shared/models';
import { maybeFinishComparison } from './routes/compare';
import { all, first, getSetting, inIds, insertId, jsonIds, parseJson, run } from './db';
import type { Env, Job } from './env';
import { findCandidates, shouldAutoAccept } from './metadata';
import { ClassifySchema, SpinesSchema, classifyPrompt, readShelfPrompt } from './prompts';
import { catalogAutoMatch, catalogCandidates } from './catalog';

const MATCH_BATCH = 6; // keeps each job well under the Worker subrequest limit
const CLASSIFY_BATCH = 20;

export async function handleJob(env: Env, job: Job): Promise<void> {
  switch (job.type) {
    case 'read_crop':
      return readCrop(env, job.cropId, job.baseUrl);
    case 'match':
      await matchPlacements(env, job.placementIds);
      return kickCovers(env);
    case 'classify':
      return classifyWorks(env, job.workIds);
    case 'compare_crop':
      return compareCrop(env, job.runId, job.baseUrl);
    case 'relookup':
      await relookup(env, job.reviewIds);
      return kickCovers(env);
    case 'covers':
      await copyCovers(env);
      return;
    case 'cover_search':
      await searchCovers(env);
      return;
    case 'backup_table':
      return backupTable(env, job.stamp, job.table);
  }
}

/**
 * Search the book databases again for open review items (e.g. after the lookup improved).
 * Clearly read spines that now match well are added and leave the queue; the rest get fresh
 * suggestions.
 */
async function relookup(env: Env, reviewIds: number[]): Promise<void> {
  const newWorks: number[] = [];
  const failed = await eachSpine(reviewIds, async (rid) => {
    const item = await first<{
      id: number; state: string; placement_id: number; confidence: string; match_state: string; current: number;
      read_title: string | null; read_author: string | null; read_language: string | null; read_notes: string | null;
    }>(
      env.DB,
      `SELECT ri.id, ri.state, ri.placement_id, p.confidence, p.match_state, p.current, p.read_title, p.read_author, p.read_language, p.read_notes
         FROM review_items ri JOIN placements p ON p.id = ri.placement_id WHERE ri.id = ?`,
      rid,
    );
    if (!item || item.state === 'resolved' || item.match_state !== 'review' || !item.current || !item.read_title?.trim()) return;
    const mine = await catalogCandidates(env.DB, { title: item.read_title, author: item.read_author, language: item.read_language });
    const known = catalogAutoMatch(item.confidence, { title: item.read_title, author: item.read_author }, mine);
    if (known) {
      if ((await linkPlacement(env.DB, item.placement_id, known.work_id)) != null)
        await run(env.DB, "UPDATE review_items SET state = 'resolved', resolution = ?, resolved_at = datetime('now') WHERE id = ? AND state != 'resolved'", `matched your catalog: ${known.title}`, rid);
      return;
    }
    const candidates = await findCandidates({ title: item.read_title, author: item.read_author, language: item.read_language });
    const best = candidates[0];
    if (best && shouldAutoAccept(item.confidence, { title: item.read_title, author: item.read_author }, best)) {
      const read = readAsCandidate(item);
      const w = await findOrCreateWork(env.DB, { ...best, series: best.series ?? read.series, language: item.read_language ?? best.language });
      if ((await linkPlacement(env.DB, item.placement_id, w.id)) != null)
        await run(env.DB, "UPDATE review_items SET state = 'resolved', resolution = ?, resolved_at = datetime('now') WHERE id = ? AND state != 'resolved'", `matched on re-lookup: ${best.title}`, rid);
      if (w.created) newWorks.push(w.id);
    } else {
      await run(env.DB, 'UPDATE review_items SET candidates = ? WHERE id = ?', JSON.stringify([readAsCandidate(item), ...mine, ...candidates].slice(0, 5)), rid);
    }
  });
  for (let i = 0; i < newWorks.length; i += CLASSIFY_BATCH) {
    await env.JOBS.send({ type: 'classify', workIds: newWorks.slice(i, i + CLASSIFY_BATCH) });
  }
  if (failed) throw failed;
}

/**
 * Run a step for each spine in a job. One that fails doesn't stop the others: the first error is
 * returned, for the caller to throw once the rest is saved, so the job is retried for what's left.
 */
async function eachSpine(ids: number[], step: (id: number) => Promise<void>): Promise<Error | null> {
  let failed: Error | null = null;
  for (const id of ids) {
    try {
      await step(id);
    } catch (e) {
      failed ??= e instanceof Error ? e : new Error(String(e));
    }
  }
  return failed;
}

/**
 * Queue classification for books that never got it (a match job that failed partway, a classify
 * job that failed for good, or Claude leaving a book out). Run by the weekly job; capped so one
 * run stays small.
 */
export async function classifyUnclassified(env: Env, max = 200): Promise<number> {
  const ids = (await all<{ id: number }>(env.DB, 'SELECT id FROM works WHERE classified = 0 ORDER BY id LIMIT ?', max)).map((r) => r.id);
  for (let i = 0; i < ids.length; i += CLASSIFY_BATCH) await env.JOBS.send({ type: 'classify', workIds: ids.slice(i, i + CLASSIFY_BATCH) });
  return ids.length;
}

/**
 * Put a photo's unfinished work back in the queue: sections not read yet and books not matched yet.
 * For a photo stuck part-way because a job was lost (a job skips anything already done, so nothing
 * is read or added twice).
 */
export async function resumeReading(env: Env, photoId: number, baseUrl: string): Promise<void> {
  const unread = await all<{ id: number }>(env.DB, "SELECT id FROM photo_crops WHERE photo_id = ? AND status = 'uploaded' AND key IS NOT NULL", photoId);
  await queueSections(env, unread.map((r) => r.id), baseUrl);
  await matchPhoto(env, photoId);
  await maybeFinishPhoto(env, photoId);
}

// ---------------------------------------------------------------- several photos of the same shelf

/**
 * SQL: a photo still "reading" though nothing has happened for 20 minutes, e.g. a job was lost. A
 * section takes a minute or two to read, so the app then offers Retry. `p` is the photos alias.
 */
export const stalled = (p: string) => `(${p}.status = 'reading' AND ${p}.updated_at < datetime('now', '-20 minutes')
      AND NOT EXISTS (SELECT 1 FROM placements a WHERE a.photo_id = ${p}.id AND a.seen_at >= datetime('now', '-20 minutes')))`;

/** SQL: photos p and q show some of the same shelf. (A left part and a right part don't.) */
const SAME_SHELF = `q.bookcase_id = p.bookcase_id AND q.id != p.id AND (q.part = 'whole' OR p.part = 'whole' OR q.part = p.part)
      AND EXISTS (SELECT 1 FROM photo_crops m JOIN photo_crops t ON t.shelf_idx = m.shelf_idx WHERE m.photo_id = p.id AND t.photo_id = q.id)`;

/**
 * SQL: photo p has to wait for another photo of the same shelf that began reading before it. Books
 * are matched one photo at a time: side by side, neither would see the books the other is adding,
 * and each would add its own. One that has stalled holds nobody up.
 */
export const waiting = `(p.status = 'reading' AND EXISTS (SELECT 1 FROM photos q WHERE ${SAME_SHELF} AND q.status = 'reading'
      AND (q.updated_at < p.updated_at OR (q.updated_at = p.updated_at AND q.id < p.id)) AND NOT ${stalled('q')}))`;

/** SQL: `n` is a photo taken after photo p that has read shelf section `c` of the same bookcase. */
const READ_SINCE = `JOIN photos n ON n.bookcase_id = p.bookcase_id AND n.status = 'ready' AND n.id != p.id
        AND ${takenAfter('n', 'p')}
      JOIN photo_crops c ON c.photo_id = n.id AND c.status = 'done'`;

/** SQL: the sightings a photo of this part of a shelf replaces: the same part, or that side of a whole-width photo. */
function inPart(part: Part): string {
  const centre = "(json_extract(bbox, '$.x') + json_extract(bbox, '$.w') / 2)";
  if (part === 'left') return ` AND (part = 'left' OR (COALESCE(part, 'whole') = 'whole' AND bbox IS NOT NULL AND ${centre} < 0.5))`;
  if (part === 'right') return ` AND (part = 'right' OR (COALESCE(part, 'whole') = 'whole' AND bbox IS NOT NULL AND ${centre} >= 0.5))`;
  return '';
}

/** Shelves (1 = top) this photo needn't be read for: a photo taken after it has already shown them. */
export async function shelvesReadSince(db: D1Database, photoId: number): Promise<Set<number>> {
  const rows = await all<{ shelf_idx: number }>(
    db,
    `SELECT DISTINCT c.shelf_idx FROM photos p ${READ_SINCE} WHERE p.id = ? AND (n.part = 'whole' OR n.part = p.part)`,
    photoId,
  );
  return new Set(rows.map((r) => r.shelf_idx));
}

/**
 * Leave the books of an older photo, read late, to the photos taken after it: its spines on those
 * shelves are kept as replaced by the newer photo, and never matched. (Deleting the newer photo
 * brings them back.)
 */
async function yieldToNewer(env: Env, photoId: number): Promise<void> {
  const newer = await all<{ id: number; part: Part; shelf_id: number }>(
    env.DB,
    `SELECT DISTINCT n.id, n.part, s.id AS shelf_id FROM photos p ${READ_SINCE}
       JOIN shelves s ON s.bookcase_id = p.bookcase_id AND s.idx = c.shelf_idx
      WHERE p.id = ? ORDER BY n.created_at DESC, n.id DESC`,
    photoId,
  );
  const changed = new Set<number>();
  for (const n of newer) {
    const r = await run(
      env.DB,
      `UPDATE placements SET current = 0, retired_by_photo = ?
        WHERE photo_id = ? AND shelf_id = ? AND crop_id IS NOT NULL AND current = 1 AND match_state IN ('pending', 'not_book')${inPart(n.part)}`,
      n.id,
      photoId,
      n.shelf_id,
    );
    if (r.meta.changes) changed.add(n.shelf_id);
  }
  if (changed.size) await recomputePositions(env.DB, [...changed]);
}

/**
 * Queue a photo's waiting spines for matching (or one section's), unless another photo of the same
 * shelf has to finish first; that one calls back here when it does (see startWaiting).
 */
async function matchPhoto(env: Env, photoId: number, cropId?: number): Promise<void> {
  const p = await first<{ waiting: number }>(env.DB, `SELECT ${waiting} AS waiting FROM photos p WHERE p.id = ?`, photoId);
  if (!p || p.waiting) return;
  await yieldToNewer(env, photoId);
  const spines = await all<{ id: number }>(
    env.DB,
    `SELECT id FROM placements WHERE ${cropId == null ? 'photo_id' : 'crop_id'} = ? AND current = 1 AND match_state = 'pending'`,
    cropId ?? photoId,
  );
  await queueMatching(env, spines.map((s) => s.id));
}

/** Photos being read that show some of the same shelf as this one, the first to begin first. */
export async function readingSameShelf(db: D1Database, photoId: number): Promise<number[]> {
  return (await all<{ id: number }>(db, `SELECT q.id FROM photos p JOIN photos q ON ${SAME_SHELF} WHERE p.id = ? AND q.status = 'reading' ORDER BY q.updated_at, q.id`, photoId)).map((r) => r.id);
}

/** A photo is out of the way (finished, deleted, or sent to the back): match those that waited for it. */
export async function startWaiting(env: Env, photoIds: number[]): Promise<void> {
  for (const id of photoIds) {
    await matchPhoto(env, id);
    await maybeFinishPhoto(env, id); // nothing may be left to match
  }
}

/** Queue shelf sections for reading. (A queue takes at most 100 messages at once.) */
export async function queueSections(env: Env, cropIds: number[], baseUrl: string): Promise<void> {
  for (let i = 0; i < cropIds.length; i += 100) {
    await env.JOBS.sendBatch(cropIds.slice(i, i + 100).map((cropId) => ({ body: { type: 'read_crop' as const, cropId, baseUrl } })));
  }
}

/** Queue spines for matching to books. */
export async function queueMatching(env: Env, placementIds: number[]): Promise<void> {
  for (let i = 0; i < placementIds.length; i += MATCH_BATCH) {
    await env.JOBS.send({ type: 'match', placementIds: placementIds.slice(i, i + MATCH_BATCH) });
  }
}

/** Errors that retrying will not fix. */
export function isPermanent(e: unknown): boolean {
  return e instanceof AiNotConfiguredError || e instanceof BudgetExceededError;
}

/** Called when a job has failed for good: record it so the photo doesn't wait forever. */
export async function failJob(env: Env, job: Job, error: string): Promise<void> {
  if (job.type === 'read_crop') {
    await run(env.DB, "UPDATE photo_crops SET status = 'failed', error = ? WHERE id = ?", error, job.cropId);
    const c = await first<{ photo_id: number; shelf_idx: number; bookcase_id: number; part: Part }>(
      env.DB,
      'SELECT pc.photo_id, pc.shelf_idx, ph.bookcase_id, ph.part FROM photo_crops pc JOIN photos ph ON ph.id = pc.photo_id WHERE pc.id = ?',
      job.cropId,
    );
    // The shelf's other sections may all be read now: run its duplicate checks, then finish.
    if (c) await afterSectionRead(env, { id: c.photo_id, bookcase_id: c.bookcase_id, part: c.part }, c.shelf_idx, null);
  } else if (job.type === 'match') {
    for (const id of job.placementIds) {
      await sendToReview(env, id, `Lookup failed: ${error}`, []);
    }
    // These may have been the last ones the photo was waiting for.
    const photos = await all<{ photo_id: number }>(
      env.DB,
      `SELECT DISTINCT photo_id FROM placements WHERE photo_id IS NOT NULL AND ${inIds('id')}`,
      jsonIds(job.placementIds),
    );
    for (const p of photos) await maybeFinishPhoto(env, p.photo_id);
  } else if (job.type === 'backup_table') {
    // The run never completes, so the last backup time doesn't move and the app's 8-day warning shows.
    console.error(`backup ${job.stamp}: saving ${job.table} failed for good: ${error}`);
  } else if (job.type === 'compare_crop') {
    await run(env.DB, "UPDATE comparison_runs SET status = 'failed', error = ? WHERE id = ?", error, job.runId);
    const r = await first<{ comparison_id: number }>(env.DB, 'SELECT comparison_id FROM comparison_runs WHERE id = ?', job.runId);
    if (r) await maybeFinishComparison(env, r.comparison_id);
  }
}

// ---------------------------------------------------------------- model comparison

/** Read one shelf section with one model for a comparison. Results are stored, the catalog is untouched. */
async function compareCrop(env: Env, runId: number, baseUrl: string): Promise<void> {
  const r = await first<{
    comparison_id: number; model: string; status: string; shelf_idx: number; key: string;
    x: number; y: number; w: number; h: number; own_x0: number; own_x1: number; px_w: number; px_h: number;
  }>(
    env.DB,
    `SELECT cr.comparison_id, cr.model, cr.status, c.shelf_idx, c.key, c.x, c.y, c.w, c.h, c.own_x0, c.own_x1, c.px_w, c.px_h
       FROM comparison_runs cr JOIN photo_crops c ON c.id = cr.crop_id WHERE cr.id = ?`,
    runId,
  );
  if (!r) return;
  // Already read (a retry, or the job delivered twice): it may only be the finishing that failed.
  if (r.status !== 'queued') return maybeFinishComparison(env, r.comparison_id);
  const variant = parseVariant(r.model);
  if (!variant) throw new Error(`unknown model: ${r.model}`);
  const prompt = readShelfPrompt(r.px_w, r.px_h, variant.prompt);
  const res = await callClaudeDetailed(env, {
    purpose: 'read_shelf',
    model: variant.model,
    usageLabel: 'compare',
    schema: SpinesSchema,
    system: prompt.system,
    content: [await imageBlock(env, baseUrl, r.key), { type: 'text', text: prompt.text }],
    effort: 'high',
    maxTokens: 32000,
  });
  const readings: Reading[] = [];
  for (const s of res.data.spines) {
    if (s.w <= 0 || s.h <= 0) continue;
    const bbox = cropBoxToPhoto(s, r, r.px_w, r.px_h);
    if (!ownsBox(bbox, r)) continue;
    readings.push({ shelf: r.shelf_idx, bbox, title: s.title, author: s.author, confidence: s.confidence, is_book: s.is_book });
  }
  await run(
    env.DB,
    "UPDATE comparison_runs SET status = 'done', spines = ?, input_tokens = ?, output_tokens = ?, cost_usd = ?, ms = ?, error = NULL WHERE id = ?",
    JSON.stringify(readings),
    res.inputTokens,
    res.outputTokens,
    res.costUsd,
    res.ms,
    runId,
  );
  await maybeFinishComparison(env, r.comparison_id);
}

// ---------------------------------------------------------------- read

async function readCrop(env: Env, cropId: number, baseUrl: string): Promise<void> {
  const crop = await first<{
    id: number; photo_id: number; shelf_idx: number; x: number; y: number; w: number; h: number;
    own_x0: number; own_x1: number; px_w: number; px_h: number; key: string; status: string;
  }>(env.DB, 'SELECT * FROM photo_crops WHERE id = ?', cropId);
  if (!crop) return;
  const photo = await first<{ id: number; bookcase_id: number; part: Part }>(env.DB, 'SELECT id, bookcase_id, part FROM photos WHERE id = ?', crop.photo_id);
  if (!photo) return;
  if (crop.status === 'done') {
    // Already read (a retry, or the job delivered twice): make sure what follows reading happened,
    // or the photo would wait for its books to be matched forever.
    await afterSectionRead(env, photo, crop.shelf_idx, cropId);
    return;
  }

  const version = await getSetting(env.DB, SPINE_PROMPT_SETTING);
  const prompt = readShelfPrompt(crop.px_w, crop.px_h, isSpinePromptId(version) ? version : 'standard');
  const result = await callClaude(env, {
    purpose: 'read_shelf',
    schema: SpinesSchema,
    system: prompt.system,
    content: [await imageBlock(env, baseUrl, crop.key), { type: 'text', text: prompt.text }],
    effort: 'high',
    maxTokens: 32000,
  });

  const shelf = await first<{ id: number }>(env.DB, 'SELECT id FROM shelves WHERE bookcase_id = ? AND idx = ?', photo.bookcase_id, crop.shelf_idx);
  if (!shelf) throw new Error('shelf missing');

  // Read meanwhile by another delivery of the same job? Then keep that reading (its books may
  // already be matched). Or the photo was deleted while Claude was reading.
  const now = await first<{ status: string }>(env.DB, 'SELECT status FROM photo_crops WHERE id = ?', cropId);
  if (!now) return;
  if (now.status === 'done') return afterSectionRead(env, photo, crop.shelf_idx, cropId);

  // Idempotent on retry: remove anything a previous attempt inserted for this crop.
  await run(env.DB, 'DELETE FROM placements WHERE crop_id = ?', cropId);

  const ids: number[] = [];
  for (const s of result.spines) {
    if (s.w <= 0 || s.h <= 0) continue;
    const box = cropBoxToPhoto(s, crop, crop.px_w, crop.px_h);
    if (!ownsBox(box, crop)) continue; // its neighbour crop counts this spine
    const id = await insertId(
      env.DB,
      `INSERT INTO placements (shelf_id, photo_id, crop_id, part, bbox, confidence, spine_text, read_title, read_author, read_language, read_notes, match_state, current)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      shelf.id,
      photo.id,
      cropId,
      photo.part,
      JSON.stringify(box),
      s.confidence,
      s.spine_text,
      s.title,
      s.author,
      s.language || null,
      [s.series && `series: ${s.series}`, s.notes].filter(Boolean).join('; ') || null,
      s.is_book ? 'pending' : 'not_book',
    );
    if (s.is_book) ids.push(id);
  }

  await run(env.DB, "UPDATE photo_crops SET status = 'done', error = NULL WHERE id = ?", cropId);
  await afterSectionRead(env, photo, crop.shelf_idx, cropId);
}

/**
 * Everything that follows reading a shelf section; safe to run again (a retried job resumes here).
 * Once the shelf's sections are all read, spines read twice where sections overlap are counted
 * once, and for a left/right part photo, books also in the other part's photo (both before
 * matching, so nothing is added twice). Then this section's waiting spines are queued for
 * matching (a match job skips any that are no longer waiting), once no other photo of the same
 * shelf is ahead of this one.
 */
async function afterSectionRead(env: Env, photo: { id: number; bookcase_id: number; part: Part }, shelfIdx: number, cropId: number | null): Promise<void> {
  const shelf = await first<{ id: number }>(env.DB, 'SELECT id FROM shelves WHERE bookcase_id = ? AND idx = ?', photo.bookcase_id, shelfIdx);
  if (!shelf) return;
  await dedupeSections(env, photo.id, shelfIdx, shelf.id);
  if (photo.part !== 'whole') await dedupeHalves(env, photo.id, photo.bookcase_id, photo.part, shelfIdx, shelf.id);
  if (cropId != null) await matchPhoto(env, photo.id, cropId);
  await recomputePositions(env.DB, [shelf.id]);
  await maybeFinishPhoto(env, photo.id);
}

// ---------------------------------------------------------------- split shelves

/**
 * Once both the left and right part of a shelf have been read, find the books both photos show
 * (where the end of the left photo and the start of the right photo agree) and keep only one
 * sighting of each. Normally only a sighting not yet matched is dropped, so nothing in the catalog
 * changes. With `merge`, sightings already in the catalog are merged too: the copy with personal
 * details (notes, rating...) is kept, and an emptied duplicate copy is deleted. Safe to repeat.
 */
export async function dedupeHalves(
  env: Env,
  photoId: number,
  bookcaseId: number,
  part: Part,
  shelfIdx: number,
  shelfId: number,
  merge = false,
): Promise<number> {
  const unread = async (pid: number) =>
    (await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM photo_crops WHERE photo_id = ? AND shelf_idx = ? AND status IN ('planned', 'uploaded')", pid, shelfIdx))?.n ?? 1;
  if ((await unread(photoId)) > 0) return 0;

  const other = otherHalf(part)!;
  // The newest photo of the other part that has sightings on this shelf.
  const counterpart = await first<{ id: number }>(
    env.DB,
    `SELECT ph.id FROM photos ph
      WHERE ph.bookcase_id = ? AND ph.part = ? AND ph.id != ?
        AND EXISTS (SELECT 1 FROM placements x WHERE x.photo_id = ph.id AND x.shelf_id = ? AND x.current = 1)
      ORDER BY ph.id DESC LIMIT 1`,
    bookcaseId,
    other,
    photoId,
    shelfId,
  );
  if (!counterpart || (await unread(counterpart.id)) > 0) return 0;

  type Row = Sighting;
  const load = (pid: number) =>
    all<Row>(
      env.DB,
      `SELECT p.id, p.bbox, p.match_state, p.copy_id, COALESCE(w.title, p.read_title) AS title,
              COALESCE(${hasPersonal('c')}, 0) AS personal
         FROM placements p LEFT JOIN copies c ON c.id = p.copy_id LEFT JOIN works w ON w.id = c.work_id
        WHERE p.photo_id = ? AND p.shelf_id = ? AND p.current = 1 AND p.bbox IS NOT NULL AND p.match_state NOT IN ('not_book', 'duplicate')`,
      pid,
      shelfId,
    );
  const cx = (r: Row) => {
    const b = JSON.parse(r.bbox) as { x: number; w: number };
    return b.x + b.w / 2;
  };
  const [mine, theirs] = await Promise.all([load(photoId), load(counterpart.id)]);
  const leftRows = (part === 'left' ? mine : theirs).sort((a, b) => cx(a) - cx(b));
  const rightRows = (part === 'right' ? mine : theirs).sort((a, b) => cx(a) - cx(b));
  // Only the inner edges can overlap: right-hand side of the left photo, left-hand side of the right one.
  const tail = leftRows.filter((r) => cx(r) >= 0.3).slice(-15);
  const head = rightRows.filter((r) => cx(r) <= 0.7).slice(0, 15);
  const pairs = alignHalves(tail.map((r) => r.title), head.map((r) => r.title));

  let removed = 0;
  for (const [li, ri] of pairs) {
    if (await dropDuplicate(env, tail[li], head[ri], merge, 'the other part of the shelf')) removed++;
  }
  if (merge && removed) await run(env.DB, 'DELETE FROM works WHERE NOT EXISTS (SELECT 1 FROM copies WHERE work_id = works.id)');
  return removed;
}

type Sighting = { id: number; bbox: string; match_state: string; title: string | null; copy_id: number | null; personal: number };

/**
 * Two sightings of one book: keep one. Normally only a sighting not yet matched is dropped, so the
 * catalog doesn't change; with `merge`, catalogued ones are merged too. Drops the less settled
 * sighting (then the looser outline); never drops a copy with personal details (notes, rating,
 * loan, owner) in favour of another copy. Returns whether a sighting was dropped.
 */
async function dropDuplicate(env: Env, a: Sighting, b: Sighting, merge: boolean, where: string): Promise<boolean> {
  const rank = (r: Sighting) => (r.match_state === 'pending' ? 0 : r.match_state === 'review' ? 1 : 2);
  const width = (r: Sighting) => (JSON.parse(r.bbox) as { w: number }).w;
  let drop = rank(b) < rank(a) ? b : rank(a) < rank(b) ? a : width(b) >= width(a) ? b : a;
  if (rank(a) === 2 && rank(b) === 2) {
    if (b.personal && !a.personal) drop = a;
    else if (a.personal && !b.personal) drop = b;
  }
  const keep = drop === a ? b : a;
  if (drop.match_state !== 'pending' && !merge) return false; // catalogued already: leave for an explicit merge
  if (drop.copy_id && drop.copy_id !== keep.copy_id && drop.personal && keep.copy_id) return false; // both copies have details: don't guess
  const res = await run(env.DB, "UPDATE placements SET match_state = 'duplicate', current = 0 WHERE id = ? AND current = 1", drop.id);
  if (!res.meta.changes) return false;
  await run(
    env.DB,
    `UPDATE review_items SET state = 'resolved', resolution = 'duplicate: same book in ${where}', resolved_at = datetime('now') WHERE placement_id = ? AND state != 'resolved'`,
    drop.id,
  );
  // A copy that only existed because of the duplicate sighting goes too.
  if (drop.copy_id && drop.copy_id !== keep.copy_id) {
    if (!keep.copy_id && keep.match_state !== 'pending') {
      // The kept sighting was waiting for review: give it the dropped one's copy instead.
      await run(env.DB, "UPDATE placements SET copy_id = ?, match_state = 'matched' WHERE id = ?", drop.copy_id, keep.id);
      await run(
        env.DB,
        `UPDATE review_items SET state = 'resolved', resolution = 'matched via ${where}', resolved_at = datetime('now') WHERE placement_id = ? AND state != 'resolved'`,
        keep.id,
      );
    } else if (keep.copy_id) {
      // Two copies of one book: keep one, with the other's history (its earlier sightings), so no
      // copy is left behind with no shelf. The survivor is the one with personal details, else the
      // older copy, whose history is the book's.
      const survivor = keep.personal ? keep.copy_id : drop.personal ? drop.copy_id : Math.min(keep.copy_id, drop.copy_id);
      const other = survivor === keep.copy_id ? drop.copy_id : keep.copy_id;
      await env.DB.batch([
        env.DB.prepare('UPDATE placements SET copy_id = ? WHERE copy_id = ?').bind(survivor, other),
        env.DB.prepare(`DELETE FROM copies WHERE id = ? AND NOT ${hasPersonal('copies')}`).bind(other),
      ]);
    } else {
      await run(
        env.DB,
        `DELETE FROM copies WHERE id = ? AND NOT ${hasPersonal('copies')}
           AND NOT EXISTS (SELECT 1 FROM placements x WHERE x.copy_id = copies.id AND x.match_state != 'duplicate')`,
        drop.copy_id,
      );
      await run(env.DB, "UPDATE placements SET copy_id = NULL WHERE copy_id = ? AND NOT EXISTS (SELECT 1 FROM copies WHERE id = ?)", drop.copy_id, drop.copy_id);
    }
  }
  return true;
}

/**
 * Once every section of a shelf in this photo has been read, drop spines read twice where two
 * sections overlap (see sectionDuplicates). With `merge`, catalogued duplicates are merged too
 * (Check for duplicates on the bookcase page). Safe to repeat. Returns how many were dropped.
 */
export async function dedupeSections(env: Env, photoId: number, shelfIdx: number, shelfId: number, merge = false): Promise<number> {
  const unread = await first<{ n: number; sections: number }>(
    env.DB,
    "SELECT SUM(status IN ('planned', 'uploaded')) AS n, COUNT(*) AS sections FROM photo_crops WHERE photo_id = ? AND shelf_idx = ?",
    photoId,
    shelfIdx,
  );
  if (!unread || unread.n > 0 || unread.sections < 2) return 0;
  const rows = await all<Sighting & { crop_id: number | null }>(
    env.DB,
    `SELECT p.id, p.bbox, p.match_state, p.copy_id, p.crop_id, COALESCE(w.title, p.read_title) AS title,
            COALESCE(${hasPersonal('c')}, 0) AS personal
       FROM placements p LEFT JOIN copies c ON c.id = p.copy_id LEFT JOIN works w ON w.id = c.work_id
      WHERE p.photo_id = ? AND p.shelf_id = ? AND p.current = 1 AND p.bbox IS NOT NULL AND p.match_state NOT IN ('not_book', 'duplicate')`,
    photoId,
    shelfId,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  let removed = 0;
  for (const [a, b] of sectionDuplicates(rows.map((r) => ({ id: r.id, crop_id: r.crop_id, title: r.title, bbox: JSON.parse(r.bbox) })))) {
    if (await dropDuplicate(env, byId.get(a)!, byId.get(b)!, merge, 'an overlapping section of the photo')) removed++;
  }
  if (merge && removed) await run(env.DB, 'DELETE FROM works WHERE NOT EXISTS (SELECT 1 FROM copies WHERE work_id = works.id)');
  return removed;
}

// ---------------------------------------------------------------- match

async function sendToReview(env: Env, placementId: number, reason: string, candidates: Candidate[]): Promise<void> {
  const p = await first<{ photo_id: number | null; match_state: string; current: number }>(
    env.DB,
    'SELECT photo_id, match_state, current FROM placements WHERE id = ?',
    placementId,
  );
  // Only a sighting still waiting: one already matched, dropped as a duplicate, marked not a book,
  // or replaced by a newer photo must not reappear in the review queue.
  if (!p || p.match_state !== 'pending' || !p.current) return;
  const claimed = await run(env.DB, "UPDATE placements SET match_state = 'review' WHERE id = ? AND match_state = 'pending' AND current = 1", placementId);
  if (!claimed.meta.changes) return;
  const open = await first(env.DB, "SELECT id FROM review_items WHERE placement_id = ? AND state != 'resolved'", placementId);
  if (!open) {
    await run(
      env.DB,
      'INSERT INTO review_items (photo_id, placement_id, reason, candidates) VALUES (?, ?, ?, ?)',
      p.photo_id,
      placementId,
      reason,
      JSON.stringify(candidates),
    );
  }
}

/** The spine as read by Claude, offered as a candidate when the databases have nothing. */
export function readAsCandidate(p: { read_title: string | null; read_author: string | null; read_language: string | null; read_notes: string | null }): Candidate {
  const series = /series: ([^;]+)/.exec(p.read_notes ?? '')?.[1] ?? null;
  return {
    title: p.read_title ?? '',
    authors: p.read_author ? [p.read_author] : [],
    language: p.read_language,
    series,
    source: 'claude',
  };
}

async function matchPlacements(env: Env, placementIds: number[]): Promise<void> {
  const newWorks: number[] = [];
  const photoIds = new Set<number>();
  const failed = await eachSpine(placementIds, async (id) => {
    const p = await first<{
      id: number; photo_id: number; match_state: string; confidence: string; current: number;
      read_title: string | null; read_author: string | null; read_language: string | null; read_notes: string | null;
    }>(env.DB, 'SELECT * FROM placements WHERE id = ?', id);
    if (!p) return;
    photoIds.add(p.photo_id); // even if already settled: on a retry, only finishing the photo may be left
    if (p.match_state !== 'pending' || !p.current) return;

    const title = (p.read_title ?? '').trim();
    if (!title) {
      await sendToReview(env, id, p.read_notes ? `Spine unreadable (${p.read_notes})` : 'Spine unreadable', []);
      return;
    }

    // Your own catalog first: a rescanned book (including one identified by hand that no database
    // has) links back to the entry you already have, notes and all.
    const mine = await catalogCandidates(env.DB, { title, author: p.read_author, language: p.read_language });
    const known = catalogAutoMatch(p.confidence, { title, author: p.read_author }, mine);
    if (known) {
      await linkPlacement(env.DB, id, known.work_id);
      return;
    }

    const candidates = await findCandidates({ title, author: p.read_author, language: p.read_language });
    const best = candidates[0];
    const read = readAsCandidate(p);

    if (best && shouldAutoAccept(p.confidence, { title, author: p.read_author }, best)) {
      // Keep the series Claude read from the spine if the database lacks it.
      const w = await findOrCreateWork(env.DB, { ...best, series: best.series ?? read.series, language: p.read_language ?? best.language });
      await linkPlacement(env.DB, id, w.id);
      if (w.created) newWorks.push(w.id);
    } else if (p.confidence === 'high' && !best) {
      // Clearly legible but not in the databases (common for Spanish editions): trust the spine.
      const w = await findOrCreateWork(env.DB, read);
      await linkPlacement(env.DB, id, w.id);
      if (w.created) newWorks.push(w.id);
    } else {
      const reason =
        p.confidence === 'low'
          ? `Hard to read${p.read_notes ? ` (${p.read_notes})` : ''}`
          : !best
            ? 'No matching book found'
            : p.confidence === 'medium'
              ? 'Not fully sure of the title'
              : 'Best match is not a close fit';
      await sendToReview(env, id, reason, [read, ...mine, ...candidates].slice(0, 5));
    }
  });
  for (let i = 0; i < newWorks.length; i += CLASSIFY_BATCH) {
    await env.JOBS.send({ type: 'classify', workIds: newWorks.slice(i, i + CLASSIFY_BATCH) });
  }
  for (const pid of photoIds) await maybeFinishPhoto(env, pid);
  if (failed) throw failed;
}

// ---------------------------------------------------------------- classify

async function classifyWorks(env: Env, workIds: number[]): Promise<void> {
  if (workIds.length === 0) return;
  const rows = await all<{
    id: number; title: string; subtitle: string | null; authors: string; series: string | null;
    language: string | null; subjects: string; publish_year: number | null; page_count: number | null;
  }>(env.DB, `SELECT * FROM works WHERE classified = 0 AND ${inIds('id')}`, jsonIds(workIds));
  if (rows.length === 0) return;

  const input = rows.map((r) => ({
    id: r.id,
    title: r.title,
    subtitle: r.subtitle,
    authors: parseJson<string[]>(r.authors, []),
    series: r.series,
    language: r.language,
    subjects: parseJson<string[]>(r.subjects, []).slice(0, 8),
    year: r.publish_year,
    pages: r.page_count,
  }));
  const prompt = classifyPrompt(input);
  const result = await callClaude(env, {
    purpose: 'classify',
    schema: ClassifySchema,
    system: prompt.system,
    content: [{ type: 'text', text: prompt.text }],
    effort: 'low',
    maxTokens: 16000,
  });

  const valid = new Set(rows.map((r) => r.id));
  const stmts = result.books
    .filter((b) => valid.has(b.id))
    .map((b) =>
      env.DB.prepare(
        `UPDATE works SET language = COALESCE(language, ?), genre = ?, fiction = ?, themes = ?, age_band = ?, age_reason = ?,
           size_class = ?, series = COALESCE(series, NULLIF(?, '')), series_index = COALESCE(series_index, ?), classified = 1
         WHERE id = ?`,
      ).bind(
        b.language || null,
        b.genre,
        b.fiction ? 1 : 0,
        JSON.stringify(b.themes),
        b.age_band,
        b.age_reason,
        b.size_class,
        b.series,
        b.series_index,
        b.id,
      ),
    );
  if (stmts.length) await env.DB.batch(stmts);
}

// ---------------------------------------------------------------- photo completion

/**
 * When every crop is read and every spine matched or queued for review, mark the photo ready and
 * retire older placements on the shelves it covered that this photo did not see again.
 */
export async function maybeFinishPhoto(env: Env, photoId: number): Promise<void> {
  const photo = await first<{ status: string }>(env.DB, 'SELECT status FROM photos WHERE id = ?', photoId);
  if (!photo || photo.status !== 'reading') return;
  const crops = await first<{ total: number; open: number; failed: number }>(
    env.DB,
    `SELECT COUNT(*) AS total, SUM(status IN ('planned','uploaded')) AS open, SUM(status = 'failed') AS failed
       FROM photo_crops WHERE photo_id = ?`,
    photoId,
  );
  if (!crops || crops.total === 0 || (crops.open ?? 0) > 0) return;
  // Only current ones: a spine a newer photo has already replaced will never be matched.
  const pending = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM placements WHERE photo_id = ? AND match_state = 'pending' AND current = 1", photoId);
  if ((pending?.n ?? 0) > 0) return;

  const shelves = await all<{ shelf_id: number }>(
    env.DB,
    `SELECT DISTINCT s.id AS shelf_id FROM photo_crops c JOIN photos p ON p.id = c.photo_id
       JOIN shelves s ON s.bookcase_id = p.bookcase_id AND s.idx = c.shelf_idx
      WHERE c.photo_id = ? AND c.status = 'done'`,
    photoId,
  );
  const shelfIds = shelves.map((s) => s.shelf_id);
  if (shelfIds.length) {
    // Sightings on these shelves from before this photo was taken, and not seen again, are no longer current.
    // (Books added by hand after this photo was taken are left alone.) A left/right part photo
    // only replaces sightings in its own part: from earlier photos of the same part, or from
    // whole-width photos on that side of the shelf.
    const part = (await first<{ part: Part }>(env.DB, 'SELECT part FROM photos WHERE id = ?', photoId))?.part ?? 'whole';
    const inShelves = inIds('shelf_id');
    const stale = `current = 1 AND (photo_id IS NULL OR photo_id != ?) AND ${inShelves}
                   AND (SELECT CASE WHEN placements.crop_id IS NULL THEN placements.seen_at <= me.created_at -- placed by hand
                                    ELSE NOT EXISTS (SELECT 1 FROM photos o WHERE o.id = placements.photo_id AND ${takenAfter('o', 'me')}) END
                          FROM photos me WHERE me.id = ?)${inPart(part)}`;
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE review_items SET state = 'resolved', resolution = 'superseded by a newer photo', resolved_at = datetime('now')
          WHERE state != 'resolved' AND placement_id IN (SELECT id FROM placements WHERE ${stale})`,
      ).bind(photoId, jsonIds(shelfIds), photoId),
      env.DB.prepare(`UPDATE placements SET current = 0, retired_by_photo = ? WHERE ${stale}`).bind(photoId, photoId, jsonIds(shelfIds), photoId),
    ]);
    await recomputePositions(env.DB, shelfIds);
  }
  const sameShelf = await readingSameShelf(env.DB, photoId);
  const allFailed = crops.failed === crops.total;
  const firstError = crops.failed
    ? (await first<{ error: string | null }>(env.DB, "SELECT error FROM photo_crops WHERE photo_id = ? AND status = 'failed' LIMIT 1", photoId))?.error
    : null;
  const finished = await run(
    env.DB,
    "UPDATE photos SET status = ?, error = ?, updated_at = datetime('now') WHERE id = ? AND status = 'reading'",
    allFailed ? 'failed' : 'ready',
    allFailed
      ? `Could not read this photo: ${firstError ?? 'unknown error'}`
      : crops.failed
        ? `${crops.failed} shelf section(s) could not be read: ${firstError ?? 'unknown error'}`
        : null,
    photoId,
  );
  if (finished.meta.changes) await startWaiting(env, sameShelf);
}
