/** "$5.50", "5,50" and " 5.5 " are all five and a half; anything that isn't an amount is null. */
export function parseMoney(s: string): number | null {
  const t = s.replace(/[$\s]/g, '').replace(/,(\d{1,2})$/, '.$1');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) && n >= 0 ? n : null;
}

/** A day as stored (2026-03-04), by the clock where you are rather than UTC. */
export function dayHere(d = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
