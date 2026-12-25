// Photos not sent yet, kept in this phone's own storage (IndexedDB), so that closing the app, or the
// phone closing it, doesn't lose them. A photo is kept from the moment you tap "Upload and read" until
// the server has it.
import type { ScanTarget } from './scanQueue';

export interface UnsentPhoto {
  /** Also sent to the server, which uses it to recognise a photo it already has. */
  id: string;
  /** When you tapped "Upload and read" (this phone's clock, in ms). */
  at: number;
  label: string;
  target: ScanTarget;
  file: Blob;
}

/** As stored: the photo's bytes, which every browser can keep (some have had trouble keeping files). */
type Stored = Omit<UnsentPhoto, 'file'> & { type: string; bytes: ArrayBuffer };

const STORE = 'unsent';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('home-library', 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('storage unavailable'));
    r.onblocked = () => reject(new Error('storage is busy'));
  });
}

/** One step on the store; done once it's really saved. */
async function store<T>(mode: IDBTransactionMode, step: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = step(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error ?? new Error('could not save'));
    });
  } finally {
    db.close();
  }
}

export async function keepUnsent({ file, ...rest }: UnsentPhoto): Promise<void> {
  const stored: Stored = { ...rest, type: file.type, bytes: await file.arrayBuffer() };
  await store('readwrite', (s) => s.put(stored));
}

export async function forgetUnsent(id: string): Promise<void> {
  await store('readwrite', (s) => s.delete(id));
}

export async function forgetAllUnsent(): Promise<void> {
  await store('readwrite', (s) => s.clear());
}

/** Newest first. */
export async function unsentPhotos(): Promise<UnsentPhoto[]> {
  const rows = (await store('readonly', (s) => s.getAll())) as Stored[];
  return rows.sort((a, b) => b.at - a.at).map(({ type, bytes, ...rest }) => ({ ...rest, file: new Blob([bytes], { type }) }));
}
