// Prompts and output schemas for each Claude task.
import { z } from 'zod';
import { AGE_BAND_IDS, SIZE_CLASSES } from '../shared/types';
import type { SpinePromptId } from '../shared/models';

const HOUSEHOLD = `This app catalogs one family's home library: roughly 500-2,000 books, many of them children's books, including 100-200 Spanish-language children's books from Spain. Read Spanish text exactly as printed; never translate titles.`;

// ---------- 1. Parse the user's description of a photo ----------

export const ParseScopeSchema = z.object({
  room_id: z.number().int().nullable().describe('id of an existing room if it matches, else null'),
  room_name: z.string().describe('room name as it should be stored, e.g. "Hannah\'s room"'),
  bookcase_id: z.number().int().nullable().describe('id of an existing bookcase in that room if it matches, else null'),
  bookcase_name: z.string().describe('bookcase name, e.g. "Bookcase #1"'),
  whole_bookcase: z.boolean().describe('true if the photo shows the entire bookcase'),
  shelves: z.array(z.number().int()).describe('shelf numbers shown (1 = top) when not the whole bookcase; empty otherwise'),
  part: z.enum(['whole', 'left', 'right']).describe('"left"/"right" if the photo shows only the left or right part of a wide shelf or bookcase; otherwise "whole"'),
  understood: z.boolean().describe('false if the description is too vague to tell the room or bookcase'),
  question: z.string().describe('if not understood, a short question to ask the user; otherwise empty'),
});

export function parseScopePrompt(description: string, library: { id: number; name: string; bookcases: { id: number; name: string }[] }[]) {
  return {
    system: `You turn a short description of a bookshelf photo into a structured location. ${HOUSEHOLD}
Match existing rooms and bookcases loosely (case, punctuation, "#1" vs "1" vs "one", possessives). Only return an id when it clearly refers to that existing room or bookcase. Shelves are numbered from the top, starting at 1 ("top shelf" = 1). If the description names no shelf, assume the whole bookcase. A wide shelf may be photographed in two parts: "left side", "left half", "first half" mean part "left"; "right side", "right half", "second half" mean part "right".`,
    text: `Existing rooms and bookcases (JSON):\n${JSON.stringify(library)}\n\nDescription: ${description}`,
  };
}

// ---------- 2. Layout: find the shelves in a bookcase photo ----------

export const LayoutSchema = z.object({
  photo_quality: z.enum(['good', 'fair', 'poor']),
  quality_notes: z.string().describe('glare, blur, angle, cut-off parts; empty if none'),
  shelves: z
    .array(
      z.object({
        x0: z.number().describe('left edge of the books on this shelf, in image pixels'),
        y0: z.number().describe('top edge (tallest book top), in image pixels'),
        x1: z.number().describe('right edge, in image pixels'),
        y1: z.number().describe('bottom edge (shelf board surface), in image pixels'),
        approx_books: z.number().int(),
        notes: z.string().describe('e.g. "mostly empty", "books lying flat", "partly cut off"; empty if none'),
      }),
    )
    .describe('every horizontal shelf row that holds books, ordered top to bottom'),
});

export function layoutPrompt(width: number, height: number, scopeText: string) {
  return {
    system: `You analyze photos of bookcases. ${HOUSEHOLD}
Find each horizontal shelf row that holds books. For each, give a tight bounding box around the books on that row (not the empty wood), in pixel coordinates of the image as given. Include shelves whose books are only partly visible. Order shelves top to bottom.`,
    text: `The image is ${width} x ${height} pixels. The user describes this photo as: ${scopeText}`,
  };
}

// ---------- 3. Read the spines in one shelf crop ----------

export const SpinesSchema = z.object({
  spines: z
    .array(
      z.object({
        x: z.number().describe('left edge of the spine in crop pixels'),
        y: z.number().describe('top edge in crop pixels'),
        w: z.number().describe('width in crop pixels'),
        h: z.number().describe('height in crop pixels'),
        is_book: z.boolean().describe('false for boxes, binders, magazines holders, toys, decor'),
        spine_text: z.string().describe('all legible text on the spine, verbatim'),
        title: z.string().describe('best reading of the title; empty if unreadable'),
        author: z.string().describe('author as printed; empty if not shown'),
        series: z.string().describe('series name if shown or obvious, e.g. "Thomas & Friends"; else empty'),
        language: z.string().describe('ISO 639-1 language of the spine text, e.g. "en" or "es"; empty if unknown'),
        confidence: z.enum(['high', 'medium', 'low']).describe('high = title clearly legible and certain'),
        notes: z.string().describe('e.g. "spine blank", "text too small", "partly hidden"; empty if none'),
      }),
    )
    .describe('every spine on this shelf, ordered left to right'),
});

/**
 * Extra instructions for tighter outlines (Settings › AI models › Spine outlines). Added because
 * outlines on crowded shelves often spread over the neighbouring book, and a book's own cover,
 * visible beside its spine when it leans, was sometimes listed as a second book.
 */
const TIGHT_OUTLINES = `
Outlines matter: they are drawn on the photo to show where each book is, and tapped to select it.
- Box only the visible part of each spine, from its left edge to its right edge as seen. Do not include the neighbouring books, their covers, or the space above the books.
- A spine partly hidden behind another book: box only the sliver you can see, even if it is very thin.
- Neighbouring spines share an edge; their boxes should touch, not overlap. Two boxes covering mostly the same area means one of them is wrong.
- When a book leans or is turned, part of its own front or back cover may show next to its spine. That is the same book: include it neither as a separate item nor in the spine's box. Only list an item when you can see its own spine (or, for a book standing behind the row with its cover facing out, its cover; then say so in notes).`;

export function readShelfPrompt(width: number, height: number, version: SpinePromptId = 'standard') {
  return {
    system: `You read book spines from a photo of one bookshelf row. ${HOUSEHOLD}
List every item standing on the shelf from left to right, including thin picture books and items cut off at the left or right edge of the image. Give each a tight bounding box in pixel coordinates of this image. Spine text is often vertical; read it in whichever direction it runs.${version === 'tight' ? TIGHT_OUTLINES : ''}
Only mark confidence "high" when the title is clearly legible and you are sure of it. If a spine has no legible text, still list it with an empty title, confidence "low" and a note. Use your knowledge of well-known children's books and series to complete partially visible titles, but lower the confidence when you do.`,
    text: `This shelf image is ${width} x ${height} pixels.`,
  };
}

// ---------- 4. Identify a book from a cover (or back cover) photo ----------

export const CoverSchema = z.object({
  title: z.string(),
  subtitle: z.string(),
  authors: z.array(z.string()),
  series: z.string(),
  isbn: z.string().describe('ISBN if printed and legible, digits only; else empty'),
  language: z.string().describe('ISO 639-1, e.g. "es"'),
  age_label: z.string().describe('publisher age label if printed, e.g. "a partir de 6 años"; else empty'),
  confidence: z.enum(['high', 'medium', 'low']),
});

export function coverPrompt() {
  return {
    system: `You identify a book from a photo of its front or back cover. ${HOUSEHOLD}
Return the title, authors, series, language, any printed ISBN and any printed age label.`,
    text: 'Identify this book.',
  };
}

// ---------- 5. Classify books (language, genre, age band, themes) ----------

export const ClassifySchema = z.object({
  books: z.array(
    z.object({
      id: z.number().int(),
      language: z.string().describe('ISO 639-1 language of this edition'),
      genre: z.string().describe('one short genre, e.g. "picture book", "fantasy", "history", "cookbook", "science"'),
      fiction: z.boolean(),
      themes: z.array(z.string()).describe('1-3 lowercase themes in English, e.g. "trains", "dinosaurs", "friendship"'),
      age_band: z.enum(AGE_BAND_IDS),
      age_reason: z.string().describe('one short reason for the age band'),
      size_class: z.enum(SIZE_CLASSES).describe('physical format: board, picture (large thin), standard, oversized'),
      series: z.string().describe('series name if part of a series; else empty'),
      series_index: z.number().nullable().describe('number within the series if known'),
    }),
  ),
});

export function classifyPrompt(books: unknown[]) {
  return {
    system: `You classify books in a family's home library. ${HOUSEHOLD}
Age bands: board (0-3), picture (3-7), early_reader (5-8), chapter (7-10), middle_grade (8-12), ya (12+), adult. Use publisher age labels (e.g. "a partir de 6 años") and subjects when given; otherwise use your knowledge of the book. Keep the language of the edition the family owns (a Spanish title means a Spanish edition).`,
    text: `Classify each of these books. Return one entry per id.\n${JSON.stringify(books)}`,
  };
}

// ---------- 6. Ask: find books from a plain-words question ----------

export const AskSchema = z.object({
  answer: z.string().describe('one or two short sentences answering the question, in the language of the question'),
  matches: z
    .array(
      z.object({
        copy_id: z.number().int().describe('the #number of a book from the catalog'),
        why: z.string().describe('a few words on why it fits, in the language of the question'),
      }),
    )
    .describe('best matching books, most likely first, at most 12; empty if nothing fits'),
});

export function askPrompt(catalogLines: string) {
  return {
    system: `You help a family find books in their own home library. ${HOUSEHOLD}
Answer only from the catalog below; never suggest books that are not in it. Questions may be vague ("the dinosaur book with the red cover"), about reading level ("something for a 5-year-old"), about status ("books we haven't read"), or in Spanish. Use titles, authors, series, themes, age, language, read status, spine colour and location. Spine colours were estimated from photos and are approximate. If nothing fits well, say so and return no matches rather than guessing.`,
    catalog: `Catalog, one book per line (#id | title | authors | series | language | age | genre | themes | tags | read status | spine colour | location):\n${catalogLines}`,
  };
}

// ---------- 7. Reorganisation schemes ----------

const SectionFilterSchema = z.object({
  languages: z.array(z.string()).nullable().describe('ISO 639-1 codes, e.g. ["es"]; null = any'),
  age_bands: z.array(z.enum(AGE_BAND_IDS)).nullable().describe('null = any'),
  fiction: z.boolean().nullable().describe('true = fiction only, false = nonfiction only, null = either'),
  genres_any: z.array(z.string()).nullable().describe('genre words, matched loosely; null = any'),
  themes_any: z.array(z.string()).nullable().describe('themes, from the list given; null = any'),
  keywords_any: z.array(z.string()).nullable().describe('words that must appear in the title, series or tags; null = any'),
  series_only: z.boolean().nullable().describe('true = only books in a series'),
});

export const SchemesSchema = z.object({
  schemes: z.array(
    z.object({
      name: z.string().describe('short name, e.g. "By age, Spanish separate"'),
      summary: z.string().describe('two sentences on how the shelves would be arranged'),
      tradeoffs: z.string().describe('one sentence: what this makes easy, and what it gives up'),
      sections: z
        .array(
          z.object({
            label: z.string().describe('shown on the shelf plan, e.g. "Picture books — animals"'),
            filter: SectionFilterSchema,
            sort: z.array(z.enum(['series', 'author', 'title', 'age', 'genre', 'theme', 'language'])).describe('order within the section'),
            bookcase_ids: z.array(z.number().int()).describe('bookcases this section may use, in order of preference; empty = any'),
            low_shelves_first: z.boolean().describe('fill from the bottom shelf up, e.g. for books a child should reach'),
          }),
        )
        .describe('sections in the order they fill the shelves; each book goes to the FIRST section it matches'),
    }),
  ),
});

export function schemesPrompt(input: unknown, instructions: string | null, base: unknown | null) {
  return {
    system: `You plan how a family should arrange the books in their home. ${HOUSEHOLD}
You design SCHEMES; the app's own code then places every book and works out the moves, so you never list individual books.
A scheme is an ordered list of sections. Each book goes to the first section whose filter it matches; anything unmatched goes to an automatic "Everything else" section at the end. Sections fill shelves in order (top shelf down, or bottom up with low_shelves_first) on the bookcases you allow, and never beyond a shelf's capacity.

Rules:
- Spanish books always get their own section(s), kept together.
- Keep series together (sort by "series" first where series matter).
- Children's books a child uses should be on low shelves in the rooms where she reads; follow the household's written rules for each bookcase exactly (e.g. "Hannah's books stay in Hannah's room").
- Respect capacity: compare section sizes with the shelf space on the bookcases you allow. Prefer schemes where everything fits; if it cannot, say so in the trade-offs.
- Oversized books need tall shelves (the app handles that if tall shelves are marked).
- Use only bookcase ids from the input. Keep each scheme to 3-12 sections with clear labels a family would understand.
- Make the schemes genuinely different (e.g. by age, by theme, by fiction/nonfiction then author) and explain the trade-off honestly.`,
    text: `${base ? `Current scheme to revise (return 1-2 revised schemes that follow the request):\n${JSON.stringify(base)}\n\n` : 'Propose 2-3 schemes.\n\n'}${instructions ? `The family asks: ${instructions}\n\n` : ''}Library (JSON):\n${JSON.stringify(input)}`,
  };
}
