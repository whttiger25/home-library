import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Rect } from '../../shared/geometry';
import { useReadOnly } from '../access';
import { api } from '../api';
import { reloadCatalog } from '../catalog';
import { forgetPhoto } from '../scanQueue';
import { PhotoHighlight } from '../components/Photo';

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
  const readOnly = useReadOnly();
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Data | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [dedupe, setDedupe] = useState<string | null>(null);
  const [facts, setFacts] = useState<Map<number, Fact>>(new Map());
  const loadFacts = () => api<{ shelves: Fact[] }>('/shelves').then((r) => setFacts(new Map(r.shelves.map((f) => [f.id, f]))));
  useEffect(() => {
    loadFacts();
  }, [id]);
  useEffect(() => {
    if (selected == null) return;
    document.querySelector('.photo-block:not(.dim)')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [selected]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', shelf_count: '', notes: '', rules: '' });
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api<Data>(`/bookcases/${id}`).then((r) => {
      setD(r);
      setForm({ name: r.bookcase.name, shelf_count: String(r.bookcase.shelf_count), notes: r.bookcase.notes ?? '', rules: r.bookcase.rules ?? '' });
    });
  useEffect(() => {
    load();
  }, [id]);

  if (!d) return <p className="muted">Loading…</p>;

  const items = d.shelves.flatMap((s) => s.items);
  const sel = items.find((i) => i.placement_id === selected);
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
        {!editing && !readOnly && <button onClick={() => setEditing(true)}>Edit</button>}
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
                json: { name: form.name, shelf_count: Number(form.shelf_count) || 0, notes: form.notes || null, rules: form.rules || null },
              });
              setEditing(false);
              load();
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            }
          }}
        >
          <label className="stack">
            <span className="small">Name</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="stack">
            <span className="small">Number of shelves</span>
            <input inputMode="numeric" value={form.shelf_count} onChange={(e) => setForm({ ...form, shelf_count: e.target.value })} />
          </label>
          <label className="stack">
            <span className="small">Notes (e.g. “bottom shelf is tall”)</span>
            <textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </label>
          <label className="stack">
            <span className="small">Rules for reorganizing (used in Phase 3)</span>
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
                  nav('/');
                } catch (err) {
                  setError(err instanceof Error ? err.message : String(err));
                }
              }}
            >
              Delete
            </button>
          </div>
          {error && <p className="error">{error}</p>}
        </form>
      )}

      {shown.map((photo) => {
        const here = sel?.photo_id === photo.id;
        return (
          <div key={photo.id} className={`stack photo-block ${sel && !here ? 'dim' : ''}`}>
            {shown.length > 1 && <div className="small muted">{photoLabel(photo)}</div>}
            <PhotoHighlight
              photoId={photo.id}
              width={photo.width}
              height={photo.height}
              box={here ? sel!.bbox : null}
              others={sel ? [] : items.filter((i) => i.photo_id === photo.id && i.bbox).map((i) => i.bbox!)}
            />
          </div>
        );
      })}
      {!readOnly && d.photos.some((p) => p.part === 'left') && d.photos.some((p) => p.part === 'right') && (
        <div className="row between small">
          <span className="muted">{dedupe ?? 'Photographed in two parts. Books seen in both are counted once.'}</span>
          <button
            disabled={dedupe === 'Checking…'}
            onClick={async () => {
              setDedupe('Checking…');
              try {
                const r = await api<{ removed: number }>(`/bookcases/${id}/dedupe-halves`, { method: 'POST' });
                setDedupe(r.removed ? `Merged ${r.removed} book${r.removed === 1 ? '' : 's'} that both photos showed.` : 'No duplicates between the two parts.');
                load();
                reloadCatalog();
              } catch (e) {
                setDedupe(e instanceof Error ? e.message : String(e));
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
          {!readOnly && <ShelfFacts shelfId={s.id} facts={facts.get(s.id)} onSaved={loadFacts} />}
          <ol className="shelf-items">
            {s.items.map((i) => (
              <li key={i.placement_id} className={i.placement_id === selected ? 'selected' : ''}>
                <button className="link left" onClick={() => setSelected(i.placement_id === selected ? null : i.placement_id)}>
                  {i.title ?? <em>{i.read_title || 'Unreadable spine'}</em>}
                  {i.match_state === 'review' && <b className="badge small">review</b>}
                </button>
                {i.copy_id && (
                  <Link className="small" to={`/books/${i.copy_id}`}>
                    details
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}

      {d.photos.length > 0 && (
        <section className="card stack">
          <h2>Photos</h2>
          {d.photos.map((p) => (
            <div key={p.id} className="photo-row small">
              <span>
                {new Date(p.created_at.replace(' ', 'T') + 'Z').toLocaleString()} · {p.scope === 'all' ? 'whole bookcase' : `shelf ${p.scope.join(', ')}`}
                {p.part !== 'whole' ? ` (${p.part} part)` : ''} · {p.status}
              </span>
              {!readOnly && <div className="row wrap">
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
                onClick={async () => {
                  if (!confirm('Delete this photo and the books it added?')) return;
                  await api(`/photos/${p.id}`, { method: 'DELETE' });
                  forgetPhoto(p.id);
                  reloadCatalog();
                  load();
                }}
              >
                Delete
              </button>
              </div>}
            </div>
          ))}
        </section>
      )}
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
  useEffect(() => setValue(facts ? String(facts.capacity) : ''), [facts?.capacity]);
  if (!facts) return null;
  const save = (body: Record<string, unknown>) => api(`/shelves/${shelfId}`, { method: 'PATCH', json: body }).then(onSaved);
  return (
    <div className="row wrap small shelf-facts">
      <label className="row">
        Holds about
        <input
          className="tiny-input"
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ''))}
          onBlur={() => value && Number(value) !== facts.capacity && save({ capacity_est: Number(value) })}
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
    </div>
  );
}
