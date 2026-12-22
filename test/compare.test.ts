import { describe, expect, it } from 'vitest';
import { scoreComparison, type Reading, type Reference } from '../src/shared/compare';

const box = (x: number) => ({ x, y: 0.1, w: 0.03, h: 0.3 });
const refs: Reference[] = [
  { shelf: 1, bbox: box(0.1), title: 'Matilda' },
  { shelf: 1, bbox: box(0.2), title: 'The Gruffalo' },
  { shelf: 1, bbox: box(0.3), title: null }, // still in review
  { shelf: 2, bbox: box(0.1), title: 'Wonder' },
];
const read = (shelf: number, x: number, title: string, confidence: Reading['confidence'] = 'high'): Reading => ({
  shelf, bbox: box(x), title, author: '', confidence, is_book: true,
});

describe('scoreComparison', () => {
  it('counts correct, wrong, missed and extra spines per model', () => {
    const { scores, rows } = scoreComparison(refs, [
      { model: 'a', readings: [read(1, 0.101, 'Matilda'), read(1, 0.199, 'Gruffalo'), read(1, 0.3, 'Zog'), read(2, 0.1, 'Wonder')], costUsd: 0.2, ms: 30000 },
      { model: 'b', readings: [read(1, 0.1, 'Matlock'), read(1, 0.2, 'Gruffalo', 'low'), read(2, 0.5, 'Extra book')], costUsd: 0.01, ms: 8000 },
    ]);
    const [a, b] = scores;
    expect(a).toMatchObject({ known: 3, correct: 3, wrong: 0, missed: 0, extra: 0 });
    expect(b).toMatchObject({ known: 3, correct: 1, wrong: 1, wrongButSure: 1, missed: 1, extra: 1 });
    expect(rows).toHaveLength(4);
    expect(rows[0].byModel.b).toMatchObject({ title: 'Matlock', correct: false });
    expect(rows[2].byModel.a).toMatchObject({ title: 'Zog', correct: null }); // no answer yet
    expect(rows[3].byModel.b).toBeNull(); // missed Wonder
  });

  it('never matches across shelves or far-apart spines', () => {
    const { scores } = scoreComparison([{ shelf: 1, bbox: box(0.1), title: 'Matilda' }], [
      { model: 'a', readings: [read(2, 0.1, 'Matilda'), read(1, 0.4, 'Matilda')], costUsd: 0, ms: 0 },
    ]);
    expect(scores[0]).toMatchObject({ correct: 0, missed: 1, extra: 2 });
  });
});

import { countOverlapping, sideOverlap } from '../src/shared/compare';
import { parseVariant, variantKey, variantLabel } from '../src/shared/models';
import { readShelfPrompt } from '../src/worker/prompts';

describe('overlapping outlines', () => {
  // Real outlines from the Closet Bookcase, shelf 2 (fractions of the photo width).
  const fables = { x: 0.0542, y: 0.47, w: 0.0508, h: 0.48 }; // a thin spine mostly hidden, outlined far too wide
  const justSo = { x: 0.0603, y: 0.47, w: 0.0709, h: 0.48 };
  const justSoCover = { x: 0.0787, y: 0.4, w: 0.1313, h: 0.18 }; // Just So Stories' own cover, listed as another book
  const somethingBig = { x: 0.0935, y: 0.5, w: 0.0761, h: 0.45 };
  const tightFables = { x: 0.0542, y: 0.47, w: 0.006, h: 0.48 }; // what a tight outline would be: just the visible sliver
  const tightJustSo = { x: 0.0602, y: 0.47, w: 0.0333, h: 0.48 };

  it('measures how much of the narrower outline two outlines share', () => {
    expect(sideOverlap(fables, justSo)).toBeGreaterThan(0.8);
    expect(sideOverlap(tightFables, tightJustSo)).toBe(0); // touching, not overlapping
    expect(sideOverlap({ x: 0, y: 0, w: 0.1, h: 1 }, { x: 0.2, y: 0, w: 0.1, h: 1 })).toBe(0);
  });

  it('counts the loose outlines from that shelf, and none for tight ones', () => {
    const shelf = (bbox: { x: number; y: number; w: number; h: number }) => ({ shelf: 2, bbox, is_book: true });
    // Fables+Just So, Fables+cover, Just So+cover, Just So+Something BIG (the cover only clips Something BIG's top).
    expect(countOverlapping([fables, justSo, justSoCover, somethingBig].map(shelf))).toBe(4);
    expect(countOverlapping([tightFables, tightJustSo, { x: 0.0935, y: 0.5, w: 0.03, h: 0.45 }].map(shelf))).toBe(0);
    // Different shelves never count against each other; non-books are ignored.
    expect(countOverlapping([{ shelf: 1, bbox: fables, is_book: true }, { shelf: 2, bbox: justSo, is_book: true }])).toBe(0);
    expect(countOverlapping([shelf(fables), { shelf: 2, bbox: justSo, is_book: false }])).toBe(0);
  });
});

describe('spine instructions in comparisons', () => {
  it('names a model with or without the tighter-outline instructions', () => {
    expect(variantKey('claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(variantKey('claude-opus-5-5', 'tight')).toBe('claude-opus-5-5+tight');
    expect(parseVariant('claude-haiku-5-5+tight')).toEqual({ model: 'claude-haiku-5-5', prompt: 'tight' });
    expect(parseVariant('claude-opus-5-5')).toEqual({ model: 'claude-opus-5-5', prompt: 'standard' });
    expect(parseVariant('gpt-9+tight')).toBe(null);
    expect(parseVariant('claude-opus-5-5+loose')).toBe(null);
    expect(variantLabel('claude-opus-5-5+tight')).toBe('Opus 5.5 · tighter outlines');
    expect(variantLabel('claude-sonnet-5-5', true)).toBe('Sonnet 5.5');
    expect(variantLabel('claude-opus-5-6+tight', true)).toBe('Opus 5.6 · tight');
  });

  it('leaves the standard instructions exactly as they were, and adds the outline rules only when asked', () => {
    const standard = readShelfPrompt(2000, 1500).system;
    const tight = readShelfPrompt(2000, 1500, 'tight').system;
    expect(standard).not.toMatch(/Outlines matter/);
    expect(tight.startsWith(standard.slice(0, standard.indexOf('\nOnly mark confidence')))).toBe(true);
    expect(tight).toMatch(/visible part of each spine/);
    expect(tight).toMatch(/own front or back cover/);
  });
});

describe('books lying flat in a stack', () => {
  // Three books stacked flat: same span side to side, one above another (like the Anna Kadabra pile).
  const flat = (y: number) => ({ x: 0.6, y, w: 0.2, h: 0.03 });
  const stack = [flat(0.1), flat(0.135), flat(0.17)];

  it('are not counted as overlapping outlines', () => {
    expect(countOverlapping(stack.map((bbox) => ({ shelf: 1, bbox, is_book: true })))).toBe(0);
    // ...but two outlines on the same flat book are.
    expect(countOverlapping([flat(0.1), { ...flat(0.1), x: 0.62 }].map((bbox) => ({ shelf: 1, bbox, is_book: true })))).toBe(1);
  });

  it('are each scored against the right book in the stack', () => {
    const titles = ['El festival de brujería', 'Un lobo en escena', 'Pasteles peligrosos'];
    const stackRefs: Reference[] = stack.map((bbox, i) => ({ shelf: 1, bbox, title: titles[i] }));
    // Readings listed in a different order, and slightly offset: each must still pair with the book at its height.
    const readings: Reading[] = [2, 0, 1].map((i) => ({ shelf: 1, bbox: { ...stack[i], x: 0.605 }, title: titles[i], author: '', confidence: 'high', is_book: true }));
    const { scores } = scoreComparison(stackRefs, [{ model: 'a', readings, costUsd: 0, ms: 0 }]);
    expect(scores[0]).toMatchObject({ correct: 3, wrong: 0, missed: 0, extra: 0 });
  });
});
