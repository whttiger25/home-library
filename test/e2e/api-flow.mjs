// End-to-end API test against a local dev server using the mock Claude server.
// Usage: BASE=http://localhost:5173 PASSWORD=... node test/e2e/api-flow.mjs <bookcase.jpg>
import fs from 'node:fs';

const BASE = process.env.BASE ?? 'http://localhost:5173';
const PASSWORD = process.env.PASSWORD ?? 'test-password';
const img = fs.readFileSync(process.argv[2]);
let cookie = '';

async function call(path, { method = 'GET', json, body, headers = {} } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { cookie, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: json ? JSON.stringify(json) : body,
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  const data = text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
  return data;
}

function check(cond, msg) {
  if (!cond) throw new Error(`CHECK FAILED: ${msg}`);
  console.log(`  ✓ ${msg}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function scanPhoto(description, cropW = 1800) {
  const parsed = await call('/scan/parse', { method: 'POST', json: { description } });
  const form = new FormData();
  form.set('work', new Blob([img], { type: 'image/jpeg' }), 'work.jpg');
  form.set('original', new Blob([img], { type: 'image/jpeg' }), 'original.jpg');
  form.set('width', '2000');
  form.set('height', '1500');
  form.set('room_id', parsed.room_id ?? '');
  form.set('room_name', parsed.room_name);
  form.set('bookcase_id', parsed.bookcase_id ?? '');
  form.set('bookcase_name', parsed.bookcase_name);
  form.set('whole', String(parsed.whole_bookcase));
  form.set('shelves', JSON.stringify(parsed.shelves));
  form.set('part', parsed.part ?? 'whole');
  form.set('description', description);
  const { id } = await call('/photos', { method: 'POST', body: form });
  const layout = await call(`/photos/${id}/layout?orig_w=2400&orig_h=1800`, { method: 'POST' });
  for (const c of layout.crops) {
    await call(`/photos/${id}/crops/${c.id}?w=${cropW}&h=600`, { method: 'PUT', body: img, headers: { 'Content-Type': 'image/jpeg' } });
  }
  for (let i = 0; i < 60; i++) {
    const { photo } = await call(`/photos/${id}`);
    if (photo.status === 'ready' || photo.status === 'failed') return { id, photo, layout, parsed };
    await sleep(500);
  }
  throw new Error('photo did not finish');
}

console.log('login');
await call('/login', { method: 'POST', json: { password: 'wrong' } }).then(
  () => check(false, 'wrong password rejected'),
  () => check(true, 'wrong password rejected'),
);
await call('/login', { method: 'POST', json: { password: PASSWORD } });
const me = await call('/me');
check(me.ai_configured, 'signed in, AI configured');
check(me.models.read_shelf === 'claude-opus-5-5' && me.models.classify === 'claude-haiku-5-5', 'default models: Opus reads spines, Haiku classifies');

console.log('scan whole bookcase');
const a = await scanPhoto("Entire bookcase #1 in Hannah's room");
check(a.parsed.room_name === "Hannah's room" && a.parsed.whole_bookcase, 'description parsed');
check(a.layout.crops.length === 2, `layout produced ${a.layout.crops.length} crops for 2 shelves`);
check(a.photo.status === 'ready', `photo ready: ${a.photo.matched} matched, ${a.photo.review} to review`);
check(a.photo.matched === 2 * 2, 'two high-confidence spines per shelf were added');

const lib = await call('/library');
const bc = lib.rooms[0].bookcases[0];
check(bc.shelf_count === 2 && bc.books === 4, 'bookcase has 2 shelves and 4 books');

const detail = await call(`/bookcases/${bc.id}`);
const shelf1 = detail.shelves[0].items;
check(shelf1.map((i) => i.position).join(',') === shelf1.map((_, k) => k + 1).join(','), 'positions are 1..n left to right');
check(shelf1[0].title === 'Matilda', 'leftmost book on shelf 1 is Matilda');
check(!shelf1.some((i) => i.read_title === '' && i.match_state === 'not_book'), 'storage box excluded');

console.log('review queue');
let rq = await call('/review');
check(rq.items.length === 4, `4 items to review (medium + unreadable on each shelf): ${rq.items.length}`);
check(rq.items.some((i) => i.overlaps?.length > 0), `review cards name identified books whose outline overlaps: ${JSON.stringify(rq.items.map((i) => i.overlaps))}`);
const medium = rq.items.find((i) => i.read_title === 'Thomas the Tank Engine');
check(medium.candidates[0].source === 'claude', 'spine reading offered as a candidate');
const acceptedThomas = await call(`/review/${medium.id}/resolve`, { method: 'POST', json: { action: 'accept', candidate: { ...medium.candidates[0], series: 'Thomas & Friends' } } });
check(acceptedThomas.has_cover === false && acceptedThomas.copy_id, 'accepting a book with no cover offers a cover photo');
const blank = rq.items.find((i) => !i.read_title);
check(rq.items.filter((i) => i.unreadable).length === 2 && blank.unreadable, 'unreadable spines flagged for the pull list');
const firstPlain = rq.items.findIndex((i) => !i.overlaps?.length);
check(rq.items.slice(firstPlain).every((i) => !i.overlaps?.length), 'likely-false cards (overlapping outlines) come first');
check((await call('/review/deeper', { method: 'POST', json: { ids: [blank.id] } })).moved === 1, 'pull list moves unreadable spines to Deeper look');
const cover = await call('/lookup/cover', { method: 'POST', body: img, headers: { 'Content-Type': 'image/jpeg' } });
check(cover.candidates[0].title === 'The Gruffalo', 'cover photo identified');
check(/^covers\/photo-[0-9a-f-]{36}\.jpg$/.test(cover.candidates[0].photo_cover ?? ''), 'cover photo kept as a possible cover');
const deeper = await call('/review?state=deeper');
const acceptedGruffalo = await call(`/review/${deeper.items[0].id}/resolve`, { method: 'POST', json: { action: 'accept', candidate: cover.candidates[0] } });
check(acceptedGruffalo.has_cover === true, 'no prompt when your cover photo became the cover');
rq = await call('/review');
const last = rq.items.find((i) => !i.read_title);
await call(`/review/${last.id}/resolve`, { method: 'POST', json: { action: 'not_book' } });
rq = await call('/review');
check(rq.items.length === 1, 'one item left to review');

console.log('books');
await sleep(1500); // let classification jobs run
let books = (await call('/books')).books;
check(books.length === 6, `6 books in catalog: ${books.map((b) => b.title).join(', ')}`);
const spanish = books.find((b) => b.language === 'es');
check(spanish && spanish.title === '¿Dónde está Spot?', 'Spanish book kept its language');
check((await call('/books?language=es')).books.length === 2, 'language filter');
check((await call('/books?q=matil')).books.length === 2, 'title search');
check((await call('/books?q=%25')).books.length === 0 && (await call('/books?q=_')).books.length === 0, '% and _ in a search are plain characters, not wildcards');
{
  const before = (await call('/me')).backup?.last_at ?? null;
  const started = await call('/backup', { method: 'POST' });
  let after = before;
  for (let i = 0; i < 40 && after === before; i++) {
    await sleep(500);
    after = (await call('/me')).backup?.last_at ?? null;
  }
  check(started.started && after && after !== before && (await call('/me')).backup.key === `backups/${started.started}/`, `Back up now: every table saved by its own job, then counted (${started.started})`);
}
const matilda = books.find((b) => b.title === 'Matilda' && b.location?.shelf === 1);
check(matilda.location.shelf === 1 && matilda.location.bbox, 'Matilda has a location and highlight box');
await call(`/books/${matilda.copy_id}`, { method: 'PATCH', json: { notes: 'Signed copy', rating: 5, read_status: 'read' } });
const md = await call(`/books/${matilda.copy_id}`);
const gruffalo = books.find((b) => b.title === 'The Gruffalo');
check(gruffalo?.cover_url === `/api/img/${cover.candidates[0].photo_cover}`, `cover photo became the Gruffalo's cover: ${gruffalo?.cover_url}`);
{
  const res = await fetch(`${BASE}${gruffalo.cover_url}`, { headers: { cookie } });
  check(res.status === 200 && /immutable/.test(res.headers.get('cache-control') ?? '') && (await res.arrayBuffer()).byteLength > 1000, 'cover photo served, cached for good');
  const st = await call('/covers/status');
  check(st.photo === 1, `Settings counts the photo cover: ${JSON.stringify(st)}`);
}
check(md.copy.notes === 'Signed copy' && md.copy.rating === 5, 'edits saved');
check(md.work.age_band === 'picture' || md.work.classified === 1, 'classified');

console.log('model comparison');
const est = await call(`/photos/${a.id}/compare/estimate`);
check(est.crops === 2 && est.perModel['claude-haiku-5-5'] < est.perModel['claude-opus-5-5'], `estimate for ${est.crops} sections: Opus about $${est.perModel['claude-opus-5-5'].toFixed(3)}`);
const catalogBefore = (await call('/books')).books.length;
const { id: cmpId } = await call(`/photos/${a.id}/compare`, { method: 'POST', json: { models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] } });
let cmp;
for (let i = 0; i < 60; i++) {
  cmp = await call(`/comparisons/${cmpId}`);
  if (cmp.comparison.status === 'done') break;
  await sleep(500);
}
check(cmp.comparison.status === 'done', 'comparison finished');
const sc = Object.fromEntries(cmp.scores.map((s) => [s.model, s]));
check(sc['claude-opus-5-5'].known === 6 && sc['claude-opus-5-5'].correct >= 4, `Opus: ${sc['claude-opus-5-5'].correct}/${sc['claude-opus-5-5'].known} correct`);
check(sc['claude-haiku-5-5'].wrongButSure === 2 && sc['claude-haiku-5-5'].missed >= 2, `Haiku: ${sc['claude-haiku-5-5'].wrongButSure} confidently wrong, ${sc['claude-haiku-5-5'].missed} missed`);
check(sc['claude-sonnet-5-5'].high < sc['claude-opus-5-5'].high, 'Sonnet less confident on Spot');
check(cmp.rows.some((r) => r.answer === 'Matilda' && r.byModel['claude-haiku-5-5']?.title === 'Matlock'), 'difference rows show the misreading');
check((await call('/books')).books.length === catalogBefore, 'catalog unchanged by the comparison');
check((await call(`/photos/${a.id}/comparisons`)).comparisons.length === 1, 'comparison listed for the photo');
check((await call('/usage')).byPurpose.some((r) => r.purpose === 'compare'), 'comparison costs logged separately');
{
  const before = (await call('/me')).budget;
  const { budget } = await call('/budget/reset', { method: 'POST' });
  check(before.spent > 0 && budget.spent === 0 && budget.month_spent >= before.spent && budget.reset_at, `Reset spending: cap count $${before.spent.toFixed(3)} -> $0, month total kept ($${budget.month_spent.toFixed(3)})`);
  await sleep(1100); // calls in the same second as a reset count as before it, and the stand-in answers that fast
}

console.log('tighter outlines');
const { id: tightId } = await call(`/photos/${a.id}/compare`, { method: 'POST', json: { models: ['claude-opus-5-5', 'claude-opus-5-5+tight'] } });
let tc;
for (let i = 0; i < 60; i++) {
  tc = await call(`/comparisons/${tightId}`);
  if (tc.comparison.status === 'done') break;
  await sleep(500);
}
const ts = Object.fromEntries(tc.scores.map((s) => [s.model, s]));
check(tc.comparison.status === 'done' && ts['claude-opus-5-5+tight'], 'compared Opus with and without the tighter-outline instructions');
check(ts['claude-opus-5-5'].overlapping > 0 && ts['claude-opus-5-5+tight'].overlapping === 0, `overlapping outlines: standard ${ts['claude-opus-5-5'].overlapping}, tight ${ts['claude-opus-5-5+tight'].overlapping}`);
check(ts['claude-opus-5-5+tight'].correct === ts['claude-opus-5-5'].correct, 'same titles read either way');
check(tc.referenceOverlapping > 0 && tc.outlines['claude-opus-5-5+tight'].length > 0, `outlines returned; catalog now has ${tc.referenceOverlapping} overlapping`);
const badRequest = async (path, json, method = 'POST') => call(path, { method, json }).then(() => false, (e) => / 400 /.test(String(e)));
check(await badRequest(`/photos/${a.id}/compare`, { models: ['claude-opus-5-5+loose'] }), 'unknown spine instructions refused in comparisons');
check(await badRequest('/settings', { spine_prompt: 'loose' }, 'PUT'), 'unknown spine instructions refused in Settings');
await call('/settings', { method: 'PUT', json: { spine_prompt: 'tight' } });
check((await call('/me')).spine_prompt === 'tight', 'scanning can be switched to tighter outlines');
await call('/settings', { method: 'PUT', json: { spine_prompt: 'standard' } });
check((await call('/me')).spine_prompt === 'standard', 'and back');

console.log('rescan shelf 1 only (no duplicates, notes kept)');
const b = await scanPhoto("Bookcase #1 Hannah's room, shelf 1");
check(b.photo.status === 'ready', 'rescan ready');
books = (await call('/books')).books;
const matildas = books.filter((x) => x.title === 'Matilda');
check(matildas.length === 2, `still exactly one Matilda per shelf (2 total): ${matildas.length}`);
const again = await call(`/books/${matilda.copy_id}`);
check(again.copy.notes === 'Signed copy' && again.summary.location.photo_id === b.id, 'same copy, notes kept, location now from the new photo');

console.log('manual add, export, usage');
const shelfId = detail.shelves[1].id;
const added = await call('/books', { method: 'POST', json: { candidate: { title: 'Wonder', authors: ['R. J. Palacio'], source: 'manual' }, shelf_id: shelfId, position: 2 } });
const w = await call(`/books/${added.copy_id}`);
check(w.summary.location.position === 2 && w.summary.location.bbox, 'manually added book placed at position 2 with an approximate marker');
const csv = await call('/export.csv');
check(csv.split('\n').length >= 8 && csv.includes('Wonder'), 'CSV export');
let usage = await call('/usage');
check(usage.budget.spent > 0 && usage.byPurpose.length >= 4, `usage logged: $${usage.budget.spent.toFixed(3)}`);
check(usage.byPurpose.some((r) => r.purpose === 'classify' && r.model === 'claude-haiku-5-5'), 'classification ran on Haiku');
check(usage.byPurpose.some((r) => r.purpose === 'read_shelf' && r.model === 'claude-opus-5-5'), 'spine reading ran on Opus');

console.log('switch models at runtime');
await call('/settings', { method: 'PUT', json: { models: { parse_description: 'claude-sonnet-5-5' } } });
check((await call('/me')).models.parse_description === 'claude-sonnet-5-5', 'model setting saved');
await call('/scan/parse', { method: 'POST', json: { description: "Bookcase #1 Hannah's room" } });
usage = await call('/usage');
check(usage.byPurpose.some((r) => r.purpose === 'parse_description' && r.model === 'claude-sonnet-5-5'), 'next call used the new model, no redeploy');
await call('/settings', { method: 'PUT', json: { models: { parse_description: 'gpt-4' } } }).then(
  () => check(false, 'unknown model rejected'),
  () => check(true, 'unknown model rejected'),
);
await call('/settings', { method: 'PUT', json: { monthly_cap_usd: 0.0001 } });
await call('/scan/parse', { method: 'POST', json: { description: 'x' } }).then(
  () => check(false, 'cap blocks new AI calls'),
  (e) => check(String(e).includes('402'), 'cap blocks new AI calls'),
);
await call('/settings', { method: 'PUT', json: { monthly_cap_usd: 10 } });

console.log('delete photo');
await call(`/photos/${b.id}`, { method: 'DELETE' });
const restored = await call(`/books/${matilda.copy_id}`);
check(restored.summary.location?.photo_id === a.id && restored.copy.notes === 'Signed copy', 'deleting the rescan restores the earlier location');
const after = await call(`/bookcases/${bc.id}`);
check(after.shelves[0].items.filter((i) => i.match_state === 'matched').length === 4, 'shelf 1 has its 4 books back');

console.log('delete the first photo: hand-added book survives');
await call(`/photos/${a.id}`, { method: 'DELETE' });
const wonder = await call(`/books/${added.copy_id}`);
check(wonder.summary.title === 'Wonder' && wonder.summary.location?.shelf === 2, 'hand-added book kept its shelf');
check((await call('/books')).books.length === 2, `only hand-added and personal-note copies remain`);

// ------------------------------------------------------------------ Phase 2
console.log('phase 2: a missing book turns up in a new scan');
const signedBefore = (await call('/catalog')).books.find((x) => x.title === 'Matilda' && x.notes === 'Signed copy');
check(signedBefore && !signedBefore.location, 'the signed Matilda has no shelf after its photos were deleted');
const p2a = await scanPhoto("Entire bookcase #1 in Hannah's room");
let cat = (await call('/catalog')).books;
const signed = cat.find((x) => x.copy_id === signedBefore.copy_id);
check(signed.location?.photo_id === p2a.id, 'the same signed copy was found again (no duplicate)');
check(cat.filter((x) => x.title === 'Matilda').length === 2, 'two Matildas: the found copy plus the second shelf');

console.log('phase 2: catalog, colours, ask');
check(cat.every((x) => 'last_seen' in x && 'spine_color' in x), 'catalog has the Phase 2 fields');
const need = await call('/placements/needing-color');
check(need.items.length >= 4 && need.items[0].bbox, `${need.items.length} spines need a colour`);
await call('/placements/colors', { method: 'POST', json: { items: need.items.map((x) => ({ id: x.id, color: 'red' })) } });
check((await call('/placements/needing-color')).items.length === 0, 'colours saved');
cat = (await call('/catalog')).books;
check(cat.some((x) => x.spine_color === 'red'), 'colour shows in the catalog');
const asked = await call('/ask', { method: 'POST', json: { question: 'where is matilda' } });
check(asked.matches.length === 2 && asked.matches.every((m) => m.title === 'Matilda' && m.location), `ask found ${asked.matches.length} Matildas with locations`);
check((await call('/me')).models.ask === 'claude-haiku-5-5', 'ask runs on Haiku by default');
await call('/ask', { method: 'POST', json: { question: '' } }).then(() => check(false, 'empty question rejected'), () => check(true, 'empty question rejected'));

console.log('phase 2: rescan summary and decisions');
let rq2 = await call('/review');
const thomas1 = rq2.items.find((i) => i.read_title === 'Thomas the Tank Engine' && i.shelf === 1);
await call(`/review/${thomas1.id}/resolve`, { method: 'POST', json: { action: 'accept', candidate: thomas1.candidates[0] } });
check(
  await call(`/review/${thomas1.id}/resolve`, { method: 'POST', json: { action: 'accept', candidate: thomas1.candidates[0] } }).then(() => false, (e) => / 409 /.test(String(e))),
  'acting on a card that was already handled is refused (no second copy)',
);
check(
  await call(`/review/${thomas1.id}/resolve`, { method: 'POST', json: { action: 'deeper' } }).then(() => false, (e) => / 409 /.test(String(e))),
  'and it cannot be brought back into the queue',
);
const thomasCopy = (await call('/catalog')).books.find((x) => x.title === 'Thomas the Tank Engine' && x.location?.shelf === 1).copy_id;
const thomasCount = () => call('/catalog').then((r) => r.books.filter((x) => x.title === 'Thomas the Tank Engine').length);
const thomases = await thomasCount();

console.log('rescanning reconnects a book identified by hand (no database has it)');
const p2b = await scanPhoto("Bookcase #1 Hannah's room, shelf 1");
check(p2b.photo.replaced > 0, 'rescan is flagged as replacing earlier sightings');
let ch = await call(`/photos/${p2b.id}/changes`);
check(!ch.not_seen.some((n) => n.copy_id === thomasCopy) && ch.added.length === 0, `Thomas (read with medium confidence) linked back to your entry automatically: ${ch.unchanged} unchanged`);
check(!(await call('/review')).items.some((i) => i.read_title === 'Thomas the Tank Engine' && i.shelf === 1 && i.bookcase === 'Bookcase #1' && i.photo_id === p2b.id), 'and it did not go to review');
check((await thomasCount()) === thomases, 'no duplicate Thomas');

console.log('phase 2: taken away, then loaned');
const p2away = await scanPhoto("Bookcase #1 Hannah's room, shelf 1", 1799);
ch = await call(`/photos/${p2away.id}/changes`);
check(ch.not_seen.some((n) => n.copy_id === thomasCopy), `not seen: ${ch.not_seen.map((n) => n.title).join(', ')}`);
await call(`/copies/${thomasCopy}/not-seen`, { method: 'POST', json: { action: 'loaned', loaned_to: 'Sam' } });
cat = (await call('/catalog')).books;
check(cat.find((x) => x.copy_id === thomasCopy).status === 'loaned' && cat.find((x) => x.copy_id === thomasCopy).loaned_to === 'Sam', 'marked as loaned to Sam');

console.log('phase 2: the loaned book comes back, on a different bookcase');
const p2c = await scanPhoto('Entire bookcase #2 in Living room');
check(p2c.parsed.room_name === 'Living room' && p2c.parsed.bookcase_name === 'Bookcase #2', 'new room and bookcase');
cat = (await call('/catalog')).books;
const back = cat.find((x) => x.copy_id === thomasCopy);
check(back.status === 'on_shelf' && !back.loaned_to && back.location?.bookcase === 'Bookcase #2', 'same copy, matched from your catalog, back on a shelf, loan cleared');
ch = await call(`/photos/${p2c.id}/changes`);
check(ch.back.some((m) => m.copy_id === thomasCopy && m.was === 'loaned' && m.to.bookcase === 'Bookcase #2') && !ch.moved.some((m) => m.copy_id === thomasCopy), 'changes list it as back again, now on Bookcase #2');

console.log('phase 2: "still here"');
const p2d = await scanPhoto('Bookcase #2 Living room, shelf 1', 1799);
ch = await call(`/photos/${p2d.id}/changes`);
const gone = ch.not_seen.find((n) => n.copy_id === thomasCopy);
check(gone, 'Thomas not seen in the newest shelf photo');
await call(`/copies/${thomasCopy}/not-seen`, { method: 'POST', json: { action: 'still_here', placement_id: gone.placement_id } });
const kept = (await call('/catalog')).books.find((x) => x.copy_id === thomasCopy);
check(kept.location?.bookcase === 'Bookcase #2' && kept.location.shelf === 1, 'back on Bookcase #2, shelf 1');

console.log('moves noticed in either order');
// New shelf first: Thomas turns up on Bookcase #1 shelf 1 while still recorded on Bookcase #2.
const before = await thomasCount();
const p2m = await scanPhoto("Bookcase #1 Hannah's room, shelf 1");
ch = await call(`/photos/${p2m.id}/changes`);
const pm = (ch.possible_moves ?? []).find((m) => m.original_copy_id === thomasCopy);
check(pm && pm.from.bookcase === 'Bookcase #2' && pm.from_still_recorded, `asks "Moved here?" with where it was: ${JSON.stringify(ch.possible_moves)}`);
check((await thomasCount()) === before + 1, 'until answered, it is counted as a second copy');
await call(`/books/${thomasCopy}`, { method: 'PATCH', json: { notes: 'Grandma’s copy' } });
await call(`/copies/${pm.original_copy_id}/merge`, { method: 'POST', json: { duplicate: pm.copy_id } });
cat = (await call('/catalog')).books;
const merged = cat.find((x) => x.copy_id === thomasCopy);
check((await thomasCount()) === before && merged.location?.bookcase === 'Bookcase #1', '"Yes, it moved": one copy, now on Bookcase #1');
check((await call(`/books/${thomasCopy}`)).copy.notes === 'Grandma’s copy', 'your notes kept');
check(!(await call(`/photos/${p2m.id}/changes`)).possible_moves.length, 'question answered');
await call(`/photos/${p2m.id}`, { method: 'DELETE' });
const putBack = (await call('/catalog')).books.find((x) => x.copy_id === thomasCopy);
check(putBack?.location?.bookcase === 'Bookcase #2' && (await thomasCount()) === before, `deleting the photo that moved it puts it back where it was: ${putBack?.location?.bookcase}`);
// Old shelf rescanned first: no question needed, the same copy simply moves.
const p2n = await scanPhoto("Bookcase #1 Hannah's room, shelf 1", 1799);
const p2o = await scanPhoto('Bookcase #2 Living room, shelf 1');
check((await thomasCount()) === before && (await call('/catalog')).books.find((x) => x.copy_id === thomasCopy).location?.bookcase === 'Bookcase #2', 'old shelf first: same copy moved, no question');
check(!(await call(`/photos/${p2o.id}/changes`)).possible_moves.length, 'nothing to ask');
// New shelf first and the question left unanswered, then the old shelf rescanned: answer from the not-seen list.
const p2q = await scanPhoto("Bookcase #1 Hannah's room, shelf 1"); // turns up on #1 while recorded on #2
check((await call(`/photos/${p2q.id}/changes`)).possible_moves.length === 1, 'asked (left unanswered)');
const p2r = await scanPhoto('Bookcase #2 Living room, shelf 1', 1799); // gone from #2
ch = await call(`/photos/${p2r.id}/changes`);
const ns = ch.not_seen.find((n) => n.copy_id === thomasCopy);
check(ns?.seen_elsewhere?.where.bookcase === 'Bookcase #1', `not-seen list says where it turned up: ${JSON.stringify(ns?.seen_elsewhere)}`);
await call(`/copies/${thomasCopy}/merge`, { method: 'POST', json: { duplicate: ns.seen_elsewhere.copy_id } });
check((await thomasCount()) === before && (await call('/catalog')).books.find((x) => x.copy_id === thomasCopy).location?.bookcase === 'Bookcase #1', 'merged from the not-seen list too: one copy, on Bookcase #1');
// "No, I have two": a Thomas on a new bookcase while the others are all still on their shelves.
const beforeStudy = await thomasCount();
const p2p = await scanPhoto('Entire bookcase #4 in Study');
ch = await call(`/photos/${p2p.id}/changes`);
// The test shelves hold the same books everywhere, so every book on the new bookcase is asked about.
const newThomases = ch.possible_moves.filter((m) => m.title === 'Thomas the Tank Engine');
check(newThomases.length >= 1, `asked for each new Thomas: ${newThomases.length} (of ${ch.possible_moves.length} questions)`);
for (const m of ch.possible_moves) await call(`/copies/${m.copy_id}/separate`, { method: 'POST' });
check(!(await call(`/photos/${p2p.id}/changes`)).possible_moves.length, '"No, I have two": not asked again');
check((await thomasCount()) === beforeStudy + newThomases.length, 'and the copies stay separate');
check(!(await call(`/books/${thomasCopy}`)).copy.separate_copy, 'the original can still be recognised if it moves later');

console.log('phase 2: book page');
const det = await call(`/books/${signed.copy_id}`);
check(det.crop && det.crop.px_w > 0 && det.photo.created_at, 'book page has the full-resolution crop and photo date');

console.log('photo ids are never reused; images revalidate');
const newest = p2d.id;
const imgRes = await fetch(`${BASE}/api/img/photos/${newest}/work.jpg`, { headers: { cookie } });
const etag = imgRes.headers.get('etag');
check(imgRes.status === 200 && etag && /no-cache/.test(imgRes.headers.get('cache-control')), 'image served with an ETag and must be revalidated');
const again304 = await fetch(`${BASE}/api/img/photos/${newest}/work.jpg`, { headers: { cookie, 'If-None-Match': etag } });
check(again304.status === 304, 'unchanged image answers 304 Not Modified');
await call(`/photos/${newest}`, { method: 'DELETE' });
const p2e = await scanPhoto('Bookcase #2 Living room, shelf 1');
check(p2e.id > newest, `new photo got a fresh id (${p2e.id}), not the deleted newest one (${newest})`);
const fresh = await fetch(`${BASE}/api/img/photos/${newest}/work.jpg`, { headers: { cookie } });
check(fresh.status === 404, 'the deleted photo\'s image is gone');

console.log('split shelf: left and right parts with overlap');
const left = await scanPhoto('Bookcase #3 Living room, shelf 1, left side', 1777);
check(left.parsed.part === 'left' && left.photo.part === 'left', 'left part understood from the description');
check(left.photo.matched === 5, `left part: ${left.photo.matched} books`);
const right = await scanPhoto('Bookcase #3 Living room, shelf 1, right side', 1778);
check(right.photo.part === 'right' && right.photo.duplicates === 2, `right part: ${right.photo.duplicates} books already in the left photo`);
check(right.photo.matched === 2 && right.photo.replaced === 0, 'only the 2 new books added; nothing from the left part replaced');
const case3 = (await call('/library')).rooms.flatMap((r) => r.bookcases).find((b) => b.name === 'Bookcase #3');
let shelf3 = (await call(`/bookcases/${case3.id}`)).shelves[0].items;
const order = ['Matilda', 'The BFG', 'The Twits', 'Wonder', 'Holes', 'Coraline', 'Stig of the Dump'];
check(shelf3.map((i) => i.title).join('|') === order.join('|'), `whole shelf in order: ${shelf3.map((i) => i.title).join(', ')}`);
check(shelf3.map((i) => i.position).join(',') === '1,2,3,4,5,6,7', 'positions run across both parts');
check(shelf3.find((i) => i.title === 'Coraline').photo_id === right.id && shelf3.find((i) => i.title === 'Matilda').photo_id === left.id, 'each book is shown on the photo it is in');
cat = (await call('/catalog')).books;
check(cat.filter((x) => (x.title === 'Wonder' || x.title === 'Holes') && x.location?.bookcase === 'Bookcase #3').length === 2, 'overlap books counted once on this bookcase');

console.log('split shelf: rescanning only the left part');
const left2 = await scanPhoto('Bookcase #3 Living room, shelf 1, left side', 1777);
ch = await call(`/photos/${left2.id}/changes`);
check(ch.unchanged === 5 && ch.not_seen.length === 0 && ch.added.length === 0, `left rescan: ${ch.unchanged} unchanged, ${ch.not_seen.length} not seen`);
shelf3 = (await call(`/bookcases/${case3.id}`)).shelves[0].items;
check(shelf3.map((i) => i.title).join('|') === order.join('|'), 'right part untouched; still 7 books in order');
check((await call('/catalog')).books.filter((x) => x.title === 'Coraline').length === 1, 'no duplicates after the rescan');

console.log('split shelf: merge check is safe to repeat');
const dd = await call(`/bookcases/${case3.id}/dedupe-halves`, { method: 'POST' });
check(dd.removed === 0, 'no duplicates left to merge');
shelf3 = (await call(`/bookcases/${case3.id}`)).shelves[0].items;
check(shelf3.map((i) => i.title).join('|') === order.join('|'), 'shelf unchanged after the check');

console.log('review: look up again');
const openBefore = (await call('/review')).items.length;
const rl = await call('/review/relookup', { method: 'POST' });
check(rl.queued >= 1 && rl.queued <= openBefore, `queued ${rl.queued} of ${openBefore} unsure books for a fresh lookup`);
await sleep(3000);
const reviewAfter = await call('/review');
check(reviewAfter.items.length <= openBefore && reviewAfter.items.every((i) => Array.isArray(i.candidates)), 'queue still consistent after re-lookup');

// ------------------------------------------------------------------ Phase 3
console.log('phase 3: reader profile and outgrown books');
const child = await call('/child');
check(child.name === 'Hannah' && child.current_age === 7, 'default reader: Hannah, 7');
await call('/child', { method: 'PUT', json: { name: 'Hannah', age: 7, birth_month: null, reading_min: 7, reading_max: 8 } });
let og = await call('/outgrown');
check(og.books.length > 0 && og.books.every((b) => b.outgrown === 'borderline'), `${og.books.length} borderline picture books at age 7`);
const giveBook = og.books[0];
const keepBook = og.books[1];
await call(`/copies/${giveBook.copy_id}/giveaway`, { method: 'POST', json: { decision: 'give' } });
await call(`/copies/${keepBook.copy_id}/giveaway`, { method: 'POST', json: { decision: 'keep' } });
og = await call('/outgrown');
check(og.books.find((b) => b.copy_id === giveBook.copy_id).giveaway === 'give' && og.books.find((b) => b.copy_id === keepBook.copy_id).giveaway === 'keep', 'decisions saved');
const gcsv = await call('/export.csv?giveaway=1');
check(gcsv.split('\n').length === 2 && gcsv.includes(giveBook.title), 'give-away CSV lists just that book');

console.log('phase 3: shelf facts');
let facts = (await call('/shelves')).shelves;
check(facts.length > 0 && facts.every((f) => f.capacity >= f.books), 'every shelf has a capacity at least its current books');
const s0 = facts.find((f) => f.books > 0);
await call(`/shelves/${s0.id}`, { method: 'PATCH', json: { capacity_est: s0.books + 5, tall: true } });
facts = (await call('/shelves')).shelves;
const s0b = facts.find((f) => f.id === s0.id);
check(s0b.capacity === s0.books + 5 && s0b.tall && s0b.capacity_est === s0.books + 5, 'capacity and tall shelf saved');

console.log('phase 3: propose, choose and follow a plan');
const prop = await call('/reorganize/propose', { method: 'POST', json: { instructions: 'keep Spanish books together' } });
check(prop.schemes.length === 2 && prop.schemes.every((s) => typeof s.stats.moved === 'number' && s.stats.sections.length > 0), `2 schemes; first moves ${prop.schemes[0].stats.moved} books in ~${prop.schemes[0].stats.minutes} min`);
await call(`/plans/${prop.id}/choose`, { method: 'POST', json: { index: 0 } });
let cur = await call('/plans/current');
check(cur.plan.status === 'active' && cur.plan.layout && cur.plan.steps, 'plan is active with a layout and steps');
const placed = cur.plan.layout.shelves.flatMap((s) => s.segments.flatMap((g) => g.copy_ids));
check(!placed.includes(giveBook.copy_id), 'the give-away book is not planned onto a shelf');
check(cur.plan.layout.shelves.every((s) => s.segments.reduce((n, g) => n + g.copy_ids.length, 0) <= cur.capacities[s.shelf_id]), 'no shelf over capacity');
const esShelf = cur.plan.layout.shelves.find((s) => s.segments.some((g) => g.label === 'Español'));
check(!!esShelf, 'Spanish books get their own section on the shelves');
check(new Set(placed).size === placed.length, 'every book placed at most once');
if (cur.plan.steps.steps.length) {
  const st = cur.plan.steps.steps[0];
  await call(`/plans/${prop.id}/steps/${st.id}`, { method: 'POST', json: { done: true } });
  cur = await call('/plans/current');
  check(cur.plan.done.includes(st.id), 'step ticked off');
}
await call(`/plans/${prop.id}/recompute`, { method: 'POST' });
check((await call('/plans/current')).plan.status === 'active', 're-plan keeps the plan active');
const rev = await call('/reorganize/propose', { method: 'POST', json: { instructions: 'put the series first', base_plan_id: prop.id, base_index: 0 } });
check(rev.schemes.length >= 1, 'revision proposed from the chosen scheme');
const withRev = await call('/plans/current');
check(withRev.plan.id === prop.id && withRev.plan.status === 'active', 'the active plan stays in place while a revision is only proposed');
check(withRev.proposal && withRev.proposal.id === rev.id, 'the new proposal is shown alongside it');
const rev2 = await call('/reorganize/propose', { method: 'POST', json: { instructions: 'try again' } });
let prev = (await call('/plans/previous')).sets;
check(prev[0].id === rev2.id && prev.some((p) => p.id === rev.id) && !prev.some((p) => p.id === prop.id), 'earlier unchosen suggestions are kept, newest first; the chosen one is not listed');
check(prev.find((p) => p.id === rev.id).schemes.length === rev.schemes.length, 'an earlier set keeps its schemes');
await call(`/plans/${rev.id}/status`, { method: 'POST', json: { status: 'discarded' } });
prev = (await call('/plans/previous')).sets;
check(!prev.some((p) => p.id === rev.id), 'a removed set leaves the list');
await call(`/plans/${prop.id}/status`, { method: 'POST', json: { status: 'done' } });

console.log('phase 3: the books really leave');
await call('/giveaway/done', { method: 'POST', json: { copy_ids: [giveBook.copy_id, keepBook.copy_id] } });
const afterGive = (await call('/catalog')).books;
check(afterGive.find((b) => b.copy_id === giveBook.copy_id).status === 'given_away' && !afterGive.find((b) => b.copy_id === giveBook.copy_id).location, 'given-away book is off the shelf');
check(afterGive.find((b) => b.copy_id === keepBook.copy_id).status === 'on_shelf', 'a kept book is never removed');
check(!(await call('/outgrown')).books.some((b) => b.copy_id === giveBook.copy_id), 'gone book leaves the outgrown list');

console.log('two photos of one shelf at the same time');
const before8 = (await call('/catalog')).books.length;
const [s8a, s8b] = await Promise.all([scanPhoto('Bookcase #8 in Den, shelf 1', 1777), scanPhoto('Bookcase #8 in Den, shelf 1', 1777)]);
check(s8a.photo.status === 'ready' && s8b.photo.status === 'ready', 'both photos finish');
const in8 = async () => (await call('/catalog')).books.filter((b) => b.location?.bookcase === 'Bookcase #8');
check((await call('/catalog')).books.length === before8 + 5 && (await in8()).length === 5, 'its 5 books are recorded once each');

console.log('a given-away book turns up again');
const holes = (await in8()).find((b) => b.title === 'Holes');
await call(`/books/${holes.copy_id}`, { method: 'PATCH', json: { status: 'given_away' } });
check((await in8()).length === 4, 'marked on its own page: off the shelf');
await call(`/books/${holes.copy_id}`, { method: 'PATCH', json: { status: 'on_shelf' } });
check((await in8()).find((b) => b.copy_id === holes.copy_id)?.location.position === holes.location.position, 'marked by mistake: back in its place');
await call(`/books/${holes.copy_id}`, { method: 'PATCH', json: { status: 'given_away' } });
const s8c = await scanPhoto('Bookcase #8 in Den, shelf 1', 1777);
ch = await call(`/photos/${s8c.id}/changes`);
check(ch.back.length === 1 && ch.back[0].copy_id === holes.copy_id && ch.back[0].was === 'given_away' && ch.unchanged === 4, 'seen in a new photo: listed as back again');
check((await in8()).find((b) => b.copy_id === holes.copy_id)?.status === 'on_shelf', 'and on its shelf');

// ------------------------------------------------------------------ view-only password
console.log('view-only access');
const GUEST = process.env.GUEST_PASSWORD ?? 'guest-password';
let guestCookie = '';
async function guest(path, { method = 'GET', json } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { cookie: guestCookie, ...(json ? { 'Content-Type': 'application/json' } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set) guestCookie = set.split(';')[0];
  const text = await res.text();
  return { status: res.status, body: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
}
check((await guest('/login', { method: 'POST', json: { password: GUEST } })).status === 200, 'view-only password signs in');
check((await guest('/me')).body.role === 'viewer', 'session is view-only');
const gcat = await guest('/catalog');
check(gcat.status === 200 && gcat.body.books.length > 0, 'can browse the catalog');
const anyBook = gcat.body.books.find((b) => b.location);
check((await guest(`/books/${anyBook.copy_id}`)).status === 200, 'can open a book page');
check((await guest(`/img/photos/${anyBook.location.photo_id}/work.jpg`)).status === 200, 'can see photos ("Show me")');
check((await guest('/export.csv')).status === 200, 'can export CSV');
check((await guest('/covers/status')).status === 200, 'can see cover counts in Settings');
const usageBefore = (await call('/usage')).budget.calls;
const refused = [
  ['POST', '/ask', { question: 'books about trains' }],
  ['POST', '/scan/parse', { description: 'Bookcase #1' }],
  ['POST', '/photos', null],
  ['PATCH', `/books/${anyBook.copy_id}`, { notes: 'hacked' }],
  ['DELETE', `/books/${anyBook.copy_id}`, null],
  ['POST', '/rooms', { name: 'Attic' }],
  ['PUT', '/settings', { monthly_cap_usd: 500 }],
  ['POST', '/reorganize/propose', {}],
  ['POST', '/review/relookup', {}],
  ['POST', '/budget/reset', {}],
  ['POST', '/covers/copy', {}],
  ['POST', '/lookup/isbn', { isbn: '9780140328721' }],
  ['GET', '/lookup/search?title=Matilda', null],
  ['PUT', '/child', { name: 'X', age: 1, birth_month: null, reading_min: 1, reading_max: 2 }],
];
for (const [method, path, json] of refused) {
  const r = await guest(path, { method, json: json ?? undefined });
  check(r.status === 403 && r.body.code === 'read_only', `refused: ${method} ${path.split('?')[0]}`);
}
check((await call(`/books/${anyBook.copy_id}`)).copy.notes !== 'hacked', 'nothing was changed');
check((await call('/usage')).budget.calls === usageBefore, 'no AI calls were made');
check((await guest('/logout', { method: 'POST' })).status === 200, 'can sign out');
check((await guest('/me')).status === 401, 'signed out');
check((await guest('/login', { method: 'POST', json: { password: 'nope' } })).status === 401, 'wrong password still refused');

console.log('\nALL CHECKS PASSED');
