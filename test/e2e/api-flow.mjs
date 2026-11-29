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

async function scanPhoto(description) {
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
  form.set('description', description);
  const { id } = await call('/photos', { method: 'POST', body: form });
  const layout = await call(`/photos/${id}/layout?orig_w=2400&orig_h=1800`, { method: 'POST' });
  for (const c of layout.crops) {
    await call(`/photos/${id}/crops/${c.id}?w=1800&h=600`, { method: 'PUT', body: img, headers: { 'Content-Type': 'image/jpeg' } });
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
const medium = rq.items.find((i) => i.read_title === 'Thomas the Tank Engine');
check(medium.candidates[0].source === 'claude', 'spine reading offered as a candidate');
await call(`/review/${medium.id}/resolve`, { method: 'POST', json: { action: 'accept', candidate: { ...medium.candidates[0], series: 'Thomas & Friends' } } });
const blank = rq.items.find((i) => !i.read_title);
await call(`/review/${blank.id}/resolve`, { method: 'POST', json: { action: 'deeper' } });
const cover = await call('/lookup/cover', { method: 'POST', body: img, headers: { 'Content-Type': 'image/jpeg' } });
check(cover.candidates[0].title === 'The Gruffalo', 'cover photo identified');
const deeper = await call('/review?state=deeper');
await call(`/review/${deeper.items[0].id}/resolve`, { method: 'POST', json: { action: 'accept', candidate: cover.candidates[0] } });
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
const matilda = books.find((b) => b.title === 'Matilda' && b.location?.shelf === 1);
check(matilda.location.shelf === 1 && matilda.location.bbox, 'Matilda has a location and highlight box');
await call(`/books/${matilda.copy_id}`, { method: 'PATCH', json: { notes: 'Signed copy', rating: 5, read_status: 'read' } });
const md = await call(`/books/${matilda.copy_id}`);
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

console.log('\nALL CHECKS PASSED');
