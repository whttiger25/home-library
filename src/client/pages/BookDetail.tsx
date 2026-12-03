import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { BookSummary } from '../../shared/types';
import { AGE_BANDS, languageName, LANGUAGES, SIZE_CLASSES } from '../../shared/types';
import { api } from '../api';
import { PhotoHighlight, spineViewerImage, type CropSource } from '../components/Photo';
import { ZoomViewer } from '../components/ZoomViewer';
import { reloadCatalog, useCatalog } from '../catalog';
import { checkCover } from '../cover';
import { CoverPhotoButton } from '../components/CoverPhoto';
import { locationText, shortDate } from './Books';
import { capitalize } from '../../shared/text';

interface Detail {
  summary: BookSummary;
  work: Record<string, unknown> & { authors: string[]; themes: string[]; subjects: string[] };
  copy: Record<string, unknown> & { tags: string[] };
  photo: { id: number; width: number; height: number; created_at: string } | null;
  crop: CropSource | null;
  history: { seen_at: string; current: number; shelf: number; bookcase: string; room: string }[];
}

type Form = Record<string, string | boolean>;

const str = (v: unknown) => (v == null ? '' : String(v));

function toForm(d: Detail): Form {
  const w = d.work;
  const c = d.copy;
  return {
    title: str(w.title), subtitle: str(w.subtitle), authors: d.work.authors.join(', '), series: str(w.series), series_index: str(w.series_index),
    language: str(w.language), genre: capitalize(str(w.genre)), age_band: str(w.age_band), size_class: str(w.size_class), themes: d.work.themes.map(capitalize).join(', '), isbn: str(w.isbn),
    read_status: str(c.read_status), rating: str(c.rating), notes: str(c.notes), tags: d.copy.tags.join(', '), owner: str(c.owner),
    loaned_to: str(c.loaned_to), loaned_at: str(c.loaned_at), condition: str(c.condition), est_value: str(c.est_value), wishlist: Boolean(c.wishlist),
  };
}

function fromForm(f: Form) {
  const list = (s: string | boolean) => String(s).split(',').map((x) => x.trim()).filter(Boolean);
  const num = (s: string | boolean) => (String(s).trim() === '' ? null : Number(s));
  const txt = (s: string | boolean) => (String(s).trim() === '' ? null : String(s).trim());
  return {
    title: String(f.title).trim(), subtitle: txt(f.subtitle), authors: list(f.authors), series: txt(f.series), series_index: num(f.series_index),
    language: txt(f.language), genre: txt(f.genre), age_band: txt(f.age_band), size_class: txt(f.size_class), themes: list(f.themes), isbn: txt(f.isbn),
    read_status: txt(f.read_status), rating: num(f.rating), notes: txt(f.notes), tags: list(f.tags), owner: txt(f.owner),
    loaned_to: txt(f.loaned_to), loaned_at: txt(f.loaned_at), condition: txt(f.condition), est_value: num(f.est_value), wishlist: Boolean(f.wishlist),
    status: txt(f.loaned_to) ? 'loaned' : 'on_shelf',
  };
}

export function BookDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Detail | null>(null);
  const [blank, setBlank] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { twoPlaces } = useCatalog();
  const inTwo = twoPlaces.some((p) => String(p.copy_id) === id || String(p.original_copy_id) === id);

  const load = () =>
    api<Detail>(`/books/${id}`).then((r) => {
      setD(r);
      setForm(toForm(r));
    });
  useEffect(() => {
    load();
  }, [id]);

  if (!d || !form) return <p className="muted">Loading…</p>;
  const s = d.summary;
  const field = (name: string, label: string, opts: { type?: string; placeholder?: string } = {}) => (
    <label className="stack">
      <span className="small">{label}</span>
      <input type={opts.type ?? 'text'} placeholder={opts.placeholder} value={String(form[name])} onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
    </label>
  );

  return (
    <div className="stack">
      <button className="link" onClick={() => nav(-1)}>
        ‹ Back
      </button>
      {inTwo && (
        <Link to="/two-places" className="card notice-card small">
          This book is recorded on two bookcases. <strong>Moved, or two copies? Check ›</strong>
        </Link>
      )}
      <section className="card row top">
        <div className="stack cover-column">
          {s.cover_url && !blank ? (
            <img className="cover" src={s.cover_large ?? s.cover_url} alt="" onLoad={(e) => checkCover(e.currentTarget, s.work_id, () => setBlank(true))} />
          ) : (
            <div className="cover cover-placeholder" />
          )}
          <div className="cover-actions">
            <CoverPhotoButton
              copyId={s.copy_id}
              label={s.cover_url && !blank ? '📷 Replace' : '📷 Add cover'}
              className="small"
              onDone={() => {
                setBlank(false);
                load();
              }}
            />
            {d.work.cover_from === 'photo' && (
              <button
                className="link small"
                onClick={async () => {
                  await api(`/books/${s.copy_id}/cover`, { method: 'DELETE' });
                  reloadCatalog();
                  load();
                }}
              >
                Remove photo
              </button>
            )}
          </div>
        </div>
        <div className="stack grow">
          <h1>{s.title}</h1>
          <div>{s.authors.join(', ')}</div>
          {s.series && (
            <div className="muted">
              {s.series}
              {s.series_index ? ` #${s.series_index}` : ''}
            </div>
          )}
          <div className="chips">
            {s.language && <span className="chip">{languageName(s.language)}</span>}
            {s.age_band && <span className="chip">{AGE_BANDS.find((a) => a.id === s.age_band)?.label}</span>}
            {s.genre && <span className="chip">{capitalize(s.genre)}</span>}
            {d.work.themes.map((t) => (
              <span key={t} className="chip">
                {capitalize(t)}
              </span>
            ))}
          </div>
          {typeof d.work.age_reason === 'string' && <p className="muted small">{d.work.age_reason}</p>}
        </div>
      </section>

      <section className="card stack">
        <h2>Where it is</h2>
        <p>
          <strong>
            {locationText({ ...s, loaned_to: str(d.copy.loaned_to) || null, loaned_at: str(d.copy.loaned_at) || null, last_seen: d.history[0]?.seen_at ?? null })}
          </strong>
        </p>
        {d.photo && s.location?.bbox && (
          <>
            <PhotoHighlight photoId={d.photo.id} width={d.photo.width} height={d.photo.height} box={s.location.bbox} />
            <button onClick={() => setZoom(true)}>Show me up close</button>
            {zoom && (
              <ZoomViewer
                image={spineViewerImage(d.photo.id, d.photo.width, d.photo.height, s.location.bbox, d.crop, s.title)}
                onClose={() => setZoom(false)}
              />
            )}
          </>
        )}
        {s.location && <PhotoAge seenAt={s.location.seen_at} />}
      </section>

      <section className="card stack">
        <div className="row between">
          <h2>Details</h2>
          {!editing && <button onClick={() => setEditing(true)}>Edit</button>}
        </div>
        {!editing ? (
          <dl className="details">
            {[
              ['Read', capitalize(String(form.read_status))], ['Rating', form.rating && `${form.rating} / 5`], ['Notes', form.notes], ['Tags', form.tags],
              ['Owner', form.owner], ['Loaned to', form.loaned_to && `${form.loaned_to}${form.loaned_at ? ` (since ${form.loaned_at})` : ''}`],
              ['Condition', form.condition], ['Estimated value', form.est_value && `$${form.est_value}`], ['Wishlist', form.wishlist ? 'Yes' : ''],
              ['ISBN', form.isbn], ['Published', str(d.work.publish_year)],
            ]
              .filter(([, v]) => v)
              .map(([k, v]) => (
                <div key={String(k)}>
                  <dt>{k}</dt>
                  <dd>{String(v)}</dd>
                </div>
              ))}
          </dl>
        ) : (
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              setError(null);
              try {
                await api(`/books/${id}`, { method: 'PATCH', json: fromForm(form) });
                setEditing(false);
                load();
                reloadCatalog();
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            {field('title', 'Title')}
            {field('subtitle', 'Subtitle')}
            {field('authors', 'Authors (comma separated)')}
            <div className="row">
              {field('series', 'Series')}
              {field('series_index', '#', { type: 'number' })}
            </div>
            <div className="row">
              <label className="stack">
                <span className="small">Language</span>
                <select value={String(form.language)} onChange={(e) => setForm({ ...form, language: e.target.value })}>
                  <option value="">—</option>
                  {/* The book's own language is always offered, even one not in the usual list. */}
                  {Object.entries({ ...LANGUAGES, ...(form.language && !LANGUAGES[String(form.language)] ? { [String(form.language)]: languageName(String(form.language)) } : {}) }).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="stack">
                <span className="small">Age</span>
                <select value={String(form.age_band)} onChange={(e) => setForm({ ...form, age_band: e.target.value })}>
                  <option value="">—</option>
                  {AGE_BANDS.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row">
              {field('genre', 'Genre')}
              <label className="stack">
                <span className="small">Size</span>
                <select value={String(form.size_class)} onChange={(e) => setForm({ ...form, size_class: e.target.value })}>
                  <option value="">—</option>
                  {SIZE_CLASSES.map((x) => (
                    <option key={x} value={x}>
                      {capitalize(x)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {field('themes', 'Themes (comma separated)')}
            <div className="row">
              <label className="stack">
                <span className="small">Read</span>
                <select value={String(form.read_status)} onChange={(e) => setForm({ ...form, read_status: e.target.value })}>
                  <option value="">—</option>
                  <option value="unread">Unread</option>
                  <option value="reading">Reading</option>
                  <option value="read">Read</option>
                </select>
              </label>
              <label className="stack">
                <span className="small">Rating</span>
                <select value={String(form.rating)} onChange={(e) => setForm({ ...form, rating: e.target.value })}>
                  <option value="">—</option>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="stack">
              <span className="small">Notes</span>
              <textarea rows={3} value={String(form.notes)} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </label>
            {field('tags', 'Tags (comma separated)')}
            {field('owner', 'Owner')}
            <div className="row">
              {field('loaned_to', 'Loaned to')}
              {field('loaned_at', 'Since', { type: 'date' })}
            </div>
            <div className="row">
              {field('condition', 'Condition')}
              {field('est_value', 'Value ($)', { type: 'number' })}
            </div>
            {field('isbn', 'ISBN')}
            <label className="row">
              <input type="checkbox" checked={Boolean(form.wishlist)} onChange={(e) => setForm({ ...form, wishlist: e.target.checked })} /> On wishlist
            </label>
            <div className="row">
              <button className="primary">Save</button>
              <button
                type="button"
                onClick={() => {
                  setForm(toForm(d));
                  setEditing(false);
                }}
              >
                Cancel
              </button>
            </div>
            {error && <p className="error">{error}</p>}
          </form>
        )}
      </section>

      {(
      <button
        className="danger"
        onClick={async () => {
          if (!confirm(`Remove “${s.title}” from the catalog?`)) return;
          await api(`/books/${id}`, { method: 'DELETE' });
          await reloadCatalog();
          nav('/books');
        }}
      >
        Remove from catalog
      </button>
      )}
    </div>
  );
}

/** "Seen 3 weeks ago" — with a nudge when the photo is old enough that the book may have moved. */
function PhotoAge({ seenAt }: { seenAt: string }) {
  const days = Math.floor((Date.now() - new Date(seenAt.replace(' ', 'T') + 'Z').getTime()) / 86_400_000);
  const ago = days < 1 ? 'today' : days === 1 ? 'yesterday' : days < 14 ? `${days} days ago` : days < 60 ? `${Math.round(days / 7)} weeks ago` : `${Math.round(days / 30)} months ago`;
  return (
    <p className={`small ${days >= 14 ? 'warn-text' : 'muted'}`}>
      Photo from {ago} ({shortDate(seenAt)}){days >= 14 ? ' — it may have moved since. Rescan the shelf to update.' : ''}
    </p>
  );
}
