import { describe, expect, it } from 'vitest';
import {
  assignSections, buildLayout, childAge, estimateCapacity, matches, outgrown, planMoves, sortBooks,
  type PlannerBook, type PlannerShelf, type Scheme,
} from '../src/shared/planner';

let n = 0;
const book = (o: Partial<PlannerBook>): PlannerBook => ({
  copy_id: ++n, title: `Book ${n}`, authors: ['Ann Author'], series: null, series_index: null, language: 'en',
  age_band: 'picture', genre: 'picture book', fiction: true, themes: [], tags: [], size_class: 'picture',
  shelf_id: null, position: null, ...o,
});
const shelf = (id: number, bookcase_id: number, idx: number, capacity: number, tall = false): PlannerShelf => ({ id, bookcase_id, idx, capacity, tall });

describe('sections', () => {
  it('matches filters', () => {
    const es = book({ language: 'es' });
    expect(matches(es, { languages: ['es'] })).toBe(true);
    expect(matches(es, { languages: ['en'] })).toBe(false);
    expect(matches(book({ themes: ['Trains'] }), { themes_any: ['trains'] })).toBe(true);
    expect(matches(book({ title: 'Thomas the Tank Engine' }), { keywords_any: ['thomas'] })).toBe(true);
    expect(matches(book({ age_band: 'chapter' }), { age_bands: ['board', 'picture'] })).toBe(false);
    expect(matches(book({ fiction: false }), { fiction: true })).toBe(false);
  });

  it('matches a keyword from the start of a word, not inside one', () => {
    const cat = (over: Parameters<typeof book>[0], k = 'Cat') => matches(book(over), { keywords_any: [k] });
    expect(['Black Cats', 'The Cat in the Hat', 'Splat (cat)', 'Cat'].map((title) => cat({ title }))).toEqual([true, true, true, true]);
    expect(['Education', 'Bobcat', 'Vacations'].map((title) => cat({ title }))).toEqual([false, false, false]);
    expect(cat({ title: 'Education of a Cat' })).toBe(true);
    expect(cat({ title: 'x', tags: ['cats'] })).toBe(true);
    expect(cat({ title: 'El niño y el árbol' }, 'árbol ')).toBe(true);
    expect(cat({ title: 'Smådjur' }, 'djur')).toBe(false);
  });

  it('puts each book in its first matching section, with a catch-all', () => {
    const books = [book({ language: 'es' }), book({ age_band: 'board' }), book({ age_band: 'adult' })];
    const s = assignSections(books, [
      { label: 'Español', filter: { languages: ['es'] }, sort: [], bookcase_ids: [] },
      { label: 'Little ones', filter: { age_bands: ['board'] }, sort: [], bookcase_ids: [] },
    ]);
    expect(s.map((x) => [x.section.label, x.books.length])).toEqual([['Español', 1], ['Little ones', 1], ['Everything else', 1]]);
  });

  it('keeps series together and in order', () => {
    const books = [
      book({ title: 'Z', series: 'Thomas & Friends', series_index: 3 }),
      book({ title: 'Solo' }),
      book({ title: 'A', series: 'Thomas & Friends', series_index: 1 }),
    ];
    expect(sortBooks(books, ['series']).map((b) => b.title)).toEqual(['A', 'Z', 'Solo']);
  });
});

describe('layout', () => {
  const scheme = (sections: Scheme['sections']): Scheme => ({ name: 's', summary: '', tradeoffs: '', sections });

  it('fills shelves in order, respects capacity and reports what does not fit', () => {
    const shelves = [shelf(1, 10, 1, 2), shelf(2, 10, 2, 2)];
    const books = Array.from({ length: 5 }, () => book({}));
    const l = buildLayout(books, shelves, scheme([]), [10]);
    expect(l.shelves.map((s) => s.segments.flatMap((g) => g.copy_ids).length)).toEqual([2, 2]);
    expect(l.overflow[0].copy_ids).toHaveLength(1);
    expect(l.warnings.join(' ')).toMatch(/don't fit/);
  });

  it('keeps a section on its allowed bookcases and low shelves first', () => {
    const shelves = [shelf(1, 10, 1, 3), shelf(2, 10, 2, 3), shelf(3, 20, 1, 3)];
    const kids = [book({ age_band: 'board' }), book({ age_band: 'board' })];
    const grown = [book({ age_band: 'adult' })];
    const l = buildLayout([...kids, ...grown], shelves, scheme([
      { label: 'Kids', filter: { age_bands: ['board'] }, sort: [], bookcase_ids: [10], low_shelves_first: true },
      { label: 'Grown-ups', filter: { age_bands: ['adult'] }, sort: [], bookcase_ids: [20] },
    ]), [10, 20]);
    const on = (id: number) => l.shelves.find((s) => s.shelf_id === id)!.segments.flatMap((g) => g.copy_ids);
    expect(on(2)).toEqual(kids.map((b) => b.copy_id)); // bottom shelf of bookcase 10
    expect(on(1)).toEqual([]);
    expect(on(3)).toEqual(grown.map((b) => b.copy_id));
  });

  it('puts oversized books on tall shelves, and warns when none are marked', () => {
    const big = book({ size_class: 'oversized' });
    const l = buildLayout([big, book({})], [shelf(1, 10, 1, 5), shelf(2, 10, 2, 5, true)], scheme([]), [10]);
    expect(l.shelves.find((s) => s.shelf_id === 2)!.segments[0].copy_ids).toContain(big.copy_id);
    const l2 = buildLayout([book({ size_class: 'oversized' })], [shelf(1, 10, 1, 5)], scheme([]), [10]);
    expect(l2.warnings.join(' ')).toMatch(/tall/);
  });
});

describe('moving plan', () => {
  it('swaps two shelves through a staging pile and counts moves', () => {
    const shelves = [shelf(1, 10, 1, 3), shelf(2, 10, 2, 3)];
    const es = [book({ language: 'es', shelf_id: 2, position: 1 }), book({ language: 'es', shelf_id: 2, position: 2 })];
    const en = [book({ language: 'en', shelf_id: 1, position: 1 }), book({ language: 'en', shelf_id: 1, position: 2 })];
    const books = [...es, ...en];
    const layout = buildLayout(books, shelves, { name: '', summary: '', tradeoffs: '', sections: [{ label: 'Español', filter: { languages: ['es'] }, sort: [], bookcase_ids: [] }] }, [10]);
    const plan = planMoves(books, layout, new Map(shelves.map((s) => [s.id, s])));
    expect(plan.moved).toBe(3); // 2 Spanish up to shelf 1; 1 English down (the other fits next to them)
    const [clear1, place1] = plan.steps;
    expect(clear1).toMatchObject({ kind: 'clear', shelf_id: 1 });
    expect(place1.kind).toBe('place');
    expect(place1.from.find((f) => f.source === 2)!.copy_ids).toEqual(es.map((b) => b.copy_id));
    // Everything that went to the staging pile is placed again later.
    const staged = plan.steps.filter((s) => s.kind === 'clear').flatMap((s) => s.from[0].copy_ids);
    const fromStaging = plan.steps.filter((s) => s.kind === 'place').flatMap((s) => s.from.filter((f) => f.source === 'staging').flatMap((f) => f.copy_ids));
    expect(fromStaging.sort()).toEqual(staged.filter((id) => !es.some((b) => b.copy_id === id)).sort());
    expect(plan.phases).toHaveLength(1);
  });

  it('needs no steps when everything is already in place', () => {
    const shelves = [shelf(1, 10, 1, 5)];
    const books = [book({ title: 'A', shelf_id: 1, position: 1 }), book({ title: 'B', shelf_id: 1, position: 2 })];
    const layout = buildLayout(books, shelves, { name: '', summary: '', tradeoffs: '', sections: [{ label: 'All', filter: {}, sort: ['title'], bookcase_ids: [] }] }, [10]);
    const plan = planMoves(books, layout, new Map(shelves.map((s) => [s.id, s])));
    expect(plan).toMatchObject({ moved: 0, reordered: 0, steps: [] });
  });

  it('splits long plans into phases under an hour, between shelves', () => {
    const shelves = Array.from({ length: 8 }, (_, i) => shelf(i + 1, i < 4 ? 10 : 20, (i % 4) + 1, 60));
    // 400 books all on the wrong shelf
    const books = Array.from({ length: 400 }, (_, i) => book({ title: `T${String(i).padStart(3, '0')}`, shelf_id: 8 - (i % 8), position: i }));
    const layout = buildLayout(books, shelves, { name: '', summary: '', tradeoffs: '', sections: [{ label: 'All', filter: {}, sort: ['title'], bookcase_ids: [] }] }, [10, 20]);
    const plan = planMoves(books, layout, new Map(shelves.map((s) => [s.id, s])));
    expect(plan.phases.length).toBeGreaterThan(1);
    for (const p of plan.phases) expect(p.minutes).toBeLessThanOrEqual(60);
  });
});

describe('capacity and outgrown', () => {
  it('estimates capacity from how full the shelf looks', () => {
    expect(estimateCapacity(40, 0.8)).toBe(50);
    expect(estimateCapacity(40, 1.2)).toBe(40);
    expect(estimateCapacity(0, 0.5)).toBe(0);
  });

  it('flags outgrown books for a 7-year-old', () => {
    expect(outgrown('board', 7)).toBe('likely');
    expect(outgrown('picture', 7)).toBe('borderline');
    expect(outgrown('early_reader', 7)).toBe(null);
    expect(outgrown('adult', 7)).toBe(null);
    expect(outgrown(null, 7)).toBe(null);
    expect(outgrown('picture', 9)).toBe('likely');
  });

  it('works out age from a birth month', () => {
    expect(childAge('2019-03', 7, new Date('2026-11-29'))).toBe(7);
    expect(childAge('2019-12', 7, new Date('2026-11-29'))).toBe(6);
    expect(childAge(null, 7)).toBe(7);
  });
});
