import { useEffect, useRef, useState } from 'react';
import type { Rect } from '../../shared/geometry';
import { photoUrl } from '../api';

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

/** Just the region around one spine, cut from the photo with CSS (no server-side cropping). */
export function SpineCrop({ photoId, width, height, box, maxHeight = 260 }: {
  photoId: number;
  width: number;
  height: number;
  box: Rect;
  maxHeight?: number;
}) {
  // Pad the spine so neighbours give context, and keep a sensible minimum width.
  const padX = Math.max(box.w * 1.2, 0.02);
  const padY = box.h * 0.06;
  const x = Math.max(0, box.x - padX);
  const y = Math.max(0, box.y - padY);
  const w = Math.min(1 - x, box.w + 2 * padX);
  const h = Math.min(1 - y, box.h + 2 * padY);
  const aspect = (w * width) / (h * height);
  // Keep the photo's true aspect ratio: cap the width and shrink the height to match.
  const boxW = Math.min(150, maxHeight * aspect);
  return (
    <div className="spine-crop" style={{ width: boxW, height: boxW / aspect }}>
      <img
        src={photoUrl(photoId)}
        alt="Spine"
        style={{ left: `${(-x / w) * 100}%`, top: `${(-y / h) * 100}%`, width: `${100 / w}%`, height: `${100 / h}%` }}
      />
      <div className="spine-highlight thin" style={{ left: `${((box.x - x) / w) * 100}%`, top: `${((box.y - y) / h) * 100}%`, width: `${(box.w / w) * 100}%`, height: `${(box.h / h) * 100}%` }} />
    </div>
  );
}
