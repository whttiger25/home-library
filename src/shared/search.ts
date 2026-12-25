// Instant, typo-tolerant catalog search. Runs in the browser over the whole catalog (a home
// library is small enough), so results appear as you type with no server round trip.
import { normalize } from './text';

export interface SearchRecord {
  id: number;
  title: string;
  subtitle?: string | null;
  authors: string[];
  series?: string | null;
  tags?: string[];
  notes?: string | null;
  genre?: string | null;
  themes?: string[];
}

const FIELDS = [
  { key: 'title', weight: 3 },
  { key: 'series', weight: 2.5 },
  { key: 'authors', weight: 2 },
  { key: 'tags', weight: 1.5 },
  { key: 'themes', weight: 1.2 },
  { key: 'genre', weight: 1 },
  { key: 'subtitle', weight: 1 },
  { key: 'notes', weight: 0.8 },
] as const;

interface Tok {
  t: string;
  grams: Set<string>;
}

interface Entry {
  id: number;
  fields: { weight: number; toks: Tok[]; text: string }[];
}

export interface SearchIndex {
  entries: Entry[];
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'el', 'la', 'los', 'las', 'de', 'y', 'un', 'una']);

function grams(t: string): Set<string> {
  const s = ` ${t} `;
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function tokenize(text: string): Tok[] {
  return normalize(text)
    .split(' ')
    .filter(Boolean)
    .map((t) => ({ t, grams: grams(t) }));
}

function fieldText(r: SearchRecord, key: (typeof FIELDS)[number]['key']): string {
  const v = r[key];
  return Array.isArray(v) ? v.join(' ') : (v ?? '');
}

export function buildIndex(records: SearchRecord[]): SearchIndex {
  return {
    entries: records.map((r) => ({
      id: r.id,
      fields: FIELDS.map((f) => {
        const text = fieldText(r, f.key);
        return { weight: f.weight, toks: tokenize(text), text: normalize(text) };
      }),
    })),
  };
}

function dice(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const g of a) if (b.has(g)) n++;
  return (2 * n) / (a.size + b.size);
}

/** How well one query word matches one indexed word: exact > prefix > inside > close typo. */
function tokenScore(q: Tok, d: Tok): number {
  if (q.t === d.t) return 1;
  if (q.t.length >= 2 && d.t.startsWith(q.t)) return 0.9;
  if (q.t.length === 1 && /\p{L}/u.test(q.t) && d.t.startsWith(q.t)) return 0.5; // first letter typed so far
  if (q.t.length >= 3 && d.t.includes(q.t)) return 0.7;
  if (q.t.length >= 4 && Math.abs(q.t.length - d.t.length) <= 2) {
    const sim = dice(q.grams, d.grams);
    if (sim >= 0.6) return sim * 0.8;
  }
  return 0;
}

/**
 * Every meaningful query word must match somewhere in the record (exactly, as a prefix,
 * inside a word, or with a small typo). Results are ranked by weighted field matches.
 */
export function search(index: SearchIndex, query: string, limit = 500): { id: number; score: number }[] {
  const all = tokenize(query);
  const q = all.filter((t) => !STOP.has(t.t));
  const terms = q.length ? q : all;
  if (terms.length === 0) return [];
  const phrase = normalize(query);
  const out: { id: number; score: number }[] = [];

  for (const e of index.entries) {
    let total = 0;
    let ok = true;
    for (const qt of terms) {
      let best = 0;
      for (const f of e.fields) {
        for (const dt of f.toks) {
          const s = tokenScore(qt, dt) * f.weight;
          if (s > best) best = s;
        }
      }
      if (best === 0) {
        ok = false;
        break;
      }
      total += best;
    }
    if (!ok) continue;
    // Bonus when the whole query appears as typed, especially at the start of the title.
    if (phrase.length >= 3) {
      if (e.fields[0].text.startsWith(phrase)) total += 3;
      else if (e.fields.some((f) => f.text.includes(phrase))) total += 1.5;
    }
    out.push({ id: e.id, score: total });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

// ---------------------------------------------------------------- series

export interface SeriesBook {
  id: number;
  series: string | null | undefined;
  series_index: number | null | undefined;
  title: string;
  /** Wanted, not owned. */
  wishlist?: boolean;
}

export interface SeriesGroup<T extends SeriesBook> {
  name: string;
  books: T[];
  /** Whole-number volumes missing between 1 and the highest number owned. (On the wishlist isn't owned.) */
  gaps: number[];
}

/** Group books by series (case/accents/"&" vs "and" ignored), ordered by series number then title. */
export function groupSeries<T extends SeriesBook>(books: T[]): SeriesGroup<T>[] {
  const groups = new Map<string, { names: Map<string, number>; books: T[] }>();
  for (const b of books) {
    if (!b.series?.trim()) continue;
    const key = normalize(b.series).replace(/\b(series|the)\b/g, '').replace(/\s+/g, ' ').trim();
    const g = groups.get(key) ?? { names: new Map<string, number>(), books: [] as T[] };
    g.names.set(b.series.trim(), (g.names.get(b.series.trim()) ?? 0) + 1);
    g.books.push(b);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => {
      const name = [...g.names.entries()].sort((a, b) => b[1] - a[1])[0][0];
      const books = [...g.books].sort((a, b) => (a.series_index ?? 1e9) - (b.series_index ?? 1e9) || a.title.localeCompare(b.title));
      const owned = new Set(books.filter((b) => !b.wishlist).map((b) => b.series_index).filter((n): n is number => n != null && Number.isInteger(n) && n > 0));
      const max = Math.max(0, ...owned);
      const gaps: number[] = [];
      if (owned.size >= 2) for (let i = 1; i < max; i++) if (!owned.has(i)) gaps.push(i);
      return { name, books, gaps };
    })
    .sort((a, b) => b.books.length - a.books.length || a.name.localeCompare(b.name));
}
