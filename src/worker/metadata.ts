// Book metadata lookups: Open Library first, Google Books as a fallback (and for Spanish titles).
import { authorSimilarity, cleanIsbn, isSpinOff, primaryAuthor, titleSimilarity } from '../shared/text';
import type { Candidate } from '../shared/types';

const UA = { 'User-Agent': 'home-library-app/0.1 (personal home library catalog)' };

const OL_LANG: Record<string, string> = { eng: 'en', spa: 'es', fre: 'fr', ger: 'de', ita: 'it', por: 'pt', cat: 'ca' };
const OL_FIELDS = 'key,title,subtitle,author_name,first_publish_year,isbn,cover_i,subject,language,number_of_pages_median';

interface OlDoc {
  key: string;
  title: string;
  subtitle?: string;
  author_name?: string[];
  first_publish_year?: number;
  isbn?: string[];
  cover_i?: number;
  subject?: string[];
  language?: string[];
  number_of_pages_median?: number;
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

function fromOl(d: OlDoc, preferLang?: string): Candidate {
  const langs = (d.language ?? []).map((l) => OL_LANG[l] ?? l);
  const isbn13 = d.isbn?.find((i) => i.length === 13) ?? d.isbn?.[0] ?? null;
  return {
    title: d.title,
    subtitle: d.subtitle ?? null,
    authors: d.author_name ?? [],
    isbn: isbn13,
    cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
    publish_year: d.first_publish_year ?? null,
    language: preferLang && langs.includes(preferLang) ? preferLang : (langs[0] ?? null),
    subjects: (d.subject ?? []).slice(0, 12),
    page_count: d.number_of_pages_median ?? null,
    ol_key: d.key,
    source: 'openlibrary',
  };
}

/**
 * Open Library: title + main author first; if that finds nothing, title alone. Ten results, not
 * five: for popular books the original is often crowded out by sticker and activity editions.
 */
export async function olSearch(title: string, author?: string, lang?: string): Promise<Candidate[]> {
  const attempts: Record<string, string>[] = [];
  if (author) attempts.push({ title, author });
  attempts.push({ title });
  for (const a of attempts) {
    const r = await getJson<{ docs: OlDoc[] }>(`https://openlibrary.org/search.json?${new URLSearchParams({ ...a, limit: '10', fields: OL_FIELDS })}`);
    if (r && r.docs.length) return r.docs.map((d) => fromOl(d, lang));
  }
  return [];
}

interface GbVolume {
  id: string;
  volumeInfo: {
    title: string;
    subtitle?: string;
    authors?: string[];
    publishedDate?: string;
    industryIdentifiers?: { type: string; identifier: string }[];
    imageLinks?: { thumbnail?: string };
    language?: string;
    categories?: string[];
    pageCount?: number;
  };
}

function fromGb(v: GbVolume): Candidate {
  const i = v.volumeInfo;
  const ids = i.industryIdentifiers ?? [];
  return {
    title: i.title,
    subtitle: i.subtitle ?? null,
    authors: i.authors ?? [],
    isbn: ids.find((x) => x.type === 'ISBN_13')?.identifier ?? ids.find((x) => x.type === 'ISBN_10')?.identifier ?? null,
    cover_url: i.imageLinks?.thumbnail?.replace(/^http:/, 'https:') ?? null,
    publish_year: i.publishedDate ? Number(i.publishedDate.slice(0, 4)) || null : null,
    language: i.language ?? null,
    subjects: i.categories ?? [],
    page_count: i.pageCount ?? null,
    gb_id: v.id,
    source: 'googlebooks',
  };
}

let gbKey: string | undefined;
/** Optional Google Books API key (set once per request/job from the Worker env). */
export function setGoogleBooksKey(key: string | undefined) {
  gbKey = key;
}
const gbAuth = () => (gbKey ? `&key=${encodeURIComponent(gbKey)}` : '');

export async function gbSearch(title: string, author?: string, lang?: string): Promise<Candidate[]> {
  for (const withAuthor of author ? [true, false] : [false]) {
    const q = [`intitle:${title}`, withAuthor ? `inauthor:${author}` : ''].filter(Boolean).join(' ');
    const p = new URLSearchParams({ q, maxResults: '10', printType: 'books' });
    if (lang) p.set('langRestrict', lang);
    const r = await getJson<{ items?: GbVolume[] }>(`https://www.googleapis.com/books/v1/volumes?${p}${gbAuth()}`);
    if (r?.items?.length) return r.items.map(fromGb);
  }
  return [];
}

export async function lookupIsbn(raw: string): Promise<Candidate[]> {
  const isbn = cleanIsbn(raw);
  if (!isbn) return [];
  const ol = await getJson<{ docs: OlDoc[] }>(
    `https://openlibrary.org/search.json?${new URLSearchParams({ isbn, limit: '1', fields: OL_FIELDS })}`,
  );
  const fromOpenLibrary = (ol?.docs ?? []).map((d) => ({ ...fromOl(d), isbn, score: 1 }));
  if (fromOpenLibrary.length) return fromOpenLibrary;
  const gb = await getJson<{ items?: GbVolume[] }>(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}${gbAuth()}`);
  return (gb?.items ?? []).slice(0, 1).map((v) => ({ ...fromGb(v), isbn, score: 1 }));
}

export function scoreCandidate(read: { title: string; author?: string | null; language?: string | null }, c: Candidate): number {
  const t = titleSimilarity(read.title, c.title);
  const a = authorSimilarity(read.author, c.authors);
  let s = 0.75 * t + 0.25 * a;
  if (read.language && c.language && read.language !== c.language) s -= 0.05;
  if (isSpinOff(c.title, read.title)) s -= 0.2; // "Sticker Activity Book" is not the book on the shelf
  return Math.max(0, Math.min(1, s));
}

/** Search both sources as needed and return the best few candidates, scored and de-duplicated. */
export async function findCandidates(read: { title: string; author?: string | null; language?: string | null }): Promise<Candidate[]> {
  if (!read.title.trim()) return [];
  // Search with one author name; score against the full credit (it contains every surname).
  const author = primaryAuthor(read.author) || undefined;
  const lang = read.language || undefined;
  let all = (await olSearch(read.title, author, lang)).map((c) => ({ ...c, score: scoreCandidate(read, c) }));
  const best = Math.max(0, ...all.map((c) => c.score ?? 0));
  if (best < 0.85 || lang === 'es') {
    const gb = (await gbSearch(read.title, author, lang === 'es' ? 'es' : undefined)).map((c) => ({ ...c, score: scoreCandidate(read, c) }));
    all = all.concat(gb);
  }
  all.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const c of all) {
    const k = `${c.title.toLowerCase()}|${(c.authors[0] ?? '').toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
    if (out.length === 3) break;
  }
  return out;
}
