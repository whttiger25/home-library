// Review queue: one uncertain spine at a time, with one-tap fixes and a "deeper look" pile for fallbacks.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Rect } from '../../shared/geometry';
import type { Candidate } from '../../shared/types';
import { languageName } from '../../shared/types';
import { api, ApiError } from '../api';
import { reloadCatalog } from '../catalog';
import { Loading, messageOf } from '../components/Loading';
import { CandidateList, FallbackPanel } from '../components/Lookup';
import { CoverPhotoButton } from '../components/CoverPhoto';
import { positionText } from '../../shared/text';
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
  /** No title at all: only pulling the book off the shelf will identify it. */
  unreadable?: boolean;
  read_notes?: string | null;
  position?: number | null;
  shelf_total?: number | null;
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
  const [relooking, setRelooking] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  // After accepting a book that has no cover anywhere: offer a photo while it's in your hand.
  const [coverAsk, setCoverAsk] = useState<{ copyId: number; title: string } | null>(null);
  // Opened from a bookcase photo (/review?placement=…): start at that spine's card.
  const [params] = useSearchParams();
  const wanted = useRef(Number(params.get('placement')) || null);
  const pickTab = (t: 'open' | 'deeper') => {
    wanted.current = null; // the reader moved on; stop jumping back to the linked card
    setTab(t);
  };

  const item = items?.[index];
  // What's on screen now, for refreshes that arrive later (a background look-up runs for a while,
  // and you may have changed tab or card since it started).
  const now = useRef({ tab, itemId: null as number | null });
  now.current = { tab, itemId: item?.id ?? null };
  const latest = useRef(0);
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  async function load(keepCard = true) {
    const mine = ++latest.current;
    const forTab = now.current.tab;
    setLoadError(null);
    let r: { items: Item[]; counts: { open?: number; deeper?: number } };
    try {
      r = await api(`/review?state=${forTab}`);
    } catch (e) {
      if (mine === latest.current) setLoadError(messageOf(e));
      return;
    }
    if (mine !== latest.current) return; // a newer list, or the other tab's, is on its way
    setItems(r.items);
    setCounts(r.counts);
    if (wanted.current != null && !keepCard) {
      const at = r.items.findIndex((x) => x.placement_id === wanted.current);
      if (at >= 0) return setIndex(at);
      if (forTab === 'open') return setTab('deeper'); // it may have been set aside for a deeper look
      wanted.current = null;
    }
    if (!keepCard) return setIndex(0);
    // Stay on the same card even if others before it have gone; if it has gone itself, on the next one.
    const at = r.items.findIndex((x) => x.id === now.current.itemId);
    setIndex((i) => (at >= 0 ? at : Math.min(i, Math.max(0, r.items.length - 1))));
  }

  useEffect(() => {
    setItems(null);
    now.current = { tab, itemId: null };
    load(false);
  }, [tab]);

  /** Search the book databases again for every unsure book, refreshing as results come in. */
  async function lookUpAgain() {
    setRelooking(true);
    try {
      const r = await api<{ queued: number }>('/review/relookup', { method: 'POST' });
      if (r.queued === 0) return setRelook('Nothing to look up: none of these have a readable title.');
      setRelook(`Looking up ${r.queued} book${r.queued === 1 ? '' : 's'} again…`);
      // Results arrive in the background; refresh a few times as they come in.
      for (const wait of [8000, 15000, 25000, 40000]) {
        await new Promise((res) => setTimeout(res, wait));
        if (!onPage.current) return;
        await load();
        onChange();
        reloadCatalog();
      }
      setRelook('Done. Books that now match clearly were added.');
    } catch (e) {
      setRelook(messageOf(e));
    } finally {
      setRelooking(false);
    }
  }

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
      setError(messageOf(e));
      // Settled in the background meanwhile: show the up-to-date list.
      if (e instanceof ApiError && e.code === 'stale') {
        await load();
        onChange();
        reloadCatalog();
      }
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
            disabled={relooking}
            onClick={lookUpAgain}
          >
            {relooking ? 'Looking up…' : 'Look up again'}
          </button>
        </div>
      )}
      {tab === 'deeper' && (
        <p className="muted small">Pull these books off the shelf and identify each one by cover photo, barcode or ISBN. They’re in shelf order.</p>
      )}
      {tab === 'open' && items && !pulling && (() => {
        const unreadable = items.filter((i) => i.unreadable).length;
        const likelyFalse = items.filter((i) => i.overlaps?.length).length;
        return (
          <>
            {unreadable >= 2 && (
              <div className="card row between pull-card">
                <span className="small">
                  <strong>{unreadable} spines</strong> couldn’t be read at all. Take them off the shelves in one go, then identify them in Deeper look.
                </span>
                <button onClick={() => setPulling(true)}>Pull list</button>
              </div>
            )}
            {likelyFalse > 0 && index < likelyFalse && (
              <p className="small muted">
                The first {likelyFalse === 1 ? 'card looks' : `${likelyFalse} cards look`} like part of another book (see the note on the card). If so,{' '}
                <strong>Not a book</strong> clears {likelyFalse === 1 ? 'it' : 'each'} in one tap.
              </p>
            )}
          </>
        );
      })()}
      {tab === 'open' && items && pulling && (
        <PullList
          items={items.filter((i) => i.unreadable)}
          onClose={() => setPulling(false)}
          onMoved={() => {
            setPulling(false);
            onChange();
            pickTab('deeper');
          }}
        />
      )}

      {(!items || loadError) && <Loading error={loadError} retry={() => load(items !== null)} />}
      {items && items.length === 0 && <div className="card">Nothing to review here. 🎉</div>}

      {item && !pulling && (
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
                  {item.read_language ? ` (${languageName(item.read_language)})` : ''}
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

/**
 * The unreadable spines as a checklist, grouped by bookcase and shelf in shelf order, so you can
 * take them all off in one pass; then move them to Deeper look together.
 */
function PullList({ items, onClose, onMoved }: { items: Item[]; onClose: () => void; onMoved: () => void }) {
  const [done, setDone] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sorted = [...items].sort(
    (a, b) =>
      a.room.localeCompare(b.room) || a.bookcase.localeCompare(b.bookcase) || a.shelf - b.shelf || (a.position ?? 1e9) - (b.position ?? 1e9),
  );
  const groups: { key: string; items: Item[] }[] = [];
  for (const i of sorted) {
    const key = `${i.room} › ${i.bookcase} › shelf ${i.shelf}`;
    if (groups.at(-1)?.key === key) groups.at(-1)!.items.push(i);
    else groups.push({ key, items: [i] });
  }
  const toggle = (id: number) => setDone((d) => {
    const n = new Set(d);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  return (
    <section className="card stack pull-list">
      <div className="row between">
        <h2>Pull list ({items.length})</h2>
        <button className="link" onClick={onClose}>
          Back to cards
        </button>
      </div>
      <p className="muted small">
        Spines nobody could read, in shelf order. Tick each one as you take it off. Then move them all to Deeper look and identify each by cover
        photo, barcode or ISBN.
      </p>
      {groups.map((g) => (
        <div key={g.key} className="stack">
          <h3 className="section-label">{g.key}</h3>
          <ul className="pull-items">
            {g.items.map((i) => (
              <li key={i.id} className={done.has(i.id) ? 'done' : ''}>
                <label className="row">
                  <input type="checkbox" checked={done.has(i.id)} onChange={() => toggle(i.id)} />
                  {i.photo_id && i.bbox && i.photo_w && i.photo_h && (
                    // Tapping the spine zooms in; it shouldn't also tick the box.
                    <span onClick={(e) => e.preventDefault()}>
                      <SpineCrop photoId={i.photo_id} width={i.photo_w} height={i.photo_h} box={i.bbox} crop={i.crop} maxHeight={90} caption={i.reason} />
                    </span>
                  )}
                  <span className="stack grow">
                    <strong>{positionText(i.position, i.shelf_total, 'long') || 'position unknown'}</strong>
                    <span className="small muted">{i.read_notes || i.reason}</span>
                    {i.spine_text && <span className="small muted">Spine text: {i.spine_text}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <button
        className="primary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await api('/review/deeper', { method: 'POST', json: { ids: items.map((i) => i.id) } });
            onMoved();
          } catch (e) {
            setError(messageOf(e));
            setBusy(false);
          }
        }}
      >
        {busy ? 'Moving…' : `Move all ${items.length} to Deeper look`}
      </button>
      {error && <p className="error small">{error}</p>}
    </section>
  );
}
