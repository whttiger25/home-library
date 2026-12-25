import { describe, expect, it } from 'vitest';
import { averageColor, colorName } from '../src/shared/color';
import { buildIndex, groupSeries, search, type SearchRecord } from '../src/shared/search';

const books: SearchRecord[] = [
  { id: 1, title: 'Matilda', authors: ['Roald Dahl'] },
  { id: 2, title: 'Thomas the Tank Engine', authors: ['Rev. W. Awdry'], series: 'Thomas & Friends' },
  { id: 3, title: 'James the Red Engine', authors: ['Rev. W. Awdry'], series: 'Thomas & Friends' },
  { id: 4, title: '¿Dónde está Spot?', authors: ['Eric Hill'], tags: ['bedtime'] },
  { id: 5, title: 'The Gruffalo', authors: ['Julia Donaldson'], notes: 'Signed by the author', themes: ['monsters'] },
  { id: 6, title: 'Harry Potter and the Chamber of Secrets', authors: ['J. K. Rowling'], series: 'Harry Potter' },
];
const idx = buildIndex(books);
const ids = (q: string) => search(idx, q).map((r) => r.id);

describe('search', () => {
  it('finds by title, author, series, tags, notes and themes', () => {
    expect(ids('matilda')[0]).toBe(1);
    expect(ids('dahl')).toEqual([1]);
    expect(ids('thomas friends')).toEqual(expect.arrayContaining([2, 3]));
    expect(ids('bedtime')).toEqual([4]);
    expect(ids('signed')).toEqual([5]);
    expect(ids('monsters')).toEqual([5]);
  });

  it('is typo- and accent-tolerant and works on prefixes', () => {
    expect(ids('matlida')[0]).toBe(1);
    expect(ids('gruffallo')[0]).toBe(5);
    expect(ids('donde esta')[0]).toBe(4);
    expect(ids('thomas tank')[0]).toBe(2);
    expect(ids('harr pot')[0]).toBe(6);
    expect(ids('rowlng')).toContain(6);
  });

  it('requires every word to match and ranks title matches first', () => {
    expect(ids('matilda rowling')).toEqual([]);
    expect(ids('engine')).toEqual(expect.arrayContaining([2, 3]));
    expect(ids('red engine')[0]).toBe(3);
    expect(ids('')).toEqual([]);
  });

  it('searches 2,000 books well within 300 ms', () => {
    const words = ['dragon', 'moon', 'train', 'garden', 'secret', 'little', 'bear', 'ocean', 'castle', 'rabbit', 'winter', 'star'];
    const many: SearchRecord[] = Array.from({ length: 2000 }, (_, i) => ({
      id: i,
      title: `${words[i % 12]} ${words[(i * 7) % 12]} ${words[(i * 5) % 12]} ${i}`,
      authors: [`Author ${words[(i * 3) % 12]}`],
      series: i % 10 === 0 ? `Series ${words[i % 12]}` : null,
      notes: i % 3 === 0 ? 'a note about this book and where it came from' : null,
    }));
    const big = buildIndex(many);
    const t0 = performance.now();
    for (const q of ['dragon moon', 'trian', 'castle bear', 'author ocean', 'secrte garden']) search(big, q);
    const perQuery = (performance.now() - t0) / 5;
    expect(perQuery).toBeLessThan(300);
  });
});

describe('series', () => {
  it('groups variants of a series name, orders by number and finds gaps', () => {
    const g = groupSeries([
      { id: 1, title: 'B', series: 'Thomas & Friends', series_index: 3 },
      { id: 2, title: 'A', series: 'Thomas and Friends', series_index: 1 },
      { id: 3, title: 'C', series: 'thomas & friends', series_index: 5 },
      { id: 4, title: 'Solo', series: null, series_index: null },
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].books.map((b) => b.id)).toEqual([2, 1, 3]);
    expect(g[0].gaps).toEqual([2, 4]);
    expect(g[0].name).toBe('Thomas & Friends');
  });
  it('does not count a book on the wishlist as owned', () => {
    const vol = (n: number, wishlist = false) => ({ id: n, title: `Vol ${n}`, series: 'Narnia', series_index: n, wishlist });
    const [g] = groupSeries([vol(1), vol(2, true), vol(3), vol(7, true)]);
    expect(g.gaps).toEqual([2]);
    expect(g.books).toHaveLength(4);
  });
});

describe('spine colours', () => {
  it('names common spine colours', () => {
    expect(colorName(200, 30, 30)).toBe('red');
    expect(colorName(30, 60, 180)).toBe('blue');
    expect(colorName(40, 150, 60)).toBe('green');
    expect(colorName(240, 200, 40)).toBe('yellow');
    expect(colorName(240, 130, 20)).toBe('orange');
    expect(colorName(120, 70, 30)).toBe('brown');
    expect(colorName(20, 20, 20)).toBe('black');
    expect(colorName(245, 245, 240)).toBe('white');
    expect(colorName(128, 128, 128)).toBe('grey');
    expect(colorName(230, 120, 180)).toBe('pink');
    expect(colorName(110, 50, 160)).toBe('purple');
  });

  it('ignores printed text when averaging', () => {
    const px = new Uint8ClampedArray([200, 30, 30, 255, 255, 255, 255, 255, 200, 30, 30, 255, 0, 0, 0, 255]);
    expect(averageColor(px)).toEqual({ r: 200, g: 30, b: 30 });
  });
});
