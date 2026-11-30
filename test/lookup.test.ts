import { afterEach, describe, expect, it, vi } from 'vitest';
import { isbnVariants, primaryAuthor, withoutSeriesPrefix } from '../src/shared/text';
import { findCandidates, lookupIsbn, scoreCandidate, shouldAutoAccept, takeSourceStatus } from '../src/worker/metadata';

describe('primaryAuthor', () => {
  it('takes the author out of an author/illustrator credit', () => {
    expect(primaryAuthor('Donaldson/Scheffler')).toBe('Donaldson');
    expect(primaryAuthor('Julia Donaldson & Axel Scheffler')).toBe('Julia Donaldson');
    expect(primaryAuthor('Julia Donaldson and Axel Scheffler')).toBe('Julia Donaldson');
    expect(primaryAuthor('by Mo Willems')).toBe('Mo Willems');
    expect(primaryAuthor('Eric Carle, illustrated by Eric Carle')).toBe('Eric Carle');
    expect(primaryAuthor('Roald Dahl illustrated by Quentin Blake')).toBe('Roald Dahl');
    expect(primaryAuthor('Gloria Fuertes y Pablo Amargo')).toBe('Gloria Fuertes');
    expect(primaryAuthor('Roald Dahl')).toBe('Roald Dahl');
    expect(primaryAuthor('')).toBe('');
    expect(primaryAuthor(null)).toBe('');
  });
});

describe('scoring', () => {
  const read = { title: 'The Snail and the Whale', author: 'Donaldson/Scheffler', language: 'en' };
  const book = { title: 'The Snail and the Whale', authors: ['Julia Donaldson', 'Axel Scheffler'], source: 'openlibrary' as const };
  const sticker = { title: 'Snail and the Whale Sticker Activity Book', authors: ['Julia Donaldson', 'Axel Scheffler'], source: 'openlibrary' as const };

  it('scores the real book as a clear match and spin-offs below it', () => {
    expect(scoreCandidate(read, book)).toBeGreaterThanOrEqual(0.85);
    expect(scoreCandidate(read, sticker)).toBeLessThan(scoreCandidate(read, book) - 0.2);
    expect(scoreCandidate(read, sticker)).toBeLessThan(0.85);
  });
});

describe('findCandidates (with the book databases faked)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('searches with one author name and finds the original among spin-offs', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      const u = new URL(url);
      if (u.hostname === 'openlibrary.org') {
        // Like the real catalogue: no author called "Donaldson/Scheffler"; with "Donaldson" the
        // results are mostly spin-offs, with the original 7th.
        if (u.searchParams.get('author') !== 'Donaldson') return new Response(JSON.stringify({ docs: [] }));
        const spinoffs = ['Sticker Book', 'Make and Do', 'Activity Book', 'Colouring Book', 'Puzzle Book', 'Sticker Activity Book'];
        const docs = [...spinoffs.map((s, i) => ({ key: `/works/S${i}`, title: `Snail and the Whale ${s}`, author_name: ['Julia Donaldson'] })),
          { key: '/works/OL1', title: 'The Snail and the Whale', author_name: ['Julia Donaldson', 'Axel Scheffler'], cover_i: 1 }];
        return new Response(JSON.stringify({ docs: docs.slice(0, Number(u.searchParams.get('limit'))) }));
      }
      return new Response(JSON.stringify({ items: [] }));
    });
    const c = await findCandidates({ title: 'The Snail and the Whale', author: 'Donaldson/Scheffler', language: 'en' });
    expect(urls[0]).toContain('author=Donaldson&');
    expect(c[0].title).toBe('The Snail and the Whale');
    expect(c[0].score).toBeGreaterThanOrEqual(0.85);
  });

  it('falls back to title only when the author search finds nothing', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const u = new URL(url);
      if (u.hostname === 'openlibrary.org' && !u.searchParams.get('author')) {
        return new Response(JSON.stringify({ docs: [{ key: '/works/OL2', title: 'Matilda', author_name: ['Roald Dahl'] }] }));
      }
      return new Response(JSON.stringify(u.hostname === 'openlibrary.org' ? { docs: [] } : { items: [] }));
    });
    const c = await findCandidates({ title: 'Matilda', author: 'R. Dahl/Q. Blake', language: 'en' });
    expect(c[0]?.title).toBe('Matilda');
  });
});


describe('ISBN lookup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('knows both forms of an ISBN', () => {
    expect(isbnVariants('082345410X')).toEqual(['082345410X', '9780823454105']);
    expect(isbnVariants('978-0-8234-5410-5')).toEqual(['9780823454105', '082345410X']);
    expect(isbnVariants('9791234567896')[0]).toBe('9791234567896');
    expect(isbnVariants('nope')).toEqual([]);
  });

  it('finds a book via the Open Library edition record under the other ISBN form', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/isbn/9780823454105.json'))
        return new Response(JSON.stringify({ title: 'A Party for Florine', authors: [{ key: '/authors/OL1A' }], covers: [42], publish_date: '2024', works: [{ key: '/works/OL9W' }] }));
      if (url.endsWith('/authors/OL1A.json')) return new Response(JSON.stringify({ name: 'Anne-Marie Nayberg' }));
      return new Response('not found', { status: 404 });
    });
    const [c] = await lookupIsbn('082345410X');
    expect(c).toMatchObject({ title: 'A Party for Florine', authors: ['Anne-Marie Nayberg'], isbn: '9780823454105', publish_year: 2024, ol_key: '/works/OL9W' });
  });

  it('reports when a database refuses, so the app can say why', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('googleapis.com') ? new Response('slow down', { status: 429 }) : url.includes('search.json') ? new Response(JSON.stringify({ docs: [] })) : new Response('', { status: 404 }),
    );
    takeSourceStatus();
    expect(await lookupIsbn('082345410X')).toEqual([]);
    const s = takeSourceStatus();
    expect(s['Google Books']).toMatch(/429/);
    expect(s['Open Library']).toBe('ok'); // reachable, just doesn't have it
  });
});

describe('titles with subtitles', () => {
  const read = { title: 'A More Perfect Union: The Story of Our Constitution', author: 'Maestro', language: 'en' };
  it('matches a spine that prints the subtitle to a record that stores it separately', () => {
    const gb = { title: 'A More Perfect Union', subtitle: 'The Story of Our Constitution', authors: ['Betsy Maestro', 'Giulio Maestro'], source: 'googlebooks' as const };
    expect(scoreCandidate(read, gb)).toBeGreaterThanOrEqual(0.85);
  });
  it('still rejects a different book by the same authors', () => {
    const other = { title: 'Struggle for a Continent', subtitle: 'The French and Indian Wars: 1689-1763', authors: ['Betsy Maestro'], source: 'googlebooks' as const };
    expect(scoreCandidate(read, other)).toBeLessThan(0.6);
  });
  it('does not treat a series name alone as a match for a titled book in it', () => {
    const spine = { title: 'Magic Tree House: Dinosaurs Before Dark', author: 'Osborne', language: 'en' };
    const seriesOnly = { title: 'Magic Tree House', authors: ['Mary Pope Osborne'], source: 'openlibrary' as const };
    expect(scoreCandidate(spine, seriesOnly)).toBeLessThan(0.85);
  });
});


describe('when to add a book without asking', () => {
  const turtle = { title: 'Sea Turtle in a Tangle', authors: ['Cherilyn Chin', 'Tracy Nishimura Bishop'], source: 'openlibrary' as const, score: 0.97 };
  it('accepts a medium-confidence spine when title and author both agree with the database', () => {
    expect(shouldAutoAccept('medium', { title: 'Sea Turtle in a Tangle', author: 'Chin' }, turtle)).toBe(true);
  });
  it('keeps it in review without an author on the spine, or if the author disagrees', () => {
    expect(shouldAutoAccept('medium', { title: 'Sea Turtle in a Tangle', author: '' }, turtle)).toBe(false);
    expect(shouldAutoAccept('medium', { title: 'Sea Turtle in a Tangle', author: 'Smith' }, turtle)).toBe(false);
  });
  it('keeps it in review when the title is only close', () => {
    expect(shouldAutoAccept('medium', { title: 'Sea Turtles in Tangles', author: 'Chin' }, turtle)).toBe(false);
  });
  it('never auto-adds a low-confidence reading', () => {
    expect(shouldAutoAccept('low', { title: 'Sea Turtle in a Tangle', author: 'Chin' }, turtle)).toBe(false);
  });
  it('still auto-adds confident readings with a close match', () => {
    expect(shouldAutoAccept('high', { title: 'Sea Turtle in a Tangle', author: '' }, { ...turtle, score: 0.86 })).toBe(true);
    expect(shouldAutoAccept('high', { title: 'Sea Turtle in a Tangle', author: '' }, { ...turtle, score: 0.8 })).toBe(false);
  });
});

describe('series and volume in front of the title', () => {
  it('matches a spine title to a database title that starts with the series and number', () => {
    const read = { title: 'La maldición de los elfos', author: '', language: 'es' };
    const c = { title: 'Marcus Pocus 3. La maldición de los elfos', authors: ['Pedro Mañas', 'David Sierra Listón'], source: 'openlibrary' as const };
    expect(scoreCandidate(read, c)).toBeGreaterThanOrEqual(0.85);
    expect(scoreCandidate({ title: 'Dinosaurs Before Dark', author: '' }, { title: 'Magic Tree House #1: Dinosaurs Before Dark', authors: [], source: 'openlibrary' })).toBeGreaterThanOrEqual(0.85);
  });
  it('does not match a different volume of the same series', () => {
    const read = { title: 'La maldición de los elfos', author: '', language: 'es' };
    const other = { title: 'Marcus Pocus 1. El ladrón de magia', authors: ['Pedro Mañas'], source: 'openlibrary' as const };
    expect(scoreCandidate(read, other)).toBeLessThan(0.6);
  });
  it('leaves ordinary titles with numbers alone', () => {
    expect(withoutSeriesPrefix('Matilda')).toBe(null);
    expect(withoutSeriesPrefix('Harry Potter and the Chamber of Secrets')).toBe(null);
    expect(withoutSeriesPrefix('Marcus Pocus 3. La maldición de los elfos')).toBe('La maldición de los elfos');
  });
});
