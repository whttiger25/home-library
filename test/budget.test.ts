// The monthly AI cap and "Reset spending", on a real SQLite database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BudgetExceededError, getBudget, resetBudget } from '../src/worker/claude';
import type { Env } from '../src/worker/env';
import { fakeD1 } from './fake-d1';

let env: Env;
const spend = (at: string, usd: number) =>
  env.DB.prepare("INSERT INTO ai_usage (at, purpose, model, input_tokens, output_tokens, cost_usd) VALUES (?, 'read_shelf', 'claude-opus-5-5', 1, 1, ?)").bind(at, usd).run();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
  env = { DB: fakeD1(), MONTHLY_ALERT_USD: '5', MONTHLY_CAP_USD: '10' } as unknown as Env;
});
afterEach(() => vi.useRealTimers());

describe('the monthly cap', () => {
  it('counts this month only', async () => {
    await spend('2026-11-30 23:00:00', 4); // last month
    await spend('2026-12-02 10:00:00', 6);
    await spend('2026-12-09 10:00:00', 4.1);
    expect(await getBudget(env)).toMatchObject({ spent: 10.1, month_spent: 10.1, cap: 10, calls: 2, reset_at: null });
  });

  it('reset: counts from $0 again from that moment, while the month total stays on record', async () => {
    await spend('2026-12-02 10:00:00', 6);
    await spend('2026-12-09 10:00:00', 4.1); // over the cap: scanning paused
    await spend('2026-12-10 12:00:00', 0.2); // logged in the same second as the reset: work from before it
    await resetBudget(env);
    let b = await getBudget(env);
    expect(b).toMatchObject({ spent: 0, calls: 0, reset_at: '2026-12-10 12:00:00' });
    expect(b.month_spent).toBeCloseTo(10.3);
    vi.setSystemTime(new Date('2026-12-11T09:00:00Z'));
    await spend('2026-12-11 09:00:00', 0.3);
    b = await getBudget(env);
    expect(b).toMatchObject({ spent: 0.3, calls: 1 });
    expect(b.month_spent).toBeCloseTo(10.6);
  });

  it('a reset from an earlier month is ignored: a new month starts the count anyway', async () => {
    vi.setSystemTime(new Date('2026-11-20T12:00:00Z'));
    await resetBudget(env);
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    await spend('2026-12-01 08:00:00', 2);
    expect(await getBudget(env)).toMatchObject({ spent: 2, month_spent: 2, reset_at: null });
  });

  it('says how to continue when the cap is reached', () => {
    expect(new BudgetExceededError(10.1, 10).message).toMatch(/Reset spending or raise the cap in Settings/);
  });
});
