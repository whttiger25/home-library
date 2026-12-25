// Phase 3: outgrown / give-away, and reorganisation plans with a step-by-step moving checklist.
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Layout, MovePlan, Scheme } from '../../shared/planner';
import { AGE_BANDS, languageName } from '../../shared/types';
import { api } from '../api';
import { reloadCatalog } from '../catalog';
import { Loading, messageOf, useLoad } from '../components/Loading';
import { positionText } from '../../shared/text';

export function Organize() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'outgrown' ? 'outgrown' : 'reorganize';
  return (
    <div className="stack">
      <header className="page-head">
        <h1>Organize</h1>
      </header>
      <div className="segmented">
        <button className={tab === 'reorganize' ? 'active' : ''} onClick={() => setParams({}, { replace: true })}>
          Reorganize
        </button>
        <button className={tab === 'outgrown' ? 'active' : ''} onClick={() => setParams({ tab: 'outgrown' }, { replace: true })}>
          Outgrown
        </button>
      </div>
      {tab === 'outgrown' ? <Outgrown /> : <Reorganize />}
    </div>
  );
}

// ================================================================ outgrown

interface OutgrownBook {
  copy_id: number;
  title: string;
  authors: string[];
  cover_url: string | null;
  age_band: string | null;
  language: string | null;
  giveaway: 'keep' | 'give' | 'undecided' | null;
  outgrown: 'likely' | 'borderline' | null;
  room: string | null;
  bookcase: string | null;
  shelf: number | null;
  position: number | null;
  shelf_total?: number | null;
}

const where = (b: { room: string | null; bookcase: string | null; shelf: number | null; position: number | null; shelf_total?: number | null }) =>
  b.bookcase ? `${b.room} › ${b.bookcase} › shelf ${b.shelf}${b.position ? ` › ${positionText(b.position, b.shelf_total)}` : ''}` : 'Not on a shelf';

function Outgrown() {
  const [data, setData] = useState<{ child: { name: string; current_age: number; reading_min: number; reading_max: number }; books: OutgrownBook[] } | null>(null);
  const [view, setView] = useState<'decide' | 'list'>('decide');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { error: loadError, reload: load } = useLoad(() => api<NonNullable<typeof data>>('/outgrown').then(setData));
  if (!data) return <Loading error={loadError} retry={load} />;

  const decide = async (b: OutgrownBook, decision: OutgrownBook['giveaway']) => {
    setError(null);
    try {
      await api(`/copies/${b.copy_id}/giveaway`, { method: 'POST', json: { decision } });
    } catch (e) {
      setError(`“${b.title}” wasn’t saved. ${messageOf(e)}`); // the choice stays as it was
      return;
    }
    setData((cur) => cur && { ...cur, books: cur.books.map((x) => (x.copy_id === b.copy_id ? { ...x, giveaway: decision } : x)) });
  };
  const give = data.books.filter((b) => b.giveaway === 'give');
  const groups: [string, OutgrownBook[]][] = [
    ['Likely outgrown', data.books.filter((b) => b.outgrown === 'likely' && b.giveaway !== 'keep')],
    ['Borderline', data.books.filter((b) => b.outgrown === 'borderline' && b.giveaway !== 'keep')],
    ['Keeping', data.books.filter((b) => b.giveaway === 'keep')],
  ];

  return (
    <>
      <p className="muted small">
        For {data.child.name}, age {data.child.current_age} (reading at {data.child.reading_min}–{data.child.reading_max}). Change this in <Link to="/settings">Settings</Link>.
      </p>
      <div className="segmented">
        <button className={view === 'decide' ? 'active' : ''} onClick={() => setView('decide')}>
          Decide
        </button>
        <button className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>
          Give-away list ({give.length})
        </button>
      </div>
      {error && <p className="error small sticky-error">{error}</p>}

      {view === 'decide' &&
        groups.map(([title, books]) =>
          books.length === 0 ? null : (
            <section key={title} className="card stack">
              <h2>
                {title} <span className="muted small">({books.length})</span>
              </h2>
              {title === 'Likely outgrown' && <p className="muted small">Board books and books for ages up to {data.child.current_age - 2}.</p>}
              {title === 'Borderline' && <p className="muted small">Picture books for up to age {data.child.current_age}: worth a quick look together.</p>}
              <ul className="book-list">
                {books.map((b) => (
                  <li key={b.copy_id}>
                    <div className="row top">
                      {b.cover_url ? <img src={b.cover_url} alt="" loading="lazy" /> : <div className="cover-placeholder" />}
                      <div className="grow stack" style={{ gap: 4 }}>
                        <Link to={`/books/${b.copy_id}`}>
                          <strong>{b.title}</strong>
                        </Link>
                        <div className="small muted">
                          {AGE_BANDS.find((a) => a.id === b.age_band)?.label}
                          {b.language && b.language !== 'en' ? ` · ${languageName(b.language)}` : ''}
                        </div>
                        <div className="small">{where(b)}</div>
                        <div className="segmented tiny">
                          {(['keep', 'undecided', 'give'] as const).map((d) => (
                            <button key={d} className={b.giveaway === d ? 'active' : ''} onClick={() => decide(b, b.giveaway === d ? null : d)}>
                              {d === 'keep' ? 'Keep' : d === 'give' ? 'Give away' : 'Not sure'}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ),
        )}
      {view === 'decide' && data.books.length === 0 && <div className="card">Nothing looks outgrown yet.</div>}

      {view === 'list' && (
        <section className="card stack">
          {give.length === 0 ? (
            <p className="muted">Nothing on the give-away list yet. Choose “Give away” on books in Decide.</p>
          ) : (
            <>
              <p className="small muted">In shelf order, so you can pull them in one pass.</p>
              <ol className="giveaway-list">
                {give.map((b) => (
                  <li key={b.copy_id}>
                    <strong>{b.title}</strong>
                    <div className="small muted">{where(b)}</div>
                  </li>
                ))}
              </ol>
              <div className="row wrap">
                <a className="button" href="/api/export.csv?giveaway=1">
                  Download list (CSV)
                </a>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={async () => {
                    if (!confirm(`Mark these ${give.length} books as given away? They’ll be taken off their shelves in the catalog.`)) return;
                    setBusy(true);
                    setError(null);
                    try {
                      await api('/giveaway/done', { method: 'POST', json: { copy_ids: give.map((b) => b.copy_id) } });
                      reloadCatalog();
                      await load();
                    } catch (e) {
                      setError(messageOf(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  They’re gone
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}

// ================================================================ reorganize

type SchemeWithStats = Scheme & {
  stats: { moved: number; reordered: number; minutes: number; phases: number; overflow: number; warnings: string[]; sections: string[] };
};
interface PlanData {
  plan: {
    id: number; status: string; instructions: string | null; schemes: SchemeWithStats[]; chosen: number | null;
    layout: Layout | null; steps: MovePlan | null; done: string[]; created_at: string;
  } | null;
  proposal: { id: number; instructions: string | null; schemes: SchemeWithStats[] } | null;
  books: Record<number, { copy_id: number; title: string; authors: string[]; cover_url: string | null }>;
  shelves: Record<number, { id: number; idx: number; bookcase_id: number; bookcase: string; room: string }>;
  capacities: Record<number, number>;
}
interface SuggestionSet {
  id: number;
  instructions: string | null;
  schemes: SchemeWithStats[];
  created_at: string;
}

function Reorganize() {
  const [d, setD] = useState<PlanData | null>(null);
  const [previous, setPrevious] = useState<SuggestionSet[]>([]);
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { error: loadError, reload: load } = useLoad(() =>
    Promise.all([
      api<PlanData>('/plans/current').then(setD),
      api<{ sets: SuggestionSet[] }>('/plans/previous')
        .then((r) => setPrevious(r.sets))
        .catch(() => setPrevious([])),
    ]),
  );

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  const propose = (base?: { plan: number; index: number }) =>
    run('propose', () =>
      api('/reorganize/propose', {
        method: 'POST',
        json: { instructions: instructions.trim() || null, base_plan_id: base?.plan ?? null, base_index: base?.index ?? null },
      }).then(() => setInstructions('')),
    );

  if (!d) return <Loading error={loadError} retry={load} />;
  const plan = d.plan;
  const active = plan?.status === 'active' && plan.layout && plan.steps ? plan : null;
  const proposed = plan?.status === 'proposed' ? plan : d.proposal;

  const planningCard = (
        <section className="card stack">
          <h2>Before you plan</h2>
          <ul className="small tight">
            <li>Scan every bookcase you want included.</li>
            <li>
              On each bookcase page: check how many books each shelf holds, mark tall shelves, and write any rules (e.g. “Hannah’s books stay here; bottom two shelves are
              hers”).
            </li>
            <li>Mark outgrown books you’re giving away first, so they aren’t planned onto shelves.</li>
          </ul>
          <label className="stack">
            <span className="small">Anything the plan should follow? (optional)</span>
            <textarea rows={2} placeholder="e.g. keep all the Thomas books on one shelf; cookbooks in the kitchen" value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </label>
          <button className="primary" disabled={busy !== null} onClick={() => propose()}>
            {busy === 'propose' ? 'Thinking… (about a minute)' : plan ? 'Propose new arrangements' : 'Propose arrangements'}
          </button>
          <p className="muted small">Uses Claude once (a few cents). Nothing moves until you choose a plan.</p>
        </section>
  );

  return (
    <>
      {!active && planningCard}
      {(error ?? loadError) && <p className="error sticky-error">{error ?? loadError}</p>}

      {proposed && (
        <>
          <h2>{active ? 'New arrangements to consider' : 'Proposed arrangements'}</h2>
          {active && <p className="small muted">Your current plan stays in place unless you choose one of these.</p>}
          {proposed.instructions && <p className="small muted">Following: “{proposed.instructions}”</p>}
          {proposed.schemes.map((s, i) => (
            <SchemeCard
              key={`${proposed.id}-${i}`}
              s={s}
              busy={busy !== null}
              onChoose={() => run('choose', () => api(`/plans/${proposed.id}/choose`, { method: 'POST', json: { index: i } }))}
              onRevise={(text) => run('propose', () => api('/reorganize/propose', { method: 'POST', json: { instructions: text, base_plan_id: proposed.id, base_index: i } }))}
            />
          ))}
        </>
      )}

      {previous.some((p) => p.id !== proposed?.id) && (
        <PreviousSuggestions
          sets={previous.filter((p) => p.id !== proposed?.id)}
          hasActive={!!active}
          busy={busy !== null}
          run={run}
        />
      )}

      {active && <ActivePlan d={d} busy={busy} run={run} />}
      {active && (
        <details className="card">
          <summary>Try a different arrangement</summary>
          <div className="stack" style={{ marginTop: 10 }}>
            {planningCard}
          </div>
        </details>
      )}
    </>
  );
}

/** Earlier sets of suggestions, to look back at and choose from (newest first). */
function PreviousSuggestions({ sets, hasActive, busy, run }: { sets: SuggestionSet[]; hasActive: boolean; busy: boolean; run: (label: string, fn: () => Promise<unknown>) => Promise<void> }) {
  return (
    <details className="card">
      <summary>
        Previous suggestions ({sets.length})
      </summary>
      <div className="stack" style={{ marginTop: 10 }}>
        <p className="small muted">
          Earlier sets you didn’t choose from. Their figures are from when they were made; choosing one plans the moves from the shelves as they are now
          {hasActive ? ', and replaces the plan in progress' : ''}.
        </p>
        {sets.map((set) => (
          <details key={set.id} className="previous-set">
            <summary>
              <strong>{shortDateTime(set.created_at)}</strong>
              <span className="small muted"> · {set.schemes.map((x) => x.name).join(' · ')}</span>
              {set.instructions && <span className="small muted block">Following: “{set.instructions}”</span>}
            </summary>
            <div className="stack" style={{ marginTop: 8 }}>
              {set.schemes.map((sc, i) => (
                <SchemeCard
                  key={`${set.id}-${i}`}
                  s={sc}
                  busy={busy}
                  onChoose={() => run('choose', () => api(`/plans/${set.id}/choose`, { method: 'POST', json: { index: i } }))}
                  onRevise={(text) => run('propose', () => api('/reorganize/propose', { method: 'POST', json: { instructions: text, base_plan_id: set.id, base_index: i } }))}
                />
              ))}
              <button
                className="link danger"
                disabled={busy}
                onClick={() => {
                  if (confirm('Remove this set of suggestions?')) run('remove', () => api(`/plans/${set.id}/status`, { method: 'POST', json: { status: 'discarded' } }));
                }}
              >
                Remove this set
              </button>
            </div>
          </details>
        ))}
      </div>
    </details>
  );
}

function shortDateTime(s: string): string {
  const d = new Date(s.replace(' ', 'T') + 'Z');
  return isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function SchemeCard({ s, busy, onChoose, onRevise }: { s: SchemeWithStats; busy: boolean; onChoose: () => void; onRevise: (text: string) => void }) {
  const [revise, setRevise] = useState('');
  return (
    <section className="card stack">
      <h2>{s.name}</h2>
      <p>{s.summary}</p>
      <p className="small muted">{s.tradeoffs}</p>
      <div className="chips">
        {s.stats.sections.map((x) => (
          <span key={x} className="chip">
            {x}
          </span>
        ))}
      </div>
      <p className="small">
        <strong>{s.stats.moved}</strong> books change shelf{s.stats.reordered ? `, ${s.stats.reordered} reordered in place` : ''} · about{' '}
        <strong>{Math.max(1, s.stats.minutes)} min</strong> in {s.stats.phases} session{s.stats.phases === 1 ? '' : 's'}
      </p>
      {s.stats.warnings.map((w) => (
        <p key={w} className="warn-text small">
          {w}
        </p>
      ))}
      <button className="primary" disabled={busy} onClick={onChoose}>
        Use this plan
      </button>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (revise.trim()) onRevise(revise.trim());
        }}
      >
        <input placeholder="Change something… e.g. put all the train books together" value={revise} onChange={(e) => setRevise(e.target.value)} />
        <button disabled={busy || !revise.trim()}>Revise</button>
      </form>
    </section>
  );
}

function ActivePlan({ d, busy, run }: { d: PlanData; busy: string | null; run: (label: string, fn: () => Promise<unknown>) => Promise<void> }) {
  const plan = d.plan!;
  const layout = plan.layout!;
  const moves = plan.steps!;
  const scheme = plan.schemes[plan.chosen ?? 0];
  const [view, setView] = useState<'steps' | 'layout'>('steps');
  const [done, setDone] = useState<Set<string>>(new Set(plan.done));
  const [notSaved, setNotSaved] = useState<string | null>(null);
  // Re-planning makes a new list of steps, with none ticked.
  useEffect(() => setDone(new Set(plan.done)), [plan.id, plan.done]);
  const shelfName = (id: number | 'staging') => {
    if (id === 'staging') return 'the staging pile';
    const s = d.shelves[id];
    return s ? `${s.room} › ${s.bookcase} › shelf ${s.idx}` : 'another shelf';
  };
  const title = (id: number) => d.books[id]?.title ?? `Book ${id}`;
  const toggle = async (id: string) => {
    const ticked = !done.has(id);
    // One step at a time, so ticking several quickly doesn't undo the earlier ones.
    const mark = (on: boolean) =>
      setDone((cur) => {
        const next = new Set(cur);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      });
    mark(ticked);
    setNotSaved(null);
    try {
      await api(`/plans/${plan.id}/steps/${id}`, { method: 'POST', json: { done: ticked } });
    } catch (e) {
      mark(!ticked);
      setNotSaved(`That tick wasn’t saved. ${messageOf(e)}`);
    }
  };
  const progress = moves.steps.length ? done.size / moves.steps.length : 1;

  const byCase = useMemo(() => {
    const m = new Map<number, typeof layout.shelves>();
    for (const s of layout.shelves) {
      const bc = d.shelves[s.shelf_id]?.bookcase_id ?? -1;
      m.set(bc, [...(m.get(bc) ?? []), s]);
    }
    return [...m.entries()];
  }, [layout, d.shelves]);

  return (
    <>
      <section className="card stack">
        <h2>{scheme?.name}</h2>
        <p className="small muted">{scheme?.summary}</p>
        <div className="meter">
          <div style={{ width: `${progress * 100}%` }} />
        </div>
        <p className="small">
          {done.size} of {moves.steps.length} steps done · {moves.moved} books change shelf · about {Math.max(1, moves.minutes)} min in total
        </p>
        {layout.warnings.map((w) => (
          <p key={w} className="warn-text small">
            {w}
          </p>
        ))}
      </section>

      <div className="segmented">
        <button className={view === 'steps' ? 'active' : ''} onClick={() => setView('steps')}>
          Moving steps
        </button>
        <button className={view === 'layout' ? 'active' : ''} onClick={() => setView('layout')}>
          Target shelves
        </button>
      </div>

      {view === 'steps' && (
        <>
          {notSaved && <p className="error small sticky-error">{notSaved}</p>}
          {moves.steps.length === 0 && <div className="card">Everything is already where this plan wants it. 🎉</div>}
          {moves.phases.map((ph) => (
            <section key={ph.phase} className="card stack">
              <h2>
                Session {ph.phase} <span className="muted small">· about {Math.max(1, Math.round(ph.minutes))} min</span>
              </h2>
              {moves.steps
                .filter((st) => st.phase === ph.phase)
                .map((st) => (
                  <div key={st.id} className={`step ${done.has(st.id) ? 'done' : ''}`}>
                    <label className="row top">
                      <input type="checkbox" checked={done.has(st.id)} onChange={() => toggle(st.id)} />
                      <div className="grow stack" style={{ gap: 4 }}>
                        {st.kind === 'clear' ? (
                          <>
                            <strong>Clear {shelfName(st.shelf_id)}</strong>
                            <span className="small">
                              Take these {st.from[0].copy_ids.length} off and put them on the staging pile (they go elsewhere later):
                            </span>
                            <span className="small muted">{st.from[0].copy_ids.map(title).join(' · ')}</span>
                          </>
                        ) : (
                          <>
                            <strong>Fill {shelfName(st.shelf_id)}</strong>
                            {st.from.map((f) => (
                              <span key={String(f.source)} className="small">
                                From {shelfName(f.source)}: <span className="muted">{f.copy_ids.map(title).join(' · ')}</span>
                              </span>
                            ))}
                            <details>
                              <summary className="small">Final order, left to right ({st.order.length})</summary>
                              <ol className="small">
                                {st.order.map((id) => (
                                  <li key={id}>{title(id)}</li>
                                ))}
                              </ol>
                            </details>
                          </>
                        )}
                      </div>
                    </label>
                  </div>
                ))}
            </section>
          ))}
        </>
      )}

      {view === 'layout' &&
        byCase.map(([bc, shelves]) => (
          <section key={bc} className="card stack">
            <h2>
              {d.shelves[shelves[0].shelf_id]?.room} › {d.shelves[shelves[0].shelf_id]?.bookcase}
            </h2>
            {shelves.map((s) => {
              const count = s.segments.reduce((n, g) => n + g.copy_ids.length, 0);
              const cap = d.capacities[s.shelf_id] ?? count;
              return (
                <div key={s.shelf_id} className="stack" style={{ gap: 4 }}>
                  <div className="row between small">
                    <strong>Shelf {d.shelves[s.shelf_id]?.idx}</strong>
                    <span className="muted">
                      {count} / {cap}
                    </span>
                  </div>
                  <div className="shelf-bar">
                    {s.segments.map((g, i) => (
                      <div key={i} className={`seg c${i % 6}`} style={{ flex: g.copy_ids.length }} title={g.label}>
                        <span>{g.label}</span>
                      </div>
                    ))}
                    {cap > count && <div className="seg empty" style={{ flex: cap - count }} />}
                  </div>
                </div>
              );
            })}
          </section>
        ))}
      {layout.overflow.length > 0 && (
        <section className="card stack">
          <h2>Doesn’t fit</h2>
          {layout.overflow.map((o) => (
            <p key={o.label} className="small">
              <strong>{o.label}</strong> ({o.copy_ids.length}): {o.reason}. Stays where it is for now.
            </p>
          ))}
        </section>
      )}

      <div className="row wrap">
        <button disabled={busy !== null} onClick={() => run('recompute', () => api(`/plans/${plan.id}/recompute`, { method: 'POST' }))}>
          {busy === 'recompute' ? 'Re-planning…' : 'Re-plan from current shelves'}
        </button>
        <button
          disabled={busy !== null}
          onClick={() =>
            run('done', async () => {
              await api(`/plans/${plan.id}/status`, { method: 'POST', json: { status: 'done' } });
            })
          }
        >
          Finished
        </button>
        <button
          className="danger"
          disabled={busy !== null}
          onClick={() =>
            confirm('Discard this plan?') &&
            run('discard', async () => {
              await api(`/plans/${plan.id}/status`, { method: 'POST', json: { status: 'discarded' } });
            })
          }
        >
          Discard
        </button>
      </div>
      <p className="muted small">
        Tip: after each session, rescan the shelves you changed. The catalog updates, and “Re-plan from current shelves” works out what’s left.
      </p>
    </>
  );
}
