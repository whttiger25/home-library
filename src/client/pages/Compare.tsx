// Side-by-side model comparison for one scanned photo.
import type React from 'react';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { ModelScore, Row } from '../../shared/compare';
import { MAX_COMPARED, MODELS, SPINE_PROMPTS, parseVariant, variantKey, variantLabel, type ModelId } from '../../shared/models';
import type { Rect } from '../../shared/geometry';
import { api } from '../api';
import { messageOf, useBack } from '../components/Loading';
import { PhotoHighlight, SpineCrop } from '../components/Photo';

interface Result {
  comparison: { id: number; photo_id: number; models: string[]; status: string; created_at: string };
  photo: { id: number; width: number; height: number; bookcase_id: number };
  progress: { model: string; done: number; total: number; failed: (string | null)[] }[];
  unresolved: number;
  rows: Row[];
  scores: ModelScore[];
  outlines: Record<string, { shelf: number; bbox: Rect }[]>;
  referenceOverlapping: number;
}

const label = (m: string) => variantLabel(m);
const short = (m: string) => variantLabel(m, true);
const baseModel = (v: string) => parseVariant(v)?.model ?? (v as ModelId);
const money = (n: number) => (n < 0.01 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`);
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '—');

export function Compare() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const wanted = Number(params.get('run')) || null;
  const back = useBack('/');
  const [estimate, setEstimate] = useState<{ crops: number; perModel: Record<ModelId, number>; measured: boolean } | null>(null);
  // Default: the two Opus models with the tighter outlines, to judge the newer one.
  const [picked, setPicked] = useState<string[]>([variantKey('claude-opus-5-6', 'tight'), variantKey('claude-opus-5-5', 'tight')]);
  const [history, setHistory] = useState<{ id: number; models: string[]; status: string; created_at: string; cost: number | null }[]>([]);
  const [current, setCurrent] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [offline, setOffline] = useState<string | null>(null);

  const loadHistory = () =>
    api<{ comparisons: typeof history }>(`/photos/${id}/comparisons`).then((r) => {
      setHistory(r.comparisons);
      // A link can ask for a particular run (?run=ID); otherwise show the newest.
      setCurrent((c) => c ?? (wanted && r.comparisons.some((x) => x.id === wanted) ? wanted : r.comparisons[0]?.id ?? null));
    });

  useEffect(() => {
    const failed = (e: unknown) => setError(messageOf(e));
    api<NonNullable<typeof estimate>>(`/photos/${id}/compare/estimate`).then(setEstimate, failed);
    loadHistory().catch(failed);
  }, [id]);

  useEffect(() => {
    if (!current) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const r = await api<Result>(`/comparisons/${current}`);
        if (!alive) return;
        setResult(r);
        setOffline(null);
        if (r.comparison.status === 'running') timer = setTimeout(load, 3000);
        else await loadHistory();
      } catch (e) {
        if (!alive) return;
        setOffline(messageOf(e));
        // The comparison carries on without this page: keep looking for its results.
        timer = setTimeout(load, 10_000);
      }
    };
    load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [current]);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      const r = await api<{ id: number }>(`/photos/${id}/compare`, { method: 'POST', json: { models: picked } });
      setResult(null);
      setCurrent(r.id);
      setParams({ run: String(r.id) }, { replace: true });
      loadHistory().catch(() => {}); // the list catches up when the run ends
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setStarting(false);
    }
  }

  const total = estimate ? picked.reduce((n, m) => n + estimate.perModel[baseModel(m)], 0) : 0;
  const running = result?.comparison.status === 'running';

  return (
    <div className="stack">
      <button className="link" onClick={back}>
        ‹ Back
      </button>
      <h1>Compare models</h1>
      <p className="muted small">
        Re-reads this photo’s {estimate?.crops ?? '…'} shelf section{estimate?.crops === 1 ? '' : 's'} with each model and scores them against your
        catalog as reviewed. Your catalog isn’t changed.
      </p>

      <section className="card stack">
        <h2>Run a comparison</h2>
        {MODELS.flatMap((m) =>
          SPINE_PROMPTS.map((p) => {
            const v = variantKey(m.id, p.id);
            return (
              <label key={v} className="row between">
                <span className="row">
                  <input type="checkbox" checked={picked.includes(v)} disabled={!picked.includes(v) && picked.length >= MAX_COMPARED} onChange={(e) => setPicked(e.target.checked ? [...picked, v] : picked.filter((x) => x !== v))} />
                  {label(v)}
                </span>
                <span className="muted small">{estimate ? `≈ ${money(estimate.perModel[m.id])}` : ''}</span>
              </label>
            );
          }),
        )}
        <p className="muted small">“Tighter outlines” is a newer version of the spine-reading instructions (Settings › AI models › Spine outlines). Pick up to {MAX_COMPARED}.</p>
        <div className="row between">
          <button className="primary" disabled={picked.length === 0 || starting || running} onClick={start}>
            {running ? 'Running…' : starting ? 'Starting…' : 'Run comparison'}
          </button>
          <span className="small">
            Estimated total <strong>{money(total)}</strong>
          </span>
        </div>
        {estimate && !estimate.measured && <p className="muted small">Estimate uses typical sizes; it gets more accurate after your first scans.</p>}
        {error && <p className="error">{error}</p>}
      </section>

      {history.length > 1 && (
        <select
          value={current ?? ''}
          onChange={(e) => {
            setCurrent(Number(e.target.value));
            setParams({ run: e.target.value }, { replace: true });
          }}
          aria-label="Earlier comparisons"
        >
          {history.map((h) => (
            <option key={h.id} value={h.id}>
              {new Date(h.created_at.replace(' ', 'T') + 'Z').toLocaleString()} · {h.models.map(label).join(', ')} · {money(h.cost ?? 0)}
            </option>
          ))}
        </select>
      )}

      {offline && <p className="error small">{offline} Trying again every few seconds.</p>}
      {result && <Results r={result} showAll={showAll} setShowAll={setShowAll} />}
    </div>
  );
}

function Results({ r, showAll, setShowAll }: { r: Result; showAll: boolean; setShowAll: (b: boolean) => void }) {
  const models = r.comparison.models;
  const running = r.comparison.status === 'running';
  const scores = Object.fromEntries(r.scores.map((s) => [s.model, s])) as Record<string, ModelScore>;
  const best = (f: (s: ModelScore) => number, low = false) => {
    const vals = models.filter((m) => scores[m]).map((m) => f(scores[m]));
    const target = low ? Math.min(...vals) : Math.max(...vals);
    return (m: string) => vals.length > 1 && !!scores[m] && f(scores[m]) === target;
  };
  const accuracy = (s: ModelScore) => (s.known ? s.correct / s.known : 0);

  const metricRows: { name: string; hint?: string; cell: (s: ModelScore) => React.ReactNode; isBest?: (m: string) => boolean }[] = [
    {
      name: 'Correct titles',
      cell: (s) => (
        <>
          {pct(s.correct, s.known)}
          <div className="muted small">
            {s.correct}/{s.known}
          </div>
        </>
      ),
      isBest: best(accuracy),
    },
    { name: 'Wrong but sure', hint: 'would be added without review', cell: (s) => String(s.wrongButSure), isBest: best((s) => s.wrongButSure, true) },
    { name: 'Wrong, unsure', hint: 'would go to review', cell: (s) => String(s.wrong - s.wrongButSure) },
    { name: 'Missed', cell: (s) => String(s.missed), isBest: best((s) => s.missed, true) },
    { name: 'Extra', hint: 'not in your catalog', cell: (s) => String(s.extra) },
    {
      name: 'Overlapping outlines',
      hint: `neighbours covering the same spot; lower is better (catalog now: ${r.referenceOverlapping})`,
      cell: (s) => String(s.overlapping),
      isBest: best((s) => s.overlapping, true),
    },
    { name: 'Sure of it', hint: 'read with high confidence', cell: (s) => pct(s.high, s.spines) },
    { name: 'Cost', cell: (s) => money(s.costUsd), isBest: best((s) => s.costUsd, true) },
    { name: 'Time', cell: (s) => `${s.seconds.toFixed(0)} s`, isBest: best((s) => s.seconds, true) },
  ];

  const interesting = (row: Row) =>
    models.some((m) => {
      const c = row.byModel[m];
      return !c || c.correct === false;
    }) || new Set(models.map((m) => row.byModel[m]?.title.toLowerCase() ?? '')).size > 1;
  const rows = showAll ? r.rows : r.rows.filter(interesting);

  return (
    <>
      {running && (
        <div className="card stack">
          {r.progress.map((p) => (
            <div key={p.model} className="row between small">
              <span>
                <span className="spinner" /> {label(p.model)}
              </span>
              <span className="muted">
                {p.done} of {p.total} sections
              </span>
            </div>
          ))}
        </div>
      )}
      {r.progress.some((p) => p.failed.length) && (
        <p className="error small">
          Some sections failed: {r.progress.flatMap((p) => p.failed.map((f) => `${label(p.model)}: ${f}`)).join(' · ')}
        </p>
      )}
      {r.unresolved > 0 && (
        <p className="warn-text small">
          {r.unresolved} spine{r.unresolved === 1 ? ' is' : 's are'} still waiting for review, so they can’t be scored yet. Finish reviewing this photo for the fairest result.
        </p>
      )}

      <section className="card stack">
        <h2>Scores{running ? ' so far' : ''}</h2>
        <div className="table-scroll">
          <table className="compare">
            <thead>
              <tr>
                <th />
                {models.map((m) => (
                  <th key={m}>{short(m)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {metricRows.map((row) => (
                <tr key={row.name}>
                  <td>
                    {row.name}
                    {row.hint && <div className="muted small">{row.hint}</div>}
                  </td>
                  {models.map((m) => (
                    <td key={m} className={`num ${row.isBest?.(m) ? 'best' : ''}`}>
                      {scores[m] ? row.cell(scores[m]) : '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small">
          Scored against your catalog after review. Books the original scan added without review count as right answers, so the model that did the original scan has a small home advantage.
        </p>
      </section>

      {/* A new run compares other models: start from its first one. */}
      <Outlines key={r.comparison.id} r={r} />

      <section className="card stack">
        <div className="row between">
          <h2>{showAll ? 'All spines' : 'Where they differ'}</h2>
          <button className="link" onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Only differences' : 'Show all'}
          </button>
        </div>
        {rows.length === 0 && <p className="muted">{running ? 'Waiting for results…' : 'All models agree on every spine.'}</p>}
        <ul className="diff-list">
          {rows.map((row, i) => (
            <li key={i} className="row top">
              <SpineCrop photoId={r.photo.id} width={r.photo.width} height={r.photo.height} box={row.bbox} maxHeight={120} />
              <div className="stack grow">
                <div className="small muted">Shelf {row.shelf}</div>
                <div>
                  <strong>{row.answer ?? 'Not reviewed yet'}</strong>
                </div>
                {models.map((m) => {
                  const c = row.byModel[m];
                  const mark = !c ? '—' : c.correct === true ? '✓' : c.correct === false ? '✗' : '·';
                  return (
                    <div key={m} className={`small ${c?.correct === false || !c ? 'error' : ''}`}>
                      {mark} {label(m)}: {c ? `${c.title || '(unreadable)'} · ${c.confidence}` : 'missed'}
                    </div>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/** Each run's outlines drawn on the photo, one run at a time, to judge how tight they are. */
function Outlines({ r }: { r: Result }) {
  const models = r.comparison.models;
  const [shown, setShown] = useState(models[0]);
  const boxes = r.outlines[shown] ?? [];
  if (!r.photo || models.length === 0) return null;
  return (
    <section className="card stack">
      <h2>Outlines</h2>
      <div className="segmented tiny" role="group" aria-label="Whose outlines">
        {models.map((m) => (
          <button key={m} className={m === shown ? 'active' : ''} onClick={() => setShown(m)}>
            {short(m)}
          </button>
        ))}
      </div>
      <PhotoHighlight photoId={r.photo.id} width={r.photo.width} height={r.photo.height} others={boxes.map((b) => b.bbox)} />
      <p className="muted small">
        {boxes.length} outline{boxes.length === 1 ? '' : 's'}. Pinch to zoom in. Good outlines sit on one spine each and meet their neighbours edge to edge.
      </p>
    </section>
  );
}
