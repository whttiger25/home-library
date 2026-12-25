// The whole catalog, kept in memory on the phone (and remembered between visits) so search is instant.
import { useEffect, useSyncExternalStore } from 'react';
import { colorName, averageColor } from '../shared/color';
import type { Rect } from '../shared/geometry';
import type { CatalogBook } from '../shared/types';
import { isReadOnly } from './access';
import { api, photoUrl } from './api';

/** A newer copy seen on one bookcase while an older copy is still recorded on another. */
export interface TwoPlaces {
  copy_id: number;
  original_copy_id: number;
}

interface State {
  books: CatalogBook[];
  review: number;
  twoPlaces: TwoPlaces[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

const CACHE_KEY = 'home-library.catalog.v1';
let state: State = { books: [], review: 0, twoPlaces: [], loaded: false, loading: false, error: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

try {
  const cached = localStorage.getItem(CACHE_KEY);
  if (cached) {
    const c = JSON.parse(cached) as { books: CatalogBook[]; review: number; two_places?: TwoPlaces[] };
    state = { ...state, books: c.books, review: c.review, twoPlaces: c.two_places ?? [], loaded: true };
  }
} catch {
  /* private mode or bad cache: just load from the server */
}

let inflight: Promise<void> | null = null;
let queued: Promise<void> | null = null;
let lastLoad = 0;
let session = 0;

/**
 * Fetch the catalog again after a change. A load already under way may have read it before the
 * change was saved, so a fresh one follows it (one is enough, however many changes are waiting).
 */
export function reloadCatalog(): Promise<void> {
  if (!inflight) return load();
  queued ??= inflight.then(() => {
    queued = null;
    return load();
  });
  return queued;
}

/** Forget the catalog on this phone (signing out). */
export function clearCatalog() {
  session++;
  lastLoad = 0;
  try {
    localStorage.removeItem(CACHE_KEY);
  } catch {
    /* storage unavailable: nothing was kept */
  }
  set({ books: [], review: 0, twoPlaces: [], loaded: false, error: null });
}

function load(): Promise<void> {
  const mine = session;
  set({ loading: true, error: null });
  inflight = api<{ books: CatalogBook[]; review: number; two_places?: TwoPlaces[] }>('/catalog')
    .then((r) => {
      if (mine !== session) return; // signed out meanwhile
      lastLoad = Date.now();
      set({ books: r.books, review: r.review, twoPlaces: r.two_places ?? [], loaded: true, loading: false, error: null });
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ books: r.books, review: r.review, two_places: r.two_places ?? [] }));
      } catch {
        /* storage full or unavailable */
      }
    })
    .catch((e: unknown) => set({ loading: false, error: e instanceof Error ? e.message : String(e) }))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Catalog hook: shows the remembered copy immediately and refreshes in the background. */
export function useCatalog(): State {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
  useEffect(() => {
    if (Date.now() - lastLoad > 15_000) (inflight ?? load()).then(() => backfillSpineColors());
  }, []);
  return s;
}

// ---------------------------------------------------------------- spine colours

let coloring = false;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed'));
    img.src = src;
  });
}

/**
 * Name the colour of every spine that doesn't have one yet, by sampling the photos already on the
 * phone's screen. Free (no AI), runs quietly in the background, a few photos at a time.
 */
export async function backfillSpineColors(): Promise<void> {
  if (coloring || isReadOnly()) return;
  coloring = true;
  try {
    const { items } = await api<{ items: { id: number; photo_id: number; bbox: Rect }[] }>('/placements/needing-color');
    if (items.length === 0) return;
    const byPhoto = new Map<number, typeof items>();
    for (const it of items) byPhoto.set(it.photo_id, [...(byPhoto.get(it.photo_id) ?? []), it]);
    const results: { id: number; color: string }[] = [];
    for (const [photoId, list] of byPhoto) {
      try {
        const img = await loadImage(photoUrl(photoId));
        const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        for (const it of list) {
          // The middle of the spine: away from neighbours, shelf edges and the top/bottom labels.
          const b = it.bbox;
          const x = Math.round((b.x + b.w * 0.25) * canvas.width);
          const y = Math.round((b.y + b.h * 0.2) * canvas.height);
          const w = Math.max(1, Math.round(b.w * 0.5 * canvas.width));
          const h = Math.max(1, Math.round(b.h * 0.6 * canvas.height));
          const { r, g, b: bl } = averageColor(ctx.getImageData(x, y, w, h).data);
          results.push({ id: it.id, color: colorName(r, g, bl) });
        }
      } catch {
        /* skip a photo that fails to load */
      }
    }
    for (let i = 0; i < results.length; i += 500) {
      await api('/placements/colors', { method: 'POST', json: { items: results.slice(i, i + 500) } });
    }
    if (results.length) await reloadCatalog();
  } catch {
    /* colours are a nice-to-have; try again next time */
  } finally {
    coloring = false;
  }
}
