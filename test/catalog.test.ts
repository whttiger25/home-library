// Matching spines against your own catalog first, so rescanned books (including ones identified
// by hand that no database has) reconnect to the entry you already have.
import { beforeEach, describe, expect, it } from 'vitest';
import { findOrCreateWork } from '../src/worker/books';
import { catalogAutoMatch, catalogCandidates } from '../src/worker/catalog';
import { fakeD1 } from './fake-d1';

let db: D1Database;
const work = async (title: string, authors: string[] = [], extra: Record<string, unknown> = {}) =>
  (await findOrCreateWork(db, { title, authors, source: 'manual', ...extra })).id;

beforeEach(() => {
  db = fakeD1();
});

describe('matching a spine to your own catalog', () => {
  it('finds a book you identified by hand, even with a slightly different spelling and an author on the spine', async () => {
    const id = await work('Frida, Pavo Real y yo'); // entered by hand, no author
    const read = { title: 'Frida, pavo real y yo', author: 'Alexandra Wilson' };
    const mine = await catalogCandidates(db, read);
    expect(mine[0]).toMatchObject({ work_id: id, source: 'catalog' });
    expect(catalogAutoMatch('medium', read, mine)?.work_id).toBe(id);
  });

  it('links when the spine shows no author but the catalog entry has one', async () => {
    const id = await work('Sea Turtle in a Tangle', ['Cherilyn Chin']);
    const read = { title: 'Sea Turtle in a Tangle', author: '' };
    expect(catalogAutoMatch('high', read, await catalogCandidates(db, read))?.work_id).toBe(id);
  });

  it('does not link when the author on the spine disagrees', async () => {
    await work('Matilda', ['Roald Dahl']);
    const read = { title: 'Matilda', author: 'Someone Else' };
    const mine = await catalogCandidates(db, read);
    expect(mine.length).toBe(1); // still offered on the review card…
    expect(catalogAutoMatch('high', read, mine)).toBe(null); // …but not linked without asking
  });

  it('does not guess between two different books with the same title', async () => {
    await work('Wish', ['Chris Saunders']);
    await work('Wish', ['Barbara O’Connor']);
    const read = { title: 'Wish', author: '' };
    expect(catalogAutoMatch('high', read, await catalogCandidates(db, read))).toBe(null);
    // With the author on the spine it can tell them apart.
    const withAuthor = { title: 'Wish', author: 'Saunders' };
    expect(catalogAutoMatch('high', withAuthor, await catalogCandidates(db, withAuthor))?.title).toBe('Wish');
  });

  it('never links a hard-to-read spine, or a different title', async () => {
    await work('La maldición de los elfos', ['Pedro Mañas']);
    const read = { title: 'La maldición de los elfos', author: '' };
    expect(catalogAutoMatch('low', read, await catalogCandidates(db, read))).toBe(null);
    const other = { title: 'El ladrón de magia', author: 'Pedro Mañas' };
    expect(catalogAutoMatch('high', other, await catalogCandidates(db, other))).toBe(null);
  });
});

describe('the duplicate check when one side has no author', () => {
  it('treats a spine without an author as the same book as your entry with one, and the other way round', async () => {
    const withAuthor = await work('Hemma hos mig', ['Anna Höglund']);
    expect(await work('Hemma hos mig')).toBe(withAuthor);
    const noAuthor = await work('The Book of Lost Things');
    expect(await work('The Book of Lost Things', ['John Connolly'])).toBe(noAuthor);
  });

  it('keeps different authors apart', async () => {
    const a = await work('Wish', ['Chris Saunders']);
    expect(await work('Wish', ['Barbara O’Connor'])).not.toBe(a);
  });

  it('leaves database records to their own identity (they carry an Open Library or Google id)', async () => {
    const mine = await work('Holes', ['Louis Sachar']); // hand-entered
    // A database record without an author doesn't borrow the hand-entered book's identity by title alone.
    expect(await work('Holes', [], { ol_key: '/works/OL1W', source: 'openlibrary' })).not.toBe(mine);
  });
});
