// Matching a spine against books already in your catalog, before searching the book databases.
// This is what reconnects a rescanned book to the entry you made, including books identified by
// hand that no database has, and offers "Already in your catalog" on review cards.
import { authorSimilarity, normalizeTitle, primaryAuthor, titleSimilarity } from '../shared/text';
import type { Candidate } from '../shared/types';
import { all, parseJson } from './db';
import { scoreCandidate } from './metadata';

export interface CatalogCandidate extends Candidate {
  work_id: number;
  score: number;
}

type Read = { title: string; author?: string | null; language?: string | null };

/** Words in other alphabets can be one or two characters long (Chinese titles, for example). */
const OTHER_ALPHABET = /[^\u0000-\u024f]/;

/** Above this title similarity a catalog book is the same title (allows small OCR slips). */
const SAME_TITLE = 0.95;

/**
 * Books in the catalog whose title shares a word with the spine's, scored like database results.
 * The database narrows the list first (a word match on the stored title key), so the Worker only
 * scores a handful of rows.
 */
export async function catalogCandidates(db: D1Database, read: Read, limit = 3): Promise<CatalogCandidate[]> {
  const words = [...new Set(normalizeTitle(read.title).split(' ').filter((w) => w.length >= 3 || OTHER_ALPHABET.test(w)))].sort((a, b) => b.length - a.length).slice(0, 2);
  if (words.length === 0) return [];
  const rows = await all<{
    id: number; title: string; subtitle: string | null; authors: string; series: string | null; language: string | null;
    isbn: string | null; cover_url: string | null; ol_key: string | null; gb_id: string | null; publish_year: number | null;
  }>(
    db,
    `SELECT id, title, subtitle, authors, series, language, isbn, cover_url, ol_key, gb_id, publish_year FROM works
      WHERE ${words.map(() => 'instr(norm_key, ?) > 0').join(' OR ')} LIMIT 80`,
    ...words,
  );
  return rows
    .map((w) => {
      const c: Candidate = {
        title: w.title,
        subtitle: w.subtitle,
        authors: parseJson<string[]>(w.authors, []),
        series: w.series,
        language: w.language,
        isbn: w.isbn,
        cover_url: w.cover_url,
        ol_key: w.ol_key,
        gb_id: w.gb_id,
        publish_year: w.publish_year,
        source: 'catalog',
      };
      return { ...c, work_id: w.id, score: scoreCandidate(read, c) };
    })
    .filter((c) => c.score >= 0.6)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

const sameTitle = (read: Read, c: Candidate) =>
  Math.max(titleSimilarity(read.title, c.title), c.subtitle ? titleSimilarity(read.title, `${c.title}: ${c.subtitle}`) : 0) >= SAME_TITLE;

/** Does the spine's author agree with the book's? A spine without an author, or a book without one, doesn't disagree. */
function authorAgrees(read: Read, c: Candidate): boolean {
  const a = primaryAuthor(read.author);
  if (!a || c.authors.length === 0) return true;
  return authorSimilarity(a, c.authors) === 1;
}

/**
 * The catalog book a spine certainly is, or null. Needs a readable spine (not low confidence), the
 * same title, and an author that doesn't disagree; and only one catalog book may fit, so two
 * different books with the same title are never confused.
 */
export function catalogAutoMatch(confidence: string, read: Read, candidates: CatalogCandidate[]): CatalogCandidate | null {
  if (confidence === 'low' || !read.title.trim()) return null;
  const fits = candidates.filter((c) => sameTitle(read, c) && authorAgrees(read, c));
  const works = new Set(fits.map((c) => c.work_id));
  return works.size === 1 ? fits[0] : null;
}
