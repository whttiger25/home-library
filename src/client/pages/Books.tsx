// Phase 2 "Find": instant typo-tolerant search with filters, series and author browsing, and Ask.
import type React from 'react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { buildIndex, groupSeries, search } from '../../shared/search';
import { positionText } from '../../shared/text';
import { checkCover } from '../cover';
import { CoverPhotoButton } from '../components/CoverPhoto';
import type { BookSummary, CatalogBook } from '../../shared/types';
import { AGE_BANDS, LANGUAGES } from '../../shared/types';
import { api } from '../api';
import { useCatalog } from '../catalog';

const DAY = 86_400_000;
const parseDate = (s: string | null) => (s ? new Date(s.length <= 10 ? s : s.replace(' ', 'T') + 'Z') : null);

export function shortDate(s: string | null): string {
  const d = parseDate(s);
  return d ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '';
}

export function isMissing(b: CatalogBook): boolean {
  const seen = parseDate(b.last_seen);
  return !b.location && b.status === 'on_shelf' && !!seen && Date.now() - seen.getTime() > 30 * DAY;
}

/** Where a book is, in words: shelf location, who has it, or when it was last seen. */
export function locationText(b: Pick<BookSummary, 'location' | 'status'> & Partial<Pick<CatalogBook, 'loaned_to' | 'loaned_at' | 'last_seen' | 'wishlist'>>): string {
  if (b.status === 'loaned') return `Loaned to ${b.loaned_to ?? 'someone'}${b.loaned_at ? ` since ${shortDate(b.loaned_at)}` : ''}`;
  if (b.status === 'given_away') return 'Given away';
  if (b.status === 'missing') return 'Marked missing';
  const l = b.location;
  if (!l) return b.last_seen ? `Not seen since ${shortDate(b.last_seen)}` : b.wishlist ? 'On the wishlist' : 'Not on a shelf';
  return `${l.room} › ${l.bookcase} › shelf ${l.shelf}${l.position ? ` › ${positionText(l.position, l.shelf_total)}` : ''}`;
}

type Tab = 'search' | 'series' | 'authors' | 'ask';

interface Filters {
  room: string;
  bookcase: string;
  language: string;
  age: string;
  genre: string;
  fiction: string;
  read: string;
  owner: string;
  status: string;
  author: string;
  cover: string;
}
const FILTER_KEYS: (keyof Filters)[] = ['room', 'bookcase', 'language', 'age', 'genre', 'fiction', 'read', 'owner', 'status', 'author', 'cover'];

function applyFilters(books: CatalogBook[], f: Filters): CatalogBook[] {
  return books.filter((b) => {
    if (f.room && String(b.location?.room_id ?? '') !== f.room) return false;
    if (f.bookcase && String(b.location?.bookcase_id ?? '') !== f.bookcase) return false;
    if (f.language && (b.language ?? '') !== f.language) return false;
    if (f.age && (b.age_band ?? '') !== f.age) return false;
    if (f.genre && (b.genre ?? '').toLowerCase() !== f.genre) return false;
    if (f.fiction && String(b.fiction) !== f.fiction) return false;
    if (f.read && (f.read === 'none' ? b.read_status : b.read_status !== f.read)) return false;
    if (f.owner && (b.owner ?? '') !== f.owner) return false;
    if (f.author && !b.authors.includes(f.author)) return false;
    if (f.cover && (f.cover === 'missing') !== !b.cover_url) return false;
    switch (f.status) {
      case 'on_shelf':
        return !!b.location && b.status === 'on_shelf';
      case 'loaned':
        return b.status === 'loaned';
      case 'wishlist':
        return b.wishlist;
      case 'not_seen':
        return !b.location && b.status === 'on_shelf';
      case 'missing':
        return isMissing(b) || b.status === 'missing';
      default:
        return true;
    }
  });
}

function sortBooks(books: CatalogBook[], sort: string): CatalogBook[] {
  const out = [...books];
  const loc = (b: CatalogBook) => (b.location ? `${b.location.room}\u0000${b.location.bookcase}\u0000${String(b.location.shelf).padStart(3, '0')}\u0000${String(b.location.position ?? 999).padStart(4, '0')}` : '￿');
  if (sort === 'author') out.sort((a, b) => (a.authors[0] ?? '￿').localeCompare(b.authors[0] ?? '￿') || a.title.localeCompare(b.title));
  else if (sort === 'location') out.sort((a, b) => loc(a).localeCompare(loc(b)));
  else if (sort === 'recent') out.sort((a, b) => (b.last_seen ?? '').localeCompare(a.last_seen ?? ''));
  else out.sort((a, b) => a.title.localeCompare(b.title));
  return out;
}

export function Books() {
  const { books, loaded, review } = useCatalog();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'search';
  const setParam = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v);
    else p.delete(k);
    setParams(p, { replace: true });
  };

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Find</h1>
        {(
          <Link className="button" to="/books/add">
            + Add book
          </Link>
        )}
      </header>
      <div className="segmented">
        {(['search', 'series', 'authors', 'ask'] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setParam('tab', t === 'search' ? '' : t)}>
            {t === 'search' ? 'Search' : t === 'series' ? 'Series' : t === 'authors' ? 'Authors' : 'Ask'}
          </button>
        ))}
      </div>
      {!loaded && <p className="muted">Loading your catalog…</p>}
      {loaded && tab === 'search' && <SearchTab books={books} review={review} params={params} setParam={setParam} />}
      {loaded && tab === 'series' && <SeriesTab books={books} />}
      {loaded && tab === 'authors' && <AuthorsTab books={books} onPick={(a) => setParams(new URLSearchParams({ author: a }), { replace: true })} />}
      {loaded && tab === 'ask' && <AskTab />}
    </div>
  );
}

// ---------------------------------------------------------------- search

function SearchTab({ books, review, params, setParam }: { books: CatalogBook[]; review: number; params: URLSearchParams; setParam: (k: string, v: string) => void }) {
  const [view, setView] = useView();
  const q = params.get('q') ?? '';
  const sort = params.get('sort') ?? (q ? 'relevance' : 'title');
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as unknown as Filters;
  const active = FILTER_KEYS.filter((k) => filters[k]).length;
  const [open, setOpen] = useState(active > 0);
  const [shown, setShown] = useState(100);

  const index = useMemo(
    () => buildIndex(books.map((b) => ({ id: b.copy_id, title: b.title, subtitle: b.subtitle, authors: b.authors, series: b.series, tags: b.tags, notes: b.notes, genre: b.genre, themes: b.themes }))),
    [books],
  );
  const byId = useMemo(() => new Map(books.map((b) => [b.copy_id, b])), [books]);

  const results = useMemo(() => {
    const filtered = applyFilters(books, filters);
    if (!q.trim()) return sortBooks(filtered, sort === 'relevance' ? 'title' : sort);
    const allowed = new Set(filtered.map((b) => b.copy_id));
    const hits = search(index, q, 3000).filter((h) => allowed.has(h.id)).map((h) => byId.get(h.id)!);
    return sort === 'relevance' ? hits : sortBooks(hits, sort);
  }, [books, index, byId, q, sort, ...FILTER_KEYS.map((k) => filters[k])]);

  const opts = useMemo(() => {
    const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
    const rooms = new Map<number, string>();
    const cases = new Map<number, { name: string; room: number }>();
    for (const b of books) {
      if (b.location) {
        rooms.set(b.location.room_id, b.location.room);
        cases.set(b.location.bookcase_id, { name: b.location.bookcase, room: b.location.room_id });
      }
    }
    return {
      rooms: [...rooms.entries()].sort((a, b) => a[1].localeCompare(b[1])),
      cases: [...cases.entries()].filter(([, c]) => !filters.room || String(c.room) === filters.room).sort((a, b) => a[1].name.localeCompare(b[1].name)),
      languages: uniq(books.map((b) => b.language)),
      genres: uniq(books.map((b) => b.genre?.toLowerCase())),
      owners: uniq(books.map((b) => b.owner)),
    };
  }, [books, filters.room]);

  const select = (key: keyof Filters, label: string, options: [string, string][]) => (
    <label className="stack">
      <span className="small">{label}</span>
      <select value={filters[key]} onChange={(e) => setParam(key, e.target.value)}>
        <option value="">Any</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <input type="search" placeholder="Search title, author, series, tags, notes…" value={q} onChange={(e) => setParam('q', e.target.value)} autoComplete="off" />
      <div className="row wrap between">
        <button onClick={() => setOpen(!open)}>
          Filters{active ? ` (${active})` : ''} {open ? '▴' : '▾'}
        </button>
        <div className="row">
        <div className="segmented tiny" role="group" aria-label="View">
          <button className={view === 'list' ? 'active' : ''} aria-pressed={view === 'list'} aria-label="List view" title="List view" onClick={() => setView('list')}>
            ☰
          </button>
          <button className={view === 'covers' ? 'active' : ''} aria-pressed={view === 'covers'} aria-label="Cover view" title="Cover view" onClick={() => setView('covers')}>
            ▦
          </button>
        </div>
        <select value={sort} onChange={(e) => setParam('sort', e.target.value)} aria-label="Sort" className="auto">
          {q && <option value="relevance">Best match</option>}
          <option value="title">Title</option>
          <option value="author">Author</option>
          <option value="location">Location</option>
          <option value="recent">Recently seen</option>
        </select>
        </div>
      </div>
      {open && (
        <div className="card filters">
          {select('room', 'Room', opts.rooms.map(([id, n]) => [String(id), n]))}
          {select('bookcase', 'Bookcase', opts.cases.map(([id, c]) => [String(id), c.name]))}
          {select('language', 'Language', opts.languages.map((l) => [l, LANGUAGES[l] ?? l]))}
          {select('age', 'Age', AGE_BANDS.map((a) => [a.id, a.label]))}
          {select('genre', 'Genre', opts.genres.map((g) => [g, g]))}
          {select('fiction', 'Fiction', [['true', 'Fiction'], ['false', 'Nonfiction']])}
          {select('read', 'Read', [['read', 'Read'], ['reading', 'Reading'], ['unread', 'Unread'], ['none', 'Not set']])}
          {opts.owners.length > 0 && select('owner', 'Owner', opts.owners.map((o) => [o, o]))}
          {select('status', 'Status', [
            ['on_shelf', 'On a shelf'],
            ['loaned', 'Loaned out'],
            ['wishlist', 'Wishlist'],
            ['not_seen', 'Not seen in latest photo'],
            ['missing', 'Missing (30+ days)'],
          ])}
          {select('cover', 'Cover', [
            ['missing', 'No cover'],
            ['has', 'Has a cover'],
          ])}
          {filters.author && (
            <button onClick={() => setParam('author', '')}>
              Author: {filters.author} ✕
            </button>
          )}
          {active > 0 && (
            <button className="link" onClick={() => FILTER_KEYS.forEach((k) => setParam(k, ''))}>
              Clear filters
            </button>
          )}
        </div>
      )}
      <div className="row between small muted">
        <span>
          {results.length} book{results.length === 1 ? '' : 's'}
        </span>
        <span>
          {review > 0 && (
            <Link to="/review">
              {review} waiting for review
            </Link>
          )}
          {review > 0 && ' · '}
          <a href="/api/export.csv">Export CSV</a>
        </span>
      </div>
      {filters.cover === 'missing' && view === 'list' && results.length > 0 && (
        <p className="small muted">Tip: sort by Location for one pass round the house. 📷 opens the camera; your photo becomes the cover.</p>
      )}
      {view === 'covers' ? (
        <CoverGrid books={results.slice(0, shown)} />
      ) : (
        <BookList books={results.slice(0, shown)} action={filters.cover === 'missing' ? (b) => <CoverPhotoButton copyId={b.copy_id} label="📷" className="small" /> : undefined} />
      )}
      {results.length > shown && <button onClick={() => setShown(shown + 200)}>Show more</button>}
    </>
  );
}

type View = 'list' | 'covers';
const VIEW_KEY = 'find-view';

/** List or covers, remembered on this phone (a convenience only: falls back to the list). */
function useView(): [View, (v: View) => void] {
  const [view, setViewState] = useState<View>(() => {
    try {
      return localStorage.getItem(VIEW_KEY) === 'covers' ? 'covers' : 'list';
    } catch {
      return 'list';
    }
  });
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode etc.: just don't remember */
    }
  };
  return [view, setView];
}

/** A sharper cover for the bigger tiles (Open Library's large size; other sources as they are). */
function largeCover(url: string): string {
  return url.replace(/(covers\.openlibrary\.org\/b\/id\/\d+)-M\.jpg$/, '$1-L.jpg');
}

// Tile colours for books without a cover, from the spine colour seen in the photo.
const TILE: Record<string, string> = {
  red: '#9b3b32', orange: '#b8672a', yellow: '#b59a2c', green: '#4d7a45', teal: '#2f7472', blue: '#355f8f',
  purple: '#634a85', pink: '#a85273', brown: '#6b4a32', black: '#2b2622', white: '#a59d92', grey: '#6e6862',
};

export function CoverGrid({ books }: { books: CatalogBook[] }) {
  return (
    <ul className="cover-grid">
      {books.map((b) => (
        <li key={b.copy_id}>
          <Link to={`/books/${b.copy_id}`} title={[b.title, b.authors.join(', ')].filter(Boolean).join(' — ')}>
            <span className="cover-frame">
              <CoverTile book={b} />
            </span>
            <span className="cover-title">{b.title}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function CoverTile({ book }: { book: CatalogBook }) {
  const [failed, setFailed] = useState(false);
  if (book.cover_url && !failed) {
    return (
      <img
        className="cover-tile"
        src={book.cover_large ?? largeCover(book.cover_url)}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        onLoad={(e) => checkCover(e.currentTarget, book.work_id, () => setFailed(true))}
      />
    );
  }
  return (
    <div className="cover-tile blank" style={book.spine_color && TILE[book.spine_color] ? { backgroundColor: TILE[book.spine_color] } : undefined}>
      <span>{book.authors[0] ?? ''}</span>
    </div>
  );
}

/** Small cover in the list, or a placeholder (also when the cover turns out blank or broken). */
function Thumb({ src, workId }: { src: string | null; workId: number }) {
  const [hide, setHide] = useState(false);
  if (!src || hide) return <div className="cover-placeholder" />;
  return <img src={src} alt="" loading="lazy" onError={() => setHide(true)} onLoad={(e) => checkCover(e.currentTarget, workId, () => setHide(true))} />;
}

export function BookList({ books, extra, action }: { books: CatalogBook[]; extra?: (b: CatalogBook) => React.ReactNode; action?: (b: CatalogBook) => React.ReactNode }) {
  return (
    <ul className="book-list">
      {books.map((b) => (
        <li key={b.copy_id} className={action ? 'with-action' : undefined}>
          <Link to={`/books/${b.copy_id}`} className="row">
            <Thumb src={b.cover_url} workId={b.work_id} />
            <div className="grow">
              <strong>{b.title}</strong>
              <div className="muted small">
                {b.authors.join(', ')}
                {b.series ? ` · ${b.series}${b.series_index ? ` #${b.series_index}` : ''}` : ''}
              </div>
              <div className={`small ${b.location ? '' : 'warn-text'}`}>{locationText(b)}</div>
              {extra?.(b)}
              <div className="chips">
                {b.language && b.language !== 'en' && <span className="chip">{LANGUAGES[b.language] ?? b.language}</span>}
                {b.age_band && <span className="chip">{AGE_BANDS.find((a) => a.id === b.age_band)?.label}</span>}
                {b.read_status === 'read' && <span className="chip">read</span>}
              </div>
            </div>
          </Link>
          {action?.(b)}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- series

function SeriesTab({ books }: { books: CatalogBook[] }) {
  const groups = useMemo(() => groupSeries(books.map((b) => ({ ...b, id: b.copy_id }))), [books]);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const shown = groups.filter((g) => !filter || g.name.toLowerCase().includes(filter.toLowerCase()));
  if (groups.length === 0) return <p className="muted">No series yet. Series are filled in from the spines and book data as you scan.</p>;
  return (
    <>
      <input type="search" placeholder="Filter series" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <ul className="list series">
        {shown.map((g) => (
          <li key={g.name} className="card">
            <button className="link left row between" onClick={() => setOpen(open === g.name ? null : g.name)}>
              <span>
                <strong>{g.name}</strong> <span className="muted small">· {g.books.length} book{g.books.length === 1 ? '' : 's'}</span>
              </span>
              <span>{open === g.name ? '▴' : '▾'}</span>
            </button>
            {g.gaps.length > 0 && <div className="small warn-text">Not in the catalog: #{g.gaps.slice(0, 12).join(', #')}{g.gaps.length > 12 ? '…' : ''}</div>}
            {open === g.name && <BookList books={g.books} />}
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------------------------------------------------------------- authors

function AuthorsTab({ books, onPick }: { books: CatalogBook[]; onPick: (author: string) => void }) {
  const [filter, setFilter] = useState('');
  const authors = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of books) for (const a of b.authors) m.set(a, (m.get(a) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [books]);
  const shown = authors.filter(([a]) => !filter || a.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <input type="search" placeholder="Filter authors" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <ul className="list">
        {shown.slice(0, 300).map(([a, n]) => (
          <li key={a}>
            <button className="link left row between full" onClick={() => onPick(a)}>
              <span>{a}</span>
              <span className="muted small">{n}</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------------------------------------------------------------- ask

const EXAMPLES = [
  'the dinosaur book with the red cover',
  'something light for a 5-year-old we haven’t read',
  'all the books about trains',
  'libros en español para leer antes de dormir',
];

function AskTab() {
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ answer: string; matches: (CatalogBook & { why: string })[]; cost_usd: number; seconds: number } | null>(null);

  async function ask(q: string) {
    if (!q.trim()) return;
    setQuestion(q);
    setBusy(true);
    setError(null);
    try {
      setResult(await api('/ask', { method: 'POST', json: { question: q } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
      >
        <textarea rows={2} placeholder="Ask in plain words, in English or Spanish…" value={question} onChange={(e) => setQuestion(e.target.value)} />
        <button className="primary" disabled={busy || !question.trim()}>
          {busy ? 'Looking…' : 'Ask'}
        </button>
      </form>
      {!result && !busy && (
        <div className="chips">
          {EXAMPLES.map((x) => (
            <button key={x} className="chip-button" onClick={() => ask(x)}>
              {x}
            </button>
          ))}
        </div>
      )}
      {error && <p className="error">{error}</p>}
      {result && (
        <div className="stack">
          <p>{result.answer}</p>
          <BookList books={result.matches} extra={(b) => <div className="small muted">{(b as CatalogBook & { why: string }).why}</div>} />
          <p className="muted small">
            {result.seconds.toFixed(1)} s · ${result.cost_usd.toFixed(3)}
          </p>
        </div>
      )}
    </>
  );
}
