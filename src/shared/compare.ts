// Scoring a model comparison: line up each model's spine readings with the reviewed catalog
// (the "answer key") by position on the shelf, then count correct, wrong and missed titles.
import type { Rect } from './geometry';
import { titleSimilarity } from './text';

export interface Reading {
  shelf: number;
  bbox: Rect;
  title: string;
  author: string;
  confidence: 'high' | 'medium' | 'low';
  is_book: boolean;
}

export interface Reference {
  shelf: number;
  bbox: Rect;
  /** Title as it ended up in the catalog (auto-added or confirmed in review); null if still unresolved. */
  title: string | null;
}

export interface Cell {
  title: string;
  confidence: Reading['confidence'];
  correct: boolean | null; // null when there is no known answer for this spine
}

export interface Row {
  shelf: number;
  x: number;
  answer: string | null;
  bbox: Rect;
  byModel: Record<string, Cell | null>; // null = the model missed this spine
}

export interface ModelScore {
  model: string;
  spines: number; // book spines the model reported
  high: number; // of those, read with high confidence
  known: number; // spines with a known answer
  correct: number;
  wrong: number;
  wrongButSure: number; // wrong with high confidence: the costly kind, would be added without review
  missed: number; // known spines the model didn't report at all
  extra: number; // spines the model reported that line up with nothing in the catalog
  overlapping: number; // neighbouring outlines that mostly cover the same spot (loose or doubled outlines)
  costUsd: number;
  seconds: number;
}

export const CORRECT_SIMILARITY = 0.8;

const cx = (r: Rect) => r.x + r.w / 2;
const cy = (r: Rect) => r.y + r.h / 2;

/** How much of the narrower box two boxes share, side to side: 0 = apart or just touching, 1 = one inside the other. */
export function sideOverlap(a: Rect, b: Rect): number {
  const shared = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  return shared <= 0 ? 0 : shared / Math.min(a.w, b.w);
}

/** The same, top to bottom. */
export function heightOverlap(a: Rect, b: Rect): number {
  const shared = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return shared <= 0 ? 0 : shared / Math.min(a.h, b.h);
}

/** Outlines that mostly cover the same spot: sharing over half the narrower one, in both directions. */
export const OVERLAP_LIMIT = 0.5;

/**
 * True when two outlines mostly cover the same spot. Both directions count: books lying flat in a
 * stack share the same span side to side but sit one above another, so they don't overlap.
 */
export function outlinesOverlap(a: Rect, b: Rect): boolean {
  return sideOverlap(a, b) > OVERLAP_LIMIT && heightOverlap(a, b) > OVERLAP_LIMIT;
}

/** Pairs of book outlines on the same shelf that mostly cover the same spot (loose or doubled outlines). */
export function countOverlapping(readings: { shelf: number; bbox: Rect; is_book: boolean }[]): number {
  let n = 0;
  const shelves = new Map<number, Rect[]>();
  for (const r of readings) if (r.is_book) shelves.set(r.shelf, [...(shelves.get(r.shelf) ?? []), r.bbox]);
  for (const boxes of shelves.values()) {
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (outlinesOverlap(boxes[i], boxes[j])) n++;
  }
  return n;
}

/**
 * Greedy one-to-one matching of readings to reference spines on the same shelf, nearest centre
 * first. Both directions count, so books lying flat in a stack (same span side to side, one above
 * another) are matched to the right book in the stack.
 */
function align(refs: Reference[], readings: Reading[]): Map<number, number> {
  const pairs: { ri: number; si: number; d: number }[] = [];
  refs.forEach((r, ri) =>
    readings.forEach((s, si) => {
      if (s.shelf !== r.shelf || !s.is_book) return;
      const dx = Math.abs(cx(r.bbox) - cx(s.bbox));
      const dy = Math.abs(cy(r.bbox) - cy(s.bbox));
      const tolX = Math.max(r.bbox.w, s.bbox.w) * 0.75 + 0.005;
      const tolY = Math.max(r.bbox.h, s.bbox.h) * 0.75 + 0.005;
      // Distance measured in "outline sizes", so a tall spine and a flat book weigh alike.
      if (dx <= tolX && dy <= tolY) pairs.push({ ri, si, d: Math.hypot(dx / tolX, dy / tolY) });
    }),
  );
  pairs.sort((a, b) => a.d - b.d);
  const refToReading = new Map<number, number>();
  const used = new Set<number>();
  for (const p of pairs) {
    if (refToReading.has(p.ri) || used.has(p.si)) continue;
    refToReading.set(p.ri, p.si);
    used.add(p.si);
  }
  return refToReading;
}

export function scoreComparison(
  refs: Reference[],
  runs: { model: string; readings: Reading[]; costUsd: number; ms: number }[],
): { rows: Row[]; scores: ModelScore[] } {
  const ordered = [...refs].sort((a, b) => a.shelf - b.shelf || cx(a.bbox) - cx(b.bbox));
  const rows: Row[] = ordered.map((r) => ({ shelf: r.shelf, x: cx(r.bbox), answer: r.title, bbox: r.bbox, byModel: {} }));
  const scores: ModelScore[] = [];

  for (const run of runs) {
    const map = align(ordered, run.readings);
    const s: ModelScore = {
      model: run.model,
      spines: run.readings.filter((x) => x.is_book).length,
      high: run.readings.filter((x) => x.is_book && x.confidence === 'high').length,
      known: 0, correct: 0, wrong: 0, wrongButSure: 0, missed: 0, extra: 0,
      overlapping: countOverlapping(run.readings),
      costUsd: run.costUsd,
      seconds: run.ms / 1000,
    };
    ordered.forEach((ref, i) => {
      const si = map.get(i);
      const reading = si === undefined ? null : run.readings[si];
      if (ref.title) s.known++;
      if (!reading) {
        rows[i].byModel[run.model] = null;
        if (ref.title) s.missed++;
        return;
      }
      const correct = ref.title ? titleSimilarity(reading.title, ref.title) >= CORRECT_SIMILARITY : null;
      rows[i].byModel[run.model] = { title: reading.title, confidence: reading.confidence, correct };
      if (correct === true) s.correct++;
      if (correct === false) {
        s.wrong++;
        if (reading.confidence === 'high') s.wrongButSure++;
      }
    });
    s.extra = s.spines - map.size;
    scores.push(s);
  }
  return { rows, scores };
}
