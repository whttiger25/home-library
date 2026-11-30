// The bookcase photo with a box round every spine. Tap a box to select that book; pinch,
// double-tap or the zoom button to zoom in for a more precise tap. A tap always selects (it never
// navigates), whatever the zoom level; zoomed out, it picks the nearest spine within a finger's
// width, zoomed in it must land on (or very near) the box.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Rect } from '../../shared/geometry';
import { photoUrl } from '../api';

export type MarkKind = 'ok' | 'review';
export interface Mark {
  id: number;
  box: Rect; // 0..1 of the photo
  kind: MarkKind;
}

interface View {
  s: number;
  tx: number;
  ty: number;
}

const MAX_SCALE = 8;
const FOCUS_SCALE = 3;
const TAP_SLOP = 10; // px a finger may move and still count as a tap
const DOUBLE_TAP_MS = 300;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Distance in screen px from point (px, py) to a box, 0 if inside. */
function distance(px: number, py: number, b: Rect, w: number, h: number) {
  const dx = Math.max(b.x * w - px, 0, px - (b.x + b.w) * w);
  const dy = Math.max(b.y * h - py, 0, py - (b.y + b.h) * h);
  return Math.hypot(dx, dy);
}

/** The mark a tap at content point (x, y) (in px of the unzoomed photo) means, or null. */
export function hitTest(marks: Mark[], x: number, y: number, w: number, h: number, scale: number): Mark | null {
  // A fingertip is ~40 screen px; zoomed out, accept the nearest spine within about half that.
  // Zoomed in, the spines are wide enough to hit, so a tap in a gap selects nothing.
  const tolerance = (scale >= 2 ? 4 : 18) / scale;
  let best: Mark | null = null;
  let bestD = Infinity;
  let bestCentre = Infinity;
  for (const m of marks) {
    const d = distance(x, y, m.box, w, h);
    if (d > tolerance) continue;
    // Inside two overlapping boxes: prefer the one whose centre line is closer.
    const centre = Math.abs((m.box.x + m.box.w / 2) * w - x);
    if (d < bestD || (d === bestD && centre < bestCentre)) {
      best = m;
      bestD = d;
      bestCentre = centre;
    }
  }
  return best;
}

export function ShelfPhoto({ photoId, width, height, marks, selected, focus, onSelect }: {
  photoId: number;
  width: number;
  height: number;
  marks: Mark[];
  selected: number | null;
  /** Changes when the page wants the photo to zoom to the selected spine (e.g. picked from the list). */
  focus: number;
  onSelect: (id: number | null) => void;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ s: 1, tx: 0, ty: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ view: View; mid: { x: number; y: number }; dist: number } | null>(null);
  const tap = useRef<{ x: number; y: number; t: number; moved: boolean; multi: boolean } | null>(null);
  const lastTap = useRef<{ x: number; y: number; t: number } | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  // Keep the stage size (the photo's on-screen size at 1×).
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const viewRef = useRef(view);
  viewRef.current = view;
  const sizeRef = useRef(size);
  sizeRef.current = size;

  // Stop Safari's own page zoom from taking over a pinch that starts on the photo, and zoom with a
  // trackpad pinch (ctrl + wheel) or the wheel once zoomed in. Native, non-passive listeners so
  // preventDefault works.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const stop = (e: Event) => e.preventDefault();
    const wheel = (e: WheelEvent) => {
      const v = viewRef.current;
      if (!e.ctrlKey && v.s <= 1) return; // let the page scroll
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const p = { x: e.clientX - r.left, y: e.clientY - r.top };
      const s = clamp(v.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), 1, MAX_SCALE);
      const k = s / v.s;
      setView(boundTo({ s, tx: p.x - k * (p.x - v.tx), ty: p.y - k * (p.y - v.ty) }, sizeRef.current));
    };
    el.addEventListener('gesturestart', stop);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('gesturestart', stop);
      el.removeEventListener('wheel', wheel);
    };
  }, []);

  const bound = (v: View) => boundTo(v, size);

  const zoomTo = (s: number, cx: number, cy: number) =>
    // Put content point (cx, cy) (unzoomed px) in the middle of the frame.
    setView(bound({ s, tx: size.w / 2 - s * cx, ty: size.h / 2 - s * cy }));

  // Zoom to the selected spine when asked (picked from the list).
  useEffect(() => {
    if (!focus || selected == null || !size.w) return;
    const m = marks.find((x) => x.id === selected);
    if (!m) return;
    zoomTo(Math.max(view.s, FOCUS_SCALE), (m.box.x + m.box.w / 2) * size.w, (m.box.y + m.box.h / 2) * size.h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, size.w]);

  const local = (e: React.PointerEvent) => {
    const r = stage.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const begin = () => {
    const pts = [...pointers.current.values()];
    const mid = pts.length >= 2 ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } : pts[0];
    const dist = pts.length >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    gesture.current = { view, mid, dist };
  };

  const onTap = (p: { x: number; y: number }) => {
    const cx = (p.x - view.tx) / view.s;
    const cy = (p.y - view.ty) / view.s;
    const now = Date.now();
    const prev = lastTap.current;
    if (prev && now - prev.t < DOUBLE_TAP_MS && Math.hypot(p.x - prev.x, p.y - prev.y) < 30) {
      // Double-tap: zoom in on that spot, or back out.
      lastTap.current = null;
      if (view.s > 1.5) setView({ s: 1, tx: 0, ty: 0 });
      else zoomTo(FOCUS_SCALE, cx, cy);
      return;
    }
    lastTap.current = { x: p.x, y: p.y, t: now };
    const hit = hitTest(marks, cx, cy, size.w, size.h, view.s);
    onSelect(hit ? hit.id : null);
  };

  const zoomed = view.s > 1;
  const sel = marks.find((m) => m.id === selected);

  return (
    <div className="shelf-photo">
      <div
        ref={stage}
        className={`shelf-photo-stage ${zoomed ? 'zoomed' : ''}`}
        style={{ aspectRatio: `${width} / ${height}` }}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          stage.current!.setPointerCapture(e.pointerId);
          const p = local(e);
          pointers.current.set(e.pointerId, p);
          if (pointers.current.size === 1) tap.current = { x: p.x, y: p.y, t: Date.now(), moved: false, multi: false };
          else if (tap.current) tap.current.multi = true;
          begin();
        }}
        onPointerMove={(e) => {
          if (!pointers.current.has(e.pointerId)) return;
          const p = local(e);
          pointers.current.set(e.pointerId, p);
          if (tap.current && Math.hypot(p.x - tap.current.x, p.y - tap.current.y) > TAP_SLOP) tap.current.moved = true;
          const g = gesture.current;
          if (!g) return;
          const pts = [...pointers.current.values()];
          if (pts.length >= 2 && g.dist > 0) {
            const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
            const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
            const s = clamp((g.view.s * dist) / g.dist, 1, MAX_SCALE);
            const px = (g.mid.x - g.view.tx) / g.view.s;
            const py = (g.mid.y - g.view.ty) / g.view.s;
            setView(bound({ s, tx: mid.x - s * px, ty: mid.y - s * py }));
          } else if (pts.length === 1 && g.view.s > 1) {
            setView(bound({ s: g.view.s, tx: g.view.tx + p.x - g.mid.x, ty: g.view.ty + p.y - g.mid.y }));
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
          const t = tap.current;
          tap.current = null;
          if (t && !t.moved && !t.multi && Date.now() - t.t < 600) onTap(p);
        }}
        onPointerCancel={(e) => {
          // The browser took over (e.g. scrolling the page): not a tap.
          pointers.current.delete(e.pointerId);
          gesture.current = null;
          tap.current = null;
        }}
      >
        <div
          className="shelf-photo-content"
          style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.s})`, ['--inv' as string]: 1 / view.s }}
        >
          <img src={photoUrl(photoId)} alt="Bookcase photo" draggable={false} />
          {marks.map((m) =>
            m.id === selected ? null : <div key={m.id} className={`mark ${m.kind}`} style={pct(m.box)} />,
          )}
          {sel && <div className={`mark selected ${sel.kind}`} style={pct(sel.box)} />}
        </div>
        <button
          type="button"
          className="zoom-button"
          aria-label={zoomed ? 'Zoom out' : 'Zoom in'}
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={() => {
            if (zoomed) setView({ s: 1, tx: 0, ty: 0 });
            else if (sel) zoomTo(FOCUS_SCALE, (sel.box.x + sel.box.w / 2) * size.w, (sel.box.y + sel.box.h / 2) * size.h);
            else zoomTo(FOCUS_SCALE, size.w / 2, size.h / 2);
          }}
        >
          {zoomed ? '⤡' : '⤢'}
        </button>
      </div>
    </div>
  );
}

/** Keep the photo covering the frame: no panning past its edges, no zooming out below 1×. */
function boundTo(v: View, size: { w: number; h: number }): View {
  const s = clamp(v.s, 1, MAX_SCALE);
  if (s <= 1.02) return { s: 1, tx: 0, ty: 0 };
  return { s, tx: clamp(v.tx, size.w * (1 - s), 0), ty: clamp(v.ty, size.h * (1 - s), 0) };
}

function pct(r: Rect) {
  return { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` };
}
