// Types and constants shared by the Worker API and the browser app.

export const AGE_BANDS = [
  { id: 'board', label: 'Board book (0–3)', min: 0, max: 3 },
  { id: 'picture', label: 'Picture book (3–7)', min: 3, max: 7 },
  { id: 'early_reader', label: 'Early reader (5–8)', min: 5, max: 8 },
  { id: 'chapter', label: 'Chapter book (7–10)', min: 7, max: 10 },
  { id: 'middle_grade', label: 'Middle grade (8–12)', min: 8, max: 12 },
  { id: 'ya', label: 'Young adult (12+)', min: 12, max: 18 },
  { id: 'adult', label: 'Adult', min: 18, max: 99 },
] as const;
export type AgeBand = (typeof AGE_BANDS)[number]['id'];
export const AGE_BAND_IDS = AGE_BANDS.map((b) => b.id) as [AgeBand, ...AgeBand[]];

export const SIZE_CLASSES = ['board', 'picture', 'standard', 'oversized'] as const;
export type SizeClass = (typeof SIZE_CLASSES)[number];

/** Languages offered in the book editor (ISO 639-1 codes). Any other code still gets a name, via languageName. */
export const LANGUAGES: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ca: 'Catalan',
  sv: 'Swedish',
  da: 'Danish',
  nb: 'Norwegian',
  fi: 'Finnish',
  nl: 'Dutch',
  pl: 'Polish',
  ru: 'Russian',
  el: 'Greek',
  tr: 'Turkish',
  ar: 'Arabic',
  he: 'Hebrew',
  hi: 'Hindi',
  zh: 'Chinese',
  ja: 'Japanese',
  ko: 'Korean',
  la: 'Latin',
};

/**
 * A language's name in English from its code ("sv" -> "Swedish"): the list above, else the
 * browser's own names (Intl.DisplayNames knows every ISO code), else the code itself.
 */
export function languageName(code: string | null | undefined): string {
  if (!code) return '';
  if (LANGUAGES[code]) return LANGUAGES[code];
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    if (name && name !== code) return name;
  } catch {
    /* not a valid code */
  }
  return code;
}

export type Confidence = 'high' | 'medium' | 'low';

export interface Candidate {
  title: string;
  subtitle?: string | null;
  authors: string[];
  isbn?: string | null;
  cover_url?: string | null;
  /** A cover photo taken in Deeper look (R2 key), used as the cover if the book has none. */
  photo_cover?: string | null;
  publish_year?: number | null;
  language?: string | null;
  subjects?: string[];
  series?: string | null;
  page_count?: number | null;
  ol_key?: string | null;
  gb_id?: string | null;
  source: 'openlibrary' | 'googlebooks' | 'claude' | 'manual' | 'catalog';
  /** Set for books already in your catalog: choosing it links to that book rather than adding one. */
  work_id?: number;
  score?: number;
}

export interface Location {
  room_id: number;
  room: string;
  bookcase_id: number;
  bookcase: string;
  shelf_id: number;
  shelf: number;
  position: number | null;
  /** Books on that shelf (its highest position), so a position can be counted from the nearer end. */
  shelf_total?: number | null;
  photo_id: number | null;
  bbox: { x: number; y: number; w: number; h: number } | null;
  seen_at: string;
}

export interface BookSummary {
  copy_id: number;
  work_id: number;
  title: string;
  authors: string[];
  series: string | null;
  series_index: number | null;
  language: string | null;
  age_band: AgeBand | null;
  genre: string | null;
  cover_url: string | null;
  /** A larger cover for the grid (our own copy), when there is one. */
  cover_large?: string | null;
  status: string;
  location: Location | null;
}

export type PhotoStatus = 'uploaded' | 'layout_done' | 'reading' | 'ready' | 'failed';

export interface PhotoProgress {
  id: number;
  bookcase_id: number;
  bookcase: string;
  room: string;
  description: string | null;
  status: PhotoStatus;
  error: string | null;
  width: number;
  height: number;
  created_at: string;
  crops_total: number;
  crops_uploaded: number;
  crops_done: number;
  spines: number;
  matched: number;
  review: number;
  pending: number;
  replaced: number; // > 0 when this photo was a rescan
  back: number; // books it saw that were marked given away, missing or loaned
  left_to_newer: number; // spines not matched because a newer photo shows that shelf
  stalled: number; // 1 when it's still "reading" but nothing has happened for a while
  waiting: number; // 1 while another photo of the same shelf has to finish first
  part: 'whole' | 'left' | 'right';
  duplicates: number; // books also in the other half's photo, counted once
}

/** One copy as the Phase 2 catalog endpoint returns it (searched and filtered on the phone). */
export interface CatalogBook {
  copy_id: number;
  work_id: number;
  title: string;
  subtitle: string | null;
  authors: string[];
  series: string | null;
  series_index: number | null;
  language: string | null;
  age_band: AgeBand | null;
  genre: string | null;
  fiction: boolean | null;
  themes: string[];
  cover_url: string | null;
  /** A larger cover for the grid (our own copy), when there is one. */
  cover_large?: string | null;
  read_status: string | null;
  rating: number | null;
  notes: string | null;
  tags: string[];
  owner: string | null;
  loaned_to: string | null;
  loaned_at: string | null;
  wishlist: boolean;
  status: string;
  spine_color: string | null;
  last_seen: string | null;
  location: Location | null;
}
