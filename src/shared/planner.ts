// Phase 3: turn a reorganisation *scheme* (sections chosen by Claude) into a concrete shelf-by-shelf
// layout and a step-by-step moving plan. Pure code, so constraints (capacity, tall shelves, which
// bookcases a section may use) are always respected exactly.
import { AGE_BANDS, type AgeBand } from './types';

// ---------------------------------------------------------------- types

export interface SectionFilter {
  languages?: string[]; // e.g. ['es']
  age_bands?: AgeBand[];
  fiction?: boolean;
  genres_any?: string[]; // case-insensitive substring match on genre
  themes_any?: string[]; // any of these themes (case-insensitive)
  keywords_any?: string[]; // any of these words (or how one starts) in title, series or tags
  series_only?: boolean; // only books that belong to a series
}

export type SortKey = 'series' | 'author' | 'title' | 'age' | 'genre' | 'theme' | 'language';

export interface SchemeSection {
  label: string;
  filter: SectionFilter;
  sort: SortKey[];
  bookcase_ids: number[]; // allowed bookcases, in order of preference; empty = any
  low_shelves_first?: boolean; // e.g. books a child should reach
}

export interface Scheme {
  name: string;
  summary: string;
  tradeoffs: string;
  sections: SchemeSection[];
}

export interface PlannerBook {
  copy_id: number;
  title: string;
  authors: string[];
  series: string | null;
  series_index: number | null;
  language: string | null;
  age_band: AgeBand | null;
  genre: string | null;
  fiction: boolean | null;
  themes: string[];
  tags: string[];
  size_class: string | null;
  shelf_id: number | null; // where it is now
  position: number | null;
}

export interface PlannerShelf {
  id: number;
  bookcase_id: number;
  idx: number; // 1 = top
  capacity: number; // books
  tall: boolean;
}

export interface Segment {
  label: string;
  copy_ids: number[];
}

export interface ShelfLayout {
  shelf_id: number;
  segments: Segment[];
}

export interface Layout {
  shelves: ShelfLayout[]; // every shelf, in fill order of the bookcases
  overflow: { label: string; copy_ids: number[]; reason: string }[];
  warnings: string[];
}

// ---------------------------------------------------------------- sections

const lower = (s: string | null | undefined) => (s ?? '').toLowerCase();

/** Does a word in the text start with this? "cat" is in "Black Cats", but not in "Education". */
function hasWordStarting(text: string, start: string): boolean {
  for (let i = text.indexOf(start); i >= 0; i = text.indexOf(start, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}]/u.test(text[i - 1])) return true;
  }
  return false;
}

export function matches(b: PlannerBook, f: SectionFilter): boolean {
  if (f.languages?.length && !f.languages.includes(b.language ?? '')) return false;
  if (f.age_bands?.length && !(b.age_band && f.age_bands.includes(b.age_band))) return false;
  if (f.fiction !== undefined && f.fiction !== null && b.fiction !== f.fiction) return false;
  if (f.genres_any?.length && !f.genres_any.some((g) => lower(b.genre).includes(lower(g)))) return false;
  if (f.themes_any?.length && !f.themes_any.some((t) => b.themes.some((x) => lower(x) === lower(t)))) return false;
  if (f.keywords_any?.length) {
    const hay = `${lower(b.title)} ${lower(b.series)} ${b.tags.map(lower).join(' ')}`;
    if (!f.keywords_any.some((k) => hasWordStarting(hay, lower(k).trim()))) return false;
  }
  if (f.series_only && !b.series) return false;
  return true;
}

const AGE_ORDER = new Map(AGE_BANDS.map((a, i) => [a.id as string, i]));
const lastName = (b: PlannerBook) => lower((b.authors[0] ?? '').split(/\s+/).pop());

function compareBy(key: SortKey, a: PlannerBook, b: PlannerBook): number {
  switch (key) {
    case 'series': {
      // Series books grouped and in order; books outside a series after them.
      if (!!a.series !== !!b.series) return a.series ? -1 : 1;
      return lower(a.series).localeCompare(lower(b.series)) || (a.series_index ?? 1e9) - (b.series_index ?? 1e9);
    }
    case 'author':
      return lastName(a).localeCompare(lastName(b));
    case 'title':
      return lower(a.title).replace(/^(the|a|an|el|la|los|las) /, '').localeCompare(lower(b.title).replace(/^(the|a|an|el|la|los|las) /, ''));
    case 'age':
      return (AGE_ORDER.get(a.age_band ?? '') ?? 99) - (AGE_ORDER.get(b.age_band ?? '') ?? 99);
    case 'genre':
      return lower(a.genre).localeCompare(lower(b.genre));
    case 'theme':
      return lower(a.themes[0]).localeCompare(lower(b.themes[0]));
    case 'language':
      return lower(a.language).localeCompare(lower(b.language));
  }
}

export function sortBooks(books: PlannerBook[], keys: SortKey[]): PlannerBook[] {
  const all: SortKey[] = [...keys, 'title'];
  return [...books].sort((a, b) => {
    for (const k of all) {
      const c = compareBy(k, a, b);
      if (c) return c;
    }
    return a.copy_id - b.copy_id;
  });
}

/** Each book goes to the first section that matches it; the rest go to a final catch-all. */
export function assignSections(books: PlannerBook[], sections: SchemeSection[]): { section: SchemeSection; books: PlannerBook[] }[] {
  const out = sections.map((section) => ({ section, books: [] as PlannerBook[] }));
  const rest: PlannerBook[] = [];
  for (const b of books) {
    const hit = out.find((o) => matches(b, o.section.filter));
    if (hit) hit.books.push(b);
    else rest.push(b);
  }
  if (rest.length) out.push({ section: { label: 'Everything else', filter: {}, sort: ['author'], bookcase_ids: [] }, books: rest });
  return out.filter((o) => o.books.length);
}

// ---------------------------------------------------------------- layout

const isOversized = (b: PlannerBook) => b.size_class === 'oversized';

/**
 * Fill shelves section by section. A section only uses its allowed bookcases (in its order),
 * top shelf down (or bottom up for low_shelves_first), and never beyond a shelf's capacity.
 * Oversized books go on tall shelves when the bookcase has any marked. Sections share a shelf when
 * one ends part-way along it. Books that don't fit are reported as overflow, never squeezed in.
 */
export function buildLayout(books: PlannerBook[], shelves: PlannerShelf[], scheme: Scheme, bookcaseOrder: number[]): Layout {
  const caseRank = new Map(bookcaseOrder.map((id, i) => [id, i]));
  const ordered = [...shelves].sort((a, b) => (caseRank.get(a.bookcase_id) ?? 1e6) - (caseRank.get(b.bookcase_id) ?? 1e6) || a.idx - b.idx);
  const room = new Map(ordered.map((s) => [s.id, Math.max(0, Math.floor(s.capacity))]));
  const segs = new Map<number, Segment[]>(ordered.map((s) => [s.id, []]));
  const overflow: Layout['overflow'] = [];
  const warnings: string[] = [];
  const anyTall = ordered.some((s) => s.tall);
  let oversizedWithoutTall = 0;

  const put = (shelfId: number, label: string, copyId: number) => {
    const list = segs.get(shelfId)!;
    const last = list[list.length - 1];
    if (last && last.label === label) last.copy_ids.push(copyId);
    else list.push({ label, copy_ids: [copyId] });
    room.set(shelfId, room.get(shelfId)! - 1);
  };

  for (const { section, books: sectionBooks } of assignSections(books, scheme.sections)) {
    const allowed = section.bookcase_ids.length ? section.bookcase_ids : bookcaseOrder;
    const candidates = allowed.flatMap((bid) => {
      const inCase = ordered.filter((s) => s.bookcase_id === bid);
      return section.low_shelves_first ? [...inCase].reverse() : inCase;
    });
    const sorted = sortBooks(sectionBooks, section.sort);
    const unplaced: number[] = [];
    let cursor = 0; // fill shelves in order so the section stays together
    for (const b of sorted) {
      const needsTall = isOversized(b) && candidates.some((s) => s.tall);
      if (isOversized(b) && !anyTall) oversizedWithoutTall++;
      let placed = false;
      if (needsTall) {
        const tall = candidates.find((s) => s.tall && room.get(s.id)! > 0);
        if (tall) {
          put(tall.id, section.label, b.copy_id);
          placed = true;
        }
      } else {
        while (cursor < candidates.length && room.get(candidates[cursor].id)! <= 0) cursor++;
        if (cursor < candidates.length) {
          put(candidates[cursor].id, section.label, b.copy_id);
          placed = true;
        }
      }
      if (!placed) unplaced.push(b.copy_id);
    }
    if (unplaced.length) {
      overflow.push({
        label: section.label,
        copy_ids: unplaced,
        reason: section.bookcase_ids.length ? 'not enough room on the bookcases this section is allowed to use' : 'not enough shelf space overall',
      });
    }
  }
  if (oversizedWithoutTall) warnings.push(`${oversizedWithoutTall} oversized book(s), but no shelf is marked as tall. Mark tall shelves on the bookcase pages.`);
  const totalOver = overflow.reduce((n, o) => n + o.copy_ids.length, 0);
  if (totalOver) warnings.push(`${totalOver} book(s) don't fit. Free up space, raise a shelf's capacity, or allow those sections more bookcases.`);
  return { shelves: ordered.map((s) => ({ shelf_id: s.id, segments: segs.get(s.id)! })), overflow, warnings };
}

// ---------------------------------------------------------------- moving plan

export interface Step {
  id: string;
  phase: number;
  kind: 'clear' | 'place';
  shelf_id: number; // the shelf this step works on
  // 'clear': books to take off this shelf onto the staging pile (they belong elsewhere)
  // 'place': books to bring to this shelf, grouped by where they are now; then the final order
  from: { source: number | 'staging'; copy_ids: number[] }[];
  order: number[]; // 'place': the shelf's final left-to-right order
  minutes: number;
}

export interface MovePlan {
  steps: Step[];
  phases: { phase: number; bookcase_ids: number[]; minutes: number }[];
  moved: number; // books changing shelf
  reordered: number; // books staying on their shelf but changing position
  minutes: number;
}

const SECONDS_PER_BOOK = 8;
const MINUTES_PER_SHELF = 1;
const PHASE_LIMIT_MINUTES = 50;

/**
 * Work shelf by shelf in layout order. For each shelf: first take off books that belong elsewhere
 * (onto a staging pile, unless their destination was already done), then bring in its books from
 * wherever they are now, in order. Each book is handled at most twice.
 */
export function planMoves(books: PlannerBook[], layout: Layout, shelvesById: Map<number, PlannerShelf>): MovePlan {
  const target = new Map<number, number>();
  for (const s of layout.shelves) for (const seg of s.segments) for (const id of seg.copy_ids) target.set(id, s.shelf_id);
  const where = new Map<number, number | 'staging' | null>(books.map((b) => [b.copy_id, b.shelf_id]));
  const byId = new Map(books.map((b) => [b.copy_id, b]));
  const steps: Step[] = [];
  let moved = 0;
  let reordered = 0;

  for (const s of layout.shelves) {
    const finalOrder = s.segments.flatMap((g) => g.copy_ids);
    // 1. Clear: books on this shelf now that are going elsewhere (or nowhere: overflow stays put).
    const leaving = books.filter((b) => where.get(b.copy_id) === s.shelf_id && target.has(b.copy_id) && target.get(b.copy_id) !== s.shelf_id);
    if (leaving.length) {
      leaving.forEach((b) => where.set(b.copy_id, 'staging'));
      steps.push({
        id: `c${s.shelf_id}`, phase: 0, kind: 'clear', shelf_id: s.shelf_id,
        from: [{ source: s.shelf_id, copy_ids: leaving.map((b) => b.copy_id) }], order: [],
        minutes: (leaving.length * SECONDS_PER_BOOK) / 60 + MINUTES_PER_SHELF / 2,
      });
    }
    // 2. Place: bring this shelf's books in, grouped by where they come from.
    const incoming = finalOrder.filter((id) => where.get(id) !== s.shelf_id);
    const groups = new Map<number | 'staging', number[]>();
    for (const id of incoming) {
      const src = where.get(id);
      const key = src == null ? 'staging' : src;
      groups.set(key, [...(groups.get(key) ?? []), id]);
      where.set(id, s.shelf_id);
    }
    const staying = finalOrder.filter((id) => !incoming.includes(id));
    const stayingOrderChanged = (() => {
      const before = staying.map((id) => byId.get(id)?.position ?? 0);
      return before.some((p, i) => i > 0 && p < before[i - 1]);
    })();
    moved += incoming.length;
    if (stayingOrderChanged) reordered += staying.length;
    if (incoming.length || stayingOrderChanged) {
      steps.push({
        id: `p${s.shelf_id}`, phase: 0, kind: 'place', shelf_id: s.shelf_id,
        from: [...groups.entries()].map(([source, copy_ids]) => ({ source, copy_ids })),
        order: finalOrder,
        minutes: ((incoming.length + (stayingOrderChanged ? staying.length / 2 : 0)) * SECONDS_PER_BOOK) / 60 + MINUTES_PER_SHELF,
      });
    }
  }

  // Phases: under an hour each, broken between bookcases where possible (never mid-shelf).
  let phase = 1;
  let acc = 0;
  let lastCase: number | null = null;
  const phases: MovePlan['phases'] = [];
  for (const st of steps) {
    const bookcase = shelvesById.get(st.shelf_id)?.bookcase_id ?? -1;
    const newCase = lastCase !== null && bookcase !== lastCase;
    if (acc > 0 && (acc + st.minutes > PHASE_LIMIT_MINUTES || (newCase && acc > PHASE_LIMIT_MINUTES * 0.6))) {
      phase++;
      acc = 0;
    }
    st.phase = phase;
    acc += st.minutes;
    lastCase = bookcase;
    const p = phases.find((x) => x.phase === phase);
    if (p) {
      p.minutes += st.minutes;
      if (!p.bookcase_ids.includes(bookcase)) p.bookcase_ids.push(bookcase);
    } else phases.push({ phase, bookcase_ids: [bookcase], minutes: st.minutes });
  }
  const minutes = steps.reduce((n, s) => n + s.minutes, 0);
  return { steps, phases, moved, reordered, minutes: Math.round(minutes) };
}

// ---------------------------------------------------------------- capacity & outgrown

/** Books a shelf can hold, from how much of its width the spines in the photo take up. */
export function estimateCapacity(books: number, occupiedFraction: number): number {
  if (books <= 0) return 0;
  const f = Math.min(1, Math.max(0.25, occupiedFraction));
  return Math.max(books, Math.round(books / f));
}

export type Outgrown = 'likely' | 'borderline' | null;

/**
 * For a child of `age`: a band that ends at least two years below their age is likely outgrown;
 * one that ends at their age is borderline (e.g. at 7: board and 0–5 likely, picture 3–7 borderline).
 */
export function outgrown(band: AgeBand | null, age: number): Outgrown {
  const b = AGE_BANDS.find((x) => x.id === band);
  if (!b || b.id === 'adult') return null;
  if (b.max <= age - 2) return 'likely';
  if (b.max <= age) return 'borderline';
  return null;
}

/** Age in whole years from a birth month like "2019-03", or the stored age if no birth month. */
export function childAge(birthMonth: string | null | undefined, fallbackAge: number, today = new Date()): number {
  const m = /^(\d{4})-(\d{2})$/.exec(birthMonth ?? '');
  if (!m) return fallbackAge;
  const months = (today.getFullYear() - Number(m[1])) * 12 + (today.getMonth() + 1 - Number(m[2]));
  return Math.floor(months / 12);
}
