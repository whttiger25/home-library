import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { ZodError } from 'zod';
import { SESSION_COOKIE, SESSION_DAYS, checkImageSignature, checkSessionToken, makeSessionToken, passwordMatches, viewerMayRequest, type Role } from './auth';
import { SPINE_PROMPT_SETTING, TASKS, isModelId, isSpinePromptId, settingKeyForTask } from '../shared/models';
import { AiNotConfiguredError, BudgetExceededError, ClaudeOutputError, getBudget, getTaskModels } from './claude';
import { all, first, getSetting, run, setSetting } from './db';
import type { Env, Job } from './env';
import { coverStatus, coverUpkeep, kickCovers, markBlank, researchMissingCovers } from './covers';
import { setGoogleBooksKey } from './metadata';
import { classifyUnclassified, failJob, handleJob, isPermanent } from './pipeline';
import { books } from './routes/books';
import { compare } from './routes/compare';
import { find } from './routes/find';
import { organize } from './routes/organize';
import { library } from './routes/library';
import { review } from './routes/review';
import { scan } from './routes/scan';

const app = new Hono<{ Bindings: Env; Variables: { role: Role } }>().basePath('/api');

app.onError((err, c) => {
  if (err instanceof ZodError) return c.json({ error: 'Invalid request', details: err.issues }, 400);
  if (err instanceof BudgetExceededError) return c.json({ error: err.message, code: 'budget' }, 402);
  if (err instanceof AiNotConfiguredError) return c.json({ error: err.message, code: 'ai_not_configured' }, 503);
  if (err instanceof ClaudeOutputError) return c.json({ error: err.message }, 502);
  console.error(err);
  return c.json({ error: err.message || 'Server error' }, 500);
});

app.get('/health', (c) => c.json({ ok: true }));

// ---------- auth ----------

const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILS = 10;

app.post('/login', async (c) => {
  const secret = c.env.SESSION_SECRET;
  const password = c.env.HOUSEHOLD_PASSWORD;
  if (!secret || !password) return c.json({ error: 'Server not configured: set SESSION_SECRET and HOUSEHOLD_PASSWORD secrets.' }, 500);
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  const since = Date.now() - LOGIN_WINDOW_MS;
  const [fails] = await all<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND at > ?', ip, since);
  if ((fails?.n ?? 0) >= LOGIN_MAX_FAILS) return c.json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);

  const body = (await c.req.json().catch(() => ({}))) as { password?: string };
  // The household password gives full access; the optional view-only password, read-only access.
  let role: Role | null = null;
  if (body.password && (await passwordMatches(secret, body.password, password))) role = 'full';
  else if (body.password && c.env.GUEST_PASSWORD && (await passwordMatches(secret, body.password, c.env.GUEST_PASSWORD))) role = 'viewer';
  if (!role) {
    await run(c.env.DB, 'INSERT INTO login_attempts (ip, at) VALUES (?, ?)', ip, Date.now());
    return c.json({ error: 'Wrong password' }, 401);
  }
  await run(c.env.DB, 'DELETE FROM login_attempts WHERE ip = ? OR at < ?', ip, since);
  setCookie(c, SESSION_COOKIE, await makeSessionToken(secret, Date.now(), role), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_DAYS * 86400,
  });
  return c.json({ ok: true });
});

app.post('/logout', (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
  return c.json({ ok: true });
});

/** Signed image URLs fetched by the Claude API (no cookie). */
app.get('/public-img/:key{.+}', async (c) => {
  const key = decodeURIComponent(c.req.param('key'));
  const ok = c.env.SESSION_SECRET && (await checkImageSignature(c.env.SESSION_SECRET, key, c.req.query('exp') ?? '', c.req.query('sig') ?? ''));
  if (!ok) return c.text('forbidden', 403);
  const obj = await c.env.PHOTOS.get(key);
  if (!obj) return c.text('not found', 404);
  return new Response(obj.body, { headers: { 'Content-Type': obj.httpMetadata?.contentType ?? 'image/jpeg' } });
});

// Everything below requires a session.
app.use('*', async (c, next) => {
  const secret = c.env.SESSION_SECRET;
  const role = secret ? await checkSessionToken(secret, getCookie(c, SESSION_COOKIE)) : null;
  if (!role) return c.json({ error: 'Not signed in' }, 401);
  if (role === 'viewer' && !viewerMayRequest(c.req.method, c.req.path)) {
    return c.json({ error: 'View-only access: sign in with the household password to make changes.', code: 'read_only' }, 403);
  }
  c.set('role', role);
  await next();
});

app.get('/me', async (c) => {
  const budget = await getBudget(c.env);
  return c.json({
    ok: true,
    role: c.get('role'),
    ai_configured: Boolean(c.env.ANTHROPIC_API_KEY),
    budget,
    models: await getTaskModels(c.env),
    spine_prompt: isSpinePromptId(await getSetting(c.env.DB, SPINE_PROMPT_SETTING)) ? await getSetting(c.env.DB, SPINE_PROMPT_SETTING) : 'standard',
    // For the Review tab's badge (the app asks every 30 s; a count is all it needs).
    review_waiting: (await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM review_items WHERE state IN ('open', 'deeper')"))?.n ?? 0,
    backup: await backupStatus(c.env),
  });
});

/** Back up the catalog now (same as the weekly job), rather than waiting for Sunday. */
app.post('/backup', async (c) => {
  await backup(c.env);
  return c.json(await backupStatus(c.env));
});

/** Photos, crops and covers for the app (session-protected). */
app.get('/img/:key{.+}', async (c) => {
  const key = decodeURIComponent(c.req.param('key'));
  if (!key.startsWith('photos/') && !key.startsWith('covers/')) return c.text('not found', 404);
  if (key.startsWith('covers/')) {
    // Cover keys are never reused (a new cover gets a new key), so the phone can keep them for good.
    const obj = await c.env.PHOTOS.get(key);
    if (!obj) return c.text('not found', 404);
    return new Response(obj.body, {
      headers: { 'Content-Type': obj.httpMetadata?.contentType ?? 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' },
    });
  }
  // The phone may keep a copy, but must check it's still current (ETag) before using it, so a
  // replaced image is never shown stale. Unchanged images cost only a tiny "304 Not Modified".
  const obj = await c.env.PHOTOS.get(key, { onlyIf: c.req.raw.headers });
  if (!obj) return c.text('not found', 404);
  const headers = { ETag: obj.httpEtag, 'Cache-Control': 'private, no-cache' };
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { headers: { ...headers, 'Content-Type': obj.httpMetadata?.contentType ?? 'image/jpeg' } });
});

/** The app found this book's copied cover to be blank. */
app.post('/covers/:workId/blank', async (c) => c.json({ ok: await markBlank(c.env, Number(c.req.param('workId'))) }));

/** How many covers are kept in our own storage, for Settings. */
app.get('/covers/status', async (c) => c.json(await coverStatus(c.env.DB)));

/** Copy any covers not copied yet (and retry unreachable ones) now, rather than waiting for the weekly job. */
/** Search the book databases again for every book still without a cover. */
app.post('/covers/search', async (c) => {
  await researchMissingCovers(c.env);
  return c.json(await coverStatus(c.env.DB));
});

app.post('/covers/copy', async (c) => {
  await run(c.env.DB, "UPDATE works SET cover_key = NULL WHERE cover_key = 'retry'");
  await kickCovers(c.env);
  return c.json(await coverStatus(c.env.DB));
});

app.get('/usage', async (c) => {
  const budget = await getBudget(c.env);
  const monthStart = new Date().toISOString().slice(0, 7) + '-01 00:00:00';
  const byPurpose = await all(
    c.env.DB,
    'SELECT purpose, model, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_usd) AS cost_usd FROM ai_usage WHERE at >= ? GROUP BY purpose, model ORDER BY cost_usd DESC',
    monthStart,
  );
  const allTime = await all<{ cost: number | null }>(c.env.DB, 'SELECT SUM(cost_usd) AS cost FROM ai_usage');
  const counts = await all(
    c.env.DB,
    `SELECT (SELECT COUNT(*) FROM copies) AS books, (SELECT COUNT(*) FROM photos) AS photos,
            (SELECT COUNT(*) FROM review_items WHERE state != 'resolved') AS review`,
  );
  return c.json({ budget, byPurpose, allTimeUsd: allTime[0]?.cost ?? 0, counts: counts[0] });
});

app.put('/settings', async (c) => {
  const body = (await c.req.json()) as { monthly_alert_usd?: number; monthly_cap_usd?: number; models?: Record<string, string>; spine_prompt?: string };
  if (body.spine_prompt !== undefined) {
    if (!isSpinePromptId(body.spine_prompt)) return c.json({ error: `Unknown spine instructions: ${body.spine_prompt}` }, 400);
    await setSetting(c.env.DB, SPINE_PROMPT_SETTING, body.spine_prompt);
  }
  for (const [task, model] of Object.entries(body.models ?? {})) {
    const t = TASKS.find((x) => x.id === task);
    if (!t || !isModelId(model)) return c.json({ error: `Unknown task or model: ${task} = ${model}` }, 400);
    await setSetting(c.env.DB, settingKeyForTask(t.id), model);
  }
  for (const k of ['monthly_alert_usd', 'monthly_cap_usd'] as const) {
    const v = body[k];
    if (v !== undefined) {
      if (typeof v !== 'number' || v < 0 || v > 500) return c.json({ error: `${k} must be between 0 and 500` }, 400);
      await setSetting(c.env.DB, k, String(v));
    }
  }
  return c.json({ ok: true });
});

app.route('/', library);
app.route('/', scan);
app.route('/', review);
app.route('/', books);
app.route('/', compare);
app.route('/', find);
app.route('/', organize);

// ---------- weekly backup (Cron Trigger) ----------

const BACKUP_TABLES = ['rooms', 'bookcases', 'shelves', 'photos', 'photo_crops', 'works', 'copies', 'placements', 'review_items', 'settings', 'ai_usage', 'comparisons', 'comparison_runs', 'plans'];
const BACKUPS_KEPT = 8;

export async function backup(env: Env): Promise<string> {
  const data: Record<string, unknown[]> = {};
  for (const t of BACKUP_TABLES) data[t] = await all(env.DB, `SELECT * FROM ${t}`);
  const key = `backups/${new Date().toISOString().slice(0, 10)}.json`;
  await env.PHOTOS.put(key, JSON.stringify({ version: 1, created_at: new Date().toISOString(), data }), {
    httpMetadata: { contentType: 'application/json' },
  });
  const listed = await env.PHOTOS.list({ prefix: 'backups/' });
  const old = listed.objects.map((o) => o.key).sort().slice(0, -BACKUPS_KEPT);
  if (old.length) await env.PHOTOS.delete(old);
  // Recorded so the app can warn when backups stop (e.g. the weekly schedule was dropped).
  await setSetting(env.DB, 'last_backup_at', new Date().toISOString());
  await setSetting(env.DB, 'last_backup_key', key);
  return key;
}

/** A backup is overdue after 8 days: the weekly job plus a day's grace. */
export const BACKUP_STALE_DAYS = 8;

/** When the last backup was made (null if never), and whether that's too long ago. */
export async function backupStatus(env: Env): Promise<{ last_at: string | null; key: string | null; stale: boolean }> {
  const last = await getSetting(env.DB, 'last_backup_at');
  const key = await getSetting(env.DB, 'last_backup_key');
  const stale = !last || Date.now() - Date.parse(last) > BACKUP_STALE_DAYS * 24 * 3600 * 1000;
  return { last_at: last, key, stale };
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    setGoogleBooksKey(env.GOOGLE_BOOKS_API_KEY);
    return app.fetch(request, env, ctx);
  },

  async queue(batch: MessageBatch<Job>, env: Env): Promise<void> {
    setGoogleBooksKey(env.GOOGLE_BOOKS_API_KEY);
    for (const msg of batch.messages) {
      try {
        await handleJob(env, msg.body);
        msg.ack();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error(`job ${msg.body.type} failed (attempt ${msg.attempts}):`, message);
        if (isPermanent(e) || msg.attempts >= 3) {
          await failJob(env, msg.body, message);
          msg.ack();
        } else {
          msg.retry({ delaySeconds: 20 * msg.attempts });
        }
      }
    }
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(backup(env).then((k) => console.log(`backup written: ${k}`)));
    ctx.waitUntil(coverUpkeep(env).catch((e) => console.error('cover upkeep failed:', e instanceof Error ? e.message : e)));
    ctx.waitUntil(classifyUnclassified(env).then((n) => n && console.log(`classifying ${n} books that were missed`)).catch((e) => console.error('classify retry failed:', e instanceof Error ? e.message : e)));
  },
} satisfies ExportedHandler<Env, Job>;
