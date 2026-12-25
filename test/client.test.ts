// The app's own rules (no browser needed): what an edit sends, dates, amounts, and catalog refreshes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedFields, toForm, type FormSource } from '../src/client/bookForm';
import { parseDate } from '../src/client/filters';
import { dayHere, parseMoney } from '../src/client/format';
import { drawableEdge } from '../src/client/image';

const book = (copy: Record<string, unknown> = {}): FormSource => ({
  work: { title: 'Frog and Toad', subtitle: null, authors: ['Arnold Lobel'], themes: ['friendship'], genre: 'early reader', series_index: 2.5 },
  copy: { tags: [], wishlist: 0, loaned_to: null, loaned_at: null, notes: null, est_value: null, ...copy },
});
const edit = (d: FormSource, changes: Record<string, string | boolean>) => changedFields(toForm(d), { ...toForm(d), ...changes });

describe('editing a book sends only what changed', () => {
  it('sends nothing when nothing changed, whatever the stored capitals', () => {
    expect(edit(book(), {})).toEqual({});
  });
  it('never touches the status of a given-away or missing book', () => {
    expect(edit(book({ status: 'given_away' }), { notes: 'To Sam' })).toEqual({ notes: 'To Sam' });
    expect(edit(book({ status: 'missing' }), { title: 'Frog and Toad Together' })).toEqual({ title: 'Frog and Toad Together' });
  });
  it('lending and returning set the status, and returning clears the date', () => {
    expect(edit(book(), { loaned_to: 'Sam', loaned_at: '2026-12-01' })).toEqual({ loaned_to: 'Sam', loaned_at: '2026-12-01', status: 'loaned' });
    expect(edit(book({ loaned_to: 'Sam', loaned_at: '2026-12-01' }), { loaned_to: '' })).toEqual({ loaned_to: null, loaned_at: null, status: 'on_shelf' });
  });
  it('a loaned book stays loaned when something else is edited', () => {
    expect(edit(book({ loaned_to: 'Sam', status: 'loaned' }), { rating: '4' })).toEqual({ rating: 4 });
  });
  it('keeps cents and half numbers', () => {
    expect(edit(book(), { est_value: '12.99', series_index: '3.5' })).toEqual({ est_value: 12.99, series_index: 3.5 });
  });
});

describe('dates', () => {
  it('a day on its own is that day here, in any time zone', () => {
    const d = parseDate('2026-03-04')!;
    expect([d.getFullYear(), d.getMonth() + 1, d.getDate()]).toEqual([2026, 3, 4]);
  });
  it('today is the day on this phone, late in the evening too', () => {
    expect(dayHere(new Date(2026, 11, 24, 23, 30))).toBe('2026-12-24');
  });
  it('a stored time is UTC', () => {
    expect(parseDate('2026-03-04 05:06:07')!.toISOString()).toBe('2026-03-04T05:06:07.000Z');
    expect(parseDate(null)).toBeNull();
  });
});

describe('amounts', () => {
  it('reads the usual ways of writing one, and refuses the rest', () => {
    expect(['5.5', '$5.50', '5,50', ' 7 ', '0'].map(parseMoney)).toEqual([5.5, 5.5, 5.5, 7, 0]);
    expect(['', 'abc', '1,000', '-3', '5.5.5'].map(parseMoney)).toEqual([null, null, null, null, null]);
  });
});

describe('large photos', () => {
  it('stay whole when small enough, and otherwise fit what an iPhone can draw', () => {
    expect(drawableEdge(4032, 3024)).toBe(4032);
    const edge = drawableEdge(8064, 6048); // a 48-megapixel photo
    expect(edge * Math.round((edge * 6048) / 8064)).toBeLessThanOrEqual(4096 * 4096);
    expect(edge).toBeGreaterThan(4096);
  });
});

describe('refreshing the catalog after a change', () => {
  let replies: ((books: unknown[]) => void)[];
  beforeEach(() => {
    vi.resetModules();
    replies = [];
    vi.stubGlobal('fetch', () => new Promise((resolve) => replies.push((books) => resolve(new Response(JSON.stringify({ books, review: 0 }))))));
  });
  afterEach(() => vi.unstubAllGlobals());
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('a load already under way is followed by a fresh one, once', async () => {
    const { reloadCatalog } = await import('../src/client/catalog');
    const first = reloadCatalog();
    let done = false;
    const second = reloadCatalog().then(() => (done = true));
    reloadCatalog(); // a third change shares the second load
    expect(replies.length).toBe(1);
    replies[0]([]); // read before the change was saved
    await first;
    await settle();
    expect(replies.length).toBe(2);
    expect(done).toBe(false);
    replies[1]([]);
    await second;
    await settle();
    expect(replies.length).toBe(2);
  });
});
