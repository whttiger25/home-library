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

/** How much of the narrower box two boxes share, side to side: 0 = apart or just touching, 1 = one inside the other. */
export function sideOverlap(a: Rect, b: Rect): number {
  const shared = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  return shared <= 0 ? 0 : shared / Math.min(a.w, b.w);
}

/** Outlines that mostly cover the same spot as a neighbour's: shared width over half the narrower one. */
export const OVERLAP_LIMIT = 0.5;

/** Neighbouring pairs of book outlines on the same shelf that overlap by more than OVERLAP_LIMIT. */
export function countOverlapping(readings: { shelf: number; bbox: Rect; is_book: boolean }[]): number {
  let n = 0;
  const shelves = new Map<number, Rect[]>();
  for (const r of readings) if (r.is_book) shelves.set(r.shelf, [...(shelves.get(r.shelf) ?? []), r.bbox]);
  for (const boxes of shelves.values()) {
    boxes.sort((a, b) => cx(a) - cx(b));
    for (let i = 1; i < boxes.length; i++) if (sideOverlap(boxes[i - 1], boxes[i]) > OVERLAP_LIMIT) n++;
  }
  return n;
}

/** Greedy one-to-one matching of readings to reference spines on the same shelf, nearest center first. */
function align(refs: Reference[], readings: Reading[]): Map<number, number> {
  const pairs: { ri: number; si: number; d: number }[] = [];
  refs.forEach((r, ri) =>
    readings.forEach((s, si) => {
      if (s.shelf !== r.shelf || !s.is_book) return;
      const d = Math.abs(cx(r.bbox) - cx(s.bbox));
      const tolerance = Math.max(r.bbox.w, s.bbox.w) * 0.75 + 0.005;
      if (d <= tolerance) pairs.push({ ri, si, d });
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
