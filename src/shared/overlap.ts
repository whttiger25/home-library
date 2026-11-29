// Split shelves: a wide shelf photographed as a left part and a right part, with some books in both.
import { titleSimilarity } from './text';

export const PARTS = ['whole', 'left', 'right'] as const;
export type Part = (typeof PARTS)[number];

export const isPart = (v: unknown): v is Part => typeof v === 'string' && (PARTS as readonly string[]).includes(v);
export const otherHalf = (p: Part): Part | null => (p === 'left' ? 'right' : p === 'right' ? 'left' : null);

/**
 * How many books at the end of the left photo are the same as the books at the start of the
 * right photo. Matches the *sequence* of titles (not just names), so two real copies of a book
 * standing side by side are not mistaken for an overlap. Blank (unreadable) titles don't count
 * either way; at least half of the overlapping pairs must be readable and agree.
 */
export function findOverlap(left: (string | null)[], right: (string | null)[], maxK = 10): number {
  for (let k = Math.min(maxK, left.length, right.length); k >= 1; k--) {
    let known = 0;
    let agree = 0;
    for (let i = 0; i < k; i++) {
      const a = left[left.length - k + i]?.trim();
      const b = right[i]?.trim();
      if (!a || !b) continue;
      known++;
      if (titleSimilarity(a, b) >= 0.7) agree++; // looser than elsewhere: the sequence must match too
    }
    if (known === 0 || agree < Math.ceil(k / 2)) continue;
    const allowed = k >= 4 ? 1 : 0; // one misread spine tolerated in a longer overlap
    if (known - agree <= allowed) return k;
  }
  return 0;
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
