import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Rect } from '../../shared/geometry';
import { api } from '../api';
import { reloadCatalog } from '../catalog';
import { Loading, messageOf, useLoad } from '../components/Loading';
import { forgetPhoto } from '../scanQueue';
import { ShelfPhoto, type Mark } from '../components/ShelfPhoto';
import { positionText } from '../../shared/text';

/** A photo's progress in words (the stored codes are for the app, not for reading). */
const PHOTO_STATUS: Record<string, string> = {
  uploaded: 'waiting to be read',
  layout_done: 'finding books',
  reading: 'reading spines',
  ready: 'done',
  failed: 'failed',
};

interface Data {
  bookcase: { id: number; name: string; room: string; room_id: number; shelf_count: number; notes: string | null; rules: string | null };
  photos: { id: number; width: number; height: number; status: string; scope: 'all' | number[]; part: string; created_at: string }[];
  shelves: {
    id: number;
    idx: number;
    items: {
      placement_id: number; position: number | null; copy_id: number | null; match_state: string; read_title: string | null;
      bbox: Rect | null; photo_id: number | null; title: string | null; authors: string[];
    }[];
  }[];
}

export function Bookcase() {
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Data | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  // Bumped when a book is picked from the list, so the photo scrolls into view and zooms to it.
  const [focus, setFocus] = useState(0);
  const [dedupe, setDedupe] = useState<string | null>(null);
  const [facts, setFacts] = useState<Map<number, Fact>>(new Map());
  const { reload: loadFacts } = useLoad(() => api<{ shelves: Fact[] }>('/shelves').then((r) => setFacts(new Map(r.shelves.map((f) => [f.id, f])))), id);
  useEffect(() => {
    if (!focus) return;
    document.querySelector('.photo-block.has-selection')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focus]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', shelf_count: '', notes: '', rules: '' });
  const [error, setError] = useState<string | null>(null);

  const [deleting, setDeleting] = useState<number | null>(null);
  const { error: loadError, reload: load } = useLoad(() => api<Data>(`/bookcases/${id}`).then(setD), id);

  if (!d) return <Loading error={loadError === 'not found' ? 'This bookcase has been deleted.' : loadError} retry={load} />;

  /** The form always opens with what's saved now, not with edits cancelled earlier. */
  const edit = () => {
    const b = d.bookcase;
    setForm({ name: b.name, shelf_count: String(b.shelf_count), notes: b.notes ?? '', rules: b.rules ?? '' });
    setError(null);
    setEditing(true);
  };

  const items = d.shelves.flatMap((s) => s.items);
  const sel = items.find((i) => i.placement_id === selected);
  const shelfIdx = new Map(d.shelves.flatMap((s) => s.items.map((i) => [i.placement_id, s.idx] as const)));
  // Books on each shelf (its highest position), so positions can be counted from the nearer end.
  const shelfTotal = new Map(d.shelves.flatMap((s) => { const t = Math.max(0, ...s.items.map((i) => i.position ?? 0)); return s.items.map((i) => [i.placement_id, t] as const); }));
  // Every photo the books currently come from (a split shelf has a left and a right photo; a
  // bookcase may also be photographed shelf by shelf), top shelf first, left part before right.
  const partRank: Record<string, number> = { left: 0, whole: 1, right: 2 };
  const shelfOf = new Map<number, number>();
  d.shelves.forEach((s) => s.items.forEach((i) => i.photo_id && !shelfOf.has(i.photo_id) && shelfOf.set(i.photo_id, s.idx)));
  const current = d.photos
    .filter((p) => shelfOf.has(p.id))
    .sort((a, b) => shelfOf.get(a.id)! - shelfOf.get(b.id)! || (partRank[a.part] ?? 1) - (partRank[b.part] ?? 1) || a.id - b.id);
  const shown = current.length ? current : d.photos.filter((p) => p.status === 'ready').slice(0, 1);
  const photoLabel = (p: (typeof d.photos)[number]) => {
    const where = p.scope === 'all' ? 'Whole bookcase' : `Shelf ${p.scope.join(', ')}`;
    return p.part === 'left' ? `${where} · left part` : p.part === 'right' ? `${where} · right part` : where;
  };

  return (
    <div className="stack">
      <button className="link" onClick={() => nav('/')}>
        ‹ Library
      </button>
      <header className="page-head">
        <h1>
          {d.bookcase.room} › {d.bookcase.name}
        </h1>
        {!editing && <button onClick={edit}>Edit</button>}
      </header>

      {editing && (
        <form
          className="card stack"
          onSubmit={async (e) => {
            e.preventDefault();
            setError(null);
            try {
              await api(`/bookcases/${id}`, {
                method: 'PATCH',
                json: { name: form.name, shelf_count: form.shelf_count ? Number(form.shelf_count) : undefined, notes: form.notes || null, rules: form.rules || null },
              });
              setEditing(false);
              load();
              reloadCatalog(); // books show their bookcase's name
            } catch (err) {
              setError(messageOf(err));
            }
          }}
        >
          <label className="stack">
            <span className="small">Name</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="stack">
            <span className="small">Number of shelves</span>
            <input inputMode="numeric" value={form.shelf_count} onChange={(e) => setForm({ ...form, shelf_count: e.target.value.replace(/[^0-9]/g, '') })} />
          </label>
          <label className="stack">
            <span className="small">Notes (e.g. “bottom shelf is tall”)</span>
            <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </label>
          <label className="stack">
            <span className="small">Rules for reorganizing (Organize follows these)</span>
            <textarea rows={2} placeholder="e.g. Hannah’s books stay here; bottom two shelves are for books she can reach" value={form.rules} onChange={(e) => setForm({ ...form, rules: e.target.value })} />
          </label>
          <div className="row">
            <button className="primary">Save</button>
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="danger"
              onClick={async () => {
                if (!confirm('Delete this bookcase?')) return;
                try {
                  await api(`/bookcases/${id}`, { method: 'DELETE' });
                  reloadCatalog();
                  nav('/', { replace: true });
                } catch (err) {
                  setError(messageOf(err));
                }
              }}
            >
              Delete
            </button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}

      {shown.length > 0 && (
        <div className="photo-key small muted">
          <span>Tap a book to select it · pinch or double-tap to zoom</span>
          {items.some((i) => i.match_state === 'review' && i.bbox) && (
            <span className="row">
              <i className="key-swatch ok" /> in catalog <i className="key-swatch review" /> needs review
            </span>
          )}
        </div>
      )}
      {shown.map((photo) => {
        const here = sel?.photo_id === photo.id;
        const marks: Mark[] = items
          .filter((i) => i.photo_id === photo.id && i.bbox)
          .map((i) => ({ id: i.placement_id, box: i.bbox!, kind: i.match_state === 'review' ? 'review' : 'ok' }));
        return (
          <div key={photo.id} className={`stack photo-block ${here ? 'has-selection' : ''}`}>
            {shown.length > 1 && <div className="small muted">{photoLabel(photo)}</div>}
            <ShelfPhoto
              photoId={photo.id}
              width={photo.width}
              height={photo.height}
              marks={marks}
              selected={here ? sel!.placement_id : null}
              focus={here ? focus : 0}
              onSelect={(pid) => {
                // A tap in a gap only clears a selection made in this photo.
                if (pid != null) setSelected(pid);
                else if (here) setSelected(null);
              }}
            />
            {here && <SelectedBook item={sel!} shelf={shelfIdx.get(sel!.placement_id)} total={shelfTotal.get(sel!.placement_id)} onClose={() => setSelected(null)} />}
          </div>
        );
      })}
      {shown.length > 0 && (
        <div className="row between small">
          <span className="muted">
            {dedupe ??
              (d.photos.some((p) => p.part === 'left') && d.photos.some((p) => p.part === 'right')
                ? 'Photographed in two parts. Books seen in both are counted once.'
                : 'A book counted twice (e.g. where two parts of the photo overlap) can be merged.')}
          </span>
          <button
            disabled={dedupe === 'Checking…'}
            onClick={async () => {
              setDedupe('Checking…');
              try {
                const r = await api<{ removed: number }>(`/bookcases/${id}/dedupe-halves`, { method: 'POST' });
                setDedupe(r.removed ? `Merged ${r.removed} book${r.removed === 1 ? '' : 's'} that had been counted twice.` : 'No books counted twice.');
                load();
                reloadCatalog();
              } catch (e) {
                setDedupe(messageOf(e));
              }
            }}
          >
            Check for duplicates
          </button>
        </div>
      )}
      {shown.length === 0 && (
        <div className="card">
          No photo yet. <Link to="/scan">Scan this bookcase</Link>.
        </div>
      )}

      {d.shelves.map((s) => (
        <section key={s.id} className="card">
          <h2>
            Shelf {s.idx} <span className="muted small">({s.items.length})</span>
          </h2>
          {<ShelfFacts shelfId={s.id} facts={facts.get(s.id)} onSaved={loadFacts} />}
          <ol className="shelf-items">
            {s.items.map((i) => (
              <li key={i.placement_id} className={i.placement_id === selected ? 'selected' : ''}>
                <button
                  className="link left"
                  onClick={() => {
                    if (i.placement_id === selected) return setSelected(null);
                    setSelected(i.placement_id);
                    if (i.bbox) setFocus((f) => f + 1);
                  }}
                >
                  {i.title ?? <em>{i.read_title || 'Unreadable spine'}</em>}
                  {i.match_state === 'review' && <b className="badge small">review</b>}
                </button>
                {i.match_state === 'review' ? (
                  <Link className="small" to={`/review?placement=${i.placement_id}`}>
                    review
                  </Link>
                ) : (
                  i.copy_id && (
                    <Link className="small" to={`/books/${i.copy_id}`}>
                      details
                    </Link>
                  )
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}

      {d.photos.length > 0 && (
        <section className="card stack">
          <h2>Photos</h2>
          {error && !editing && <p className="error small">{error}</p>}
          {d.photos.map((p) => (
            <div key={p.id} className="photo-row small">
              <span>
                {new Date(p.created_at.replace(' ', 'T') + 'Z').toLocaleString()} · {p.scope === 'all' ? 'whole bookcase' : `shelf ${p.scope.join(', ')}`}
                {p.part !== 'whole' ? ` (${p.part} part)` : ''} · {PHOTO_STATUS[p.status] ?? p.status}
              </span>
              {<div className="row wrap">
              {p.status === 'ready' && (
                <Link className="button small" to={`/photos/${p.id}/changes`}>
                  Changes
                </Link>
              )}
              {p.status === 'ready' && (
                <Link className="button small" to={`/photos/${p.id}/compare`}>
                  Compare models
                </Link>
              )}
              <button
                className="danger small"
                disabled={deleting !== null}
                onClick={async () => {
                  if (!confirm('Delete this photo and the books it added?')) return;
                  setDeleting(p.id);
                  setError(null);
                  try {
                    await api(`/photos/${p.id}`, { method: 'DELETE' });
                    forgetPhoto(p.id);
                    reloadCatalog();
                    await load();
                  } catch (err) {
                    setError(messageOf(err));
                  } finally {
                    setDeleting(null);
                  }
                }}
              >
                {deleting === p.id ? 'Deleting…' : 'Delete'}
              </button>
              </div>}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

type Item = Data['shelves'][number]['items'][number];

/** The card under the photo for the selected spine: what it is, and where to go next. */
function SelectedBook({ item, shelf, total, onClose }: { item: Item; shelf?: number; total?: number; onClose: () => void }) {
  const review = item.match_state === 'review';
  return (
    <div className={`selected-book ${review ? 'review' : ''}`}>
      <div className="grow">
        <div>
          {item.title ? <strong>{item.title}</strong> : <em>{item.read_title || 'Unreadable spine'}</em>}
        </div>
        <div className="small muted">
          {[review ? 'needs review' : '', item.authors.join(', '), shelf != null ? `shelf ${shelf}` : '', positionText(item.position, total, 'long')]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
      {review ? (
        <Link className="button primary small" to={`/review?placement=${item.placement_id}`}>
          Review
        </Link>
      ) : item.copy_id ? (
        <Link className="button primary small" to={`/books/${item.copy_id}`}>
          Open
        </Link>
      ) : (
        <span className="small muted">Still being read</span>
      )}
      <button className="link" aria-label="Clear selection" onClick={onClose}>
        ✕
      </button>
    </div>
  );
}

interface Fact {
  id: number;
  capacity: number;
  capacity_est: number | null;
  estimated: number | null;
  tall: boolean;
  books: number;
}

/** "Holds about N books" (estimated from the photo, or your own number) and a tall-shelf switch. */
function ShelfFacts({ shelfId, facts, onSaved }: { shelfId: number; facts?: Fact; onSaved: () => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(facts ? String(facts.capacity) : ''), [facts?.capacity]);
  if (!facts) return null;
  const save = async (body: Record<string, unknown>) => {
    setError(null);
    try {
      await api(`/shelves/${shelfId}`, { method: 'PATCH', json: body });
      onSaved();
    } catch (e) {
      setError(messageOf(e));
      setValue(String(facts.capacity)); // show what's saved, not what wasn't
    }
  };
  return (
    <div className="row wrap small shelf-facts">
      <label className="row">
        Holds about
        <input
          className="tiny-input"
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ''))}
          onBlur={() => {
            if (!value) setValue(String(facts.capacity));
            else if (Number(value) !== facts.capacity) save({ capacity_est: Number(value) });
          }}
        />
        books
      </label>
      <span className="muted">
        {facts.capacity_est != null ? '(your number)' : facts.estimated != null ? '(estimated from the photo)' : '(a guess)'}
      </span>
      {facts.capacity_est != null && facts.estimated != null && (
        <button className="link" onClick={() => save({ capacity_est: null })}>
          use estimate ({facts.estimated})
        </button>
      )}
      <label className="row">
        <input type="checkbox" checked={facts.tall} onChange={(e) => save({ tall: e.target.checked })} /> Tall shelf (fits oversized books)
      </label>
      {error && <span className="error">{error}</span>}
    </div>
  );
}
