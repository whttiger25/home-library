// Book metadata lookups: Open Library first, Google Books as a fallback (and for Spanish titles).
import { authorSimilarity, isSpinOff, isbnVariants, primaryAuthor, titleSimilarity } from '../shared/text';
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

export type SourceName = 'Open Library' | 'Google Books';
/** What happened when each book database was last asked, so the app can say *why* nothing was found. */
let sourceStatus: Partial<Record<SourceName, string>> = {};

export function takeSourceStatus(): Partial<Record<SourceName, string>> {
  const s = sourceStatus;
  sourceStatus = {};
  return s;
}

function sourceOf(url: string): SourceName {
  return url.includes('googleapis.com') ? 'Google Books' : 'Open Library';
}

function note(source: SourceName, status: string) {
  // A success anywhere for a source wins over a failure on another request to it.
  if (sourceStatus[source] !== 'ok') sourceStatus[source] = status;
}

export async function getJson<T>(url: string): Promise<T | null> {
  const source = sourceOf(url);
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!r.ok) {
      note(source, r.status === 429 ? 'refused: too many requests (429)' : r.status === 404 ? 'not found' : `error ${r.status}`);
      if (r.status !== 404) console.warn(`${source} ${r.status} for ${url.replace(/key=[^&]+/, 'key=…')}`);
      return null;
    }
    note(source, 'ok');
    return (await r.json()) as T;
  } catch (e) {
    note(source, 'unreachable (timed out)');
    console.warn(`${source} unreachable: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

interface OlEdition {
  title: string;
  subtitle?: string;
  authors?: { key: string }[];
  covers?: number[];
  publish_date?: string;
  number_of_pages?: number;
  works?: { key: string }[];
  languages?: { key: string }[];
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
    const docs = (r?.docs ?? []).filter((d) => d.title);
    if (docs.length) return docs.map((d) => fromOl(d, lang));
  }
  return [];
}

/** Google sometimes lists a volume with no title; it can't be matched to anything. */
const titled = (items: GbVolume[] | undefined) => (items ?? []).filter((v) => v.volumeInfo?.title);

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
    const items = titled(r?.items);
    if (items.length) return items.map(fromGb);
  }
  return [];
}

/**
 * Look a book up by ISBN, trying both the 10- and 13-digit forms: Open Library's edition record
 * (covers far more books than its search index), then its search index, then Google Books.
 */
export async function lookupIsbn(raw: string): Promise<Candidate[]> {
  const variants = isbnVariants(raw);
  if (variants.length === 0) return [];
  const isbn = variants.find((v) => v.length === 13) ?? variants[0];

  // 1. Open Library edition record (follows the redirect to the edition).
  for (const v of variants) {
    const ed = await getJson<OlEdition>(`https://openlibrary.org/isbn/${v}.json`);
    if (!ed?.title) continue;
    const authors: string[] = [];
    for (const a of (ed.authors ?? []).slice(0, 2)) {
      const au = await getJson<{ name?: string }>(`https://openlibrary.org${a.key}.json`);
      if (au?.name) authors.push(au.name);
    }
    const lang = ed.languages?.[0]?.key?.split('/').pop();
    return [
      {
        title: ed.title,
        subtitle: ed.subtitle ?? null,
        authors,
        isbn,
        cover_url: ed.covers?.[0] ? `https://covers.openlibrary.org/b/id/${ed.covers[0]}-M.jpg` : null,
        publish_year: Number(/\d{4}/.exec(ed.publish_date ?? '')?.[0]) || null,
        language: lang ? (OL_LANG[lang] ?? lang) : null,
        page_count: ed.number_of_pages ?? null,
        ol_key: ed.works?.[0]?.key ?? null,
        source: 'openlibrary',
        score: 1,
      },
    ];
  }

  // 2. Open Library search index.
  for (const v of variants) {
    const ol = await getJson<{ docs: OlDoc[] }>(`https://openlibrary.org/search.json?${new URLSearchParams({ isbn: v, limit: '1', fields: OL_FIELDS })}`);
    if (ol?.docs?.[0]?.title) return ol.docs.map((d) => ({ ...fromOl(d), isbn, score: 1 }));
  }

  // 3. Google Books.
  for (const v of variants) {
    const gb = await getJson<{ items?: GbVolume[] }>(`https://www.googleapis.com/books/v1/volumes?q=isbn:${v}${gbAuth()}`);
    const items = titled(gb?.items);
    if (items.length) return items.slice(0, 1).map((x) => ({ ...fromGb(x), isbn, score: 1 }));
  }
  return [];
}

export function scoreCandidate(read: { title: string; author?: string | null; language?: string | null }, c: Candidate): number {
  // Spines often print "Title: Subtitle" while the databases store the subtitle separately,
  // so compare against both the bare title and title + subtitle.
  const full = c.subtitle ? `${c.title}: ${c.subtitle}` : c.title;
  const t = Math.max(titleSimilarity(read.title, c.title), titleSimilarity(read.title, full));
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

export const AUTO_ACCEPT_SCORE = 0.85;

/**
 * Add a book without asking? Yes when the spine was read confidently and the best database match
 * is close; or when the reading was only medium-confidence but the database independently agrees
 * on both an almost exact title *and* the author printed on the spine. Low-confidence readings
 * always go to review.
 */
export function shouldAutoAccept(
  confidence: string,
  read: { title: string; author?: string | null },
  best: Candidate | undefined,
): boolean {
  if (!best) return false;
  const score = best.score ?? 0;
  if (confidence === 'high') return score >= AUTO_ACCEPT_SCORE;
  if (confidence !== 'medium' || !read.author?.trim()) return false;
  const full = best.subtitle ? `${best.title}: ${best.subtitle}` : best.title;
  const title = Math.max(titleSimilarity(read.title, best.title), titleSimilarity(read.title, full));
  return title >= 0.95 && authorSimilarity(read.author, best.authors) === 1 && !isSpinOff(best.title, read.title);
}
