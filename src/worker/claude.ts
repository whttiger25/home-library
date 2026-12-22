// One place for every Claude API call: budget check, structured output, usage logging.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { costUsd } from '../shared/cost';
import { TASKS, isModelId, settingKeyForTask, supportsServerFallback, type ModelId, type TaskId } from '../shared/models';
import { signedImageUrl } from './auth';
import { all, getSetting, run, setSetting } from './db';
import type { Env } from './env';

export class AiNotConfiguredError extends Error {
  constructor() {
    super('Claude API key is not set. Run: npx wrangler secret put ANTHROPIC_API_KEY');
  }
}

export class BudgetExceededError extends Error {
  constructor(spent: number, cap: number) {
    super(`Monthly AI budget reached ($${spent.toFixed(2)} of $${cap.toFixed(2)}). Reset spending or raise the cap in Settings to continue.`);
  }
}

export class ClaudeOutputError extends Error {}

export interface Budget {
  /** Counted against the cap: this month, or since a reset this month. */
  spent: number;
  alert: number;
  cap: number;
  calls: number;
  /** Everything this month, reset or not (what the Anthropic bill shows). */
  month_spent: number;
  /** When spending was last reset, if that was this month. */
  reset_at: string | null;
}

export async function getBudget(env: Env): Promise<Budget> {
  const monthStart = new Date().toISOString().slice(0, 7) + '-01 00:00:00';
  // "Reset spending" starts the count again from that moment; a new month starts it anyway.
  const resetSetting = await getSetting(env.DB, BUDGET_RESET_SETTING);
  const resetAt = resetSetting && resetSetting > monthStart ? resetSetting : null;
  const from = resetAt ?? monthStart;
  // After a reset, only calls logged strictly after it count (one logged in the same second
  // belongs to work done before the reset).
  const after = resetAt ? '>' : '>=';
  const [row] = await all<{ month: number | null; since: number | null; calls: number | null }>(
    env.DB,
    `SELECT SUM(cost_usd) AS month, SUM(CASE WHEN at ${after} ? THEN cost_usd ELSE 0 END) AS since, SUM(at ${after} ?) AS calls FROM ai_usage WHERE at >= ?`,
    from,
    from,
    monthStart,
  );
  const alert = Number((await getSetting(env.DB, 'monthly_alert_usd')) ?? env.MONTHLY_ALERT_USD ?? 5);
  const cap = Number((await getSetting(env.DB, 'monthly_cap_usd')) ?? env.MONTHLY_CAP_USD ?? 10);
  return { spent: row?.since ?? 0, calls: row?.calls ?? 0, alert, cap, month_spent: row?.month ?? 0, reset_at: resetAt };
}

/** Settings key: when AI spending was last reset (same format as ai_usage.at). */
export const BUDGET_RESET_SETTING = 'budget_reset_at';

/** "Reset spending": the cap counts from $0 again from now. Spending so far stays on record. */
export async function resetBudget(env: Env): Promise<void> {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19); // like ai_usage.at: 2026-12-01 22:47:43
  await setSetting(env.DB, BUDGET_RESET_SETTING, now);
}

/** The model configured for each task: Settings overrides, else the defaults in shared/models.ts. */
export async function getTaskModels(env: Env): Promise<Record<TaskId, ModelId>> {
  const rows = await all<{ key: string; value: string }>(env.DB, "SELECT key, value FROM settings WHERE key LIKE 'model.%'");
  const saved = new Map(rows.map((r) => [r.key, r.value]));
  return Object.fromEntries(
    TASKS.map((t) => {
      const v = saved.get(settingKeyForTask(t.id));
      return [t.id, isModelId(v) ? v : t.default];
    }),
  ) as Record<TaskId, ModelId>;
}

export type ContentBlock = Anthropic.Beta.Messages.BetaContentBlockParam;

/**
 * An image block for an R2 object. In production Claude fetches a short-lived signed URL
 * (keeps Worker CPU low); locally, where Claude cannot reach localhost, we inline base64.
 */
export async function imageBlock(env: Env, baseUrl: string, key: string): Promise<ContentBlock> {
  const isLocal = /localhost|127\.0\.0\.1|^http:/.test(baseUrl);
  if (!isLocal && env.SESSION_SECRET) {
    return { type: 'image', source: { type: 'url', url: await signedImageUrl(env.SESSION_SECRET, baseUrl, key) } };
  }
  const obj = await env.PHOTOS.get(key);
  if (!obj) throw new Error(`image not found: ${key}`);
  const bytes = new Uint8Array(await obj.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: btoa(bin) } };
}

export interface ClaudeCallOptions<S extends z.ZodType> {
  purpose: TaskId;
  /** Force a specific model (e.g. for model comparisons); otherwise the task's configured model. */
  model?: ModelId;
  /** Label for the usage log, if different from the purpose (e.g. comparison runs). */
  usageLabel?: string;
  schema: S;
  system: string;
  content: ContentBlock[];
  effort?: 'low' | 'medium' | 'high';
  maxTokens?: number;
}

export interface ClaudeCallResult<T> {
  data: T;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  ms: number;
}

export async function callClaude<S extends z.ZodType>(env: Env, opts: ClaudeCallOptions<S>): Promise<z.infer<S>> {
  return (await callClaudeDetailed(env, opts)).data;
}

/** Same as callClaude, but also reports the model that answered, tokens, cost and time taken. */
export async function callClaudeDetailed<S extends z.ZodType>(env: Env, opts: ClaudeCallOptions<S>): Promise<ClaudeCallResult<z.infer<S>>> {
  if (!env.ANTHROPIC_API_KEY) throw new AiNotConfiguredError();
  const budget = await getBudget(env);
  if (budget.spent >= budget.cap) throw new BudgetExceededError(budget.spent, budget.cap);

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}) });
  const model = opts.model ?? (await getTaskModels(env))[opts.purpose];
  // Only the schema, not the SDK's parser: that throws on cut-off output before we can log the
  // cost or see why Claude stopped. The output is parsed and checked below instead.
  const { type, schema } = betaZodOutputFormat(opts.schema);
  const started = Date.now();
  // Streaming keeps long requests (large max_tokens) within the SDK's HTTP timeout rules.
  const stream = client.beta.messages.stream({
    model,
    max_tokens: opts.maxTokens ?? 16000,
    // Server-side fallback (Opus/Sonnet only): if a safety classifier declines a request,
    // the API retries it on a suitable fallback model inside the same call.
    ...(supportsServerFallback(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    system: opts.system,
    messages: [{ role: 'user', content: opts.content }],
    output_config: { effort: opts.effort ?? 'medium', format: { type, schema } },
  });
  const response = await stream.finalMessage();
  const ms = Date.now() - started;

  const served = response.model || model;
  const cost = costUsd(served, response.usage);
  await run(
    env.DB,
    'INSERT INTO ai_usage (purpose, model, input_tokens, output_tokens, cache_read_tokens, cost_usd) VALUES (?, ?, ?, ?, ?, ?)',
    opts.usageLabel ?? opts.purpose,
    served,
    response.usage.input_tokens,
    response.usage.output_tokens,
    response.usage.cache_read_input_tokens ?? 0,
    cost,
  );

  if (response.stop_reason === 'refusal') throw new ClaudeOutputError(`Claude declined the ${opts.purpose} request`);
  if (response.stop_reason === 'max_tokens') throw new ClaudeOutputError(`Claude ran out of output space during ${opts.purpose}`);
  // Opus 5.6 and Sonnet 5.6 can stop this way (not in the SDK's types yet). Trying again can work.
  if ((response.stop_reason as string) === 'schema_enforcement_failed') throw new ClaudeOutputError(`Claude's ${opts.purpose} answer came back incomplete. Please try again.`);
  const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ClaudeOutputError(`Claude returned invalid JSON for ${opts.purpose}`);
  }
  const parsed = opts.schema.safeParse(json);
  if (!parsed.success) throw new ClaudeOutputError(`Claude's ${opts.purpose} output didn't match the expected shape`);
  return {
    data: parsed.data as z.infer<S>,
    model: served,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    costUsd: cost,
    ms,
  };
}
