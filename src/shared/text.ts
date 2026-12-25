// Text normalization and fuzzy matching, used to pick metadata matches and de-duplicate books.

/** A letter of another alphabet (Cyrillic, Greek, Hebrew, Chinese…). */
const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
/** What to drop from text in another alphabet: everything but letters, digits and their marks. */
const NOT_WORDS = /(?![a-z0-9ñ ー])(?:[^\p{L}\p{N}\p{M}]|\p{Script=Latin}|\p{Script=Common})+/gu;

export function normalize(s: string | null | undefined): string {
  const t = (s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents: "Mónica" -> "monica"
    .toLowerCase()
    .replace(/&/g, ' and ');
  // Titles in other alphabets keep their own letters; stripped to nothing, they'd all look the same.
  return t
    .replace(OTHER_SCRIPT.test(t) ? NOT_WORDS : /[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const LEADING_ARTICLES = /^(the|a|an|el|la|los|las|un|una|unos|unas) /;

export function normalizeTitle(s: string | null | undefined): string {
  return normalize(s).replace(LEADING_ARTICLES, '');
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = ` ${s} `;
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
}

/** Sørensen–Dice similarity over character bigrams, 0..1. */
export function similarity(a: string, b: string): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const A = bigrams(na);
  const B = bigrams(nb);
  let overlap = 0;
  let total = 0;
  for (const [g, c] of A) {
    overlap += Math.min(c, B.get(g) ?? 0);
    total += c;
  }
  for (const c of B.values()) total += c;
  return (2 * overlap) / total;
}

/**
 * Database titles often put the series and volume in front ("Marcus Pocus 3. La maldición de los
 * elfos", "Magic Tree House #1: Dinosaurs Before Dark") while the spine prints just the title.
 * Returns the title without that prefix, or null if there is none.
 */
export function withoutSeriesPrefix(title: string): string | null {
  const m = /^(.{2,}?)\s*(?:#|no\.?|nº|n\.º|vol\.?|volume|book|libro|tomo)?\s*\d+\s*[.:,\-–—]\s+(.{3,})$/i.exec(title.trim());
  return m ? m[2].trim() : null;
}

/** Title similarity that tolerates a spine without the subtitle, or without a series/volume prefix. */
export function titleSimilarity(read: string, candidate: string): number {
  const full = similarity(read, candidate);
  // The part before a colon, bracket or dash; a hyphen inside a word ("Spider-Man") isn't a dash.
  const main = candidate.split(/[:(–—]|\s-|-\s/)[0];
  const rest = withoutSeriesPrefix(candidate);
  return Math.max(full, main.trim() ? similarity(read, main) : 0, rest ? similarity(read, rest) : 0);
}

/** Does this credit contain the name? Very short names ("Li", "Xu") only count as whole words. */
const contains = (credit: string, name: string) => (name.length < 4 ? ` ${credit} `.includes(` ${name} `) : credit.includes(name));

/** Last-name based author similarity; 0.5 when either side is unknown. */
export function authorSimilarity(read: string | null | undefined, authors: string[]): number {
  const r = normalize(read);
  if (!r || authors.length === 0) return 0.5;
  let best = 0;
  for (const a of authors) {
    const na = normalize(a);
    if (!na) continue;
    const last = na.split(' ').pop()!;
    if (contains(r, last) || contains(na, r)) best = Math.max(best, 1);
    else best = Math.max(best, similarity(r, na));
  }
  return best;
}

export function workKey(title: string, authors: string[]): string {
  const firstAuthorLast = normalize(authors[0] ?? '').split(' ').pop() ?? '';
  return `${normalizeTitle(title)}|${firstAuthorLast}`;
}

export function cleanIsbn(s: string | null | undefined): string | null {
  const d = (s ?? '').toUpperCase().replace(/[^0-9X]/g, '');
  if (d.length === 13 && /^\d{13}$/.test(d)) return isValidIsbn13(d) ? d : null;
  if (d.length === 10 && /^\d{9}[\dX]$/.test(d)) return isValidIsbn10(d) ? d : null;
  return null;
}

function isValidIsbn13(d: string): boolean {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(d[12]);
}

function isValidIsbn10(d: string): boolean {
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (d[i] === 'X' ? 10 : Number(d[i])) * (10 - i);
  return sum % 11 === 0;
}

/**
 * The main author from a spine credit. Picture-book spines often print author and illustrator
 * together ("Donaldson/Scheffler", "Julia Donaldson & Axel Scheffler", "by X, illustrated by Y");
 * book databases only find the book when given one name.
 */
export function primaryAuthor(credit: string | null | undefined): string {
  const first = (credit ?? '')
    .replace(/^\s*(by|de|por)\s+/i, '')
    .split(/\s*(?:\/|&|;|,|\+|\band\b|\by\b|\bwith\b|\billustrated by\b|\bill\.|\bilustraciones de\b)\s*/i)
    .map((x) => x.trim())
    .find(Boolean);
  return first ?? '';
}

const SPIN_OFF = /\b(sticker|stickers|activity|activities|colou?ring|make and do|puzzle|jigsaw|workbook|annual|poster|calendar|teacher'?s guide|study guide|play ?set|press-out)\b/i;

/** True when a database title looks like a spin-off product (sticker book etc.) that the spine didn't mention. */
export function isSpinOff(candidateTitle: string, readTitle: string): boolean {
  return SPIN_OFF.test(candidateTitle) && !SPIN_OFF.test(readTitle);
}

/** Both forms of an ISBN (10 and 13 digits) where they exist; databases often index only one. */
export function isbnVariants(isbn: string): string[] {
  const clean = cleanIsbn(isbn);
  if (!clean) return [];
  if (clean.length === 10) {
    const core = '978' + clean.slice(0, 9);
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3);
    return [clean, core + ((10 - (sum % 10)) % 10)];
  }
  if (clean.startsWith('978')) {
    const core = clean.slice(3, 12);
    let sum = 0;
    for (let i = 0; i < 9; i++) sum += Number(core[i]) * (10 - i);
    const check = (11 - (sum % 11)) % 11;
    return [clean, core + (check === 10 ? 'X' : String(check))];
  }
  return [clean];
}

/**
 * A shelf position in words, counted from whichever end is nearer: on a 150-book shelf, book 147
 * is "#4 from right", not "#147 from left". Positions are 1-based from the left.
 */
export function positionText(position: number | null | undefined, total: number | null | undefined, style: 'short' | 'long' = 'short'): string {
  if (!position) return '';
  const fromRight = total && total >= position ? total - position + 1 : null;
  const right = fromRight != null && fromRight < position;
  const n = right ? fromRight : position;
  const side = right ? 'right' : 'left';
  return style === 'long' ? `book ${n} from the ${side}` : `#${n} from ${side}`;
}

/**
 * A label with its first letter capitalised ("science" -> "Science", "picture book" -> "Picture book").
 * For words that arrive in lower case from book databases and the AI (genre, themes, size); the rest
 * is left as it is, so names and acronyms ("DNA", "iPhone") survive.
 */
export function capitalize(s: string | null | undefined): string {
  if (!s) return '';
  return s.charAt(0).toLocaleUpperCase() + s.slice(1);
}
