/** "$5.50", "5,50" and " 5.5 " are all five and a half; anything that isn't an amount is null. */
export function parseMoney(s: string): number | null {
  const t = s.replace(/[$\s]/g, '').replace(/,(\d{1,2})$/, '.$1');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) && n >= 0 ? n : null;
}
