import { describe, expect, it } from 'vitest';
import { looksBlank } from '../src/client/cover';

describe('spotting blank covers', () => {
  // 24×32 test images: white with some dark pixels.
  const image = (darkFraction: number, white = 250) => {
    const px = new Uint8ClampedArray(24 * 32 * 4).fill(white);
    const dark = Math.round(24 * 32 * darkFraction);
    for (let i = 0; i < dark; i++) px.set([30, 30, 30], i * 4);
    return px;
  };
  it('the rule: very bright and under 4% dark (a blank scan with binding holes)', () => {
    expect(looksBlank(image(0))).toBe(true);
    expect(looksBlank(image(0.027))).toBe(true); // the real blank scan measured 2.7%
  });
  it('keeps pale covers that have a title on them', () => {
    expect(looksBlank(image(0.079, 235))).toBe(false); // The Big Cheese: 7.9% dark
    expect(looksBlank(image(0.168))).toBe(false); // The Book With No Pictures: 16.8%
    expect(looksBlank(image(0.5, 120))).toBe(false); // an ordinary cover
  });
});
