// Full-screen image viewer: pinch to zoom, drag to pan, double-tap to zoom, rotate 90°.
// Opens fitted to the highlighted box. Gestures are handled here (touch-action: none) so the page
// itself never zooms.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ViewerImage {
  src: string;
  width: number; // natural pixel size of the image
  height: number;
  box?: { x: number; y: number; w: number; h: number } | null; // highlight, in image pixels
  caption?: string;
}

interface View {
  s: number;
  tx: number;
  ty: number;
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 12;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Where an image point lands after rotating the image by `deg` around its center. */
function rotatePoint(x: number, y: number, w: number, h: number, deg: number) {
  const cx = w / 2;
  const cy = h / 2;
  const r = (deg * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return { x: cx + dx * Math.cos(r) - dy * Math.sin(r), y: cy + dx * Math.sin(r) + dy * Math.cos(r) };
}

export function ZoomViewer({ image, onClose }: { image: ViewerImage; onClose: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const [rot, setRot] = useState(0);
  const [view, setView] = useState<View>({ s: 1, tx: 0, ty: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ view: View; mid: { x: number; y: number }; dist: number } | null>(null);
  const lastTap = useRef(0);
  // Where the finger went down, or null once this touch is a drag or a pinch rather than a tap.
  const tapAt = useRef<{ x: number; y: number } | null>(null);

  // Fit the highlighted box (or the whole image) to the screen.
  const fit = (deg: number) => {
    const el = stage.current;
    if (!el) return;
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    const b = image.box ?? { x: 0, y: 0, w: image.width, h: image.height };
    // Show some context around a narrow spine.
    const pad = image.box ? Math.max(b.w, b.h) * 0.08 : 0;
    const sideways = deg % 180 !== 0;
    const bw = (sideways ? b.h : b.w) + 2 * pad;
    const bh = (sideways ? b.w : b.h) + 2 * pad;
    const s = clamp(Math.min((vw * 0.92) / bw, (vh * 0.8) / bh), MIN_SCALE, MAX_SCALE);
    const c = rotatePoint(b.x + b.w / 2, b.y + b.h / 2, image.width, image.height, deg);
    setView({ s, tx: vw / 2 - s * c.x, ty: vh / 2 - s * c.y });
  };

  useLayoutEffect(() => fit(rot), [rot, image.src]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const local = (e: React.PointerEvent) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const begin = () => {
    const pts = [...pointers.current.values()];
    const mid = pts.length === 2 ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } : pts[0];
    const dist = pts.length === 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    gesture.current = { view, mid, dist };
  };

  const zoomAt = (p: { x: number; y: number }, factor: number) =>
    setView((v) => {
      const s = clamp(v.s * factor, MIN_SCALE, MAX_SCALE);
      const k = s / v.s;
      return { s, tx: p.x - k * (p.x - v.tx), ty: p.y - k * (p.y - v.ty) };
    });

  return createPortal(
    <div className="viewer" role="dialog" aria-modal="true" aria-label="Spine close-up">
      <div
        ref={stage}
        className="viewer-stage"
        onPointerDown={(e) => {
          stage.current!.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, local(e));
          tapAt.current = pointers.current.size === 1 ? local(e) : null;
          begin();
        }}
        onPointerMove={(e) => {
          if (!pointers.current.has(e.pointerId)) return;
          const at = local(e);
          pointers.current.set(e.pointerId, at);
          if (tapAt.current && Math.hypot(at.x - tapAt.current.x, at.y - tapAt.current.y) > 10) tapAt.current = null;
          const g = gesture.current;
          if (!g) return;
          const pts = [...pointers.current.values()];
          if (pts.length >= 2 && g.dist > 0) {
            const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
            const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            const s = clamp((g.view.s * dist) / g.dist, MIN_SCALE, MAX_SCALE);
            // Keep the content point under the fingers under the fingers.
            const px = (g.mid.x - g.view.tx) / g.view.s;
            const py = (g.mid.y - g.view.ty) / g.view.s;
            setView({ s, tx: mid.x - s * px, ty: mid.y - s * py });
          } else if (pts.length === 1) {
            setView({ s: g.view.s, tx: g.view.tx + pts[0].x - g.mid.x, ty: g.view.ty + pts[0].y - g.mid.y });
          }
        }}
        onPointerUp={(e) => {
          const p = local(e);
          pointers.current.delete(e.pointerId);
          if (pointers.current.size > 0) {
            begin();
            return;
          }
          gesture.current = null;
          if (!tapAt.current) {
            lastTap.current = 0; // two quick drags are not a double-tap
            return;
          }
          const now = Date.now();
          if (now - lastTap.current < 300) {
            zoomAt(p, 2.5);
            lastTap.current = 0;
          } else lastTap.current = now;
        }}
        onPointerCancel={(e) => {
          pointers.current.delete(e.pointerId);
          tapAt.current = null;
          if (pointers.current.size > 0) begin();
          else gesture.current = null;
        }}
        onWheel={(e) => zoomAt(local(e as unknown as React.PointerEvent), e.deltaY < 0 ? 1.15 : 1 / 1.15)}
      >
        <div className="viewer-content" style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.s})` }}>
          <div className="viewer-image" style={{ width: image.width, height: image.height, transform: `rotate(${rot}deg)` }}>
            <img src={image.src} alt="" draggable={false} width={image.width} height={image.height} />
            {image.box && (
              <div
                className="viewer-box"
                style={{ left: image.box.x, top: image.box.y, width: image.box.w, height: image.box.h, borderWidth: Math.max(2, 3 / view.s) }}
              />
            )}
          </div>
        </div>
      </div>
      <div className="viewer-bar">
        <button onClick={() => setRot((r) => (r + 90) % 360)} aria-label="Rotate">
          ↻ Rotate
        </button>
        <button onClick={() => fit(rot)}>Fit</button>
        <button className="primary" onClick={onClose}>
          Done
        </button>
      </div>
      {image.caption && <div className="viewer-caption">{image.caption}</div>}
      <div className="viewer-hint">Pinch to zoom · drag to move · double-tap to zoom in</div>
    </div>,
    document.body,
  );
}
