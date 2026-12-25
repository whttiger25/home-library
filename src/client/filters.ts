// Find's filters: each category can hold several choices. A book matches a category when it matches
// ANY of the ticked choices, and must match EVERY category that has something ticked.
// Kept free of React so the rules can be unit-tested.
import { capitalize } from '../shared/text';
import type { CatalogBook } from '../shared/types';

const DAY = 86_400_000;

export const FILTER_KEYS = ['where', 'language', 'age', 'genre', 'fiction', 'read', 'owner', 'status', 'cover', 'author'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type Filters = Record<FilterKey, string[]>;

/** A stored date. "2026-03-04 05:06:07" is UTC; "2026-03-04" is that day here (read as UTC it would
 *  show as the day before in the Americas). */
export const parseDate = (s: string | null) => (s ? new Date(s.length <= 10 ? `${s}T00:00:00` : s.replace(' ', 'T') + 'Z') : null);

/** On a shelf in the records, but not seen in a photo for 30+ days. */
export function isMissing(b: CatalogBook): boolean {
  const seen = parseDate(b.last_seen);
  return !b.location && b.status === 'on_shelf' && !!seen && Date.now() - seen.getTime() > 30 * DAY;
}

export function emptyFilters(): Filters {
  return Object.fromEntries(FILTER_KEYS.map((k) => [k, []])) as unknown as Filters;
}

/**
 * Read filters from the address. Each choice is its own parameter (?where=3&where=5), so a value with a
 * comma in it is safe. Older links with a single value, or with ?room= / ?bookcase=, still work: a room
 * becomes all of its bookcases.
 */
export function parseFilters(params: URLSearchParams, books: CatalogBook[]): Filters {
  const f = emptyFilters();
  for (const k of FILTER_KEYS) f[k] = [...new Set(params.getAll(k).filter(Boolean))];
  const where = new Set(f.where);
  for (const id of params.getAll('bookcase')) if (id) where.add(id);
  const rooms = new Set(params.getAll('room').filter(Boolean));
  if (rooms.size) for (const b of books) if (b.location && rooms.has(String(b.location.room_id))) where.add(String(b.location.bookcase_id));
  f.where = [...where];
  return f;
}

/** Does this book match one choice in one category? */
export function matches(b: CatalogBook, key: FilterKey, v: string): boolean {
  switch (key) {
    case 'where':
      return String(b.location?.bookcase_id ?? '') === v;
    case 'language':
      return (b.language ?? '') === v;
    case 'age':
      return (b.age_band ?? '') === v;
    case 'genre':
      return (b.genre ?? '').toLowerCase() === v;
    case 'fiction':
      return String(b.fiction) === v;
    case 'read':
      return v === 'none' ? !b.read_status : b.read_status === v;
    case 'owner':
      return (b.owner ?? '') === v;
    case 'author':
      return b.authors.includes(v);
    case 'cover':
      return (v === 'missing') === !b.cover_url;
    case 'status':
      switch (v) {
        case 'on_shelf':
          return !!b.location && b.status === 'on_shelf';
        case 'loaned':
          return b.status === 'loaned';
        case 'wishlist':
          return b.wishlist && b.status !== 'given_away';
        case 'given_away':
          return b.status === 'given_away';
        case 'not_seen':
          // It was on a shelf once: not a wishlist book, nor one never given a place.
          return !b.location && b.status === 'on_shelf' && !b.wishlist && !!b.last_seen;
        case 'missing':
          return isMissing(b) || b.status === 'missing';
        default:
          return false;
      }
  }
}

/** Books you still have, or want: all but those given away. */
export const notGivenAway = (books: CatalogBook[]) => books.filter((b) => b.status !== 'given_away');

/**
 * Books matching every category (any choice within one); `except` leaves one category out, for its
 * counts. Books you gave away are left out unless Status › Given away is ticked.
 */
export function applyFilters(books: CatalogBook[], f: Filters, except?: FilterKey): CatalogBook[] {
  const keys = FILTER_KEYS.filter((k) => k !== except && f[k].length > 0);
  const from = except === 'status' || f.status.includes('given_away') ? books : notGivenAway(books);
  if (!keys.length) return from;
  return from.filter((b) => keys.every((k) => f[k].some((v) => matches(b, k, v))));
}

/**
 * How many books each choice would give with the other categories as they are, so a choice with 0
 * would add nothing.
 */
export function choiceCounts(books: CatalogBook[], f: Filters, key: FilterKey, values: string[]): Map<string, number> {
  const base = applyFilters(books, f, key);
  const counts = new Map(values.map((v) => [v, 0]));
  for (const b of base) for (const v of values) if (matches(b, key, v)) counts.set(v, counts.get(v)! + 1);
  return counts;
}

/** How many categories have something ticked. */
export function activeCount(f: Filters): number {
  return FILTER_KEYS.filter((k) => f[k].length > 0).length;
}

// ---------------------------------------------------------------- choices, summaries and chips

export interface Choice {
  value: string;
  label: string;
  /** For Where: the room this bookcase is in. */
  room?: { id: string; name: string };
}

export const FILTER_LABELS: Record<FilterKey, string> = {
  where: 'Where',
  language: 'Language',
  age: 'Age',
  genre: 'Genre',
  fiction: 'Fiction',
  read: 'Read',
  owner: 'Owner',
  status: 'Status',
  cover: 'Cover',
  author: 'Author',
};

const READ: [string, string][] = [['read', 'Read'], ['reading', 'Reading'], ['unread', 'Unread'], ['none', 'Read: not set']];
const STATUS: [string, string][] = [
  ['on_shelf', 'On a shelf'],
  ['loaned', 'Loaned out'],
  ['wishlist', 'Wishlist'],
  ['not_seen', 'Not seen in latest photo'],
  ['missing', 'Missing (30+ days)'],
  ['given_away', 'Given away'],
];

const pairs = (xs: [string, string][]): Choice[] => xs.map(([value, label]) => ({ value, label }));
const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));

/** Every choice each category offers, from the books in the catalog. */
export function filterChoices(books: CatalogBook[], ageBands: readonly { id: string; label: string }[], languageName: (code: string) => string): Record<FilterKey, Choice[]> {
  const cases = new Map<string, Choice>();
  for (const b of books) {
    const l = b.location;
    if (l) cases.set(String(l.bookcase_id), { value: String(l.bookcase_id), label: l.bookcase, room: { id: String(l.room_id), name: l.room } });
  }
  return {
    where: [...cases.values()].sort((a, b) => a.room!.name.localeCompare(b.room!.name) || a.label.localeCompare(b.label)),
    language: uniq(books.map((b) => b.language)).map((l) => ({ value: l, label: languageName(l) })),
    age: ageBands.map((a) => ({ value: a.id, label: a.label })),
    genre: uniq(books.map((b) => b.genre?.toLowerCase())).map((g) => ({ value: g, label: capitalize(g) })),
    fiction: pairs([['true', 'Fiction'], ['false', 'Nonfiction']]),
    read: pairs(READ),
    owner: uniq(books.map((b) => b.owner)).map((o) => ({ value: o, label: o })),
    status: pairs(STATUS),
    cover: pairs([['missing', 'No cover'], ['has', 'Has a cover']]),
    author: [],
  };
}

/** Where's bookcases grouped by room, in order. */
export function roomsOf(cases: Choice[]): { id: string; name: string; cases: Choice[] }[] {
  const rooms = new Map<string, { id: string; name: string; cases: Choice[] }>();
  for (const c of cases) {
    const r = rooms.get(c.room!.id) ?? { ...c.room!, cases: [] };
    r.cases.push(c);
    rooms.set(r.id, r);
  }
  return [...rooms.values()];
}

export interface Chip {
  label: string;
  /** The category's choices once this chip is removed. */
  without: string[];
}

/**
 * What is ticked in one category, as chips. For Where, a room with every bookcase ticked is one chip;
 * otherwise each bookcase is its own chip, with its room.
 */
export function chipsFor(key: FilterKey, f: Filters, choices: Record<FilterKey, Choice[]>): Chip[] {
  const picked = f[key];
  if (!picked.length) return [];
  const minus = (vs: string[]) => picked.filter((p) => !vs.includes(p));
  if (key === 'where') {
    const set = new Set(picked);
    const out: Chip[] = [];
    const known = new Set<string>();
    for (const r of roomsOf(choices.where)) {
      const ids = r.cases.map((c) => c.value);
      ids.forEach((id) => known.add(id));
      if (ids.every((id) => set.has(id))) out.push({ label: r.name, without: minus(ids) });
      else for (const c of r.cases) if (set.has(c.value)) out.push({ label: `${c.label} · ${r.name}`, without: minus([c.value]) });
    }
    // A bookcase with no books left on it still shows, so it can be removed.
    for (const id of picked) if (!known.has(id)) out.push({ label: `Bookcase ${id}`, without: minus([id]) });
    return out;
  }
  const label = new Map(choices[key].map((c) => [c.value, c.label]));
  // In the checklist's order, not the order they were ticked.
  const order = new Map(choices[key].map((c, i) => [c.value, i]));
  const sorted = [...picked].sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
  return sorted.map((v) => ({ label: key === 'author' ? `Author: ${v}` : (label.get(v) ?? v), without: minus([v]) }));
}

/** A category's row in the panel: "Any", the one or two things ticked, or how many. */
export function summaryFor(key: FilterKey, f: Filters, choices: Record<FilterKey, Choice[]>): string {
  const chips = chipsFor(key, f, choices);
  if (!chips.length) return 'Any';
  if (chips.length <= 2) return chips.map((c) => (key === 'where' ? c.label.split(' · ')[0] : c.label)).join(', ');
  return key === 'where' ? `${f.where.length} bookcases` : `${chips.length} chosen`;
}

// ---------------------------------------------------------------- random order

/** A well-mixed number from a book and a seed (so each seed gives its own order). */
function mix(id: number, seed: number): number {
  let h = (Math.imul(id, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Books in a random order that depends only on the seed: the same seed always gives the same order
 * (so it holds while you scroll, filter or leave and come back), and a new seed shuffles again.
 * Filtering keeps the remaining books in the same relative order.
 */
export function shuffled<T extends { copy_id: number }>(books: T[], seed: number): T[] {
  return books
    .map((b) => ({ b, k: mix(b.copy_id, seed) }))
    .sort((x, y) => x.k - y.k || x.b.copy_id - y.b.copy_id)
    .map((x) => x.b);
}

export function newSeed(): number {
  return Math.floor(Math.random() * 1_000_000_000) + 1;
}
