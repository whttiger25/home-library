import { describe, expect, it } from 'vitest';
import { hitTest, type Mark } from '../src/client/components/ShelfPhoto';

// A 400×300 px photo with three thin spines (each 8 px wide) and a gap after the second.
const W = 400;
const H = 300;
const spine = (id: number, x: number): Mark => ({ id, box: { x: x / W, y: 0.2, w: 8 / W, h: 0.5 }, kind: 'ok' });
const marks = [spine(1, 100), spine(2, 108), spine(3, 160)];

describe('tapping a spine on the bookcase photo', () => {
  it('selects the spine under the finger', () => {
    expect(hitTest(marks, 104, 150, W, H, 1)?.id).toBe(1);
    expect(hitTest(marks, 112, 150, W, H, 1)?.id).toBe(2);
  });

  it('zoomed out, a near miss still picks the nearest spine', () => {
    expect(hitTest(marks, 128, 150, W, H, 1)?.id).toBe(2); // 12 px right of spine 2
    expect(hitTest(marks, 150, 150, W, H, 1)?.id).toBe(3); // 10 px left of spine 3
    expect(hitTest(marks, 112, 50, W, H, 1)?.id).toBe(2); // just above the box
  });

  it('far from any spine selects nothing', () => {
    expect(hitTest(marks, 300, 150, W, H, 1)).toBe(null);
    expect(hitTest(marks, 112, 10, W, H, 1)).toBe(null);
  });

  it('zoomed in, a tap in a gap selects nothing', () => {
    // At 3×, 12 px of photo is 36 px on screen: clearly between books.
    expect(hitTest(marks, 128, 150, W, H, 3)).toBe(null);
    expect(hitTest(marks, 117, 150, W, H, 3)?.id).toBe(2); // 1 px outside = 3 px on screen
  });

  it('where boxes overlap, picks the one whose centre is closer', () => {
    const overlapping = [{ id: 7, box: { x: 0.25, y: 0.2, w: 0.04, h: 0.5 }, kind: 'ok' as const }, { id: 8, box: { x: 0.28, y: 0.2, w: 0.04, h: 0.5 }, kind: 'review' as const }];
    expect(hitTest(overlapping, 0.282 * W, 150, W, H, 1)?.id).toBe(7);
    expect(hitTest(overlapping, 0.288 * W, 150, W, H, 1)?.id).toBe(8);
  });
});
