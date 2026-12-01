// Review queue: one uncertain spine at a time, with one-tap fixes and a "deeper look" pile for fallbacks.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Rect } from '../../shared/geometry';
import type { Candidate } from '../../shared/types';
import { LANGUAGES } from '../../shared/types';
import { api } from '../api';
import { reloadCatalog } from '../catalog';
import { CandidateList, FallbackPanel } from '../components/Lookup';
import { CoverPhotoButton } from '../components/CoverPhoto';
import { SpineCrop, type CropSource } from '../components/Photo';

interface Item {
  id: number;
  placement_id: number;
  reason: string;
  candidates: Candidate[];
  state: string;
  bbox: Rect | null;
  read_title: string | null;
  read_author: string | null;
  spine_text: string | null;
  /** Identified books whose outline mostly covers the same spot. */
  overlaps?: string[];
  read_language: string | null;
  confidence: string;
  photo_id: number | null;
  photo_w: number | null;
  photo_h: number | null;
  crop: CropSource | null;
  shelf: number;
  bookcase: string;
  room: string;
}

export function Review({ onChange }: { onChange: () => void }) {
  const [tab, setTab] = useState<'open' | 'deeper'>('open');
  const [items, setItems] = useState<Item[] | null>(null);
  const [counts, setCounts] = useState<{ open?: number; deeper?: number }>({});
  const [index, setIndex] = useState(0);
  const [extra, setExtra] = useState<{ candidates: Candidate[]; note?: string } | null>(null);
  const [showFallback, setShowFallback] = useState(false);
  const [busy, setBusy] = useState(false);
  const [relook, setRelook] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // After accepting a book that has no cover anywhere: offer a photo while it's in your hand.
  const [coverAsk, setCoverAsk] = useState<{ copyId: number; title: string } | null>(null);
  // Opened from a bookcase photo (/review?placement=…): start at that spine's card.
  const [params] = useSearchParams();
  const wanted = useRef(Number(params.get('placement')) || null);
  const pickTab = (t: 'open' | 'deeper') => {
    wanted.current = null; // the reader moved on; stop jumping back to the linked card
    setTab(t);
  };

  async function load(keepIndex = true) {
    const r = await api<{ items: Item[]; counts: { open?: number; deeper?: number } }>(`/review?state=${tab}`);
    setItems(r.items);
    setCounts(r.counts);
    if (wanted.current != null && !keepIndex) {
      const at = r.items.findIndex((x) => x.placement_id === wanted.current);
      if (at >= 0) return setIndex(at);
      if (tab === 'open') return setTab('deeper'); // it may have been set aside for a deeper look
      wanted.current = null;
    }
    if (!keepIndex) setIndex(0);
    else setIndex((i) => Math.min(i, Math.max(0, r.items.length - 1)));
  }

  useEffect(() => {
    setItems(null);
    load(false);
  }, [tab]);

  const item = items?.[index];

  useEffect(() => {
    setExtra(null);
    setShowFallback(tab === 'deeper');
    setError(null);
  }, [item?.id, tab]);

  async function act(body: unknown) {
    if (!item) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ copy_id?: number; has_cover?: boolean }>(`/review/${item.id}/resolve`, { method: 'POST', json: body });
      const accepted = (body as { action?: string; candidate?: { title?: string } }).candidate;
      setCoverAsk(r.copy_id && r.has_cover === false && accepted?.title ? { copyId: r.copy_id, title: accepted.title } : null);
      await load();
      onChange();
      reloadCatalog();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Review</h1>
      </header>
      {coverAsk && (
        <div className="card cover-ask">
          <div className="grow">
            <strong>{coverAsk.title}</strong> has no cover in the book databases.
            <div className="small muted">Photograph it now while it’s in your hand? (The app will also keep looking.)</div>
          </div>
          <div className="row">
            <CoverPhotoButton copyId={coverAsk.copyId} label="📷 Add cover" className="primary small" onDone={() => setCoverAsk(null)} />
            <button className="link small" onClick={() => setCoverAsk(null)}>
              Skip
            </button>
          </div>
        </div>
      )}
      <div className="segmented">
        <button className={tab === 'open' ? 'active' : ''} onClick={() => pickTab('open')}>
          Unsure ({counts.open ?? 0})
        </button>
        <button className={tab === 'deeper' ? 'active' : ''} onClick={() => pickTab('deeper')}>
          Deeper look ({counts.deeper ?? 0})
        </button>
      </div>
      {tab === 'open' && (items?.length ?? 0) > 0 && (
        <div className="row between small">
          <span className="muted">{relook ?? 'Book databases missed some? Search them again for every unsure book.'}</span>
          <button
            disabled={relook !== null}
            onClick={async () => {
              const r = await api<{ queued: number }>('/review/relookup', { method: 'POST' });
              setRelook(`Looking up ${r.queued} book${r.queued === 1 ? '' : 's'} again…`);
              // Results arrive in the background; refresh a few times as they come in.
              for (const wait of [8000, 15000, 25000, 40000]) {
                await new Promise((res) => setTimeout(res, wait));
                await load();
                onChange();
                reloadCatalog();
              }
              setRelook('Done. Books that now match clearly were added.');
            }}
          >
            Look up again
          </button>
        </div>
      )}
      {tab === 'deeper' && (
        <p className="muted small">Pull these books off the shelf and identify each one by cover photo, barcode or ISBN. They’re in shelf order.</p>
      )}

      {!items && <p className="muted">Loading…</p>}
      {items && items.length === 0 && <div className="card">Nothing to review here. 🎉</div>}

      {item && (
        <section className="card stack">
          <div className="row between small muted">
            <span>
              {item.room} › {item.bookcase} › shelf {item.shelf}
            </span>
            <span>
              {index + 1} of {items!.length}
            </span>
          </div>
          <div className="row top">
            {item.photo_id && item.bbox && item.photo_w && item.photo_h && (
              <SpineCrop
                photoId={item.photo_id}
                width={item.photo_w}
                height={item.photo_h}
                box={item.bbox}
                crop={item.crop}
                caption={item.read_title ? `Read as “${item.read_title}”` : item.reason}
              />
            )}
            <div className="stack grow">
              <p>
                <strong>{item.reason}</strong>
              </p>
              {item.read_title && (
                <p>
                  Read as: “{item.read_title}”{item.read_author ? ` by ${item.read_author}` : ''}
                  {item.read_language ? ` (${LANGUAGES[item.read_language] ?? item.read_language})` : ''}
                </p>
              )}
              {item.spine_text && item.spine_text !== item.read_title && <p className="muted small">Spine text: {item.spine_text}</p>}
              {item.overlaps && item.overlaps.length > 0 && (
                <p className="warn-text small">
                  Its outline overlaps {item.overlaps.map((t) => `“${t}”`).join(' and ')}, so it may be part of that book (for example its cover, showing
                  beside its spine) rather than a book of its own. If so, tap <strong>Not a book</strong>.
                </p>
              )}
            </div>
          </div>

          <CandidateList
            busy={busy}
            candidates={extra?.candidates ?? item.candidates.filter((c) => c.title)}
            onPick={(c) => act({ action: 'accept', candidate: c })}
          />
          {extra?.note && <p className="muted small">{extra.note}</p>}

          {showFallback ? (
            <FallbackPanel
              key={item.id}
              initialTitle={item.read_title ?? ''}
              initialAuthor={item.read_author ?? ''}
              onCandidates={(candidates, note) => setExtra({ candidates, note })}
            />
          ) : (
            <button onClick={() => setShowFallback(true)}>Search or fix it myself</button>
          )}

          <div className="row wrap">
            <button disabled={busy} onClick={() => act({ action: 'not_book' })}>
              Not a book
            </button>
            {tab === 'open' ? (
              <button disabled={busy} onClick={() => act({ action: 'deeper' })}>
                Deeper look later
              </button>
            ) : (
              <button disabled={busy} onClick={() => act({ action: 'reopen' })}>
                Back to unsure
              </button>
            )}
          </div>
          <div className="row between">
            <button disabled={index === 0} onClick={() => setIndex(index - 1)}>
              ‹ Previous
            </button>
            <button disabled={index >= items!.length - 1} onClick={() => setIndex(index + 1)}>
              Skip ›
            </button>
          </div>
          {error && <p className="error">{error}</p>}
        </section>
      )}
    </div>
  );
}
