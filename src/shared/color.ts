// Name the dominant colour of a spine from its average RGB, so "the red one" can be found.

export const COLOR_NAMES = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown', 'black', 'white', 'grey'] as const;
export type ColorName = (typeof COLOR_NAMES)[number];

export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === R) h = ((G - B) / d + (G < B ? 6 : 0)) * 60;
  else if (max === G) h = ((B - R) / d + 2) * 60;
  else h = ((R - G) / d + 4) * 60;
  return { h, s, l };
}

export function colorName(r: number, g: number, b: number): ColorName {
  const { h, s, l } = rgbToHsl(r, g, b);
  if (l < 0.13) return 'black';
  if (l > 0.88 && s < 0.5) return 'white';
  if (s < 0.15) return l > 0.65 ? 'white' : l < 0.25 ? 'black' : 'grey';
  // Dark or muted oranges/reds read as brown.
  if (h >= 10 && h < 50 && (l < 0.4 || s < 0.45)) return 'brown';
  if (h < 12 || h >= 345) return l > 0.7 ? 'pink' : 'red';
  if (h < 40) return 'orange';
  if (h < 68) return 'yellow';
  if (h < 160) return 'green';
  if (h < 195) return 'teal';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

/** Average colour of the middle of a spine region in RGBA pixel data (ignores edges and labels' extremes). */
export function averageColor(data: Uint8ClampedArray): { r: number; g: number; b: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    // Skip near-white and near-black pixels (printed text, shadows) unless everything is like that.
    if (lum < 25 || lum > 235) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    n++;
  }
  if (n === 0) {
    for (let i = 0; i < data.length; i += 4) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
  }
  return { r: r / n, g: g / n, b: b / n };
}
