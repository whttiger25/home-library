import { afterEach, describe, expect, it, vi } from 'vitest';
import { primaryAuthor } from '../src/shared/text';
import { findCandidates, scoreCandidate } from '../src/worker/metadata';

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
