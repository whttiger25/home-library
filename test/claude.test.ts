import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PRICES } from '../src/shared/cost';
import { MODELS, supportsServerFallback } from '../src/shared/models';
import { callClaudeDetailed } from '../src/worker/claude';
import type { Env } from '../src/worker/env';
import { fakeD1 } from './fake-d1';

/** Answer the API call with a stream that ends for the given reason. */
function answer(text: string, stop: string) {
  const sent: Record<string, unknown>[] = [];
  const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    const usage = { input_tokens: 1000, output_tokens: 1000 };
    return new Response(
      ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } }) +
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }) +
        ev('content_block_stop', { index: 0 }) +
        ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1000 } }) +
        ev('message_stop', {}),
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  });
  return sent;
}
const newEnv = () => ({ DB: fakeD1(), ANTHROPIC_API_KEY: 'test' }) as unknown as Env;
const call = (env: Env) =>
  callClaudeDetailed(env, { purpose: 'read_shelf', model: 'claude-opus-5-6', schema: z.object({ title: z.string() }), system: 's', content: [{ type: 'text', text: 'x' }] });
const logged = async (env: Env) => (await env.DB.prepare('SELECT model, cost_usd FROM ai_usage').all()).results;

afterEach(() => vi.unstubAllGlobals());

describe('models', () => {
  it('every selectable model has a price, so none is billed at the fallback rate', () => {
    for (const m of MODELS) expect(PRICES[m.id], m.id).toBeDefined();
  });
  it('the refusal fallback is on for Opus and Sonnet only', () => {
    expect(MODELS.filter((m) => !supportsServerFallback(m.id)).map((m) => m.id)).toEqual(['claude-haiku-5-5']);
  });
});

describe('callClaude', () => {
  it('asks with the schema and the refusal fallback, and logs the cost', async () => {
    const env = newEnv();
    const sent = answer('{"title":"Matilda"}', 'end_turn');
    const r = await call(env);
    expect(r.data).toEqual({ title: 'Matilda' });
    expect(sent[0]).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', output_config: { format: { type: 'json_schema', schema: { type: 'object' } } } });
    expect(await logged(env)).toEqual([{ model: 'claude-opus-5-6', cost_usd: 0.024 }]);
  });
  it.each([
    ['schema_enforcement_failed', /incomplete/],
    ['max_tokens', /ran out of output space/],
    ['refusal', /declined/],
  ])('cut-off output (%s): says why, and still counts the cost', async (stop, message) => {
    const env = newEnv();
    answer('{"title":"Mat', stop);
    await expect(call(env)).rejects.toThrow(message);
    expect(await logged(env)).toEqual([{ model: 'claude-opus-5-6', cost_usd: 0.024 }]);
  });
});
