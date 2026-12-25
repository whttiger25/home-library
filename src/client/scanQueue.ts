// Background processing of scanned photos on the phone: upload -> find shelves -> crop -> upload crops.
// Lives outside React so you can keep taking photos (or switch tabs) while earlier ones upload.
import { useSyncExternalStore } from 'react';
import { api, imgUrl } from './api';
import { cropToJpeg, loadBitmap, originalAsJpeg, resizeToJpeg } from './image';

export interface ScanTarget {
  room_id: number | null;
  room_name: string;
  bookcase_id: number | null;
  bookcase_name: string;
  whole: boolean;
  shelves: number[];
  /** A wide shelf or bookcase photographed in two parts. */
  part: 'whole' | 'left' | 'right';
  description: string;
}

export const partLabel = (part: string | undefined) => (part === 'left' ? 'left part' : part === 'right' ? 'right part' : '');

export interface LocalJob {
  localId: string;
  photoId?: number;
  label: string;
  stage: 'preparing' | 'uploading' | 'layout' | 'cropping' | 'handed_off' | 'error';
  detail?: string;
  error?: string;
  qualityNote?: string;
  previewUrl?: string;
  /** Set when a photo never reached the server: sends the same photo again, so it isn't lost. */
  retry?: () => void;
}

let jobs: LocalJob[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function update(localId: string, patch: Partial<LocalJob>) {
  jobs = jobs.map((j) => (j.localId === localId ? { ...j, ...patch } : j));
  emit();
}

export function useLocalJobs(): LocalJob[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => jobs,
  );
}

/** Drop any in-progress card for a photo that has been deleted. */
export function forgetPhoto(photoId: number) {
  drop((j) => j.photoId === photoId);
}

export function dismissJob(localId: string) {
  drop((j) => j.localId === localId);
}

/** Take cards off the list, and let the browser free their photos. */
function drop(gone: (j: LocalJob) => boolean) {
  for (const j of jobs) if (gone(j) && j.previewUrl) URL.revokeObjectURL(j.previewUrl);
  jobs = jobs.filter((j) => !gone(j));
  emit();
}

interface LayoutResult {
  crops: { id: number; x: number; y: number; w: number; h: number }[];
  quality: 'good' | 'fair' | 'poor';
  quality_notes: string;
}

async function cropAndUpload(localId: string, photoId: number, bmp: ImageBitmap, workW: number, workH: number) {
  update(localId, { stage: 'layout', detail: 'Finding the shelves…' });
  const layout = await api<LayoutResult>(`/photos/${photoId}/layout?orig_w=${bmp.width}&orig_h=${bmp.height}&work_w=${workW}&work_h=${workH}`, {
    method: 'POST',
  });
  if (layout.quality !== 'good' && layout.quality_notes) update(localId, { qualityNote: layout.quality_notes });
  let done = 0;
  for (const crop of layout.crops) {
    update(localId, { stage: 'cropping', detail: `Sending shelf sections ${done + 1} of ${layout.crops.length}…` });
    const enc = await cropToJpeg(bmp, crop);
    await api(`/photos/${photoId}/crops/${crop.id}?w=${enc.width}&h=${enc.height}`, {
      method: 'PUT',
      body: enc.blob,
      headers: { 'Content-Type': 'image/jpeg' },
    });
    done++;
  }
  update(localId, { stage: 'handed_off', detail: 'Reading spines…' });
}

/** Start processing a newly taken photo. Returns immediately. */
export function startScan(file: File, target: ScanTarget) {
  const localId = crypto.randomUUID();
  const label = `${target.room_name} › ${target.bookcase_name}${target.whole ? '' : ` › shelf ${target.shelves.join(', ')}`}${target.part !== 'whole' ? ` (${partLabel(target.part)})` : ''}`;
  jobs = [{ localId, label, stage: 'preparing', detail: 'Preparing photo…', previewUrl: URL.createObjectURL(file) }, ...jobs];
  emit();

  (async () => {
    const bmp = await loadBitmap(file);
    try {
      const work = await resizeToJpeg(bmp);
      const original = await originalAsJpeg(file, bmp);
      update(localId, { stage: 'uploading', detail: 'Uploading…' });
      const form = new FormData();
      form.set('work', work.blob, 'work.jpg');
      form.set('original', original, 'original.jpg');
      form.set('width', String(work.width));
      form.set('height', String(work.height));
      form.set('room_id', target.room_id ? String(target.room_id) : '');
      form.set('room_name', target.room_name);
      form.set('bookcase_id', target.bookcase_id ? String(target.bookcase_id) : '');
      form.set('bookcase_name', target.bookcase_name);
      form.set('whole', String(target.whole));
      form.set('shelves', JSON.stringify(target.shelves));
      form.set('part', target.part);
      form.set('description', target.description);
      const { id } = await api<{ id: number }>('/photos', { method: 'POST', body: form });
      update(localId, { photoId: id });
      await cropAndUpload(localId, id, bmp, work.width, work.height);
    } finally {
      bmp.close();
    }
  })().catch((e: unknown) => {
    // Once the server has the photo, its own card offers Resume; before that, only this phone has it.
    const sent = jobs.find((j) => j.localId === localId)?.photoId != null;
    const retry = () => {
      dismissJob(localId);
      startScan(file, target);
    };
    update(localId, { stage: 'error', error: e instanceof Error ? e.message : String(e), retry: sent ? undefined : retry });
  });
}

/**
 * Continue a photo whose upload was interrupted (app closed before the shelf sections were sent).
 * The original is downloaded again so the crops keep full resolution.
 */
export function resumeScan(photoId: number, label: string) {
  if (jobs.some((j) => j.photoId === photoId && j.stage !== 'error' && j.stage !== 'handed_off')) return; // already on its way
  const localId = crypto.randomUUID();
  forgetPhoto(photoId);
  jobs = [{ localId, photoId, label, stage: 'preparing', detail: 'Downloading photo to resume…' }, ...jobs];
  emit();
  (async () => {
    const info = await api<{ photo: { width: number; height: number }; keys: { key_work: string; key_original: string | null } }>(`/photos/${photoId}`);
    const res = await fetch(imgUrl(info.keys.key_original ?? info.keys.key_work), { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Could not download the photo');
    const bmp = await loadBitmap(await res.blob());
    try {
      await api(`/photos/${photoId}/retry`, { method: 'POST' });
      await cropAndUpload(localId, photoId, bmp, info.photo.width, info.photo.height);
    } finally {
      bmp.close();
    }
  })().catch((e: unknown) => update(localId, { stage: 'error', error: e instanceof Error ? e.message : String(e) }));
}
