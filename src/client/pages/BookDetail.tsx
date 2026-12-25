import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { BookSummary } from '../../shared/types';
import { AGE_BANDS, languageName, LANGUAGES, SIZE_CLASSES } from '../../shared/types';
import { api } from '../api';
import { changedFields, toForm, type BookForm } from '../bookForm';
import { Loading, messageOf, useBack, useLoad } from '../components/Loading';
import { PhotoHighlight, spineViewerImage, type CropSource } from '../components/Photo';
import { ZoomViewer } from '../components/ZoomViewer';
import { reloadCatalog, useCatalog } from '../catalog';
import { checkCover } from '../cover';
import { CoverPhotoButton } from '../components/CoverPhoto';
import { findHref, locationText, shortDate } from './Books';
import { capitalize } from '../../shared/text';

interface Detail {
  summary: BookSummary;
  work: Record<string, unknown> & { authors: string[]; themes: string[]; subjects: string[] };
  copy: Record<string, unknown> & { tags: string[] };
  photo: { id: number; width: number; height: number; created_at: string } | null;
  crop: CropSource | null;
  history: { seen_at: string; current: number; shelf: number; bookcase: string; room: string }[];
}

const str = (v: unknown) => (v == null ? '' : String(v));

export function BookDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const back = useBack('/books');
  const [d, setD] = useState<Detail | null>(null);
  const [blank, setBlank] = useState(false);
  const [form, setForm] = useState<BookForm | null>(null);
  const [editing, setEditing] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { twoPlaces } = useCatalog();
  const inTwo = twoPlaces.some((p) => String(p.copy_id) === id || String(p.original_copy_id) === id);

  const { error: loadError, reload: load } = useLoad(
    () =>
      api<Detail>(`/books/${id}`).then((r) => {
        setD(r);
        // Don't overwrite what's being typed (e.g. a cover photo added while editing).
        if (!editing) setForm(toForm(r));
      }),
    id,
  );

  if (!d || !form) return <Loading error={loadError === 'not found' ? 'This book isn’t in the catalog any more.' : loadError} retry={load} />;

  /** One change outside the edit form: save it, then show the book as it is now. */
  const change = async (fn: () => Promise<unknown>, after: () => void = load) => {
    setError(null);
    setSaving(true);
    try {
      await fn();
      reloadCatalog();
      after();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setSaving(false);
    }
  };
  const s = d.summary;
  const field = (name: string, label: string, opts: { type?: string; placeholder?: string; step?: string } = {}) => (
    <label className="stack">
      <span className="small">{label}</span>
      <input type={opts.type ?? 'text'} step={opts.step} placeholder={opts.placeholder} value={String(form[name])} onChange={(e) => setForm({ ...form, [name]: e.target.value })} />
    </label>
  );

  return (
    <div className="stack">
      <button className="link" onClick={back}>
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
            <img className="cover" src={s.cover_large ?? s.cover_url} alt="" onError={() => setBlank(true)} onLoad={(e) => checkCover(e.currentTarget, s.work_id, () => setBlank(true))} />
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
                disabled={saving}
                onClick={() =>
                  change(async () => {
                    await api(`/books/${s.copy_id}/cover`, { method: 'DELETE' });
                    setBlank(false);
                  })
                }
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
        {(s.status === 'given_away' || s.status === 'missing') && (
          <div className="row">
            <button disabled={saving} onClick={() => change(() => api(`/books/${id}`, { method: 'PATCH', json: { status: 'on_shelf' } }))}>
              {s.status === 'missing' ? 'Found it' : 'It’s back'}
            </button>
          </div>
        )}
        {error && !editing && <p className="error small">{error}</p>}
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
        {(s.status === 'on_shelf' || s.status === 'loaned') && !d.copy.wishlist && (
          <div className="row wrap">
            <span className="small muted" style={{ width: '100%' }}>
              Not here any more?
            </span>
            {([['given_away', 'Given away'], ['missing', 'Missing']] as const).map(([status, label]) => (
              <button key={status} disabled={saving} onClick={() => change(() => api(`/books/${id}`, { method: 'PATCH', json: { status } }))}>
                {label}
              </button>
            ))}
          </div>
        )}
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
              ['Owner', form.owner], ['Loaned to', form.loaned_to && `${form.loaned_to}${form.loaned_at ? ` (since ${shortDate(String(form.loaned_at))})` : ''}`],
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
              setSaving(true);
              try {
                const changes = changedFields(toForm(d), form);
                if (Object.keys(changes).length) await api(`/books/${id}`, { method: 'PATCH', json: changes });
                // The page again, as saved, before the form closes.
                const now = await api<Detail>(`/books/${id}`);
                setD(now);
                setForm(toForm(now));
                setEditing(false);
                reloadCatalog();
              } catch (err) {
                setError(messageOf(err));
              } finally {
                setSaving(false);
              }
            }}
          >
            {field('title', 'Title')}
            {field('subtitle', 'Subtitle')}
            {field('authors', 'Authors (comma separated)')}
            <div className="row">
              {field('series', 'Series')}
              {field('series_index', '#', { type: 'number', step: 'any' })}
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
              {field('est_value', 'Value ($)', { type: 'number', step: 'any' })}
            </div>
            {field('isbn', 'ISBN')}
            <label className="row">
              <input type="checkbox" checked={Boolean(form.wishlist)} onChange={(e) => setForm({ ...form, wishlist: e.target.checked })} /> On wishlist
            </label>
            <div className="row">
              <button className="primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setForm(toForm(d));
                  setError(null);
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
        disabled={saving}
        onClick={() => {
          if (!confirm(`Remove “${s.title}” from the catalog?`)) return;
          // Back to Find as you left it; "replace", so Back doesn't lead to the removed book.
          change(() => api(`/books/${id}`, { method: 'DELETE' }), () => nav(findHref(), { replace: true }));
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
