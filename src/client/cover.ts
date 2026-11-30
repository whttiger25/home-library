// Spotting blank covers. Some book-database "covers" are scans of an empty first page. The phone
// checks each copied cover as it loads (a 24×32 thumbnail, so it costs nothing noticeable) and
// tells the server about blank ones, which then stop being shown. The Worker can't do this
// itself: decoding images there would exceed the free plan's CPU limit.
import { isReadOnly } from './access';
import { api } from './api';

const reported = new Set<number>();
const results = new Map<string, boolean>();

/**
 * True when the image is almost entirely white: very bright on average and under 4% dark.
 * Measured on real covers: a blank scan is ~3% dark; pale covers with a title (The Big Cheese,
 * The Book With No Pictures) are 8–17% dark, so they're safely kept.
 */
export function looksBlank(pixels: Uint8ClampedArray): boolean {
  let sum = 0;
  let dark = 0;
  const n = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
    sum += lum;
    if (lum < 200) dark++;
  }
  return sum / n > 235 && dark / n < 0.04;
}

function isBlank(img: HTMLImageElement): boolean {
  const cached = results.get(img.src);
  if (cached != null) return cached;
  let blank = false;
  try {
    const c = document.createElement('canvas');
    c.width = 24;
    c.height = 32;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(img, 0, 0, c.width, c.height);
      blank = looksBlank(ctx.getImageData(0, 0, c.width, c.height).data);
    }
  } catch {
    blank = false; // unreadable (shouldn't happen for our own images): keep showing it
  }
  results.set(img.src, blank);
  return blank;
}

/**
 * Call from an <img onLoad>. Only covers copied into our storage from the databases are checked
 * (never your own cover photos). On a blank one, `onBlank` swaps in the plain tile and the server
 * is told, once, so every phone stops showing it.
 */
export function checkCover(img: HTMLImageElement, workId: number | undefined, onBlank: () => void): void {
  if (!/\/api\/img\/covers\/w/.test(img.src)) return;
  if (!isBlank(img)) return;
  onBlank();
  if (workId == null || reported.has(workId) || isReadOnly()) return;
  reported.add(workId);
  api(`/covers/${workId}/blank`, { method: 'POST' }).catch(() => reported.delete(workId));
}
