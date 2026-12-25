import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PhotoProgress } from '../../shared/types';
import { api } from '../api';
import { messageOf } from '../components/Loading';
import { deleteUnsent, dismissJob, forgetPhoto, partLabel, resumeScan, startScan, useLocalJobs, type ScanTarget } from '../scanQueue';
import { reloadCatalog } from '../catalog';
import { useLibrary } from './Library';

type Parsed = ScanTarget & { understood: boolean; question: string };

export function Scan() {
  const { data: lib, error: libError, reload } = useLibrary();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [target, setTarget] = useState<Parsed | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Free each preview once it's replaced or no longer shown.
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  function pick(f: File | undefined) {
    if (!f) return;
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setTarget(null);
    setError(null);
  }

  async function understand() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{
        room_id: number | null; room_name: string; bookcase_id: number | null; bookcase_name: string;
        whole_bookcase: boolean; shelves: number[]; part: 'whole' | 'left' | 'right'; understood: boolean; question: string;
      }>('/scan/parse', { method: 'POST', json: { description } });
      setTarget({
        room_id: r.room_id,
        room_name: r.room_name,
        bookcase_id: r.bookcase_id,
        bookcase_name: r.bookcase_name,
        whole: r.whole_bookcase || r.shelves.length === 0,
        shelves: r.shelves,
        part: r.part ?? 'whole',
        description,
        understood: r.understood,
        question: r.question,
      });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  function go() {
    if (!file || !target) return;
    startScan(file, target);
    setFile(null);
    setPreview(null);
    setTarget(null);
    setDescription('');
    setTimeout(reload, 4000);
  }

  const rooms = lib?.rooms ?? [];
  const room = rooms.find((r) => r.id === target?.room_id);

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Scan</h1>
      </header>

      <section className="card stack">
        {!file ? (
          <>
            <p className="muted">Photograph a whole bookcase or one shelf. Stand back far enough to fit it all, hold the phone level, and avoid glare.</p>
            <div className="row wrap">
              <label className="button primary big">
                Take photo
                <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => pick(e.target.files?.[0])} />
              </label>
              <label className="button">
                Choose from library
                <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
              </label>
            </div>
          </>
        ) : (
          <>
            {preview && <img className="preview" src={preview} alt="Selected photo" />}
            <label className="stack">
              <span>What does this photo show?</span>
              <textarea
                rows={2}
                placeholder="e.g. Entire bookcase #1 in Hannah’s room — or — Bookcase #1 Hannah’s room, shelf 2"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            {!target && (
              <div className="row">
                <button className="primary" disabled={!description.trim() || busy} onClick={understand}>
                  {busy ? 'Reading description…' : 'Next'}
                </button>
                <button
                  onClick={() => {
                    setFile(null);
                    setPreview(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
          </>
        )}

        {target && (
          <div className="stack confirm">
            {!target.understood && target.question && <p className="warn-text">{target.question}</p>}
            <p className="muted small">Check where this photo is from:</p>
            <label className="stack">
              <span className="small">Room</span>
              <div className="row">
                <select
                  value={target.room_id ?? 'new'}
                  onChange={(e) => {
                    const id = e.target.value === 'new' ? null : Number(e.target.value);
                    setTarget({ ...target, room_id: id, room_name: rooms.find((r) => r.id === id)?.name ?? target.room_name, bookcase_id: null });
                  }}
                >
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                  <option value="new">New room…</option>
                </select>
                {target.room_id === null && <input value={target.room_name} onChange={(e) => setTarget({ ...target, room_name: e.target.value })} />}
              </div>
            </label>
            <label className="stack">
              <span className="small">Bookcase</span>
              <div className="row">
                <select
                  value={target.bookcase_id ?? 'new'}
                  onChange={(e) => {
                    const id = e.target.value === 'new' ? null : Number(e.target.value);
                    setTarget({ ...target, bookcase_id: id, bookcase_name: room?.bookcases.find((b) => b.id === id)?.name ?? target.bookcase_name });
                  }}
                >
                  {(room?.bookcases ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                  <option value="new">New bookcase…</option>
                </select>
                {target.bookcase_id === null && <input value={target.bookcase_name} onChange={(e) => setTarget({ ...target, bookcase_name: e.target.value })} />}
              </div>
            </label>
            <div className="row wrap">
              <label className="row">
                <input type="radio" checked={target.whole} onChange={() => setTarget({ ...target, whole: true, shelves: [] })} /> Whole bookcase
              </label>
              <label className="row">
                <input type="radio" checked={!target.whole} onChange={() => setTarget({ ...target, whole: false, shelves: target.shelves.length ? target.shelves : [1] })} /> Some shelves
              </label>
            </div>
            {!target.whole && (
              <ShelfPicker
                selected={target.shelves}
                known={room?.bookcases.find((b) => b.id === target.bookcase_id)?.shelf_count ?? 0}
                onChange={(shelves) => setTarget({ ...target, shelves })}
              />
            )}
            <div className="stack">
              <span className="muted small">How much of the width is in the photo?</span>
              <div className="segmented">
                {(['whole', 'left', 'right'] as const).map((p) => (
                  <button key={p} type="button" className={target.part === p ? 'active' : ''} aria-pressed={target.part === p} onClick={() => setTarget({ ...target, part: p })}>
                    {p === 'whole' ? 'Whole width' : p === 'left' ? 'Left part' : 'Right part'}
                  </button>
                ))}
              </div>
              {target.part !== 'whole' && (
                <p className="muted small">
                  Too wide for one photo? Take the left part and the right part, letting them overlap by a few books. Books in both photos are counted once.
                </p>
              )}
            </div>
            <div className="row">
              <button className="primary" disabled={!target.room_name.trim() || !target.bookcase_name.trim() || (!target.whole && target.shelves.length === 0)} onClick={go}>
                Upload and read
              </button>
              <button onClick={() => setTarget(null)}>Back</button>
            </div>
          </div>
        )}
        {target && libError && (
          <p className="error small">
            Your rooms and bookcases couldn’t be loaded. {libError}{' '}
            <button className="link inline" onClick={reload}>
              Try again
            </button>
          </p>
        )}
        {error && <p className="error">{error}</p>}
      </section>

      <Progress />
    </div>
  );
}

/** Tap shelves on and off (no typing, so it works with any phone keyboard). 1 = top shelf. */
function ShelfPicker({ selected, known, onChange }: { selected: number[]; known: number; onChange: (s: number[]) => void }) {
  const [extra, setExtra] = useState(0);
  const count = Math.min(12, Math.max(6, known, ...selected) + extra);
  const toggle = (n: number) =>
    onChange(selected.includes(n) ? selected.filter((s) => s !== n) : [...selected, n].sort((a, b) => a - b));
  return (
    <div className="stack">
      <span className="muted small">Which shelves are in the photo? (1 = top)</span>
      <div className="shelf-picker">
        {Array.from({ length: count }, (_, i) => i + 1).map((n) => (
          <button key={n} type="button" className={selected.includes(n) ? 'on' : ''} aria-pressed={selected.includes(n)} onClick={() => toggle(n)}>
            {n}
          </button>
        ))}
        {count < 12 && (
          <button type="button" aria-label="Show more shelves" onClick={() => setExtra(extra + 1)}>
            +
          </button>
        )}
      </div>
    </div>
  );
}

function stageText(p: PhotoProgress): string {
  if (p.status === 'failed') return p.error ?? 'Failed';
  if (p.status === 'uploaded') return 'Upload interrupted before the shelves were found';
  if (p.status === 'layout_done') return `Upload interrupted (${p.crops_uploaded} of ${p.crops_total} shelf sections sent)`;
  if (p.status === 'reading' && p.stalled) return 'Reading stopped part-way. Tap Retry to carry on from there.';
  if (p.status === 'reading') {
    if (p.crops_done < p.crops_total) return `Reading spines: ${p.crops_done} of ${p.crops_total} sections done, ${p.spines} spines so far`;
    if (p.waiting) return `${p.spines} spines read. Waiting for an earlier photo of this shelf to finish, so no book is added twice.`;
    return `Looking up books: ${p.matched + p.review} of ${p.spines} done`;
  }
  return `${p.matched} books added${p.left_to_newer ? `, ${p.left_to_newer} left to a newer photo of this shelf` : ''}${p.review ? `, ${p.review} to review` : ''}${p.duplicates ? `, ${p.duplicates} already in the other part's photo` : ''}${p.error ? ` (${p.error})` : ''}`;
}

function Progress() {
  const local = useLocalJobs();
  const [photos, setPhotos] = useState<PhotoProgress[]>([]);
  const [offline, setOffline] = useState<string | null>(null); // the list couldn't be refreshed
  const [notice, setNotice] = useState<{ id: number; message: string; warn?: boolean } | null>(null); // a Retry or Delete that didn't work, or something to know about it
  const [working, setWorking] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    let lastReady = -1;
    const load = () =>
      api<{ photos: PhotoProgress[] }>('/photos?limit=15').then(
        (r) => {
          if (!alive) return;
          setPhotos(r.photos);
          setOffline(null);
          const ready = r.photos.filter((x) => x.status === 'ready').length;
          if (lastReady >= 0 && ready !== lastReady) reloadCatalog();
          lastReady = ready;
        },
        (e: unknown) => alive && setOffline(messageOf(e)), // tried again in a few seconds
      );
    load();
    const t = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  async function act(id: number, fn: () => Promise<void>) {
    setWorking(id);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setNotice({ id, message: messageOf(e) });
    } finally {
      setWorking(null);
    }
  }

  const activeLocal = local.filter((j) => j.stage !== 'handed_off' || !photos.some((p) => p.id === j.photoId));
  const handedOff = new Set(local.filter((j) => j.stage === 'handed_off').map((j) => j.photoId));
  // Still being sent from this phone: its own card above says how far it is.
  const sending = new Set(local.filter((j) => j.stage !== 'handed_off' && j.stage !== 'error').map((j) => j.photoId));

  return (
    <section className="stack">
      {(activeLocal.length > 0 || photos.length > 0) && <h2>Recent photos</h2>}
      {offline && <p className="error small">{offline} The list below may be out of date.</p>}
      {activeLocal.map((j) => (
        <div key={j.localId} className={`card row ${j.stage === 'error' ? 'top' : ''}`}>
          {j.previewUrl && <img className="thumb" src={j.previewUrl} alt="" />}
          <div className="grow">
            <strong>{j.label}</strong>
            {j.stage !== 'error' && <div className="muted small">{j.detail}</div>}
            {j.stage === 'error' && j.error && <div className="error small">{j.error}</div>}
            {j.stage === 'error' && j.retry && (
              <div className="warn-text small">{j.kept ? 'Not sent yet. The photo is kept on this phone.' : 'Not sent yet. This phone couldn’t store the photo, so keep the app open until it’s sent.'}</div>
            )}
            {j.qualityNote && <div className="warn-text small">Photo note: {j.qualityNote}</div>}
            {j.stage === 'error' && (
              <div className="row wrap" style={{ marginTop: 8 }}>
                {j.retry && (
                  <button className="primary" onClick={j.retry}>
                    Try again
                  </button>
                )}
                {j.retry ? (
                  <button className="danger" onClick={() => confirm('Delete this photo? It hasn’t been sent, and this phone has the only copy.') && deleteUnsent(j.localId)}>
                    Delete
                  </button>
                ) : (
                  <button onClick={() => dismissJob(j.localId)}>Dismiss</button>
                )}
              </div>
            )}
          </div>
        </div>
      ))}
      {photos.filter((p) => !sending.has(p.id)).map((p) => {
        const sent = p.status === 'uploaded' || p.status === 'layout_done';
        const stopped = p.status === 'reading' && !!p.stalled;
        const busy = (p.status === 'reading' && !stopped) || (sent && handedOff.has(p.id));
        const interrupted = sent && !handedOff.has(p.id);
        const retryable = p.status === 'failed' || stopped;
        return (
          <div key={p.id} className="card row wrap">
            <div className="grow">
              <strong>
                {p.room} › {p.bookcase}
                {p.part !== 'whole' && <span className="muted"> · {partLabel(p.part)}</span>}
              </strong>
              <div className={p.status === 'failed' ? 'error small' : stopped ? 'warn-text small' : 'muted small'}>
                {busy && <span className="spinner" />} {sent && !interrupted ? 'Reading spines…' : stageText(p)}
              </div>
              {notice?.id === p.id && <div className={`small ${notice.warn ? 'warn-text' : 'error'}`}>{notice.message}</div>}
            </div>
            {interrupted && <button onClick={() => resumeScan(p.id, `${p.room} › ${p.bookcase}`)}>Resume</button>}
            {(retryable || (p.status === 'ready' && p.error)) && (
              <button
                disabled={working === p.id}
                onClick={() =>
                  act(p.id, async () => {
                    const r = await api<{ next: string; note?: string }>(`/photos/${p.id}/retry`, { method: 'POST' });
                    if (r.note) setNotice({ id: p.id, message: r.note, warn: true });
                    if (r.next === 'layout') resumeScan(p.id, `${p.room} › ${p.bookcase}`);
                    else if (r.next === 'reading') setPhotos((list) => list.map((x) => (x.id === p.id ? { ...x, status: 'reading', stalled: 0, error: null } : x)));
                  })
                }
              >
                {retryable ? 'Retry' : 'Read the rest'}
              </button>
            )}
            {(interrupted || retryable) && (
              <button
                className="danger"
                disabled={working === p.id}
                onClick={() => {
                  if (!confirm('Delete this unfinished photo? (Use this if you already uploaded it again.)')) return;
                  act(p.id, async () => {
                    await api(`/photos/${p.id}`, { method: 'DELETE' });
                    forgetPhoto(p.id);
                    setPhotos((list) => list.filter((x) => x.id !== p.id));
                    reloadCatalog();
                  });
                }}
              >
                Delete
              </button>
            )}
            {p.status === 'ready' && (p.replaced > 0 || p.back > 0) && (
              <Link className="button" to={`/photos/${p.id}/changes`}>
                Changes
              </Link>
            )}
            {p.status === 'ready' && p.review > 0 && (
              <Link className="button" to="/review">
                Review
              </Link>
            )}
            {p.status === 'ready' && p.review === 0 && p.replaced === 0 && p.back === 0 && (
              <Link className="button" to={`/bookcases/${p.bookcase_id}`}>
                View
              </Link>
            )}
          </div>
        );
      })}
    </section>
  );
}
