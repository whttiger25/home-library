import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Candidate } from '../../shared/types';
import { api } from '../api';
import { reloadCatalog } from '../catalog';
import { CandidateList, FallbackPanel } from '../components/Lookup';
import { useLibrary } from './Library';

export function AddBook() {
  const nav = useNavigate();
  const { data: lib } = useLibrary();
  const [found, setFound] = useState<{ candidates: Candidate[]; note?: string } | null>(null);
  const [chosen, setChosen] = useState<Candidate | null>(null);
  const [bookcaseId, setBookcaseId] = useState('');
  const [shelf, setShelf] = useState('');
  const [position, setPosition] = useState('');
  const [error, setError] = useState<string | null>(null);

  const bookcases = lib?.rooms.flatMap((r) => r.bookcases.map((b) => ({ ...b, room: r.name }))) ?? [];
  const bc = bookcases.find((b) => String(b.id) === bookcaseId);

  async function save() {
    if (!chosen) return;
    setError(null);
    try {
      let shelfId: number | null = null;
      if (bc && shelf) {
        const detail = await api<{ shelves: { id: number; idx: number }[] }>(`/bookcases/${bc.id}`);
        shelfId = detail.shelves.find((s) => s.idx === Number(shelf))?.id ?? null;
      }
      const r = await api<{ copy_id: number }>('/books', {
        method: 'POST',
        json: { candidate: chosen, shelf_id: shelfId, position: position ? Number(position) : null },
      });
      reloadCatalog();
      nav(`/books/${r.copy_id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="stack">
      <button className="link" onClick={() => nav(-1)}>
        ‹ Back
      </button>
      <h1>Add a book</h1>
      {!chosen ? (
        <section className="card stack">
          <p className="muted">Scan the barcode, photograph the cover, type the ISBN, or search by title.</p>
          <FallbackPanel onCandidates={(candidates, note) => setFound({ candidates, note })} />
          {found && (
            <>
              <CandidateList candidates={found.candidates} onPick={setChosen} />
              {found.note && <p className="muted small">{found.note}</p>}
            </>
          )}
        </section>
      ) : (
        <section className="card stack">
          <p>
            <strong>{chosen.title}</strong> {chosen.authors.length > 0 && <span className="muted">by {chosen.authors.join(', ')}</span>}
          </p>
          <label className="stack">
            <span className="small">Bookcase</span>
            <select value={bookcaseId} onChange={(e) => setBookcaseId(e.target.value)}>
              <option value="">Not on a shelf yet</option>
              {bookcases.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.room} › {b.name}
                </option>
              ))}
            </select>
          </label>
          {bc && (
            <div className="row">
              <label className="stack">
                <span className="small">Shelf (1 = top)</span>
                <select value={shelf} onChange={(e) => setShelf(e.target.value)}>
                  <option value="">—</option>
                  {Array.from({ length: Math.max(bc.shelf_count, 1) }, (_, i) => (
                    <option key={i + 1}>{i + 1}</option>
                  ))}
                </select>
              </label>
              <label className="stack">
                <span className="small">Position from left (optional)</span>
                <input inputMode="numeric" value={position} onChange={(e) => setPosition(e.target.value)} />
              </label>
            </div>
          )}
          <div className="row">
            <button className="primary" onClick={save} disabled={Boolean(bc) && !shelf}>
              Add to catalog
            </button>
            <button onClick={() => setChosen(null)}>Choose a different book</button>
          </div>
          {error && <p className="error">{error}</p>}
        </section>
      )}
    </div>
  );
}
