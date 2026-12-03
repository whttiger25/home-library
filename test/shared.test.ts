import { describe, expect, it } from 'vitest';
import { costUsd } from '../src/shared/cost';
import { cropBoxToPhoto, normalizeShelves, ownsBox, planCrops, positionsLeftToRight } from '../src/shared/geometry';
import { authorSimilarity, cleanIsbn, normalizeTitle, similarity, titleSimilarity, workKey } from '../src/shared/text';

describe('planCrops', () => {
  const shelf = { idx: 1, x: 0.05, y: 0.2, w: 0.9, h: 0.15 };

  it('keeps a shelf in one crop when it fits the vision limit', () => {
    const plans = planCrops([shelf], 2000, 2600);
    expect(plans).toHaveLength(1);
    expect(plans[0].own_x0).toBeCloseTo(0.05);
    expect(plans[0].own_x1).toBeGreaterThanOrEqual(0.95);
  });

  it('splits a wide shelf from a full-resolution photo into overlapping segments', () => {
    const plans = planCrops([shelf], 4032, 3024); // landscape iPhone photo: shelf ~3630px wide
    expect(plans.length).toBe(2);
    for (const p of plans) expect(p.w * 4032).toBeLessThanOrEqual(2576 + 1);
    // neighbours overlap, ownership does not
    expect(plans[1].x).toBeLessThan(plans[0].x + plans[0].w);
    expect(plans[0].own_x1).toBeCloseTo(plans[1].own_x0);
    // the whole shelf is owned
    expect(plans[0].own_x0).toBeCloseTo(0.05);
    expect(plans[1].own_x1).toBeGreaterThanOrEqual(0.95);
  });

  it('pads vertically but stays inside the photo', () => {
    const [p] = planCrops([{ idx: 1, x: 0, y: 0, w: 1, h: 0.1 }], 1000, 1000);
    expect(p.y).toBe(0);
    expect(p.h).toBeGreaterThan(0.1);
  });
});

describe('crop -> photo mapping', () => {
  const crop = { x: 0.5, y: 0.25, w: 0.5, h: 0.25, own_x0: 0.53, own_x1: 1 };

  it('maps pixel boxes in a crop to normalized photo coordinates', () => {
    const b = cropBoxToPhoto({ x: 100, y: 0, w: 50, h: 400 }, crop, 1000, 400);
    expect(b.x).toBeCloseTo(0.55);
    expect(b.y).toBeCloseTo(0.25);
    expect(b.w).toBeCloseTo(0.025);
    expect(b.h).toBeCloseTo(0.25);
  });

  it('counts a spine only in the crop that owns its center', () => {
    expect(ownsBox({ x: 0.51, y: 0, w: 0.01, h: 1 }, crop)).toBe(false);
    expect(ownsBox({ x: 0.6, y: 0, w: 0.01, h: 1 }, crop)).toBe(true);
  });

  it('orders spines left to right', () => {
    expect(positionsLeftToRight([{ x: 0.5, y: 0, w: 0.1, h: 1 }, { x: 0.1, y: 0, w: 0.1, h: 1 }, { x: 0.3, y: 0, w: 0.1, h: 1 }])).toEqual([3, 1, 2]);
  });

  it('normalizes layout shelves top to bottom with the requested indexes', () => {
    const r = normalizeShelves(
      [
        { x0: 0, y0: 600, x1: 1000, y1: 900 },
        { x0: 0, y0: 100, x1: 1000, y1: 400 },
      ],
      1000,
      1000,
      [2, 3],
    );
    expect(r.map((s) => s.idx)).toEqual([2, 3]);
    expect(r[0].y).toBeCloseTo(0.1);
  });
});

describe('text matching', () => {
  it('ignores accents, case, punctuation and leading articles', () => {
    expect(normalizeTitle('El Pollo Pepe')).toBe('pollo pepe');
    expect(similarity('¿Dónde está Spot?', 'Donde esta Spot')).toBe(1);
    expect(normalizeTitle('The Gruffalo')).toBe(normalizeTitle('Gruffalo'));
  });

  it('scores close titles high and different titles low', () => {
    expect(similarity('Thomas the Tank Engine', 'Thomas the tank engine')).toBe(1);
    expect(similarity('Harry Potter and the Chamber of Secrets', 'Harry Potter and the Chamber of Secret')).toBeGreaterThan(0.9);
    expect(similarity('Matilda', 'The Very Hungry Caterpillar')).toBeLessThan(0.3);
  });

  it('tolerates a spine without the subtitle', () => {
    expect(titleSimilarity('Wonder', 'Wonder: A Novel')).toBe(1);
  });

  it('matches authors by last name', () => {
    expect(authorSimilarity('Dahl', ['Roald Dahl'])).toBe(1);
    expect(authorSimilarity('', ['Roald Dahl'])).toBe(0.5);
    expect(authorSimilarity('Rowling', ['Roald Dahl'])).toBeLessThan(0.5);
  });

  it('builds the same de-duplication key for the same book', () => {
    expect(workKey('The Gruffalo', ['Julia Donaldson'])).toBe(workKey('Gruffalo', ['julia DONALDSON']));
  });

  it('validates ISBNs', () => {
    expect(cleanIsbn('978-0-14-032872-1')).toBe('9780140328721'); // Matilda
    expect(cleanIsbn('0-14-032872-6')).toBe('0140328726');
    expect(cleanIsbn('0140328727')).toBe(null);
    expect(cleanIsbn('9780140328722')).toBe(null);
    expect(cleanIsbn('hello')).toBe(null);
  });
});

describe('cost', () => {
  it('prices Opus 5.5 at $4 / $20 per million tokens', () => {
    expect(costUsd('claude-opus-5-5', { input_tokens: 30_000, output_tokens: 6_000 })).toBeCloseTo(0.24);
  });
  it('uses a conservative price for unknown models', () => {
    expect(costUsd('some-new-model', { input_tokens: 1_000_000, output_tokens: 0 })).toBe(8);
  });
});

import { positionText } from '../src/shared/text';
describe('shelf position in words', () => {
  it('counts from the nearer end of the shelf', () => {
    expect(positionText(147, 150)).toBe('#4 from right');
    expect(positionText(3, 150)).toBe('#3 from left');
    expect(positionText(150, 150)).toBe('#1 from right');
    expect(positionText(5, 9, 'long')).toBe('book 5 from the left'); // the middle: left
    expect(positionText(6, 9, 'long')).toBe('book 4 from the right');
  });
  it('falls back to from the left when the shelf size is unknown', () => {
    expect(positionText(147, null)).toBe('#147 from left');
    expect(positionText(147, 100)).toBe('#147 from left'); // inconsistent total: don't guess
    expect(positionText(null, 150)).toBe('');
  });
});

import { languageName } from '../src/shared/types';
describe('language names', () => {
  it('names any language code, not just the ones in the list', () => {
    expect(languageName('sv')).toBe('Swedish'); // Hemma hos mig
    expect(languageName('es')).toBe('Spanish');
    expect(languageName('is')).toBe('Icelandic'); // not in the list: the browser's names
    expect(languageName('eu')).toBe('Basque');
    expect(languageName('')).toBe('');
    expect(languageName(null)).toBe('');
    expect(languageName('not a code')).toBe('not a code');
  });
});

describe('capitalize', () => {
  it('capitalises the first letter only, leaving the rest as it is', async () => {
    const { capitalize } = await import('../src/shared/text');
    expect(capitalize('science')).toBe('Science');
    expect(capitalize('picture book')).toBe('Picture book');
    expect(capitalize('DNA')).toBe('DNA');
    expect(capitalize('')).toBe('');
    expect(capitalize(null)).toBe('');
  });
});
