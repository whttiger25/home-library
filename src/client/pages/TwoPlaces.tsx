// Books recorded in two places: photographed on a new bookcase while the old bookcase, not rescanned
// since, still lists them. One book that moved, or really two copies?
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { CatalogBook } from '../../shared/types';
import { api } from '../api';
import { Loading, messageOf } from '../components/Loading';
import { reloadCatalog, useCatalog } from '../catalog';
import { shortDate } from './Books';

const where = (b: CatalogBook) => (b.location ? `${b.location.room} › ${b.location.bookcase} › shelf ${b.location.shelf}` : 'not on a shelf');

export function TwoPlaces() {
  const { books, twoPlaces, loaded, error: loadError } = useCatalog();
  const byId = useMemo(() => new Map(books.map((b) => [b.copy_id, b])), [books]);
  const [done, setDone] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Answered books stay on screen with their answer until you leave (the catalog drops them once
  // answered), so the list doesn't jump about under your thumb.
  const seen = useRef(new Map<number, { n: CatalogBook; o: CatalogBook }>());
  for (const p of twoPlaces) {
    const n = byId.get(p.copy_id);
    const o = byId.get(p.original_copy_id);
    if (n && o) seen.current.set(p.copy_id, { n, o });
  }
  const open = new Set(twoPlaces.map((p) => p.copy_id));
  const items = [...seen.current.values()].filter(({ n }) => open.has(n.copy_id) || done[n.copy_id]);

  async function answer(newer: number, original: number, moved: boolean) {
    setBusy(newer);
    setError(null);
    try {
      if (moved) await api(`/copies/${original}/merge`, { method: 'POST', json: { duplicate: newer } });
      else await api(`/copies/${newer}/separate`, { method: 'POST' });
      setDone((x) => ({ ...x, [newer]: moved ? 'Same book: now recorded only in its new place, your notes kept' : 'Kept as two copies' }));
      await reloadCatalog();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  if (!loaded) return <Loading error={loadError} retry={reloadCatalog} />;
  return (
    <div className="stack">
      <header className="page-head">
        <h1>In two places?</h1>
      </header>
      <p className="muted small">
        Each of these books was photographed on one bookcase while another bookcase, not photographed since, still lists it. Usually the book moved;
        sometimes you really have two.
      </p>
      {error && <p className="error">{error}</p>}
      {items.length === 0 && <p className="card">Nothing to check: no book is recorded in two places.</p>}
      {items.map(({ n, o }) => {
        return (
          <section key={n.copy_id} className="card stack">
            <div>
              <Link to={`/books/${o.copy_id}`}>
                <strong>{o.title}</strong>
              </Link>
              {o.authors.length > 0 && <div className="small muted">{o.authors.join(', ')}</div>}
            </div>
            <div className="small">
              <div>
                <strong>Seen on</strong> {where(n)}
                {n.location?.seen_at ? <span className="muted"> · {shortDate(n.location.seen_at)}</span> : null}
              </div>
              <div>
                <strong>Still listed on</strong> {where(o)}
                {o.location?.seen_at ? <span className="muted"> · last photographed {shortDate(o.location.seen_at)}</span> : null}
              </div>
            </div>
            {done[n.copy_id] ? (
              <div className="small">✓ {done[n.copy_id]}</div>
            ) : (
              <div className="row wrap">
                <button className="primary" disabled={busy !== null} onClick={() => answer(n.copy_id, o.copy_id, true)}>
                  {busy === n.copy_id ? 'Saving…' : 'Yes, it moved'}
                </button>
                <button disabled={busy !== null} onClick={() => answer(n.copy_id, o.copy_id, false)}>
                  No, I have two
                </button>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
