import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { BookSummary } from '../../shared/types';
import { AGE_BANDS, LANGUAGES } from '../../shared/types';
import { api } from '../api';
import { useLibrary } from './Library';

export function locationText(b: BookSummary): string {
  const l = b.location;
  if (!l) return b.status === 'loaned' ? 'Loaned out' : 'Not on a shelf';
  return `${l.room} › ${l.bookcase} › shelf ${l.shelf}${l.position ? ` › #${l.position} from left` : ''}`;
}

export function Books() {
  const { data: lib } = useLibrary();
  const [q, setQ] = useState('');
  const [roomId, setRoomId] = useState('');
  const [language, setLanguage] = useState('');
  const [sort, setSort] = useState('title');
  const [books, setBooks] = useState<BookSummary[] | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ q, sort });
      if (roomId) p.set('room_id', roomId);
      if (language) p.set('language', language);
      api<{ books: BookSummary[] }>(`/books?${p}`).then((r) => setBooks(r.books));
    }, 200);
    return () => clearTimeout(t);
  }, [q, roomId, language, sort]);

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Books</h1>
        <Link className="button" to="/books/add">
          + Add book
        </Link>
      </header>
      <input type="search" placeholder="Search title, author or series" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="row wrap">
        <select value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label="Room">
          <option value="">All rooms</option>
          {lib?.rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">
          <option value="">All languages</option>
          <option value="en">English</option>
          <option value="es">Spanish</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          <option value="title">Sort by title</option>
          <option value="author">Sort by author</option>
          <option value="location">Sort by location</option>
        </select>
        <a className="button" href="/api/export.csv">
          Export CSV
        </a>
      </div>
      {!books && <p className="muted">Loading…</p>}
      {books && <p className="muted small">{books.length} books</p>}
      <ul className="book-list">
        {books?.map((b) => (
          <li key={b.copy_id}>
            <Link to={`/books/${b.copy_id}`} className="row">
              {b.cover_url ? <img src={b.cover_url} alt="" loading="lazy" /> : <div className="cover-placeholder" />}
              <div className="grow">
                <strong>{b.title}</strong>
                <div className="muted small">
                  {b.authors.join(', ')}
                  {b.series ? ` · ${b.series}${b.series_index ? ` #${b.series_index}` : ''}` : ''}
                </div>
                <div className="small">{locationText(b)}</div>
                <div className="chips">
                  {b.language && b.language !== 'en' && <span className="chip">{LANGUAGES[b.language] ?? b.language}</span>}
                  {b.age_band && <span className="chip">{AGE_BANDS.find((a) => a.id === b.age_band)?.label}</span>}
                </div>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
