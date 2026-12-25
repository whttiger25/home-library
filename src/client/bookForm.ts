// The book edit form: turning a book into text fields, and working out what an edit changed.
// Kept free of React so the rules can be unit-tested.
import { capitalize } from '../shared/text';

export type BookForm = Record<string, string | boolean>;

/** What the form is filled from: the book's stored fields, as the server sends them. */
export interface FormSource {
  work: Record<string, unknown> & { authors: string[]; themes: string[] };
  copy: Record<string, unknown> & { tags: string[] };
}

const str = (v: unknown) => (v == null ? '' : String(v));

export function toForm(d: FormSource): BookForm {
  const w = d.work;
  const c = d.copy;
  return {
    title: str(w.title), subtitle: str(w.subtitle), authors: w.authors.join(', '), series: str(w.series), series_index: str(w.series_index),
    language: str(w.language), genre: capitalize(str(w.genre)), age_band: str(w.age_band), size_class: str(w.size_class), themes: w.themes.map(capitalize).join(', '), isbn: str(w.isbn),
    read_status: str(c.read_status), rating: str(c.rating), notes: str(c.notes), tags: c.tags.join(', '), owner: str(c.owner),
    loaned_to: str(c.loaned_to), loaned_at: str(c.loaned_at), condition: str(c.condition), est_value: str(c.est_value), wishlist: Boolean(c.wishlist),
  };
}

function fromForm(f: BookForm): Record<string, unknown> {
  const list = (s: string | boolean) => String(s).split(',').map((x) => x.trim()).filter(Boolean);
  const num = (s: string | boolean) => (String(s).trim() === '' ? null : Number(s));
  const txt = (s: string | boolean) => (String(s).trim() === '' ? null : String(s).trim());
  return {
    title: String(f.title).trim(), subtitle: txt(f.subtitle), authors: list(f.authors), series: txt(f.series), series_index: num(f.series_index),
    language: txt(f.language), genre: txt(f.genre), age_band: txt(f.age_band), size_class: txt(f.size_class), themes: list(f.themes), isbn: txt(f.isbn),
    read_status: txt(f.read_status), rating: num(f.rating), notes: txt(f.notes), tags: list(f.tags), owner: txt(f.owner),
    loaned_to: txt(f.loaned_to), loaned_at: txt(f.loaned_at), condition: txt(f.condition), est_value: num(f.est_value), wishlist: Boolean(f.wishlist),
  };
}

/**
 * Only the fields an edit changed. The book's status follows "Loaned to", and only when that
 * changed: correcting the title of a book you gave away must not put it back on the shelf.
 */
export function changedFields(before: BookForm, after: BookForm): Record<string, unknown> {
  const a = fromForm(before);
  const b = fromForm(after);
  const out = Object.fromEntries(Object.entries(b).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(a[k])));
  if ('loaned_to' in out) {
    out.status = out.loaned_to ? 'loaned' : 'on_shelf';
    if (!out.loaned_to) out.loaned_at = null; // it's back: the date goes with the loan
  }
  return out;
}
