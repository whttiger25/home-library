// Checks on the deploy configuration that Cloudflare only applies at deploy time, so a mistake
// shows up as a failed test on GitHub instead of a half-finished deploy. (A day-of-week of 0 in
// the cron was accepted for a while, then rejected, which silently dropped the weekly backup.)
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** wrangler.jsonc as JSON: drop // comment lines (the file uses no block comments or // inside strings). */
const config = JSON.parse(
  readFileSync('wrangler.jsonc', 'utf8')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n'),
) as { triggers?: { crons?: string[] }; d1_databases?: { database_id: string; migrations_dir?: string }[] };

const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/** Every value a cron field allows (numbers, names, ranges, lists, steps, * and ?), or null if invalid. */
function fieldOk(field: string, min: number, max: number, names: string[] = []): boolean {
  const value = (v: string) => {
    const i = names.indexOf(v.toUpperCase());
    if (i >= 0) return true;
    return /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max;
  };
  return field.split(',').every((part) => {
    const [range, step] = part.split('/');
    if (step !== undefined && !/^\d+$/.test(step)) return false;
    if (range === '*' || range === '?') return true;
    const [a, b] = range.split('-');
    return value(a) && (b === undefined || value(b));
  });
}

/** Cloudflare's cron rules: minute 0–59, hour 0–23, day 1–31, month 1–12, day-of-week 1–7 (Sunday = 1) or SUN–SAT. */
export function cloudflareCronOk(cron: string): boolean {
  const f = cron.trim().split(/\s+/);
  return (
    f.length === 5 &&
    fieldOk(f[0], 0, 59) &&
    fieldOk(f[1], 0, 23) &&
    fieldOk(f[2], 1, 31) &&
    fieldOk(f[3], 1, 12, ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']) &&
    fieldOk(f[4], 1, 7, DAY_NAMES)
  );
}

describe('deploy configuration', () => {
  it('has a weekly schedule, written the way Cloudflare accepts it', () => {
    const crons = config.triggers?.crons ?? [];
    expect(crons.length).toBeGreaterThan(0); // the backup and cover upkeep depend on it
    for (const c of crons) expect(cloudflareCronOk(c), `cron "${c}"`).toBe(true);
  });

  it('the cron check itself catches the mistake that broke the build', () => {
    expect(cloudflareCronOk('17 9 * * 0')).toBe(false);
    expect(cloudflareCronOk('17 9 * * SUN')).toBe(true);
    expect(cloudflareCronOk('17 9 * * 1')).toBe(true);
    expect(cloudflareCronOk('17 9 * *')).toBe(false);
    expect(cloudflareCronOk('*/15 * * * MON-FRI')).toBe(true);
  });

  it('points at a real database and numbered migrations', () => {
    const db = config.d1_databases?.[0];
    expect(db?.database_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(db?.database_id).not.toMatch(/^0{8}-/); // not the placeholder
    const files = readdirSync(db?.migrations_dir ?? 'migrations').filter((f) => f.endsWith('.sql')).sort();
    files.forEach((f, i) => expect(f.startsWith(String(i + 1).padStart(4, '0') + '_'), f).toBe(true));
  });
});
