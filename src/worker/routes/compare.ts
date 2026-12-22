// Model comparison: re-read an already-scanned photo's shelf sections with several models,
// then score each against the reviewed catalog. Never changes the catalog.
import { Hono } from 'hono';
import { z } from 'zod';
import { countOverlapping, scoreComparison, type Reading, type Reference } from '../../shared/compare';
import { costUsd } from '../../shared/cost';
import { MAX_COMPARED, MODEL_IDS, parseVariant, type ModelId } from '../../shared/models';
import { all, first, insertId, parseJson, run } from '../db';
import type { Env } from '../env';

export const compare = new Hono<{ Bindings: Env }>();

const DEFAULT_TOKENS = { input: 6000, output: 4000 }; // per shelf section, until real usage exists

/** Average tokens per spine-reading call so far, used to estimate a comparison's cost. */
async function tokensPerCrop(db: D1Database) {
  const r = await first<{ i: number | null; o: number | null; n: number }>(
    db,
    "SELECT AVG(input_tokens) AS i, AVG(output_tokens) AS o, COUNT(*) AS n FROM ai_usage WHERE purpose IN ('read_shelf', 'compare')",
  );
  return r && r.n > 0 && r.i && r.o ? { input: r.i, output: r.o, measured: true } : { ...DEFAULT_TOKENS, measured: false };
}

async function readableCrops(db: D1Database, photoId: number) {
  return all<{ id: number }>(db, "SELECT id FROM photo_crops WHERE photo_id = ? AND key IS NOT NULL AND status = 'done' ORDER BY shelf_idx, seg", photoId);
}

compare.get('/photos/:id/compare/estimate', async (c) => {
  const id = Number(c.req.param('id'));
  const crops = await readableCrops(c.env.DB, id);
  const t = await tokensPerCrop(c.env.DB);
  const perModel = Object.fromEntries(
    MODEL_IDS.map((m) => [m, crops.length * costUsd(m, { input_tokens: t.input, output_tokens: t.output })]),
  ) as Record<ModelId, number>;
  return c.json({ crops: crops.length, perModel, measured: t.measured });
});

compare.post('/photos/:id/compare', async (c) => {
  const id = Number(c.req.param('id'));
  // Each entry is a model, optionally with the tighter-outline instructions: "claude-opus-5-5+tight".
  const { models } = z
    .object({ models: z.array(z.string().refine((v) => parseVariant(v) !== null, 'unknown model')).min(1).max(MAX_COMPARED) })
    .parse(await c.req.json());
  const photo = await first<{ status: string }>(c.env.DB, 'SELECT status FROM photos WHERE id = ?', id);
  if (!photo) return c.json({ error: 'not found' }, 404);
  if (photo.status !== 'ready') return c.json({ error: 'Wait until this photo has finished processing.' }, 409);
  const crops = await readableCrops(c.env.DB, id);
  if (crops.length === 0) return c.json({ error: 'This photo has no readable shelf sections.' }, 409);

  const uniq = [...new Set(models)];
  const cmpId = await insertId(c.env.DB, 'INSERT INTO comparisons (photo_id, models) VALUES (?, ?)', id, JSON.stringify(uniq));
  const runIds: number[] = [];
  for (const crop of crops) {
    for (const m of uniq) {
      runIds.push(await insertId(c.env.DB, 'INSERT INTO comparison_runs (comparison_id, crop_id, model) VALUES (?, ?, ?)', cmpId, crop.id, m));
    }
  }
  const baseUrl = new URL(c.req.url).origin;
  // Queues accept at most 100 messages per batch.
  for (let i = 0; i < runIds.length; i += 100) {
    await c.env.JOBS.sendBatch(runIds.slice(i, i + 100).map((runId) => ({ body: { type: 'compare_crop' as const, runId, baseUrl } })));
  }
  return c.json({ id: cmpId });
});

/** Every comparison run, newest first, with where its photo is (for the Settings list). */
compare.get('/comparisons', async (c) => {
  const rows = await all<{
    id: number; photo_id: number; models: string; status: string; created_at: string; cost: number | null;
    room: string; bookcase: string; scope: string; part: string;
  }>(
    c.env.DB,
    `SELECT cm.id, cm.photo_id, cm.models, cm.status, cm.created_at,
            (SELECT SUM(cost_usd) FROM comparison_runs WHERE comparison_id = cm.id) AS cost,
            r.name AS room, b.name AS bookcase, ph.scope, ph.part
       FROM comparisons cm JOIN photos ph ON ph.id = cm.photo_id
       JOIN bookcases b ON b.id = ph.bookcase_id JOIN rooms r ON r.id = b.room_id
      ORDER BY cm.id DESC LIMIT 200`,
  );
  return c.json({ comparisons: rows.map((r) => ({ ...r, models: parseJson<string[]>(r.models, []), scope: parseJson<'all' | number[]>(r.scope, 'all') })) });
});

compare.get('/photos/:id/comparisons', async (c) => {
  const id = Number(c.req.param('id'));
  const rows = await all<{ id: number; models: string; status: string; created_at: string; cost: number | null }>(
    c.env.DB,
    `SELECT cm.id, cm.models, cm.status, cm.created_at, (SELECT SUM(cost_usd) FROM comparison_runs WHERE comparison_id = cm.id) AS cost
       FROM comparisons cm WHERE cm.photo_id = ? ORDER BY cm.id DESC`,
    id,
  );
  return c.json({ comparisons: rows.map((r) => ({ ...r, models: parseJson<string[]>(r.models, []) })) });
});

compare.get('/comparisons/:id', async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param('id'));
  const cmp = await first<{ id: number; photo_id: number; models: string; status: string; created_at: string }>(db, 'SELECT * FROM comparisons WHERE id = ?', id);
  if (!cmp) return c.json({ error: 'not found' }, 404);
  const models = parseJson<string[]>(cmp.models, []);
  const runs = await all<{ model: string; status: string; spines: string | null; cost_usd: number | null; ms: number | null; error: string | null }>(
    db,
    'SELECT model, status, spines, cost_usd, ms, error FROM comparison_runs WHERE comparison_id = ?',
    id,
  );
  const photo = await first<{ id: number; width: number; height: number; bookcase_id: number }>(db, 'SELECT id, width, height, bookcase_id FROM photos WHERE id = ?', cmp.photo_id);

  // The answer key: what this photo's spines ended up as in the catalog after review.
  const refRows = await all<{ shelf: number; bbox: string; title: string | null }>(
    db,
    `SELECT s.idx AS shelf, p.bbox, w.title
       FROM placements p JOIN shelves s ON s.id = p.shelf_id
       LEFT JOIN copies c ON c.id = p.copy_id LEFT JOIN works w ON w.id = c.work_id
      WHERE p.photo_id = ? AND p.crop_id IS NOT NULL AND p.match_state NOT IN ('not_book', 'duplicate') AND p.bbox IS NOT NULL`,
    cmp.photo_id,
  );
  const refs: Reference[] = refRows.map((r) => ({ shelf: r.shelf, bbox: JSON.parse(r.bbox), title: r.title }));

  const perModel = models.map((m) => {
    const mine = runs.filter((r) => r.model === m);
    return {
      model: m,
      readings: mine.flatMap((r) => parseJson<Reading[]>(r.spines, [])),
      costUsd: mine.reduce((n, r) => n + (r.cost_usd ?? 0), 0),
      // Sections run in parallel, so the slowest section is closest to what you'd wait.
      ms: Math.max(0, ...mine.map((r) => r.ms ?? 0)),
      done: mine.filter((r) => r.status !== 'queued').length,
      failed: mine.filter((r) => r.status === 'failed').map((r) => r.error),
      total: mine.length,
    };
  });
  const result = scoreComparison(refs, perModel);
  return c.json({
    comparison: { ...cmp, models },
    photo,
    progress: perModel.map(({ model, done, total, failed }) => ({ model, done, total, failed })),
    unresolved: refs.filter((r) => !r.title).length,
    // For judging outlines: each run's boxes, and how many overlap in the catalog as it stands.
    outlines: Object.fromEntries(perModel.map((m) => [m.model, m.readings.filter((x) => x.is_book).map((x) => ({ shelf: x.shelf, bbox: x.bbox }))])),
    referenceOverlapping: countOverlapping(refs.map((r) => ({ ...r, is_book: true }))),
    ...result,
  });
});

/** Called by the queue job after each run finishes or fails. */
export async function maybeFinishComparison(env: Env, comparisonId: number) {
  const open = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM comparison_runs WHERE comparison_id = ? AND status = 'queued'", comparisonId);
  if ((open?.n ?? 1) === 0) await run(env.DB, "UPDATE comparisons SET status = 'done' WHERE id = ?", comparisonId);
}
