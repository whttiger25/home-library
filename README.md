# Home Library

A phone-first web app that catalogs a home library from photos of the bookshelves. Take a photo, say what it shows ("Entire bookcase #1 in Hannah's room"), and the app reads every spine, looks the books up, and records exactly where each one sits — down to the shelf and position, highlighted on your photo.

All three phases of the PRD are built: 1 (Catalog), 2 (Search & locate) and 3 (Reorganize).

## What Phase 1 does

- **Scan:** photograph a whole bookcase or a single shelf, describe it in plain words, confirm the room/bookcase/shelf chips, and upload. You can keep taking photos while earlier ones process.
- **Read:** Claude finds the shelves, then reads each shelf at full resolution (the phone crops the original photo shelf by shelf so thin spines stay legible). Spanish books are read as printed and tagged as Spanish.
- **Look up:** each spine is matched against Open Library, with Google Books as a fallback (searched in Spanish for Spanish titles). Confident matches are added automatically.
- **Review:** anything uncertain goes to the review queue, one card at a time, showing the spine cut from your photo. Fix it with one tap, search, mark it "not a book", or send it to **Deeper look**, where you can work through a stack of pulled books by **cover photo, barcode photo, or ISBN**.
- **Classify:** language, genre, themes, age band (board, picture, early reader, chapter, middle grade, YA, adult) and size.
- **Catalog:** browse and filter by room, bookcase or language; book pages show the location with the spine highlighted on the photo (tap to zoom), plus optional fields (read status, rating, notes, tags, owner, loaned to, condition, value, wishlist). Export everything to CSV.
- **Rescans:** photographing a bookcase again updates it. Books seen again keep their notes and ratings; books no longer seen drop off the shelf. Deleting a photo undoes what it changed.
- **Models per task:** Settings › AI models picks Opus 5.5, Sonnet 5.5 or Haiku 5.5 for each job (reading spines, finding shelves, cover photos, classifying, understanding descriptions). Changes apply immediately, no redeploy.
- **Model comparison:** on any finished photo (Bookcase › Photos › Compare models), re-read its shelves with Opus, Sonnet and Haiku side by side. Each is scored against your reviewed catalog (correct, confidently wrong, missed, cost, time), with the spines where they disagree. The catalog is not changed; costs show up as "Model comparison" in Settings.
- **Costs:** every Claude call is logged with its cost and model. Settings shows spend this month, with an alert level and a hard cap ($5 / $10 by default).
- **Backups:** a weekly scheduled job saves the whole catalog as JSON in R2 (last 8 kept). D1 Time Travel can also restore the database to any point in the last 7 days.

## What Phase 2 adds

- **Find › Search:** instant, typo-tolerant search over title, author, series, tags, notes and themes ("matlida", "thomas tank", "donde esta" all work). It runs on the phone over the whole catalog, so results appear as you type. Filters: room, bookcase, language, age, genre, fiction, read status, owner, and status (on a shelf, loaned, wishlist, not seen in the latest photo, missing 30+ days). Sort by best match, title, author, location or recently seen.
- **Find › Series:** every series in shelf order, with gaps ("Not in the catalog: #2, #4"). **Find › Authors:** authors by number of books; tap one to filter.
- **Find › Ask:** plain-words questions in English or Spanish ("the dinosaur book with the red cover", "something light for a 5-year-old we haven't read"). Claude answers from the catalog only. It runs on Haiku by default (about a cent a question), with the catalog prompt-cached. Change the model in Settings › AI models.
- **Spine colours:** named automatically from your photos in the browser (free, no AI), so Ask can use them.
- **Locate:** the book page shows where it is, when the photo was taken (with a nudge after two weeks), and **Show me up close** opens the full-resolution, zoomable spine. Loaned books show who has them.
- **Rescans:** a **Changes** screen (from Scan or the bookcase's photo list) shows added, moved and not-seen books. For each one not seen: *still here*, *loaned* (to whom), *given away* or *missing*. A book that turns up on another bookcase, or comes back from a loan, is matched to the same copy, never duplicated.

## What Phase 3 adds (Organize tab)

- **Outgrown:** with the reader's age and reading level (Settings › Reader; a birth month makes it move up each year), books whose age band ends two or more years below her age are *likely outgrown* and those ending at her age are *borderline*. Choose Keep / Not sure / Give away per book. The **Give-away list** is in shelf order for one pass round the house, downloads as CSV, and **They're gone** takes those books off their shelves (kept books are never removed).
- **Shelf facts:** each shelf on a bookcase page shows how many books it holds (estimated from how much of the photo's shelf width the spines fill, or your own number) and a **Tall shelf** switch for oversized books. Write each bookcase's rules in its Edit box.
- **Reorganize:** Claude proposes 2–3 arrangements (Opus by default; Settings › AI models › Reorganisation plans), each with a summary, trade-offs, books moved and time needed. Claude only designs the *sections* (what goes where, in what order); the app's own code places every book, so capacity, tall shelves and allowed bookcases are always respected, and anything that doesn't fit is listed rather than squeezed in. Revise a scheme in plain words.
- **Moving plan:** sessions of under an hour; each step says which shelf to clear onto a staging pile or fill, from where, and the final left-to-right order, with a checklist. After a session, rescan the changed shelves and tap **Re-plan from current shelves**. You can ask for a different arrangement at any time; the current plan stays until you choose another.

## Wide shelves in two photos

If a shelf (or a whole bookcase) is too wide for one photo, photograph it in two parts: on the confirm step choose **Left part** or **Right part** (or say "left side" / "right side" in the description). Let the photos overlap by a few books.

- Once both parts are read, the app matches the end of the left photo to the start of the right photo by the *sequence* of titles and keeps one sighting of each shared book, before anything is matched or sent to review. Two genuine copies side by side are not merged.
- Positions run across the whole shelf, left part first; "Show me" uses whichever photo the book is in.
- Rescanning one part only affects that part. A whole-width photo replaces both.
- Usually one landscape photo of the whole shelf is enough: the app already splits wide shelves into full-resolution sections itself.

## How it works

```
iPhone (PWA)                Cloudflare Worker (free tier)                 Outside services
─────────────               ─────────────────────────────                 ────────────────
photo → resize + crop  ──►  API + auth (Hono)  ──►  D1  (catalog)          Claude API (vision,
shelf crops            ──►  R2 (photos, crops, backups)                     classification)
                            Queue consumer: read → match → classify  ──►  Open Library /
                                                                            Google Books
```

- All image decoding and cropping happens in the browser, so the Worker stays well inside the free plan's CPU limits.
- In production Claude fetches each crop through a short-lived signed URL instead of the Worker re-encoding images.
- The pipeline runs on Cloudflare Queues: one job per shelf section, then small batches of metadata lookups, then classification.

Code map:

| Path | What |
| --- | --- |
| `src/client/` | React app (pages, components, in-browser image work, background upload queue) |
| `src/worker/index.ts` | API entry, auth, images, usage, queue + cron handlers |
| `src/worker/routes/` | scan, library, review/lookup, books |
| `src/worker/pipeline.ts` | background jobs: read spines, match, classify, finish photo |
| `src/worker/prompts.ts` | every Claude prompt and its output schema |
| `src/worker/claude.ts` | the one Claude client: per-task model, budget check, streaming, structured output, usage logging |
| `src/shared/` | geometry (crop planning, coordinate mapping), text matching, prices, types |
| `migrations/` | D1 schema |

## Deploy (one time)

You need Node 20+ and your Cloudflare account. From the repo:

```bash
npm install
npx wrangler login
```

Create the resources (all within the free tier):

```bash
npx wrangler d1 create home-library
npx wrangler r2 bucket create home-library-photos
npx wrangler queues create home-library-jobs
```

Copy the `database_id` printed by the first command into `wrangler.jsonc` (replace the `0000…` placeholder).

Set the secrets. You'll be prompted for each value, so nothing ends up in code or chat:

```bash
npx wrangler secret put HOUSEHOLD_PASSWORD
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ANTHROPIC_API_KEY
```

- `HOUSEHOLD_PASSWORD`: the shared password you'll type on each phone.
- `SESSION_SECRET`: any long random string (e.g. the output of `openssl rand -base64 32`). It signs login cookies and image links.
- `ANTHROPIC_API_KEY`: a new key just for this project, from the Anthropic Console. The app runs without it, but scanning stays off.
- Optional: `GOOGLE_BOOKS_API_KEY`, a free key that avoids Google Books' anonymous rate limits.
- Optional: `GUEST_PASSWORD`, a second, **view-only** password (see below).

Then build, apply the database schema, and deploy:

```bash
npm run deploy
```

The app will be at `https://home-library.<your-subdomain>.workers.dev`. On the iPhone, open it in Safari → Share → **Add to Home Screen**.

Later updates are just `npm run deploy`. (The live app deploys automatically from `main` through Cloudflare Workers Builds. A change that adds a migration needs `npm run db:migrate:remote` first.)

## View-only password

Set the `GUEST_PASSWORD` secret to give someone a read-only login. With it they can browse the library and bookcases, search (Find: search, series, authors), open book pages and "Show me", and export CSV. They can't scan or upload, review, edit/add/delete anything, change settings, or trigger anything that calls Claude or the book databases (Ask, lookups, comparisons, plans).

This is enforced by the server: a view-only session is a signed "viewer" session, and every change (any non-GET request) and every outside lookup is refused with a 403, whatever the app shows. The app also hides those screens and buttons. Leave `GUEST_PASSWORD` unset to turn view-only logins off. Changing or deleting it stops *new* view-only sign-ins, but anyone already signed in stays signed in (up to 90 days); to sign everyone out at once, also change `SESSION_SECRET` (this signs the household out too).

## Using it

1. **Scan** → Take photo → describe it → check the chips → **Upload and read**. Tips: stand back to fit the whole bookcase, hold the phone level, avoid lamps reflecting on glossy spines. If a shelf comes out badly, rescan just that shelf ("Bookcase #1 Hannah's room, shelf 3").
2. **Review** → work through the "Unsure" cards. For thin picture books with blank spines, tap **Deeper look later**, then pull them all off the shelf and use the Deeper look tab to identify each one by cover or barcode; they're listed in shelf order.
3. **Books** → search, filter, open a book to see where it is.

## Local development

```bash
cp .dev.vars.example .dev.vars        # set a local password and session secret
npm run db:migrate:local
npm run dev                           # http://localhost:5173 (Worker, D1, R2 and Queues all run locally)
```

### Tests

```bash
npm test                              # unit tests (geometry, matching, ISBNs, costs, auth)
npm run typecheck
```

End-to-end test of the whole scan → review → catalog flow, without spending anything, using a stand-in for the Claude API:

```bash
node test/e2e/mock-claude.mjs &       # fake Claude on :4010
# in .dev.vars: ANTHROPIC_API_KEY=anything and ANTHROPIC_BASE_URL=http://127.0.0.1:4010
npm run dev &
BASE=http://localhost:5173 PASSWORD=<your local password> node test/e2e/api-flow.mjs path/to/any-photo.jpg
```

## Settings worth knowing

| Setting | Where | Default |
| --- | --- | --- |
| Claude model per task | Settings screen › AI models (defaults in `src/shared/models.ts`) | Opus 5.5 for spines, shelves and covers; Haiku 5.5 for classifying and descriptions |
| Monthly alert / hard cap | Settings screen (or `MONTHLY_ALERT_USD` / `MONTHLY_CAP_USD`) | $5 / $10 |
| Backup schedule | `triggers.crons` in `wrangler.jsonc` | Sundays 09:17 UTC |
| Prices used for cost tracking | `src/shared/cost.ts` | Anthropic list prices |

## Known limits in Phase 1

- Search is plain text matching; typo-tolerant search, series browsing and natural-language "Ask" arrive in Phase 2.
- Rescans update locations, but the "what moved / what's missing" summary screen is Phase 2.
- Reorganization suggestions and the outgrown/give-away view are Phase 3. Bookcase "rules" can already be written down on the bookcase edit screen.
