import { useEffect, useRef, useState } from 'react';
import type { Rect } from '../../shared/geometry';
import { imgUrl, photoUrl } from '../api';
import { ZoomViewer, type ViewerImage } from './ZoomViewer';

/**
 * The bookcase photo with one spine outlined and everything else dimmed.
 * Tap to zoom in on the highlighted spine; tap again to zoom out.
 */
export function PhotoHighlight({ photoId, width, height, box, others = [] }: {
  photoId: number;
  width: number;
  height: number;
  box?: Rect | null;
  others?: Rect[];
}) {
  const [zoom, setZoom] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const factor = 3;

  useEffect(() => {
    const el = scroller.current;
    if (!el || !zoom || !box) return;
    const cx = (box.x + box.w / 2) * el.scrollWidth;
    const cy = (box.y + box.h / 2) * el.scrollHeight;
    el.scrollTo({ left: cx - el.clientWidth / 2, top: cy - el.clientHeight / 2 });
  }, [zoom, box]);

  return (
    <div className="photo-frame">
      <div
        ref={scroller}
        className="photo-scroll"
        style={{ aspectRatio: `${width} / ${height}` }}
        onClick={() => box && setZoom((z) => !z)}
      >
        <div className="photo-canvas" style={{ width: zoom ? `${factor * 100}%` : '100%', aspectRatio: `${width} / ${height}` }}>
          <img src={photoUrl(photoId)} alt="Bookcase photo" draggable={false} />
          {others.map((o, i) => (
            <div key={i} className="spine-mark" style={pct(o)} />
          ))}
          {box && <div className="spine-highlight" style={pct(box)} />}
        </div>
      </div>
      {box && <p className="hint">{zoom ? 'Tap to zoom out' : 'Tap the photo to zoom in on the book'}</p>}
    </div>
  );
}

function pct(r: Rect) {
  return { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` };
}

/** The full-resolution shelf section a spine was read from (better than the display photo for zooming). */
export interface CropSource {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  px_w: number;
  px_h: number;
}

/** Viewer image for a spine: the full-resolution shelf crop when known, else the display photo. */
export function spineViewerImage(photoId: number, width: number, height: number, box: Rect, crop?: CropSource | null, caption?: string): ViewerImage {
  if (crop && crop.px_w && crop.px_h) {
    return {
      src: imgUrl(crop.key),
      width: crop.px_w,
      height: crop.px_h,
      box: {
        x: ((box.x - crop.x) / crop.w) * crop.px_w,
        y: ((box.y - crop.y) / crop.h) * crop.px_h,
        w: (box.w / crop.w) * crop.px_w,
        h: (box.h / crop.h) * crop.px_h,
      },
      caption,
    };
  }
  return { src: photoUrl(photoId), width, height, box: { x: box.x * width, y: box.y * height, w: box.w * width, h: box.h * height }, caption };
}

/**
 * The region around one spine, cut from the photo with CSS (no server-side cropping).
 * Tap it to open the full-resolution close-up with pinch-zoom and rotate.
 */
export function SpineCrop({ photoId, width, height, box, maxHeight = 260, crop, caption }: {
  photoId: number;
  width: number;
  height: number;
  box: Rect;
  maxHeight?: number;
  crop?: CropSource | null;
  caption?: string;
}) {
  const [open, setOpen] = useState(false);
  // Pad the spine so neighbours give context; widen thin spines so the preview isn't a sliver.
  const padY = box.h * 0.06;
  const y = Math.max(0, box.y - padY);
  const h = Math.min(1 - y, box.h + 2 * padY);
  const minW = (h * height * 0.45) / width; // at least ~0.45 : 1 on screen
  const wantW = Math.max(box.w + 2 * Math.max(box.w * 1.2, 0.02), minW);
  const x = Math.max(0, Math.min(box.x + box.w / 2 - wantW / 2, 1 - wantW));
  const w = Math.min(1 - x, wantW);
  const aspect = (w * width) / (h * height);
  // Keep the photo's true aspect ratio: cap the width and shrink the height to match.
  const boxW = Math.min(150, maxHeight * aspect);
  return (
    <>
      <button
        type="button"
        className="spine-crop"
        style={{ width: boxW, height: boxW / aspect }}
        onClick={() => setOpen(true)}
        aria-label="Open a zoomable close-up of this spine"
      >
        <img
          src={photoUrl(photoId)}
          alt=""
          style={{ left: `${(-x / w) * 100}%`, top: `${(-y / h) * 100}%`, width: `${100 / w}%`, height: `${100 / h}%` }}
        />
        <span className="spine-highlight thin" style={{ left: `${((box.x - x) / w) * 100}%`, top: `${((box.y - y) / h) * 100}%`, width: `${(box.w / w) * 100}%`, height: `${(box.h / h) * 100}%` }} />
        <span className="zoom-badge" aria-hidden>
          ⤢
        </span>
      </button>
      {open && <ZoomViewer image={spineViewerImage(photoId, width, height, box, crop, caption)} onClose={() => setOpen(false)} />}
    </>
  );
}
