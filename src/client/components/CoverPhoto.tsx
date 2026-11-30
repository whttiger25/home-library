// Take a photo of a book's cover and use it as the cover: camera, then a quick crop (drag a box
// round the cover, or use the whole photo), then upload. No AI involved: the app already knows
// which book it is.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Rect } from '../../shared/geometry';
import { api } from '../api';
import { reloadCatalog } from '../catalog';
import { cropToJpeg, loadBitmap } from '../image';

const COVER_MAX_EDGE = 1200;
const WHOLE: Rect = { x: 0.03, y: 0.03, w: 0.94, h: 0.94 };

export function CoverPhotoButton({ copyId, label = '📷 Cover photo', className = '', onDone }: {
  copyId: number;
  label?: string;
  className?: string;
  onDone?: (coverUrl: string) => void;
}) {
  const [bmp, setBmp] = useState<ImageBitmap | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const close = () => {
    bmp?.close();
    if (preview) URL.revokeObjectURL(preview);
    setBmp(null);
    setPreview(null);
    if (input.current) input.current.value = '';
  };

  return (
    <>
      <label className={`button ${className}`} onClick={(e) => e.stopPropagation()}>
        {label}
        <input
          ref={input}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setError(null);
            try {
              setBmp(await loadBitmap(file));
              setPreview(URL.createObjectURL(file));
            } catch {
              setError('Couldn’t open that photo.');
            }
          }}
        />
      </label>
      {error && <span className="error small">{error}</span>}
      {bmp && preview && (
        <CropDialog
          bmp={bmp}
          src={preview}
          onCancel={close}
          onUse={async (rect) => {
            const enc = await cropToJpeg(bmp, rect, COVER_MAX_EDGE, 0.88);
            const r = await api<{ cover_url: string }>(`/books/${copyId}/cover`, { method: 'POST', body: enc.blob, headers: { 'Content-Type': 'image/jpeg' } });
            close();
            reloadCatalog();
            onDone?.(r.cover_url);
          }}
        />
      )}
    </>
  );
}

/** Full-screen crop: drag a box round the cover. Starts with nearly the whole photo selected. */
function CropDialog({ bmp, src, onCancel, onUse }: { bmp: ImageBitmap; src: string; onCancel: () => void; onUse: (r: Rect) => Promise<void> }) {
  const [rect, setRect] = useState<Rect>(WHOLE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const at = (e: React.PointerEvent) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };

  return createPortal(
    <div className="viewer crop-dialog" role="dialog" aria-modal="true" aria-label="Crop the cover">
      <div className="crop-stage">
        <div
          ref={frame}
          className="crop-frame"
          style={{ aspectRatio: `${bmp.width} / ${bmp.height}`, width: `min(94vw, calc(68vh * ${bmp.width / bmp.height}))` }}
          onPointerDown={(e) => {
            frame.current!.setPointerCapture(e.pointerId);
            start.current = at(e);
          }}
          onPointerMove={(e) => {
            if (!start.current) return;
            const p = at(e);
            const s = start.current;
            if (Math.abs(p.x - s.x) < 0.02 && Math.abs(p.y - s.y) < 0.02) return; // a tap, not a drag
            setRect({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) });
          }}
          onPointerUp={() => (start.current = null)}
          onPointerCancel={() => (start.current = null)}
        >
          <img src={src} alt="Your cover photo" draggable={false} />
          <div className="crop-box" style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.w * 100}%`, height: `${rect.h * 100}%` }} />
        </div>
      </div>
      <div className="viewer-hint">Drag a box round the cover</div>
      {error && <div className="viewer-caption error">{error}</div>}
      <div className="viewer-bar">
        <button onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button onClick={() => setRect(WHOLE)} disabled={busy}>
          Whole photo
        </button>
        <button
          className="primary"
          disabled={busy || rect.w < 0.05 || rect.h < 0.05}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await onUse(rect);
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
              setBusy(false);
            }
          }}
        >
          {busy ? 'Saving…' : 'Use as cover'}
        </button>
      </div>
    </div>,
    document.body,
  );
}
