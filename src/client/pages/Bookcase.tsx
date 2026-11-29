import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Rect } from '../../shared/geometry';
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
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Data | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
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
  const photoId = sel?.photo_id ?? items.find((i) => i.photo_id)?.photo_id ?? d.photos.find((p) => p.status === 'ready')?.id ?? null;
  const photo = d.photos.find((p) => p.id === photoId);

  return (
    <div className="stack">
      <button className="link" onClick={() => nav('/')}>
        ‹ Library
      </button>
      <header className="page-head">
        <h1>
          {d.bookcase.room} › {d.bookcase.name}
        </h1>
        {!editing && <button onClick={() => setEditing(true)}>Edit</button>}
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

      {photo && (
        <PhotoHighlight
          photoId={photo.id}
          width={photo.width}
          height={photo.height}
          box={sel?.bbox ?? null}
          others={sel ? [] : items.filter((i) => i.photo_id === photo.id && i.bbox).map((i) => i.bbox!)}
        />
      )}
      {!photo && (
        <div className="card">
          No photo yet. <Link to="/scan">Scan this bookcase</Link>.
        </div>
      )}

      {d.shelves.map((s) => (
        <section key={s.id} className="card">
          <h2>
            Shelf {s.idx} <span className="muted small">({s.items.length})</span>
          </h2>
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
              <div className="row wrap">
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
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
