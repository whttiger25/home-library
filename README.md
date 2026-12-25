# Home Library

A phone-first web app that catalogs a home library from photos of the bookshelves. Take a photo, say what it shows ("Entire bookcase #1 in Hannah's room"), and the app reads every spine, looks the books up, and records exactly where each one sits — down to the shelf and position, highlighted on your photo.

All three phases of the PRD are built: 1 (Catalog), 2 (Search & locate) and 3 (Reorganize).

## What Phase 1 does

- **Scan:** photograph a whole bookcase or a single shelf, describe it in plain words, confirm the room/bookcase/shelf chips, and upload. You can keep taking photos while earlier ones process.
- **Read:** Claude finds the shelves, then reads each shelf at full resolution (the phone crops the original photo shelf by shelf so thin spines stay legible). Spanish books are read as printed and tagged as Spanish.
- **Look up:** each spine is matched against Open Library, with Google Books as a fallback (searched in Spanish for Spanish titles). Matching copes with how spines are printed:
  - author/illustrator credits ("Donaldson/Scheffler", "X & Y", "illustrated by…") are searched by the main author
  - titles match when the spine leaves out the subtitle, or the database puts the series and volume in front ("Marcus Pocus 3. La maldición de los elfos")
  - spin-offs (sticker and activity books) are ranked below the real book
  - ISBNs are tried in both 10- and 13-digit forms, including Open Library's edition records
- **Auto-add:** a book is added without asking when Claude read it confidently and the match scores 0.85 or more, or when the reading was medium-confidence but the title matches almost exactly (≥ 0.95) *and* the spine's author agrees. Everything else goes to review.
- **Review:** anything uncertain goes to the review queue, one card at a time, showing the spine cut from your photo. Fix it with one tap, search, mark it "not a book", or send it to **Deeper look**, where you can work through a stack of pulled books by **cover photo, barcode photo, or ISBN**. **Pull list:** spines nobody could read (blank, illegible, hidden) are gathered into a checklist grouped by bookcase and shelf, in shelf order, with each spine's thumbnail and position; tick them off as you take the books down, then **Move all to Deeper look**. Cards that look like part of another book come first in Unsure. If an item's outline mostly overlaps an identified book's, the card says so: it may be part of that book (e.g. its cover showing beside its spine), so **Not a book** clears it. **Look up again** reruns the database search on a card (after a fix to the matching, or when a database was busy); if a database refused or timed out, the card says so.
- **Interrupted scans:** a photo is kept on the phone (IndexedDB) from the moment you tap **Upload and read** until the server has it, so closing the app doesn't lose it. If it can't be sent (no connection), its card on the Scan screen says *Not sent yet* and offers **Try again** or **Delete**; it isn't sent by itself. It counts as taken when you took it, not when it arrived, and sending the same photo twice makes one photo. Signing out deletes unsent photos from the phone, after asking. If the phone stops part-way through sending the shelf sections (e.g. the app was closed), the card says so, with **Resume** to carry on from the stored original or **Delete** to remove it. If reading stops on the server's side (nothing new for 20 minutes), the card offers **Retry**, which carries on from where it stopped.
- **Several photos of one shelf:** two photos sent close together are read at the same time, but their books are looked up one photo after the other, so no book is added twice (the second card says it's waiting). The photo **taken** last always wins: retrying an older one leaves shelves that a newer photo shows as they are, says so, and doesn't pay to read them.
- **Classify:** language, genre, themes, age band (board, picture, early reader, chapter, middle grade, YA, adult) and size.
- **Catalog:** browse and filter by room, bookcase, language and more; book pages show the location with the spine highlighted on the photo (tap to zoom), plus optional fields (read status, rating, notes, tags, owner, loaned to, condition, value, wishlist). Saving an edit changes only the fields you touched, so correcting a book you gave away or marked missing doesn't put it back on the shelf; **It's back** / **Found it** on its page does. Mark a book **Given away** or **Missing** on its own page too: it comes off its shelf, and undoing it puts it back in its place unless a photo has shown that shelf since. Export everything to CSV.
- **Covers:** each book's cover is copied from Open Library / Google Books into your own R2 storage, so covers keep working if those services are down and the cover grid is sharp. Open Library covers are kept in their normal and large sizes; for Google Books the app asks for a bigger image (up to 600 px) without Google's fake page curl, and keeps the largest real one. A cover photo taken in Deeper look becomes the book's cover when the databases have none. Settings › Book covers shows the counts and can copy any waiting covers at once; the weekly job retries failures and removes unused cover photos.
- **Missing covers:** for books with no cover (or a missing or blank one), the app searches further: by ISBN, other editions of the same book, and a title + author search that only accepts a near-exact title with the same author. Whatever it can't find, **Find › Filters › Cover › No cover** lists with a 📷 button on each row (sort by Location for one pass round the house): take a photo, drag a box round the cover, and it becomes the cover, no AI needed. Accepting a book in Review that has no cover anywhere offers **📷 Add cover** right away, while it's in your hand. Any book page can **Replace** its cover with a photo, or **Remove photo** to go back. Blank covers (e.g. a database's scan of an empty first page) are spotted on the phone as they load: very bright and under 4% dark. They're hidden and the book is treated as having no cover; your own photos are never checked.
- **Rescans:** photographing a bookcase again updates it. Books seen again keep their notes and ratings; books no longer seen drop off the shelf. Deleting a photo undoes what it changed.
- **Models per task:** Settings › AI models picks Opus 5.6, Opus 5.5, Sonnet 5.6, Sonnet 5.5 or Haiku 5.5 for each job (reading spines, finding shelves, cover photos, classifying, understanding descriptions, Ask, reorganisation plans). Changes apply immediately, no redeploy. The defaults are Opus 5.5 and Haiku 5.5. Opus 5.6 costs the same as 5.5 but requires Anthropic to keep what is sent, shelf photos included, for 30 days; compare the two on a photo before switching.
- **Model comparison:** on any finished photo (Bookcase › Photos › Compare models), re-read its shelves with up to six choices side by side (any of the models above; Opus 5.6 and 5.5 are ticked to start). Each is scored against your reviewed catalog (correct, confidently wrong, missed, cost, time), with the spines where they disagree. The catalog is not changed; costs show up as "Model comparison" in Settings. Earlier runs can be reopened from **Settings › Model comparisons**. Each model can also be run with the **tighter outlines** version of the spine instructions (outline only the visible spine; a book's own cover beside its spine isn't another book). The scores add **Overlapping outlines** (outlines covering the same spot both side to side and top to bottom, so books lying flat in a stack don't count; readings are matched to books by position in both directions too, with the catalog's current count for reference), and an **Outlines** view draws each run's boxes on the photo. Once it looks better on your shelves, switch scanning to it in **Settings › AI models › Spine outlines** (standard by default).
- **Costs:** every Claude call is logged with its cost and model. Settings shows spend this month, with an alert level and a hard cap ($5 / $10 by default). The cap is checked before each Claude call: a call that starts below it always finishes (so spending can end slightly above it, by up to a few calls running side by side), and later calls are refused until next month. **Reset spending** in Settings starts the cap's count from $0 again (the month's real total stays on record); a photo cut short by the cap shows **Read the rest** on the Scan screen.
- **Backups:** a weekly scheduled job saves the whole catalog as JSON in R2, in its own folder `backups/<time>/`: one file per table, each saved by its own background job (so no single run exceeds the free plan's CPU allowance), plus `manifest.json` once every table is saved. Only a complete run counts; the newest 8 are kept (older single-file backups, `backups/<date>.json`, are kept and pruned the same way). Settings shows when the last backup was made and has **Back up now**; if there's been none for 8 days, a banner says the weekly backup may have stopped. `npm run backup:check` rebuilds the newest one and checks it (see [Restoring a backup](#restoring-a-backup)). D1 Time Travel can also restore the database to any point in the last 7 days.

- **Bad connections:** losing the connection never signs you out or clears what you're typing. A page or a change that fails says why, and pages offer **Try again**. A fault on one page is contained there, with a Reload button. **Sign out** also removes the copy of the catalog kept on that phone for instant search.

## What Phase 2 adds

- **Find › Search:** instant, typo-tolerant search over title, author, series, tags, notes and themes ("matlida", "thomas tank", "donde esta" all work). It runs on the phone over the whole catalog, so results appear as you type. A ✕ in the box clears it (keyboard stays up); the Series and Authors filter boxes have one too. Filters: where (rooms and bookcases), language, age, genre, fiction, read status, owner, status (on a shelf, loaned, wishlist, not seen in the latest photo, missing 30+ days, given away) and cover. Each filter is a checklist, so you can tick several choices (two bookcases, two age ranges): a book shows if it matches **any** ticked choice in a filter and **every** filter that has something ticked. **Where** lists bookcases grouped by room; ticking a room ticks all its bookcases. Books you gave away are left out unless **Status › Given away** is ticked. Each choice shows how many books it would find with the other filters as they are, and choices that would find none are greyed. What's ticked shows as chips above the results; tap one to remove it. Filters live in the address (`?where=3&where=5&age=picture`), so a filtered list can be bookmarked; older links with `?room=` or `?bookcase=` still work. Find stays as you left it while the app is open: going to another tab (or into a book) and tapping **Find** brings back the same search, filters and sort. Sort by best match, title, author, location, recently seen or **Random** (a shuffle that stays put while you scroll, filter or leave Find and come back; **🔀 Shuffle again** beside the count deals a new order).
- **List or covers:** a switch next to Sort shows results as a list or as a grid of large covers with just the title (remembered on each phone). Covers keep their own shape, so landscape picture books aren't cropped; books without a cover get a plain tile in their spine colour.
- **Find › Series:** every series in shelf order, with gaps ("You don't have: #2, #4"); a book on the wishlist is listed but doesn't fill a gap, and books given away are left out here and under Authors. **Find › Authors:** authors by number of books; tap one to filter.
- **Find › Ask:** plain-words questions in English or Spanish ("the dinosaur book with the red cover", "something light for a 5-year-old we haven't read"). Claude answers from the catalog only. It runs on Haiku by default (about a cent a question), with the catalog prompt-cached. Change the model in Settings › AI models.
- **Spine colours:** named automatically from your photos in the browser (free, no AI), so Ask can use them.
- **Bookcase photos:** every spine has a box: thin white for books in the catalog, dashed amber for books needing review. Tap a box to select that book (the nearest spine when zoomed out, so near misses still work) and get a card with **Open** or **Review**. Pinch, double-tap or the ⤢ button to zoom in for precise taps; picking a book in the shelf list zooms the photo to it.
- **Locate:** the book page shows where it is (counted from the nearer end of the shelf: "#4 from right" rather than "#147 from left"), when the photo was taken (with a nudge after two weeks), and **Show me up close** opens the full-resolution, zoomable spine. Loaned books show who has them.
- **Your catalog first:** when a spine is read, the app looks for it in your own catalog before searching the book databases. A rescanned book (including one you identified by hand that no database has) links back to your entry, notes and all, when the title matches and the author doesn't disagree (a spine without an author is fine); two different books with the same title are never guessed between. Review cards and **Search or fix it myself** list catalog matches first as *already in your catalog*.
- **Moves in either order:** if a book turns up on a new shelf while it's still recorded on another (that shelf not rescanned yet), **Changes** asks **Moved here?** — *Yes, it moved* keeps one copy with your notes; *No, I have two* stops asking about that copy. If the old shelf is rescanned later instead, the not-seen list says where the book was seen since and asks the same. (Rescanning the old shelf first needs no question: the same copy simply moves.) Until it's answered, the question doesn't depend on finding that Changes screen: **Library** shows "*N* books are recorded in two places › Check", Find marks both copies **In two places?**, and the book's page has a notice. They all lead to **In two places?** (`/two-places`), which lists each book with where it was seen and where it's still listed, with the same two answers. A book is listed there when it's photographed on one bookcase while another bookcase, not photographed since, still lists it; a second copy seen together on the same bookcase, a copy you've said is separate, or one whose old bookcase was rescanned with it still there is never asked about.
- **Rescans:** a **Changes** screen (from Scan or the bookcase's photo list) shows added, moved, back-again and not-seen books. For each one not seen: *still here*, *loaned* (to whom), *given away* or *missing*. A book that turns up on another bookcase, or comes back from a loan, is matched to the same copy, never duplicated. A book marked given away, missing or loaned that a new photo shows is put back on the shelf and listed under **Back again** (deleting that photo restores a *given away* mark), and one on the wishlist is unticked, since you have it now.

## What Phase 3 adds (Organize tab)

- **Outgrown:** with the reader's age and reading level (Settings › Reader; a birth month makes it move up each year), books whose age band ends two or more years below her age are *likely outgrown* and those ending at her age are *borderline*. Choose Keep / Not sure / Give away per book. The **Give-away list** is in shelf order for one pass round the house, downloads as CSV, and **They're gone** takes those books off their shelves (kept books are never removed). Books only on the wishlist aren't listed.
- **Shelf facts:** each shelf on a bookcase page shows how many books it holds (estimated from how much of the photo's shelf width the spines fill, or your own number) and a **Tall shelf** switch for oversized books. Write each bookcase's rules in its Edit box.
- **Reorganize:** Claude proposes 2–3 arrangements (Opus by default; Settings › AI models › Reorganisation plans), each with a summary, trade-offs, books moved and time needed. Claude only designs the *sections* (what goes where, in what order); the app's own code places every book, so capacity, tall shelves and allowed bookcases are always respected, and anything that doesn't fit is listed rather than squeezed in. Revise a scheme in plain words. Proposing again (or revising) shows the new set in place of the last one; earlier sets you didn't choose from stay under **Previous suggestions** (newest first, with the date and any instructions you gave), where you can still choose, revise or remove them. Their figures are from when they were made; choosing one plans the moves from the shelves as they are now, and replaces any plan in progress.
- **Moving plan:** sessions of under an hour; each step says which shelf to clear onto a staging pile or fill, from where, and the final left-to-right order, with a checklist. After a session, rescan the changed shelves and tap **Re-plan from current shelves**. You can ask for a different arrangement at any time; the current plan stays until you choose another.

## Wide shelves in two photos

If a shelf (or a whole bookcase) is too wide for one photo, photograph it in two parts: on the confirm step choose **Left part** or **Right part** (or say "left side" / "right side" in the description). Let the photos overlap by a few books.

- Once both parts are read, the app matches the end of the left photo to the start of the right photo by the *sequence* of titles and keeps one sighting of each shared book, before anything is matched or sent to review. The alignment tolerates a book read in one photo and missed in the other. Two genuine copies side by side are not merged.
- The same applies within one photo: a wide shelf is read in overlapping sections, and a spine at the seam whose outline is loose could be counted by both sections. Once every section of a shelf is read, sightings from different sections with the same title and outlines covering the same spot are counted once, before anything is added.
- If duplicates slipped through anyway (e.g. from photos taken before this matching existed), **Check for duplicates** on the bookcase page (on every bookcase) finds books counted twice, in both parts or at a section seam, and merges them, keeping any copy with notes, ratings or loans.
- Positions run across the whole shelf, left part first; "Show me" uses whichever photo the book is in. The bookcase page shows every photo, both parts included.
- Rescanning one part only affects that part. A whole-width photo replaces both.
- Usually one landscape photo of the whole shelf is enough: the app already splits wide shelves into full-resolution sections itself.

## How it works

```
iPhone (PWA)                Cloudflare Worker (free tier)                 Outside services
─────────────               ─────────────────────────────                 ────────────────
photo → resize + crop  ──►  API + auth (Hono)  ──►  D1  (catalog)          Claude API (vision,
shelf crops            ──►  R2 (photos, crops, covers, backups)             classification)
                            Queue consumer: read → match → classify  ──►  Open Library /
                                            → copy covers → search          Google Books
                                              for missing covers
```

- All image decoding and cropping happens in the browser, so the Worker stays well inside the free plan's CPU limits.
- In production Claude fetches each crop through a short-lived signed URL instead of the Worker re-encoding images.
- The pipeline runs on Cloudflare Queues: one job per shelf section, then small batches of metadata lookups, then classification.
- Covers run on the same queue after matching: a few covers are copied per job (each job claims its books first, so jobs running side by side never copy the same cover twice), then books with no cover are searched for a few at a time. The Worker never decodes images; a JPEG's size is read from its header, and the blank check happens on the phone.

Code map:

| Path | What |
| --- | --- |
| `src/client/pages/` | Library, Bookcase, Scan, Review, Find (`Books.tsx`), BookDetail, AddBook, Changes, Organize, Compare, Settings, Login |
| `src/client/components/` | `ShelfPhoto` (tappable, zoomable bookcase photo), `Photo` (spine highlight), `ZoomViewer`, `Lookup` (search, cover/barcode/ISBN), `CoverPhoto` (camera + crop → cover), `FilterPanel` (Find's filter checklists and chips), `SearchBox` (search field with a clear ✕) |
| `src/client/cover.ts` | spots blank covers as they load and reports them |
| `src/client/pages/TwoPlaces.tsx` | the "In two places?" questions (rule in `twoPlaces()`, `src/worker/routes/find.ts`; tested in `test/two-places.test.ts`) |
| `src/client/filters.ts` | Find's filter rules (any choice within a filter, every filter), counts, chips and address format; unit-tested in `test/filters.test.ts` |
| `src/client/image.ts`, `scanQueue.ts`, `outbox.ts` | in-browser resize/crop, background upload queue, photos kept on the phone until they're sent |
| `src/client/catalog.ts` | whole catalog cached on the phone for instant search |
| `src/client/api.ts`, `access.tsx` | API calls; view-only blocking and notice |
| `src/worker/index.ts` | API entry, auth, view-only guard, images, usage, settings, queue + cron handlers |
| `src/worker/auth.ts` | signed session tokens (household or viewer) |
| `src/worker/routes/` | `scan`, `library` (incl. Check for duplicates), `review` (lookup, pull list), `books`, `find` (Ask, Changes, moved-copy merge), `organize` (outgrown, plans), `compare` |
| `src/worker/pipeline.ts` | background jobs: read spines, count once books seen twice (overlapping sections, left/right parts), match, classify, finish photo |
| `src/worker/catalog.ts` | matching a spine against your own catalog before the book databases |
| `src/worker/backup.ts` | per-table backups to R2, backup status, keeping the newest 8 |
| `scripts/restore-backup.ts` | rebuilds the catalog from a backup and checks it (`npm run backup:check`) |
| `src/worker/covers.ts` | cover copies in R2, Google size variants, missing-cover search, your cover photos, weekly upkeep |
| `src/worker/metadata.ts` | Open Library / Google Books search, ISBN lookup, scoring, auto-add rule |
| `src/worker/books.ts` | works, copies and placements; rescans reuse copies (this shelf first, then a copy not on any shelf) |
| `src/worker/prompts.ts` | every Claude prompt and its output schema |
| `src/worker/claude.ts` | the one Claude client: per-task model, budget check, streaming, structured output, usage logging |
| `src/shared/` | `geometry` (crops, coordinates), `text` (matching, ISBNs, author credits, shelf positions in words), `search`, `color`, `overlap` (left/right alignment), `planner` (placement + moving plan), `compare`, `models`, `cost`, `types` |
| `migrations/` | D1 schema, applied in order (0006–0007 cover copies and cover search, 0008 “No, I have two” copies, 0009 “Back again” and photos sent twice) |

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

Copy the `database_id` printed by the first command into `wrangler.jsonc`. (This repo's `wrangler.jsonc` already holds the ID of the live database; a fresh deploy to another account needs its own.)

Set the secrets. You'll be prompted for each value, so nothing ends up in code or chat:

```bash
npx wrangler secret put HOUSEHOLD_PASSWORD
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ANTHROPIC_API_KEY
```

- `HOUSEHOLD_PASSWORD`: the shared password you'll type on each phone.
- `SESSION_SECRET`: any long random string (e.g. the output of `openssl rand -base64 32`). It signs login cookies and image links.
- `ANTHROPIC_API_KEY`: a new key just for this project, from the Anthropic Console. The app runs without it, but scanning stays off.
- Optional but recommended: `GOOGLE_BOOKS_API_KEY`, a free key (restrict it to the Books API). Without it Google Books often refuses requests from Cloudflare's shared addresses (HTTP 429), and lookups rely on Open Library alone.
- Optional: `GUEST_PASSWORD`, a second, **view-only** password (see below).

Then build, apply the database schema, and deploy:

```bash
npm run deploy
```

The app will be at `https://home-library.<your-subdomain>.workers.dev`. On the iPhone, open it in Safari → Share → **Add to Home Screen**.

### Updates

The live app deploys automatically from `main` through Cloudflare Workers Builds: push to `main` and it's live in a minute or two. Workers Builds doesn't touch the database, so **a change that adds a file to `migrations/` needs `npm run db:migrate:remote` before it's pushed** (the new code expects the new columns). Running `npm run deploy` by hand also works, and applies migrations itself.

## View-only password (demo mode)

Set the `GUEST_PASSWORD` secret to give someone a view-only login, e.g. to demo the app. They see **everything**: every tab (Library, Scan, Review, Find including Ask, Organize, Settings), every screen and button, your data, spending and settings. Anything that would change data or call Claude or the book databases is blocked: the app shows a short "View-only demo: … wasn't saved" notice instead.

This is enforced by the server, not just the app: a view-only session is a signed "viewer" session, and every change (any non-GET request) and every outside lookup is refused with a 403. Leave `GUEST_PASSWORD` unset to turn view-only logins off. Changing or deleting it stops *new* view-only sign-ins, but anyone already signed in stays signed in (up to 90 days); to sign everyone out at once, also change `SESSION_SECRET` (this signs the household out too).

## Using it

1. **Scan** → Take photo → describe it → check the chips → **Upload and read**. Tips: stand back to fit the whole bookcase, hold the phone level, avoid lamps reflecting on glossy spines. If a shelf comes out badly, rescan just that shelf ("Bookcase #1 Hannah's room, shelf 3").
2. **Review** → work through the "Unsure" cards. For thin picture books with blank spines, tap **Deeper look later**, then pull them all off the shelf and use the Deeper look tab to identify each one by cover or barcode; they're listed in shelf order.
3. **Find** → search, filter, browse series and authors, or Ask in plain words; open a book to see where it is.
4. **Organize** → set the reader's age in Settings, sort out outgrown books, then ask for a reorganisation and follow the moving plan.

## Local development

```bash
cp .dev.vars.example .dev.vars        # set a local password and session secret
npm run db:migrate:local
npm run dev                           # http://localhost:5173 (Worker, D1, R2 and Queues all run locally)
```

### Restoring a backup

`npm run backup:check` downloads the newest backup (it only reads from Cloudflare), rebuilds the catalog from it in memory with the app's own migrations, and lists how many rows of each table were saved and restored. Run it now and then: it proves that the backup can be used.

If the catalog is lost or damaged, first try D1 Time Travel, which can undo the last 7 days: `npx wrangler d1 time-travel restore home-library --timestamp=<time>`. To go back to a backup instead, load it into a **new** database, so nothing is overwritten:

1. `npm run backup:check -- <folder> restore.sql` writes the backup out as SQL. Without a downloaded folder, run `npm run backup:check` first; it prints the folder it made.
2. `npx wrangler d1 create home-library-restored`, and put the new `database_id` in `wrangler.jsonc` in place of the old one. Leave `database_name` as it is: the commands below find the database by it.
3. `npm run db:migrate:remote`, then `npx wrangler d1 execute home-library --remote --file restore.sql`. (Check the ID first: this must be the new, empty database.)
4. Push to `main`. The app now runs on the restored catalog; the old database is still there until you delete it.

Photos and covers aren't in the backup: they stay in R2, where the restored catalog finds them. Photos added after the backup are no longer listed, so photograph those shelves again.

### Tests

```bash
npm test                              # unit tests: geometry, matching, lookups and ISBNs, search, colours,
                                      # left/right alignment, planner, comparisons, costs, auth/view-only,
                                      # tapping spines, covers (copying, Google sizes, blank, search, photos),
                                      # your-catalog-first matching, spines counted twice, deploy config,
                                      # what a book edit saves, dates, amounts, catalog refreshes, and the
                                      # bugs found in the December 2026 whole-app check (sweep.test.ts)
npm run typecheck
```

Every push also runs the build (type check included) and the unit tests on GitHub (`.github/workflows/checks.yml`), so a broken change shows as a red ✗ on the commit, with an email from GitHub, instead of only as a failed Cloudflare deploy. It doesn't deploy anything; Cloudflare Workers Builds still deploys `main` itself. `test/config.test.ts` checks `wrangler.jsonc` the way Cloudflare will at deploy time: the weekly schedule must be a valid Cloudflare cron (day-of-week 1–7 or SUN–SAT, not 0), the database ID must be real, and migrations numbered in order.

`test/covers.test.ts`, `catalog.test.ts`, `dedupe.test.ts`, `claude.test.ts`, `rescan.test.ts`, `backup.test.ts` and `sweep.test.ts` (among others) run database code against a real SQLite database (Node's built-in `node:sqlite`, loaded with the app's migrations, via `test/fake-d1.ts`, which also enforces D1's own limits on values per query and on `LIKE` patterns), with fake R2, queue and book-database servers where needed. They (and `config.test.ts`) are type-checked with its own `tsconfig.test.json` (Worker types plus Node's), so the Worker code itself can't accidentally use Node-only features.

End-to-end test of the whole scan → review → catalog flow, without spending anything, using a stand-in for the Claude API:

```bash
node test/e2e/mock-claude.mjs &       # fake Claude on :4010
# in .dev.vars: ANTHROPIC_API_KEY=anything, ANTHROPIC_BASE_URL=http://127.0.0.1:4010,
# and GUEST_PASSWORD=<anything> so the view-only checks run
npm run dev &
BASE=http://localhost:5173 PASSWORD=<your local password> node test/e2e/api-flow.mjs path/to/any-photo.jpg
```

## Settings worth knowing

| Setting | Where | Default |
| --- | --- | --- |
| Claude model per task | Settings screen › AI models (defaults in `src/shared/models.ts`) | Opus 5.5 for spines, shelves, covers and reorganisation plans; Haiku 5.5 for classifying, descriptions and Ask |
| Spine outlines | Settings screen › AI models › Spine outlines (try it first in Compare models) | Standard (Tighter outlines available) |
| Reader's age / reading level | Settings screen › Reader | not set (Outgrown needs it) |
| Monthly alert / hard cap | Settings screen (or `MONTHLY_ALERT_USD` / `MONTHLY_CAP_USD`) | $5 / $10 |
| Backup schedule | `triggers.crons` in `wrangler.jsonc`; Settings › About shows the last backup and has **Back up now**, and a banner appears if there's been none for 8 days | Sundays 09:17 UTC (the same weekly job retries covers that couldn't be reached, searches new coverless books, and removes unused cover photos) |
| Book covers | Settings screen › Book covers: counts, **Copy … covers now**, **Look for / Search again for missing covers** | automatic after scans and reviews |
| Prices used for cost tracking | `src/shared/cost.ts` | Anthropic list prices |

## Known limits

- An upload needs the app open until the photo's shelf sections are sent; if it's interrupted, tap **Resume** (or **Try again**) on the Scan screen. Photos not sent yet are only on the phone that took them, and clearing the browser's data deletes them.
- Thin picture books with blank spines can't be read from a shelf photo; use Deeper look (cover, barcode or ISBN).
- Ask and reorganisation plans only know what's in the catalog; books that were never scanned aren't considered.
- Some books have no cover in any database (often Spanish and older picture books); photograph those from Find › No cover. Google Books covers are sometimes only available small.
- The blank-cover check runs when a cover is shown on a phone, so a blank cover is hidden the first time anyone sees it, not before.
