import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { BookSummary } from '../../shared/types';
import { AGE_BANDS, LANGUAGES, SIZE_CLASSES } from '../../shared/types';
import { api } from '../api';
import { PhotoHighlight } from '../components/Photo';
import { locationText } from './Books';

interface Detail {
  summary: BookSummary;
  work: Record<string, unknown> & { authors: string[]; themes: string[]; subjects: string[] };
  copy: Record<string, unknown> & { tags: string[] };
  photo: { id: number; width: number; height: number } | null;
  history: { seen_at: string; current: number; shelf: number; bookcase: string; room: string }[];
}

type Form = Record<string, string | boolean>;

const str = (v: unknown) => (v == null ? '' : String(v));

function toForm(d: Detail): Form {
  const w = d.work;
  const c = d.copy;
  return {
    title: str(w.title), subtitle: str(w.subtitle), authors: d.work.authors.join(', '), series: str(w.series), series_index: str(w.series_index),
    language: str(w.language), genre: str(w.genre), age_band: str(w.age_band), size_class: str(w.size_class), themes: d.work.themes.join(', '), isbn: str(w.isbn),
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
  const [form, setForm] = useState<Form | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      <section className="card row top">
        {s.cover_url ? <img className="cover" src={s.cover_url} alt="" /> : <div className="cover cover-placeholder" />}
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
            {s.language && <span className="chip">{LANGUAGES[s.language] ?? s.language}</span>}
            {s.age_band && <span className="chip">{AGE_BANDS.find((a) => a.id === s.age_band)?.label}</span>}
            {s.genre && <span className="chip">{s.genre}</span>}
            {d.work.themes.map((t) => (
              <span key={t} className="chip">
                {t}
              </span>
            ))}
          </div>
          {typeof d.work.age_reason === 'string' && <p className="muted small">{d.work.age_reason}</p>}
        </div>
      </section>

      <section className="card stack">
        <h2>Where it is</h2>
        <p>
          <strong>{locationText(s)}</strong>
        </p>
        {d.photo && s.location?.bbox && <PhotoHighlight photoId={d.photo.id} width={d.photo.width} height={d.photo.height} box={s.location.bbox} />}
        {s.location && <p className="muted small">Last seen {new Date(s.location.seen_at.replace(' ', 'T') + 'Z').toLocaleDateString()}</p>}
      </section>

      <section className="card stack">
        <div className="row between">
          <h2>Details</h2>
          {!editing && <button onClick={() => setEditing(true)}>Edit</button>}
        </div>
        {!editing ? (
          <dl className="details">
            {[
              ['Read', form.read_status], ['Rating', form.rating && `${form.rating} / 5`], ['Notes', form.notes], ['Tags', form.tags],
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
                  {Object.entries(LANGUAGES).map(([k, v]) => (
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
                    <option key={x}>{x}</option>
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

      <button
        className="danger"
        onClick={async () => {
          if (!confirm(`Remove “${s.title}” from the catalog?`)) return;
          await api(`/books/${id}`, { method: 'DELETE' });
          nav('/books');
        }}
      >
        Remove from catalog
      </button>
    </div>
  );
}
