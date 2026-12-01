// Finding the right book: candidate list plus the fallbacks (cover photo, barcode photo, ISBN, title search).
import { useState } from 'react';
import type { Candidate } from '../../shared/types';
import { LANGUAGES } from '../../shared/types';
import { api, imgUrl } from '../api';
import { loadBitmap, resizeToJpeg } from '../image';

export function CandidateList({ candidates, onPick, busy }: { candidates: Candidate[]; onPick: (c: Candidate) => void; busy?: boolean }) {
  if (candidates.length === 0) return <p className="muted">No suggestions yet.</p>;
  return (
    <ul className="candidates">
      {candidates.map((c, i) => (
        <li key={i}>
          {c.cover_url ? (
            <img src={c.cover_url} alt="" loading="lazy" />
          ) : c.photo_cover ? (
            <img src={imgUrl(c.photo_cover)} alt="Your cover photo" loading="lazy" />
          ) : (
            <div className="cover-placeholder" />
          )}
          <div className="grow">
            <strong>{c.title}</strong>
            {c.subtitle && <span className="muted">: {c.subtitle}</span>}
            <div className="muted small">
              {c.authors.join(', ') || 'Unknown author'}
              {c.publish_year ? ` · ${c.publish_year}` : ''}
              {c.language ? ` · ${LANGUAGES[c.language] ?? c.language}` : ''}
              {' · '}
              {c.source === 'catalog'
                ? 'already in your catalog'
                : c.source === 'claude'
                  ? 'as read from the photo'
                  : c.source === 'openlibrary'
                    ? 'Open Library'
                    : c.source === 'googlebooks'
                      ? 'Google Books'
                      : 'entered'}
            </div>
          </div>
          <button className="primary" disabled={busy} onClick={() => onPick(c)}>
            Use
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Plain words for databases that failed (rather than just had no match). */
function sourceProblems(sources?: Record<string, string>): string {
  return Object.entries(sources ?? {})
    .filter(([, status]) => status !== 'ok' && status !== 'not found')
    .map(([name, status]) => `${name} ${status}${/429/.test(status) && name === 'Google Books' ? ' — a free Google Books API key fixes this' : ''}`)
    .join('; ');
}

async function decodeBarcode(file: File): Promise<string | null> {
  const { BrowserMultiFormatReader } = await import('@zxing/browser');
  const url = URL.createObjectURL(file);
  try {
    const result = await new BrowserMultiFormatReader().decodeFromImageUrl(url);
    return result.getText();
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** All the ways to identify a book when the spine isn't enough. Reports candidates to the parent. */
export function FallbackPanel({ onCandidates, initialTitle = '', initialAuthor = '' }: {
  onCandidates: (c: Candidate[], note?: string) => void;
  initialTitle?: string;
  initialAuthor?: string;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isbn, setIsbn] = useState('');
  const [title, setTitle] = useState(initialTitle);
  const [author, setAuthor] = useState(initialAuthor);
  const [language, setLanguage] = useState('');

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const byIsbn = (value: string) =>
    run('isbn', async () => {
      const r = await api<{ candidates: Candidate[]; isbn: string; sources?: Record<string, string> }>('/lookup/isbn', { method: 'POST', json: { isbn: value } });
      if (r.candidates.length > 0) {
        onCandidates(r.candidates, `ISBN ${value}`);
        return;
      }
      // Not found: say why, and still let the book be saved with what we know plus the ISBN.
      const why = sourceProblems(r.sources);
      const typed = title.trim() ? [{ title: title.trim(), authors: author.trim() ? [author.trim()] : [], isbn: r.isbn, language: language || null, source: 'manual' as const }] : [];
      onCandidates(typed, `ISBN ${value} isn’t in the book databases${why ? ` (${why})` : ''}.${typed.length ? ' You can still save it with the title above and this ISBN.' : ' Try the cover photo.'}`);
    });

  const onCover = (file: File) =>
    run('cover', async () => {
      const bmp = await loadBitmap(file);
      const enc = await resizeToJpeg(bmp, 1568, 0.85);
      bmp.close();
      const r = await api<{ candidates: Candidate[]; age_label?: string }>('/lookup/cover', {
        method: 'POST',
        body: enc.blob,
        headers: { 'Content-Type': 'image/jpeg' },
      });
      onCandidates(r.candidates, r.age_label ? `Age label on cover: ${r.age_label}` : undefined);
    });

  const onBarcode = (file: File) =>
    run('barcode', async () => {
      const code = await decodeBarcode(file);
      if (!code) throw new Error('Couldn’t read the barcode. Try again closer, or photograph the cover.');
      setIsbn(code);
      const r = await api<{ candidates: Candidate[] }>('/lookup/isbn', { method: 'POST', json: { isbn: code } });
      if (r.candidates.length === 0) throw new Error(`Barcode ${code} isn’t in the book databases. Try the cover photo.`);
      onCandidates(r.candidates, `Barcode ${code}`);
    });

  const bySearch = () =>
    run('search', async () => {
      const p = new URLSearchParams({ title, author, language });
      const r = await api<{ candidates: Candidate[]; sources?: Record<string, string> }>(`/lookup/search?${p}`);
      const typed: Candidate = { title: title.trim(), authors: author.trim() ? [author.trim()] : [], isbn: isbn.trim() || null, language: language || null, source: 'manual' };
      const why = sourceProblems(r.sources);
      onCandidates([...r.candidates, typed], r.candidates.length ? undefined : `Nothing found online${why ? ` (${why})` : ''}; you can still use what you typed.`);
    });

  return (
    <div className="fallbacks">
      <div className="row wrap">
        <label className={`button ${busy === 'cover' ? 'busy' : ''}`}>
          {busy === 'cover' ? 'Reading cover…' : 'Photo of cover'}
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && onCover(e.target.files[0])} />
        </label>
        <label className={`button ${busy === 'barcode' ? 'busy' : ''}`}>
          {busy === 'barcode' ? 'Reading barcode…' : 'Photo of barcode'}
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => e.target.files?.[0] && onBarcode(e.target.files[0])} />
        </label>
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (isbn.trim()) byIsbn(isbn.trim());
        }}
      >
        <input inputMode="numeric" placeholder="ISBN (10 or 13 digits)" value={isbn} onChange={(e) => setIsbn(e.target.value)} />
        <button disabled={!isbn.trim() || busy !== null}>{busy === 'isbn' ? '…' : 'Look up'}</button>
      </form>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) bySearch();
        }}
      >
        <input placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <div className="row">
          <input placeholder="Author (optional)" value={author} onChange={(e) => setAuthor(e.target.value)} />
          <select value={language} onChange={(e) => setLanguage(e.target.value)} aria-label="Language">
            <option value="">Any language</option>
            <option value="en">English</option>
            <option value="es">Spanish</option>
          </select>
        </div>
        <button disabled={!title.trim() || busy !== null}>{busy === 'search' ? 'Searching…' : 'Search by title'}</button>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
