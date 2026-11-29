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
