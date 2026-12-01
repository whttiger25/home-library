// Split shelves: a wide shelf photographed as a left part and a right part, with some books in both.
import { outlinesOverlap } from './compare';
import type { Rect } from './geometry';
import { titleSimilarity } from './text';

export const PARTS = ['whole', 'left', 'right'] as const;
export type Part = (typeof PARTS)[number];

export const isPart = (v: unknown): v is Part => typeof v === 'string' && (PARTS as readonly string[]).includes(v);
export const otherHalf = (p: Part): Part | null => (p === 'left' ? 'right' : p === 'right' ? 'left' : null);

/**
 * Which books the left and right photos both show. Slides the start of the right photo along the
 * end of the left photo and picks the position where the most titles agree, then returns the run
 * of positions from the first to the last agreeing pair (a misread book in between counts as the
 * same book). Books past the overlap that disagree are left alone: they might be real, different
 * books.
 *
 * Needs at least two agreeing titles, at least 60% of readable pairs agreeing, so two real copies
 * of a book on either side are not merged. The exception is a single shared book exactly at the
 * seam (last of the left photo = first of the right one).
 *
 * Returns pairs of [index in left, index in right].
 */
export function alignHalves(left: (string | null)[], right: (string | null)[]): [number, number][] {
  let best: { agree: number; known: number; span: [number, number][] } | null = null;
  for (let s = 0; s < left.length; s++) {
    const pairs: [number, number][] = [];
    const agreeAt: number[] = [];
    let known = 0;
    for (let i = s, j = 0; i < left.length && j < right.length; i++, j++) {
      pairs.push([i, j]);
      const a = left[i]?.trim();
      const b = right[j]?.trim();
      if (!a || !b) continue;
      known++;
      if (titleSimilarity(a, b) >= 0.7) agreeAt.push(pairs.length - 1); // looser than elsewhere: the order must match too
    }
    const agree = agreeAt.length;
    if (agree === 0 || agree / known < 0.6) continue;
    const seamOnly = agree === 1 && pairs.length === 1;
    if (agree < 2 && !seamOnly) continue;
    if (!best || agree > best.agree || (agree === best.agree && known < best.known)) {
      best = { agree, known, span: pairs.slice(agreeAt[0], agreeAt[agree - 1] + 1) };
    }
  }
  return best?.span ?? [];
}

/** Number of books shared by the two photos (see alignHalves). */
export function findOverlap(left: (string | null)[], right: (string | null)[]): number {
  return alignHalves(left, right).length;
}

/**
 * A left-to-right sort key across the whole shelf: the left part occupies 0–0.5, the right part
 * 0.5–1, and a whole-width photo 0–1 (x = spine centre within its own photo, 0–1).
 */
export function shelfOrderKey(part: Part | null | undefined, x: number): number {
  if (part === 'left') return x * 0.5;
  if (part === 'right') return 0.5 + x * 0.5;
  return x;
}

/**
 * Spines read twice where two sections of one photo overlap. Each section claims the spines whose
 * centre falls in its part of the shelf, but a loose outline has a shifted centre, so both
 * sections can claim the same spine. Two sightings from different sections with the same title
 * and outlines covering the same spot are one book. Returns pairs of row ids, each row used once.
 */
export function sectionDuplicates(rows: { id: number; crop_id: number | null; bbox: Rect; title: string | null }[]): [number, number][] {
  const candidates: { a: number; b: number; title: number }[] = [];
  for (let i = 0; i < rows.length; i++)
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i];
      const b = rows[j];
      if (a.crop_id == null || b.crop_id == null || a.crop_id === b.crop_id) continue;
      if (!a.title?.trim() || !b.title?.trim()) continue;
      // Cheap geometry first: only the few pairs whose outlines overlap get a title comparison
      // (a 150-book shelf has ~11,000 pairs; the Worker has about 10 ms of CPU).
      if (!outlinesOverlap(a.bbox, b.bbox)) continue;
      const t = titleSimilarity(a.title, b.title);
      if (t >= 0.9) candidates.push({ a: i, b: j, title: t });
    }
  candidates.sort((x, y) => y.title - x.title);
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  for (const c of candidates) {
    if (used.has(c.a) || used.has(c.b)) continue;
    used.add(c.a);
    used.add(c.b);
    pairs.push([rows[c.a].id, rows[c.b].id]);
  }
  return pairs;
}
