// Find's multi-choice filters: any-of within a category, all-of across categories, old links.
import { describe, expect, it } from 'vitest';
import type { CatalogBook, Location } from '../src/shared/types';
import { AGE_BANDS } from '../src/shared/types';
import { activeCount, applyFilters, chipsFor, choiceCounts, emptyFilters, filterChoices, parseFilters, summaryFor } from '../src/client/filters';
import type { Filters } from '../src/client/filters';

let next = 1;
function at(room_id: number, room: string, bookcase_id: number, bookcase: string): Location {
  return { room_id, room, bookcase_id, bookcase, shelf_id: 1, shelf: 1, position: 1, photo_id: null, bbox: null, seen_at: '2026-11-01' };
}
const STUDY_A = at(1, 'Study', 10, 'Tall case');
const STUDY_B = at(1, 'Study', 11, 'Desk case');
const HANNAH = at(2, "Hannah's room", 20, 'Closet Bookcase');

function book(over: Partial<CatalogBook>): CatalogBook {
  const id = next++;
  return {
    copy_id: id, work_id: id, title: `Book ${id}`, subtitle: null, authors: [], series: null, series_index: null, language: 'en', age_band: null,
    genre: null, fiction: null, themes: [], cover_url: 'x.jpg', read_status: null, rating: null, notes: null, tags: [], owner: null, loaned_to: null,
    loaned_at: null, wishlist: false, status: 'on_shelf', spine_color: null, last_seen: '2026-11-01', location: null, ...over,
  };
}

const books = [
  book({ title: 'a', location: STUDY_A, age_band: 'picture', language: 'en' }),
  book({ title: 'b', location: STUDY_B, age_band: 'chapter', language: 'sv' }),
  book({ title: 'c', location: HANNAH, age_band: 'picture', language: 'sv', cover_url: null }),
  book({ title: 'd', location: HANNAH, age_band: 'board', language: 'en' }),
  book({ title: 'e', location: null, age_band: 'picture', status: 'loaned' }),
];
const titles = (xs: CatalogBook[]) => xs.map((b) => b.title).join('');
const with_ = (over: Partial<Filters>): Filters => ({ ...emptyFilters(), ...over });

describe('Find filters', () => {
  it('matches any ticked choice within a category', () => {
    expect(titles(applyFilters(books, with_({ where: ['10', '20'] })))).toBe('acd');
    expect(titles(applyFilters(books, with_({ age: ['picture', 'board'] })))).toBe('acde');
  });

  it('needs every category with something ticked', () => {
    expect(titles(applyFilters(books, with_({ where: ['10', '20'], age: ['picture'] })))).toBe('ac');
    expect(titles(applyFilters(books, with_({ where: ['10', '20'], age: ['picture'], language: ['sv'] })))).toBe('c');
    expect(titles(applyFilters(books, emptyFilters()))).toBe('abcde');
  });

  it('leaves out books given away, unless that is ticked', () => {
    const all = [...books, book({ title: 'g', status: 'given_away', language: 'sv', wishlist: true })];
    expect(titles(applyFilters(all, emptyFilters()))).toBe('abcde');
    expect(titles(applyFilters(all, with_({ language: ['sv'] })))).toBe('bc');
    expect(titles(applyFilters(all, with_({ status: ['given_away'] })))).toBe('g');
    expect(titles(applyFilters(all, with_({ status: ['given_away', 'loaned'], language: ['sv', 'en'] })))).toBe('eg');
    // Its own count shows, and no other choice counts it.
    expect(choiceCounts(all, emptyFilters(), 'status', ['given_away', 'wishlist', 'loaned'])).toEqual(new Map([['given_away', 1], ['wishlist', 0], ['loaned', 1]]));
    expect(choiceCounts(all, emptyFilters(), 'language', ['sv']).get('sv')).toBe(2);
  });

  it('handles choices that are not plain fields', () => {
    expect(titles(applyFilters(books, with_({ cover: ['missing'] })))).toBe('c');
    expect(titles(applyFilters(books, with_({ cover: ['missing', 'has'] })))).toBe('abcde');
    expect(titles(applyFilters(books, with_({ status: ['loaned', 'on_shelf'] })))).toBe('abcde');
    expect(titles(applyFilters(books, with_({ status: ['loaned'] })))).toBe('e');
    expect(titles(applyFilters(books, with_({ read: ['none'] })))).toBe('abcde');
  });

  it('reads several choices per parameter, and old single-value links', () => {
    const f = parseFilters(new URLSearchParams('where=10&where=20&age=picture&genre=a%2C+b'), books);
    expect(f.where).toEqual(['10', '20']);
    expect(f.age).toEqual(['picture']);
    expect(f.genre).toEqual(['a, b']); // a comma inside a value stays one value
    expect(activeCount(f)).toBe(3);
    // ?room= becomes all of that room's bookcases; ?bookcase= is one bookcase.
    expect(parseFilters(new URLSearchParams('room=1'), books).where.sort()).toEqual(['10', '11']);
    expect(parseFilters(new URLSearchParams('bookcase=20&room=1'), books).where.sort()).toEqual(['10', '11', '20']);
    expect(parseFilters(new URLSearchParams('cover=missing'), books).cover).toEqual(['missing']);
  });

  it('counts each choice with the other categories applied, not its own', () => {
    const f = with_({ where: ['10'], age: ['picture'] });
    const age = choiceCounts(books, f, 'age', ['picture', 'chapter', 'board']);
    expect([...age]).toEqual([['picture', 1], ['chapter', 0], ['board', 0]]);
    const where = choiceCounts(books, f, 'where', ['10', '11', '20']);
    expect([...where]).toEqual([['10', 1], ['11', 0], ['20', 1]]);
  });

  it('shows a whole room as one chip, and odd bookcases with their room', () => {
    const choices = filterChoices(books, AGE_BANDS, (c) => c);
    expect(choices.where.map((c) => c.label)).toEqual(["Closet Bookcase", 'Desk case', 'Tall case']);
    const whole = with_({ where: ['10', '11'] });
    expect(chipsFor('where', whole, choices).map((c) => c.label)).toEqual(['Study']);
    expect(chipsFor('where', whole, choices)[0].without).toEqual([]);
    const mixed = with_({ where: ['10', '20'] });
    expect(chipsFor('where', mixed, choices).map((c) => c.label)).toEqual(["Hannah's room", 'Tall case · Study']); // Hannah's room has only that bookcase
    expect(summaryFor('where', mixed, choices)).toBe("Hannah's room, Tall case");
    expect(summaryFor('where', with_({ where: ['11'] }), choices)).toBe('Desk case');
    expect(summaryFor('where', with_({ where: ['10', '11', '20'] }), choices)).toBe("Hannah's room, Study");
    expect(summaryFor('age', with_({ age: ['picture', 'board', 'chapter'] }), choices)).toBe('3 chosen');
    expect(summaryFor('age', emptyFilters(), choices)).toBe('Any');
    expect(summaryFor('age', with_({ age: ['picture', 'board'] }), choices)).toBe('Board book (0–3), Picture book (3–7)');
  });
});

describe('random order', () => {
  it('is the same for the same seed, different for another, and keeps every book', async () => {
    const { shuffled } = await import('../src/client/filters');
    const many = Array.from({ length: 50 }, (_, i) => ({ copy_id: i + 1 }));
    const a = shuffled(many, 42).map((b) => b.copy_id);
    expect(shuffled(many, 42).map((b) => b.copy_id)).toEqual(a);
    expect(shuffled(many, 43).map((b) => b.copy_id)).not.toEqual(a);
    expect([...a].sort((x, y) => x - y)).toEqual(many.map((b) => b.copy_id));
    expect(a).not.toEqual(many.map((b) => b.copy_id)); // actually shuffled
  });

  it('filtering keeps the remaining books in the same order', async () => {
    const { shuffled } = await import('../src/client/filters');
    const many = Array.from({ length: 50 }, (_, i) => ({ copy_id: i + 1 }));
    const all = shuffled(many, 7).map((b) => b.copy_id);
    const evens = shuffled(many.filter((b) => b.copy_id % 2 === 0), 7).map((b) => b.copy_id);
    expect(evens).toEqual(all.filter((id) => id % 2 === 0));
  });
});
