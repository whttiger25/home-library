// A stand-in for the Claude Messages API for local end-to-end tests (no API key, no cost).
// Returns canned structured outputs based on which prompt it receives.
// Usage: node test/e2e/mock-claude.mjs  (listens on :4010)
import http from 'node:http';

let calls = 0;

function reply(body) {
  const system = typeof body.system === 'string' ? body.system : JSON.stringify(body.system);
  const content = body.messages?.[0]?.content ?? [];
  const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const dims = /(\d+) x (\d+) pixels/.exec(text);
  const W = dims ? Number(dims[1]) : 1000;
  const H = dims ? Number(dims[2]) : 1000;

  if (system.includes('turn a short description')) {
    const shelf = /shelf (\d+)/i.exec(text);
    const desc = /Description: (.*)$/m.exec(text)?.[1] ?? '';
    const caseNo = /bookcase #?(\d+)/i.exec(desc)?.[1] ?? '1';
    const room = /living room/i.test(desc) ? 'Living room' : "Hannah's room";
    // Reuse existing ids, as the real model is asked to.
    const lib = JSON.parse(/\n(\[.*\])\n/s.exec(text)?.[1] ?? '[]');
    const r = lib.find((x) => x.name === room);
    const b = r?.bookcases.find((x) => x.name === `Bookcase #${caseNo}`);
    return {
      room_id: r?.id ?? null, room_name: room, bookcase_id: b?.id ?? null, bookcase_name: `Bookcase #${caseNo}`,
      whole_bookcase: !shelf, shelves: shelf ? [Number(shelf[1])] : [], understood: true, question: '',
      part: /left/i.test(desc) ? 'left' : /right/i.test(desc) ? 'right' : 'whole',
    };
  }
  if (system.includes('analyze photos of bookcases')) {
    const one = /only shelf/.test(text);
    const rows = one ? [[0.1, 0.9]] : [[0.05, 0.45], [0.55, 0.95]];
    return {
      photo_quality: 'fair',
      quality_notes: 'slight glare on the right',
      shelves: rows.map(([a, b]) => ({ x0: 0.03 * W, y0: a * H, x1: 0.97 * W, y1: b * H, approx_books: 5, notes: '' })),
    };
  }
  if (system.includes('read book spines')) {
    const w = W / 6;
    // Like the real thing: with the standard instructions, outlines spill over the neighbours;
    // with the tighter-outline instructions they sit on one spine each.
    const loose = !system.includes('Outlines matter');
    const spine = (i, o) => ({
      x: loose ? Math.max(0, i * w - 0.6 * w) : i * w + 5, // loose: each outline covers over half of each neighbour
      y: 0.05 * H,
      w: loose ? 2.2 * w : w - 10,
      h: 0.9 * H,
      is_book: true, series: '', language: 'en', notes: '', ...o,
    });
    // Split-shelf tests: crops 1777 px wide are a left part, 1778 px a right part; they share two books.
    if (W === 1777 || W === 1778) {
      const titles = W === 1777 ? ['Matilda', 'The BFG', 'The Twits', 'Wonder', 'Holes'] : ['Wonder', 'Holes', 'Coraline', 'Stig of the Dump'];
      return { spines: titles.map((t, i) => spine(i, { spine_text: t.toUpperCase(), title: t, author: '', confidence: 'high' })) };
    }
    // Each model reads a little differently, so comparisons have something to show:
    // Haiku misreads Matilda (confidently) and misses Spot; Sonnet is unsure about Spot.
    const haiku = body.model === 'claude-haiku-5-5';
    const sonnet = body.model.startsWith('claude-sonnet');
    return {
      spines: [
        spine(0, { spine_text: 'MATILDA ROALD DAHL', title: haiku ? 'Matlock' : 'Matilda', author: 'Roald Dahl', confidence: 'high' }),
        ...(haiku ? [] : [spine(1, { spine_text: '¿DÓNDE ESTÁ SPOT? ERIC HILL', title: '¿Dónde está Spot?', author: 'Eric Hill', language: 'es', confidence: sonnet ? 'medium' : 'high' })]),
        // A 1799 px wide shelf crop is the same shelf with Thomas taken away (for rescan tests).
        ...(W === 1799 ? [] : [spine(2, { spine_text: 'THOMAS', title: 'Thomas the Tank Engine', author: '', series: 'Thomas & Friends', confidence: 'medium' })]),
        spine(3, { spine_text: '', title: '', author: '', confidence: 'low', notes: 'spine blank' }),
        spine(4, { spine_text: '', title: '', author: '', confidence: 'high', is_book: false, notes: 'storage box' }),
      ],
    };
  }
  if (system.includes('identify a book from a photo')) {
    return { title: 'The Gruffalo', subtitle: '', authors: ['Julia Donaldson'], series: '', isbn: '', language: 'en', age_label: '', confidence: 'high' };
  }
  if (system.includes('plan how a family should arrange')) {
    const lib = JSON.parse(text.slice(text.indexOf('Library (JSON):') + 'Library (JSON):'.length));
    const cases = lib.bookcases.map((b) => b.id);
    const sec = (label, filter, sort, bookcase_ids = [], low = false) => ({
      label, sort, bookcase_ids, low_shelves_first: low,
      filter: { languages: null, age_bands: null, fiction: null, genres_any: null, themes_any: null, keywords_any: null, series_only: null, ...filter },
    });
    return {
      schemes: [
        {
          name: 'Spanish first, then by title', summary: 'Spanish books together at the top, then everything by title.', tradeoffs: 'Easy to find by title; ignores age.',
          sections: [sec('Español', { languages: ['es'] }, ['series', 'title'], cases.slice(0, 1)), sec('Everything by title', {}, ['title'])],
        },
        {
          name: 'By series', summary: 'Series together, low shelves first.', tradeoffs: 'Great for series; mixes languages.',
          sections: [sec('Series', { series_only: true }, ['series'], [], true), sec('Picture books', { age_bands: ['picture'] }, ['author'])],
        },
      ],
    };
  }
  if (system.includes('find books in their own home library')) {
    // Return every catalog line that mentions a word from the question.
    const q = /Question: (.*)$/m.exec(text)?.[1] ?? '';
    const words = q.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    const lines = text.split('\n').filter((l) => l.startsWith('#'));
    const hits = lines.filter((l) => words.some((w) => l.toLowerCase().includes(w)));
    return {
      answer: hits.length ? `I found ${hits.length} matching book(s).` : 'Nothing in the catalog fits that.',
      matches: hits.slice(0, 12).map((l) => ({ copy_id: Number(/^#(\d+)/.exec(l)[1]), why: 'mentions ' + words.join(', ') })),
    };
  }
  if (system.includes('classify books')) {
    const ids = [...text.matchAll(/"id":(\d+)/g)].map((m) => Number(m[1]));
    return {
      books: ids.map((id) => ({
        id, language: 'en', genre: 'picture book', fiction: true, themes: ['friendship'], age_band: 'picture',
        age_reason: 'Picture book for young children', size_class: 'picture', series: '', series_index: null,
      })),
    };
  }
  throw new Error('unknown prompt: ' + system.slice(0, 80));
}

http
  .createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        const body = JSON.parse(raw);
        // Like the real API: Haiku 5.5 has no server-side refusal fallback.
        if (body.model === 'claude-haiku-5-5' && body.fallbacks !== undefined) throw new Error('fallbacks not supported on claude-haiku-5-5');
        const out = reply(body);
        console.log(`[mock-claude] model=${body.model} fallbacks=${JSON.stringify(body.fallbacks ?? null)}`);
        calls++;
        const msg = {
          id: `msg_mock_${calls}`,
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [{ type: 'text', text: JSON.stringify(out) }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 3000, output_tokens: 600, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        };
        if (body.stream) {
          // Server-sent events, as the real API streams them.
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
          const text = msg.content[0].text;
          send('message_start', { message: { ...msg, content: [], stop_reason: null, usage: { ...msg.usage, output_tokens: 1 } } });
          send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
          for (let i = 0; i < text.length; i += 200) send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 200) } });
          send('content_block_stop', { index: 0 });
          send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: msg.usage.output_tokens } });
          send('message_stop', {});
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(msg));
        }
        console.log(`[mock-claude] ${req.url} -> ok (${calls})`);
      } catch (e) {
        console.error('[mock-claude] error', e);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: String(e) } }));
      }
    });
  })
  .listen(4010, () => console.log('[mock-claude] listening on :4010'));
