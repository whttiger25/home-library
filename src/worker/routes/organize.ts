// Phase 3: child profile, outgrown / give-away, shelf capacity, and reorganisation plans.
import { Hono } from 'hono';
import { z } from 'zod';
import {
  buildLayout, childAge, estimateCapacity, outgrown, planMoves,
  type Layout, type MovePlan, type PlannerBook, type PlannerShelf, type Scheme, type SchemeSection,
} from '../../shared/planner';
import type { AgeBand } from '../../shared/types';
import { recomputePositions } from '../books';
import { callClaude } from '../claude';
import { all, first, getSetting, inIds, jsonIds, parseJson, run, setSetting } from '../db';
import type { Env } from '../env';
import { SchemesSchema, schemesPrompt } from '../prompts';
import { COVER_COLS } from '../covers';

export const organize = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------- child profile

export interface Child {
  name: string;
  age: number;
  birth_month: string | null; // "YYYY-MM"
  reading_min: number;
  reading_max: number;
}

async function getChild(db: D1Database): Promise<Child> {
  return parseJson<Child>(await getSetting(db, 'child'), { name: 'Hannah', age: 7, birth_month: null, reading_min: 7, reading_max: 8 });
}

organize.get('/child', async (c) => {
  const child = await getChild(c.env.DB);
  return c.json({ ...child, current_age: childAge(child.birth_month, child.age) });
});

organize.put('/child', async (c) => {
  const body = z
    .object({
      name: z.string().trim().min(1).max(40),
      age: z.number().int().min(0).max(18),
      birth_month: z.string().regex(/^\d{4}-\d{2}$/).nullable(),
      reading_min: z.number().int().min(0).max(18),
      reading_max: z.number().int().min(0).max(18),
    })
    .parse(await c.req.json());
  await setSetting(c.env.DB, 'child', JSON.stringify(body));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- outgrown & give-away

organize.get('/outgrown', async (c) => {
  const child = await getChild(c.env.DB);
  const age = childAge(child.birth_month, child.age);
  const rows = await all<{
    copy_id: number; title: string; authors: string; cover_url: string | null; age_band: AgeBand | null; language: string | null;
    giveaway: string | null; status: string; shelf: number | null; bookcase_id: number | null; bookcase: string | null; room: string | null; position: number | null; shelf_total: number | null;
  }>(
    c.env.DB,
    `SELECT c.id AS copy_id, w.title, w.authors, ${COVER_COLS}, w.age_band, w.language, c.giveaway, c.status,
            s.idx AS shelf, b.id AS bookcase_id, b.name AS bookcase, r.name AS room, p.position, st.shelf_total
       FROM copies c JOIN works w ON w.id = c.work_id
       LEFT JOIN placements p ON p.id = (SELECT id FROM placements y WHERE y.copy_id = c.id AND y.current = 1 ORDER BY y.seen_at DESC LIMIT 1)
       LEFT JOIN (SELECT shelf_id, MAX(position) AS shelf_total FROM placements WHERE current = 1 AND match_state NOT IN ('not_book', 'duplicate') GROUP BY shelf_id) st ON st.shelf_id = p.shelf_id
       LEFT JOIN shelves s ON s.id = p.shelf_id LEFT JOIN bookcases b ON b.id = s.bookcase_id LEFT JOIN rooms r ON r.id = b.room_id
      WHERE c.status NOT IN ('given_away', 'wishlist') AND c.wishlist = 0 ORDER BY r.name, b.name, s.idx, p.position`,
  );
  const books = rows
    .map((r) => ({ ...r, authors: parseJson<string[]>(r.authors, []), outgrown: outgrown(r.age_band, age) }))
    .filter((r) => r.outgrown || r.giveaway === 'give');
  return c.json({ child: { ...child, current_age: age }, books });
});

organize.post('/copies/:id/giveaway', async (c) => {
  const { decision } = z.object({ decision: z.enum(['keep', 'give', 'undecided']).nullable() }).parse(await c.req.json());
  await run(c.env.DB, "UPDATE copies SET giveaway = ?, updated_at = datetime('now') WHERE id = ?", decision, Number(c.req.param('id')));
  return c.json({ ok: true });
});

/** The books really have left the house: mark them given away and take them off their shelves. */
organize.post('/giveaway/done', async (c) => {
  const { copy_ids } = z.object({ copy_ids: z.array(z.number().int()).min(1).max(2000) }).parse(await c.req.json());
  const db = c.env.DB;
  const ids = jsonIds(copy_ids);
  const shelves = await all<{ shelf_id: number }>(db, `SELECT DISTINCT shelf_id FROM placements WHERE current = 1 AND ${inIds('copy_id')}`, ids);
  await db.batch([
    db.prepare(`UPDATE copies SET status = 'given_away', updated_at = datetime('now') WHERE giveaway = 'give' AND ${inIds('id')}`).bind(ids),
    db.prepare(`UPDATE placements SET current = 0 WHERE current = 1 AND copy_id IN (SELECT id FROM copies WHERE status = 'given_away' AND ${inIds('id')})`).bind(ids),
  ]);
  await recomputePositions(db, shelves.map((s) => s.shelf_id));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- shelves: capacity & height

/**
 * Every shelf with its capacity: the household's own number if set, else an estimate from the
 * photos (how much of the shelf's width the spines take up), else a typical value.
 */
export async function shelfFacts(db: D1Database) {
  const shelves = await all<{ id: number; bookcase_id: number; idx: number; height_class: string; capacity_est: number | null; books: number }>(
    db,
    `SELECT s.id, s.bookcase_id, s.idx, s.height_class, s.capacity_est,
            (SELECT COUNT(*) FROM placements p WHERE p.shelf_id = s.id AND p.current = 1 AND p.match_state NOT IN ('not_book', 'duplicate')) AS books
       FROM shelves s ORDER BY s.bookcase_id, s.idx`,
  );
  // Width of each shelf in each photo (from its crops) and how much of it the spines fill.
  const widths = await all<{ shelf_id: number; photo_id: number; x0: number; x1: number }>(
    db,
    `SELECT s.id AS shelf_id, c.photo_id, MIN(c.x) AS x0, MAX(c.x + c.w) AS x1
       FROM photo_crops c JOIN photos ph ON ph.id = c.photo_id JOIN shelves s ON s.bookcase_id = ph.bookcase_id AND s.idx = c.shelf_idx
      WHERE EXISTS (SELECT 1 FROM placements p WHERE p.photo_id = c.photo_id AND p.shelf_id = s.id AND p.current = 1)
      GROUP BY s.id, c.photo_id`,
  );
  const used = await all<{ shelf_id: number; photo_id: number; occupied: number }>(
    db,
    `SELECT shelf_id, photo_id, SUM(json_extract(bbox, '$.w')) AS occupied FROM placements
      WHERE current = 1 AND bbox IS NOT NULL AND photo_id IS NOT NULL AND match_state NOT IN ('not_book', 'duplicate')
      GROUP BY shelf_id, photo_id`,
  );
  const estimated = new Map<number, number>();
  for (const s of shelves) {
    const w = widths.filter((x) => x.shelf_id === s.id).reduce((n, x) => n + (x.x1 - x.x0), 0);
    const o = used.filter((x) => x.shelf_id === s.id).reduce((n, x) => n + x.occupied, 0);
    if (w > 0 && s.books > 0) estimated.set(s.id, estimateCapacity(s.books, o / w));
  }
  const known = [...estimated.values()].sort((a, b) => a - b);
  const typical = known.length ? known[Math.floor(known.length / 2)] : 30;
  return shelves.map((s) => ({
    ...s,
    tall: s.height_class === 'tall',
    estimated: estimated.get(s.id) ?? null,
    capacity: s.capacity_est ?? estimated.get(s.id) ?? Math.max(typical, s.books),
  }));
}

organize.get('/shelves', async (c) => c.json({ shelves: await shelfFacts(c.env.DB) }));

organize.patch('/shelves/:id', async (c) => {
  const body = z.object({ capacity_est: z.number().int().min(0).max(500).nullable().optional(), tall: z.boolean().optional() }).parse(await c.req.json());
  const id = Number(c.req.param('id'));
  if (body.capacity_est !== undefined) await run(c.env.DB, 'UPDATE shelves SET capacity_est = ? WHERE id = ?', body.capacity_est, id);
  if (body.tall !== undefined) await run(c.env.DB, 'UPDATE shelves SET height_class = ? WHERE id = ?', body.tall ? 'tall' : 'standard', id);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- planning inputs

async function plannerInputs(db: D1Database) {
  const facts = await shelfFacts(db);
  const bookcases = await all<{ id: number; name: string; room: string; rules: string | null; notes: string | null }>(
    db,
    'SELECT b.id, b.name, r.name AS room, b.rules, b.notes FROM bookcases b JOIN rooms r ON r.id = b.room_id ORDER BY r.name, b.name',
  );
  const rows = await all<{
    copy_id: number; title: string; authors: string; series: string | null; series_index: number | null; language: string | null;
    age_band: AgeBand | null; genre: string | null; fiction: number | null; themes: string; tags: string; size_class: string | null;
    shelf_id: number; position: number | null;
  }>(
    db,
    `SELECT c.id AS copy_id, w.title, w.authors, w.series, w.series_index, w.language, w.age_band, w.genre, w.fiction, w.themes, c.tags, w.size_class,
            p.shelf_id, p.position
       FROM copies c JOIN works w ON w.id = c.work_id
       JOIN placements p ON p.id = (SELECT id FROM placements y WHERE y.copy_id = c.id AND y.current = 1 ORDER BY y.seen_at DESC LIMIT 1)
      WHERE c.status = 'on_shelf' AND COALESCE(c.giveaway, '') != 'give'`,
  );
  const books: PlannerBook[] = rows.map((r) => ({
    copy_id: r.copy_id, title: r.title, authors: parseJson(r.authors, []), series: r.series, series_index: r.series_index,
    language: r.language, age_band: r.age_band, genre: r.genre, fiction: r.fiction == null ? null : Boolean(r.fiction),
    themes: parseJson(r.themes, []), tags: parseJson(r.tags, []), size_class: r.size_class, shelf_id: r.shelf_id, position: r.position,
  }));
  const shelves: PlannerShelf[] = facts.map((f) => ({ id: f.id, bookcase_id: f.bookcase_id, idx: f.idx, capacity: f.capacity, tall: f.tall }));
  const order = bookcases.map((b) => b.id);
  return { facts, bookcases, books, shelves, order };
}

/** A compact description of the library for Claude: counts, not individual books. */
function libraryForPrompt(inp: Awaited<ReturnType<typeof plannerInputs>>, child: Child) {
  const count = <T extends string>(xs: (T | null)[]) => {
    const m: Record<string, number> = {};
    for (const x of xs) m[x ?? 'unknown'] = (m[x ?? 'unknown'] ?? 0) + 1;
    return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
  };
  const top = (m: Record<string, number>, n: number) => Object.fromEntries(Object.entries(m).slice(0, n));
  const b = inp.books;
  return {
    child: { name: child.name, age: childAge(child.birth_month, child.age), reading_level: `${child.reading_min}-${child.reading_max}` },
    total_books: b.length,
    by_language: count(b.map((x) => x.language)),
    by_age_band: count(b.map((x) => x.age_band)),
    fiction: count(b.map((x) => (x.fiction == null ? null : x.fiction ? 'fiction' : 'nonfiction'))),
    by_size: count(b.map((x) => x.size_class)),
    top_genres: top(count(b.map((x) => x.genre?.toLowerCase() ?? null)), 20),
    top_themes: top(count(b.flatMap((x) => x.themes.map((t) => t.toLowerCase()))), 40),
    series: top(count(b.map((x) => x.series)), 30),
    bookcases: inp.bookcases.map((bc) => {
      const sh = inp.facts.filter((f) => f.bookcase_id === bc.id);
      return {
        id: bc.id, room: bc.room, name: bc.name, rules: bc.rules, notes: bc.notes,
        shelves: sh.map((s) => ({ shelf: s.idx, capacity: s.capacity, tall: s.tall, books_now: s.books })),
        total_capacity: sh.reduce((n, s) => n + s.capacity, 0),
      };
    }),
  };
}

const clean = (s: SchemeSection, validCases: Set<number>): SchemeSection => {
  const f = s.filter as Record<string, unknown>;
  const filter = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0)));
  return { ...s, filter, bookcase_ids: s.bookcase_ids.filter((id) => validCases.has(id)) };
};

function evaluate(inp: Awaited<ReturnType<typeof plannerInputs>>, scheme: Scheme): { layout: Layout; moves: MovePlan } {
  const layout = buildLayout(inp.books, inp.shelves, scheme, inp.order);
  const moves = planMoves(inp.books, layout, new Map(inp.shelves.map((s) => [s.id, s])));
  return { layout, moves };
}

// ---------------------------------------------------------------- plans

organize.post('/reorganize/propose', async (c) => {
  const body = z.object({ instructions: z.string().trim().max(1000).nullish(), base_plan_id: z.number().int().nullish(), base_index: z.number().int().nullish() }).parse(await c.req.json());
  const inp = await plannerInputs(c.env.DB);
  if (inp.books.length === 0) return c.json({ error: 'No books on shelves yet. Scan some bookcases first.' }, 409);
  const child = await getChild(c.env.DB);

  let base: Scheme | null = null;
  if (body.base_plan_id != null) {
    const prev = await first<{ schemes: string; chosen: number | null }>(c.env.DB, 'SELECT schemes, chosen FROM plans WHERE id = ?', body.base_plan_id);
    const list = parseJson<(Scheme & { stats?: unknown })[]>(prev?.schemes, []);
    const pick = list[body.base_index ?? prev?.chosen ?? 0];
    if (pick) base = { name: pick.name, summary: pick.summary, tradeoffs: pick.tradeoffs, sections: pick.sections };
  }
  const prompt = schemesPrompt(libraryForPrompt(inp, child), body.instructions ?? null, base);
  const result = await callClaude(c.env, {
    purpose: 'plan',
    schema: SchemesSchema,
    system: prompt.system,
    content: [{ type: 'text', text: prompt.text }],
    effort: 'medium',
    maxTokens: 16000,
  });
  const valid = new Set(inp.bookcases.map((b) => b.id));
  const schemes = result.schemes.slice(0, 3).map((s) => {
    const scheme: Scheme = { name: s.name, summary: s.summary, tradeoffs: s.tradeoffs, sections: s.sections.map((x) => clean(x as SchemeSection, valid)) };
    const { layout, moves } = evaluate(inp, scheme);
    return {
      ...scheme,
      stats: {
        moved: moves.moved, reordered: moves.reordered, minutes: moves.minutes, phases: moves.phases.length,
        overflow: layout.overflow.reduce((n, o) => n + o.copy_ids.length, 0), warnings: layout.warnings,
        sections: layout.shelves.flatMap((sh) => sh.segments.map((g) => g.label)).filter((v, i, a) => a.indexOf(v) === i),
      },
    };
  });
  const id = await first<{ id: number }>(
    c.env.DB,
    'INSERT INTO plans (status, instructions, schemes) VALUES (?, ?, ?) RETURNING id',
    'proposed',
    body.instructions ?? null,
    JSON.stringify(schemes),
  );
  return c.json({ id: id!.id, schemes });
});

/**
 * Pick a scheme: compute the exact target layout and moving plan from the shelves as they are now,
 * with nothing ticked off yet. False if there's no such scheme.
 */
async function activate(env: Env, planId: number, index: number): Promise<boolean> {
  const row = await first<{ schemes: string }>(env.DB, 'SELECT schemes FROM plans WHERE id = ?', planId);
  const scheme = parseJson<Scheme[]>(row?.schemes, [])[index];
  if (!scheme) return false;
  const inp = await plannerInputs(env.DB);
  // A bookcase may have been deleted since this was suggested: its sections can then go anywhere.
  const valid = new Set(inp.bookcases.map((b) => b.id));
  const { layout, moves } = evaluate(inp, { ...scheme, sections: scheme.sections.map((s) => clean(s, valid)) });
  await env.DB.batch([
    env.DB.prepare("UPDATE plans SET status = 'discarded', updated_at = datetime('now') WHERE status = 'active' AND id != ?").bind(planId),
    env.DB.prepare("UPDATE plans SET status = 'active', chosen = ?, layout = ?, steps = ?, done = '[]', updated_at = datetime('now') WHERE id = ?").bind(
      index, JSON.stringify(layout), JSON.stringify(moves), planId,
    ),
  ]);
  return true;
}

organize.post('/plans/:id/choose', async (c) => {
  const { index } = z.object({ index: z.number().int().min(0) }).parse(await c.req.json());
  if (!(await activate(c.env, Number(c.req.param('id')), index))) return c.json({ error: 'That suggestion no longer exists.' }, 404);
  return c.json({ ok: true });
});

/** Re-plan the remaining moves from where the books are now (e.g. after rescanning). The new steps start unticked. */
organize.post('/plans/:id/recompute', async (c) => {
  const id = Number(c.req.param('id'));
  const p = await first<{ chosen: number | null }>(c.env.DB, 'SELECT chosen FROM plans WHERE id = ?', id);
  if (p?.chosen == null) return c.json({ error: 'No scheme chosen' }, 409);
  if (!(await activate(c.env, id, p.chosen))) return c.json({ error: 'That suggestion no longer exists.' }, 404);
  return c.json({ ok: true });
});

organize.post('/plans/:id/steps/:step', async (c) => {
  const { done } = z.object({ done: z.boolean() }).parse(await c.req.json());
  const id = Number(c.req.param('id'));
  const step = c.req.param('step');
  if (!(await first(c.env.DB, 'SELECT id FROM plans WHERE id = ?', id))) return c.json({ error: 'not found' }, 404);
  // Changed in one go in the database: two quick ticks (or two phones) can't undo each other.
  await run(
    c.env.DB,
    done
      ? "UPDATE plans SET done = json_insert(done, '$[#]', ?1), updated_at = datetime('now') WHERE id = ?2 AND NOT EXISTS (SELECT 1 FROM json_each(plans.done) WHERE value = ?1)"
      : "UPDATE plans SET done = (SELECT json_group_array(value) FROM json_each(plans.done) WHERE value != ?1), updated_at = datetime('now') WHERE id = ?2",
    step,
    id,
  );
  return c.json({ ok: true });
});

organize.post('/plans/:id/status', async (c) => {
  const { status } = z.object({ status: z.enum(['done', 'discarded']) }).parse(await c.req.json());
  await run(c.env.DB, "UPDATE plans SET status = ?, updated_at = datetime('now') WHERE id = ?", status, Number(c.req.param('id')));
  return c.json({ ok: true });
});

/**
 * Earlier sets of suggestions that were never chosen, newest first (the Organize screen leaves out the set
 * it is already showing). Their figures date from when they were made; choosing one re-plans from the
 * shelves as they are now.
 */
organize.get('/plans/previous', async (c) => {
  const rows = await all<{ id: number; instructions: string | null; schemes: string; created_at: string }>(
    c.env.DB,
    "SELECT id, instructions, schemes, created_at FROM plans WHERE status = 'proposed' ORDER BY id DESC LIMIT 30",
  );
  return c.json({ sets: rows.map((r) => ({ ...r, schemes: parseJson(r.schemes, []) })) });
});

/** The latest plan (active first, else the newest proposal), with everything the screens need. */
organize.get('/plans/current', async (c) => {
  const db = c.env.DB;
  const active = await first<Record<string, unknown>>(db, "SELECT * FROM plans WHERE status = 'active' ORDER BY id DESC LIMIT 1");
  // Suggestions newer than any plan chosen so far (shown alongside the one in progress, if any).
  // Older ones stay under Previous suggestions, rather than coming back once a plan is finished.
  const newest = await first<Record<string, unknown>>(
    db,
    `SELECT * FROM plans WHERE status = 'proposed' AND id > COALESCE((SELECT MAX(id) FROM plans WHERE status != 'proposed'), 0)
      ORDER BY id DESC LIMIT 1`,
  );
  const proposal = active && newest ? { ...newest, schemes: parseJson(newest.schemes, []) } : null;
  const plan = active ?? newest;
  if (!plan) return c.json({ plan: null, proposal: null });
  const layout = parseJson<Layout | null>(plan.layout, null);
  const steps = parseJson<MovePlan | null>(plan.steps, null);
  const ids = new Set<number>();
  layout?.shelves.forEach((s) => s.segments.forEach((g) => g.copy_ids.forEach((x) => ids.add(x))));
  layout?.overflow.forEach((o) => o.copy_ids.forEach((x) => ids.add(x)));
  const books = ids.size
    ? await all<{ copy_id: number; title: string; authors: string; cover_url: string | null }>(
        db,
        `SELECT c.id AS copy_id, w.title, w.authors, ${COVER_COLS} FROM copies c JOIN works w ON w.id = c.work_id WHERE ${inIds('c.id')}`,
        jsonIds(ids),
      )
    : [];
  const shelves = await all<{ id: number; idx: number; bookcase_id: number; bookcase: string; room: string }>(
    db,
    'SELECT s.id, s.idx, s.bookcase_id, b.name AS bookcase, r.name AS room FROM shelves s JOIN bookcases b ON b.id = s.bookcase_id JOIN rooms r ON r.id = b.room_id',
  );
  return c.json({
    plan: { ...plan, schemes: parseJson(plan.schemes, []), layout, steps, done: parseJson(plan.done, []) },
    proposal,
    books: Object.fromEntries(books.map((b) => [b.copy_id, { ...b, authors: parseJson<string[]>(b.authors, []) }])),
    shelves: Object.fromEntries(shelves.map((s) => [s.id, s])),
    capacities: Object.fromEntries((await shelfFacts(db)).map((f) => [f.id, f.capacity])),
  });
});
