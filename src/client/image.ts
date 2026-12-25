// In-browser image work: resizing and cropping happen on the phone, so the Worker never decodes images.
import { MAX_VISION_EDGE, type Rect } from '../shared/geometry';

export async function loadBitmap(src: Blob): Promise<ImageBitmap> {
  // 'from-image' applies the EXIF rotation that iPhone photos rely on.
  return createImageBitmap(src, { imageOrientation: 'from-image' });
}

function canvasFor(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/jpeg', quality),
  );
}

export interface Encoded {
  blob: Blob;
  width: number;
  height: number;
}

/** Scale down (never up) so the long edge is at most maxEdge, and encode as JPEG. */
export async function resizeToJpeg(bmp: ImageBitmap, maxEdge = MAX_VISION_EDGE, quality = 0.88): Promise<Encoded> {
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const c = canvasFor(w, h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  return { blob: await toJpeg(c, quality), width: w, height: h };
}

/** Crop a normalized rectangle out of the full-resolution bitmap. */
export async function cropToJpeg(bmp: ImageBitmap, r: Rect, maxEdge = MAX_VISION_EDGE, quality = 0.9): Promise<Encoded> {
  const sx = Math.round(r.x * bmp.width);
  const sy = Math.round(r.y * bmp.height);
  const sw = Math.max(1, Math.round(r.w * bmp.width));
  const sh = Math.max(1, Math.round(r.h * bmp.height));
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const w = Math.round(sw * scale);
  const h = Math.round(sh * scale);
  const c = canvasFor(w, h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
  return { blob: await toJpeg(c, quality), width: w, height: h };
}

/** The most pixels an iPhone will draw at once; a bigger canvas comes out empty. */
const MAX_CANVAS_PIXELS = 4096 * 4096;

/** The longest edge to use so a width × height image stays within what the phone can draw. */
export function drawableEdge(width: number, height: number): number {
  return Math.floor(Math.max(width, height) * Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / (width * height))));
}

/** JPEG of the original (HEIC/PNG are re-encoded, as large as the phone can draw; JPEG is kept as-is). */
export async function originalAsJpeg(file: Blob, bmp: ImageBitmap): Promise<Blob> {
  if (file.type === 'image/jpeg') return file;
  return (await resizeToJpeg(bmp, drawableEdge(bmp.width, bmp.height), 0.92)).blob;
}
