// Pure geometry helpers shared by the browser (cropping) and the Worker (mapping results back).
// All rectangles are normalized to the full photo: 0..1 on both axes.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ShelfRegion extends Rect {
  idx: number; // shelf index on the bookcase, 1 = top
}

export interface CropPlan extends Rect {
  shelf_idx: number;
  seg: number;
  own_x0: number; // this crop is responsible for spines whose center x falls in [own_x0, own_x1)
  own_x1: number;
}

/** Claude's high-resolution vision limit: images up to this long edge are read at full detail. */
export const MAX_VISION_EDGE = 2576;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Plan crops for each shelf so every crop can be sent to Claude without being downscaled.
 * A wide shelf is split into overlapping segments; each segment "owns" the middle part of
 * its overlap so a spine sitting in the overlap is counted once.
 */
export function planCrops(
  shelves: ShelfRegion[],
  imgW: number,
  imgH: number,
  opts: { maxEdge?: number; padY?: number; overlap?: number; maxSegments?: number } = {},
): CropPlan[] {
  const maxEdge = opts.maxEdge ?? MAX_VISION_EDGE;
  const padY = opts.padY ?? 0.015;
  const overlap = opts.overlap ?? 0.06; // fraction of the shelf width shared by neighbours
  const maxSegments = opts.maxSegments ?? 4;
  const plans: CropPlan[] = [];

  for (const s of shelves) {
    const y0 = clamp01(s.y - padY);
    const y1 = clamp01(s.y + s.h + padY);
    const x0 = clamp01(s.x);
    const x1 = clamp01(s.x + s.w);
    const widthPx = (x1 - x0) * imgW;
    const heightPx = (y1 - y0) * imgH;
    if (widthPx <= 0 || heightPx <= 0) continue;

    const ov = overlap * (x1 - x0); // normalized overlap width
    let n = 1;
    // Segment width (normalized) for n segments sharing n-1 overlaps.
    const segW = (k: number) => ((x1 - x0) + (k - 1) * ov) / k;
    while (n < maxSegments && Math.max(segW(n) * imgW, heightPx) > maxEdge) n++;

    const w = segW(n);
    for (let i = 0; i < n; i++) {
      const sx = x0 + i * (w - ov);
      const ex = i === n - 1 ? x1 : sx + w;
      plans.push({
        shelf_idx: s.idx,
        seg: i,
        x: sx,
        y: y0,
        w: ex - sx,
        h: y1 - y0,
        own_x0: i === 0 ? x0 : sx + ov / 2,
        own_x1: i === n - 1 ? x1 + 1e-9 : ex - ov / 2,
      });
    }
  }
  return plans;
}

/** Map a box in crop pixel coordinates to a box normalized to the whole photo. */
export function cropBoxToPhoto(
  box: { x: number; y: number; w: number; h: number },
  crop: Rect,
  cropPxW: number,
  cropPxH: number,
): Rect {
  return {
    x: crop.x + (box.x / cropPxW) * crop.w,
    y: crop.y + (box.y / cropPxH) * crop.h,
    w: (box.w / cropPxW) * crop.w,
    h: (box.h / cropPxH) * crop.h,
  };
}

export function ownsBox(box: Rect, crop: { own_x0: number; own_x1: number }): boolean {
  const cx = box.x + box.w / 2;
  return cx >= crop.own_x0 && cx < crop.own_x1;
}

/** Order boxes left to right by center; returns 1-based positions in the input order. */
export function positionsLeftToRight(boxes: Rect[]): number[] {
  const order = boxes
    .map((b, i) => ({ i, cx: b.x + b.w / 2 }))
    .sort((a, b) => a.cx - b.cx);
  const pos = new Array<number>(boxes.length);
  order.forEach((o, rank) => (pos[o.i] = rank + 1));
  return pos;
}

/** Convert a layout result in work-image pixels to normalized shelf regions. */
export function normalizeShelves(
  shelves: { x0: number; y0: number; x1: number; y1: number }[],
  imgW: number,
  imgH: number,
  shelfIndexes: number[],
): ShelfRegion[] {
  const sorted = [...shelves].sort((a, b) => a.y0 - b.y0);
  return sorted.map((s, i) => ({
    idx: shelfIndexes[i] ?? (shelfIndexes.length ? shelfIndexes[shelfIndexes.length - 1] + (i - shelfIndexes.length + 1) : i + 1),
    x: clamp01(Math.min(s.x0, s.x1) / imgW),
    y: clamp01(Math.min(s.y0, s.y1) / imgH),
    w: clamp01(Math.abs(s.x1 - s.x0) / imgW),
    h: clamp01(Math.abs(s.y1 - s.y0) / imgH),
  }));
}
