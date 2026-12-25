// What a rescan changed: added, moved, back again, not seen again (with a decision for each), unchanged.
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { reloadCatalog } from '../catalog';
import { dayHere } from '../format';
import { Loading, messageOf, useBack, useLoad } from '../components/Loading';

interface Loc {
  room: string;
  bookcase: string;
  shelf: number;
  position: number | null;
}
interface Data {
  added: { copy_id: number; title: string; to: Loc }[];
  moved: { copy_id: number; title: string; from: Loc; to: Loc }[];
  /** Books that were marked given away, missing or loaned, and are here after all. */
  back?: { copy_id: number; title: string; was: string; from: Loc | null; to: Loc }[];
  not_seen: {
    placement_id: number; copy_id: number; title: string; status: string; was: Loc;
    /** Another copy of this book seen elsewhere since: probably this one, moved. */
    seen_elsewhere?: { copy_id: number; where: Loc } | null;
  }[];
  /** Books this photo added while another copy is recorded on another shelf. */
  possible_moves?: { copy_id: number; original_copy_id: number; title: string; from: Loc; from_still_recorded: boolean; to: Loc }[];
  unchanged: number;
}

const where = (l: Loc, sameCase = false) => (sameCase ? `shelf ${l.shelf}` : `${l.room} › ${l.bookcase} › shelf ${l.shelf}`);

const WAS_LABEL: Record<string, string> = { given_away: 'given away', missing: 'missing', loaned: 'loaned out' };

const DONE_LABEL: Record<string, string> = {
  given_away: 'Given away',
  missing: 'Marked missing',
  loaned: 'Loaned',
  still_here: 'Back on the shelf',
};

export function Changes() {
  const { id } = useParams();
  const back = useBack('/');
  const [d, setD] = useState<Data | null>(null);
  const [done, setDone] = useState<Record<number, string>>({});
  const [lending, setLending] = useState<number | null>(null);
  const [borrower, setBorrower] = useState('');
  const [error, setError] = useState<string | null>(null);

  const { error: loadError, reload } = useLoad(() => api<Data>(`/photos/${id}/changes`).then(setD), id);

  async function decide(copyId: number, body: Record<string, unknown>, label: string) {
    setError(null);
    try {
      await api(`/copies/${copyId}/not-seen`, { method: 'POST', json: body });
      setDone((x) => ({ ...x, [copyId]: label }));
      setLending(null);
      setBorrower('');
      reloadCatalog();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  /** "Yes, it moved": keep the original copy (and its notes), drop the duplicate. */
  async function merge(keep: number, duplicate: number, key: number) {
    setError(null);
    try {
      await api(`/copies/${keep}/merge`, { method: 'POST', json: { duplicate } });
      setDone((x) => ({ ...x, [key]: 'Same book: moved here, your notes kept' }));
      reloadCatalog();
    } catch (e) {
      setError(messageOf(e));
    }
  }
  /** "No, I have two": marks the newer copy as a second copy. */
  async function separate(newer: number, key: number) {
    setError(null);
    try {
      await api(`/copies/${newer}/separate`, { method: 'POST' });
      setDone((x) => ({ ...x, [key]: 'Kept as two copies' }));
      reloadCatalog();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  if (!d) return <Loading error={loadError === 'not found' ? 'This photo has been deleted.' : loadError} retry={reload} />;
  const total = d.added.length + d.moved.length + (d.back?.length ?? 0) + d.not_seen.length + d.unchanged;

  return (
    <div className="stack">
      <button className="link" onClick={back}>
        ‹ Back
      </button>
      <h1>What changed</h1>
      <div className="summary-grid">
        <div className="card">
          <strong>{d.added.length}</strong>
          <span className="small muted">added</span>
        </div>
        <div className="card">
          <strong>{d.moved.length}</strong>
          <span className="small muted">moved</span>
        </div>
        <div className="card">
          <strong>{d.not_seen.length}</strong>
          <span className="small muted">not seen</span>
        </div>
        <div className="card">
          <strong>{d.unchanged}</strong>
          <span className="small muted">unchanged</span>
        </div>
      </div>
      {total === 0 && <p className="muted">Nothing to compare yet.</p>}

      {(d.possible_moves?.length ?? 0) > 0 && (
        <section className="card stack">
          <h2>Moved here?</h2>
          <p className="muted small">These books are new on these shelves, but the same book is also recorded somewhere else. One book that moved, or really two copies?</p>
          {d.possible_moves!.map((m) => (
            <div key={m.copy_id} className="stack change-item">
              <div>
                <Link to={`/books/${m.original_copy_id}`}>
                  <strong>{m.title}</strong>
                </Link>
                <div className="small muted">
                  Also recorded on {where(m.from)}
                  {m.from_still_recorded ? ' (that shelf hasn’t been rescanned since)' : ''}
                </div>
              </div>
              {done[m.copy_id] ? (
                <div className="small">✓ {done[m.copy_id]}</div>
              ) : (
                <div className="row wrap">
                  <button className="primary" onClick={() => merge(m.original_copy_id, m.copy_id, m.copy_id)}>
                    Yes, it moved
                  </button>
                  <button onClick={() => separate(m.copy_id, m.copy_id)}>No, I have two</button>
                </div>
              )}
            </div>
          ))}
          {error && <p className="error">{error}</p>}
        </section>
      )}

      {(d.back?.length ?? 0) > 0 && (
        <section className="card stack">
          <h2>Back again</h2>
          <p className="muted small">These are on the shelf after all, so they’re recorded here again.</p>
          {d.back!.map((b) => (
            <div key={b.copy_id} className="small">
              <Link to={`/books/${b.copy_id}`}>{b.title}</Link> · was marked {WAS_LABEL[b.was] ?? b.was} · now on {where(b.to)}
            </div>
          ))}
        </section>
      )}

      {d.not_seen.length > 0 && (
        <section className="card stack">
          <h2>Not seen in this photo</h2>
          <p className="muted small">These were on these shelves before. What happened to each one?</p>
          {d.not_seen.map((n) => (
            <div key={n.placement_id} className="stack change-item">
              <div>
                <Link to={`/books/${n.copy_id}`}>
                  <strong>{n.title}</strong>
                </Link>
                <div className="small muted">Was on {where(n.was)}</div>
              </div>
              {done[n.copy_id] ? (
                <div className="small">✓ {done[n.copy_id]}</div>
              ) : n.seen_elsewhere && !done[-n.copy_id] ? (
                <div className="stack">
                  <div className="small">Seen since on {where(n.seen_elsewhere.where)}. Same book, moved there?</div>
                  <div className="row wrap">
                    <button className="primary" onClick={() => merge(n.copy_id, n.seen_elsewhere!.copy_id, n.copy_id)}>
                      Yes, it moved
                    </button>
                    <button
                      onClick={async () => {
                        await separate(n.seen_elsewhere!.copy_id, -n.copy_id);
                      }}
                    >
                      No, a different copy
                    </button>
                  </div>
                </div>
              ) : lending === n.copy_id ? (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (borrower.trim()) decide(n.copy_id, { action: 'loaned', loaned_to: borrower.trim(), loaned_at: dayHere() }, `Loaned to ${borrower.trim()}`);
                  }}
                >
                  <input placeholder="Loaned to…" value={borrower} onChange={(e) => setBorrower(e.target.value)} autoFocus />
                  <button className="primary" disabled={!borrower.trim()}>
                    Save
                  </button>
                  <button type="button" onClick={() => setLending(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="row wrap">
                  <button onClick={() => decide(n.copy_id, { action: 'still_here', placement_id: n.placement_id }, DONE_LABEL.still_here)}>Still here</button>
                  <button onClick={() => setLending(n.copy_id)}>Loaned</button>
                  <button onClick={() => decide(n.copy_id, { action: 'given_away' }, DONE_LABEL.given_away)}>Given away</button>
                  <button onClick={() => decide(n.copy_id, { action: 'missing' }, DONE_LABEL.missing)}>Missing</button>
                </div>
              )}
            </div>
          ))}
          <p className="muted small">Not sure? Leave it. If it turns up in another scan it’s matched automatically; after 30 days it’s listed under Find › Filters › Missing.</p>
          {error && <p className="error">{error}</p>}
        </section>
      )}

      {d.moved.length > 0 && (
        <section className="card stack">
          <h2>Moved</h2>
          {d.moved.map((m) => {
            const same = m.from.room === m.to.room && m.from.bookcase === m.to.bookcase;
            return (
              <div key={m.copy_id} className="small">
                <Link to={`/books/${m.copy_id}`}>{m.title}</Link>: {where(m.from, same)} → {where(m.to, same)}
              </div>
            );
          })}
        </section>
      )}

      {d.added.length > 0 && (
        <section className="card stack">
          <h2>Added</h2>
          {d.added.map((a) => (
            <div key={a.copy_id} className="small">
              <Link to={`/books/${a.copy_id}`}>{a.title}</Link> · shelf {a.to.shelf}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
