import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MODELS, TASKS, type ModelId, type TaskId } from '../../shared/models';
import type { Me } from '../App';
import { api } from '../api';

interface Usage {
  budget: { spent: number; alert: number; cap: number; calls: number };
  byPurpose: { purpose: string; model: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: number }[];
  allTimeUsd: number;
  counts: { books: number; photos: number; review: number };
}

const PURPOSE: Record<string, string> = {
  read_shelf: 'Reading spines',
  layout: 'Finding shelves',
  classify: 'Classifying books',
  parse_description: 'Understanding descriptions',
  identify_cover: 'Cover photos',
  compare: 'Model comparison',
  ask: 'Ask',
  plan: 'Reorganisation plans',
};

export function Settings({ me, onChange }: { me: Me; onChange: () => void }) {
  const [u, setU] = useState<Usage | null>(null);
  const [alert, setAlert] = useState('');
  const [cap, setCap] = useState('');
  const [saved, setSaved] = useState(false);

  const load = () =>
    api<Usage>('/usage').then((r) => {
      setU(r);
      setAlert(String(r.budget.alert));
      setCap(String(r.budget.cap));
    });
  useEffect(() => {
    load();
  }, []);

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Settings</h1>
      </header>

      <section className="card stack">
        <h2>AI spending this month</h2>
        {u && (
          <>
            <div className="meter">
              <div style={{ width: `${Math.min(100, (u.budget.spent / Math.max(u.budget.cap, 0.01)) * 100)}%` }} />
            </div>
            <p>
              <strong>${u.budget.spent.toFixed(2)}</strong> of ${u.budget.cap.toFixed(2)} cap · {u.budget.calls} calls · ${u.allTimeUsd.toFixed(2)} all time
            </p>
            <table>
              <tbody>
                {u.byPurpose.map((p) => (
                  <tr key={`${p.purpose}-${p.model}`}>
                    <td>
                      {PURPOSE[p.purpose] ?? p.purpose} <span className="muted small">· {MODELS.find((m) => m.id === p.model)?.label ?? p.model}</span>
                    </td>
                    <td className="num">{p.calls}</td>
                    <td className="num">${p.cost_usd.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
        <form
          className="row wrap"
          onSubmit={async (e) => {
            e.preventDefault();
            await api('/settings', { method: 'PUT', json: { monthly_alert_usd: Number(alert), monthly_cap_usd: Number(cap) } });
            setSaved(true);
            setTimeout(() => setSaved(false), 2000);
            load();
            onChange();
          }}
        >
          <label className="stack">
            <span className="small">Alert at ($)</span>
            <input className="narrow" inputMode="decimal" value={alert} onChange={(e) => setAlert(e.target.value)} />
          </label>
          <label className="stack">
            <span className="small">Hard cap ($)</span>
            <input className="narrow" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} />
          </label>
          <button>{saved ? 'Saved' : 'Save'}</button>
        </form>
        <p className="muted small">At the cap, new scans stop until next month or until you raise it. Browsing and search keep working.</p>
      </section>

      <PastComparisons />

      <ChildProfile />

      <ModelSettings me={me} onChange={onChange} />

      <CoverCopies />

      <section className="card stack">
        <h2>About</h2>
        <p className="small">Claude API key: {me.ai_configured ? 'set' : 'not set'}</p>
        {u && (
          <p className="small">
            {u.counts.books} books · {u.counts.photos} photos · {u.counts.review} waiting for review
          </p>
        )}
        <p className="muted small">The catalog is backed up weekly to Cloudflare R2 (last 8 weeks kept). Use Books › Export CSV for a copy any time.</p>
        <button
          onClick={async () => {
            await api('/logout', { method: 'POST' });
            onChange();
          }}
        >
          Sign out
        </button>
      </section>
    </div>
  );
}

function ModelSettings({ me, onChange }: { me: Me; onChange: () => void }) {
  const [models, setModels] = useState<Record<TaskId, ModelId>>(me.models);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | string>('idle');
  const changed = TASKS.some((t) => models[t.id] !== me.models[t.id]);

  return (
    <section className="card stack">
      <h2>AI models</h2>
      <p className="muted small">Which Claude model does each job. Changes apply to the next scan; no redeploy needed.</p>
      <table>
        <tbody>
          {TASKS.map((t) => (
            <tr key={t.id}>
              <td>{t.label}</td>
              <td className="num">
                <select
                  aria-label={`Model for ${t.label}`}
                  value={models[t.id]}
                  onChange={(e) => setModels({ ...models, [t.id]: e.target.value as ModelId })}
                >
                  {MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                      {m.id === t.default ? ' (default)' : ''}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">{MODELS.map((m) => `${m.label}: ${m.note}`).join(' · ')}</p>
      <div className="row">
        <button
          className="primary"
          disabled={!changed || state === 'saving'}
          onClick={async () => {
            setState('saving');
            try {
              await api('/settings', { method: 'PUT', json: { models } });
              setState('saved');
              onChange();
            } catch (e) {
              setState(e instanceof Error ? e.message : String(e));
            }
          }}
        >
          {state === 'saving' ? 'Saving…' : 'Save models'}
        </button>
        <button disabled={TASKS.every((t) => models[t.id] === t.default)} onClick={() => setModels(Object.fromEntries(TASKS.map((t) => [t.id, t.default])) as Record<TaskId, ModelId>)}>
          Reset to defaults
        </button>
        {state === 'saved' && !changed && <span className="muted small">Saved</span>}
      </div>
      {state !== 'idle' && state !== 'saving' && state !== 'saved' && <p className="error">{state}</p>}
    </section>
  );
}

interface Child {
  name: string;
  age: number;
  birth_month: string | null;
  reading_min: number;
  reading_max: number;
  current_age?: number;
}

/** Used by Organize › Outgrown and by reorganisation plans. */
function ChildProfile() {
  const [c, setC] = useState<Child | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    api<Child>('/child').then(setC);
  }, []);
  if (!c) return null;
  const num = (v: string) => Math.max(0, Math.min(18, Number(v.replace(/[^0-9]/g, '')) || 0));
  return (
    <section className="card stack">
      <h2>Reader</h2>
      <p className="muted small">Used to suggest outgrown books and to plan shelves she can reach.</p>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          await api('/child', { method: 'PUT', json: { name: c.name, age: c.age, birth_month: c.birth_month || null, reading_min: c.reading_min, reading_max: c.reading_max } });
          setSaved(true);
          setTimeout(() => setSaved(false), 2000);
        }}
      >
        <div className="row wrap">
          <label className="stack">
            <span className="small">Name</span>
            <input value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} />
          </label>
          <label className="stack">
            <span className="small">Age</span>
            <input className="narrow" inputMode="numeric" value={c.age} onChange={(e) => setC({ ...c, age: num(e.target.value) })} />
          </label>
        </div>
        <div className="row wrap">
          <label className="stack">
            <span className="small">Reading level (ages)</span>
            <span className="row">
              <input className="narrow" inputMode="numeric" value={c.reading_min} onChange={(e) => setC({ ...c, reading_min: num(e.target.value) })} />
              to
              <input className="narrow" inputMode="numeric" value={c.reading_max} onChange={(e) => setC({ ...c, reading_max: num(e.target.value) })} />
            </span>
          </label>
          <label className="stack">
            <span className="small">Birth month (optional)</span>
            <input type="month" value={c.birth_month ?? ''} onChange={(e) => setC({ ...c, birth_month: e.target.value || null })} />
          </label>
        </div>
        <p className="muted small">With a birth month, her age (and what counts as outgrown) moves up automatically each year.</p>
        <button>{saved ? 'Saved' : 'Save'}</button>
      </form>
    </section>
  );
}

interface PastRun {
  id: number;
  photo_id: number;
  models: string[];
  status: string;
  created_at: string;
  cost: number | null;
  room: string;
  bookcase: string;
  scope: 'all' | number[];
  part: string;
}

type CoverCounts = Partial<Record<'copied' | 'photo' | 'waiting' | 'retry' | 'missing' | 'no_cover', number>>;

/** Covers kept in our own storage: how many, and a button to copy the rest now. */
function CoverCopies() {
  const [c, setC] = useState<CoverCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api<CoverCounts>('/covers/status').then(setC);
  useEffect(() => {
    load();
  }, []);
  // While copying, refresh the counts every few seconds.
  useEffect(() => {
    if (!c?.waiting) return;
    const t = setTimeout(load, 4000);
    return () => clearTimeout(t);
  }, [c]);
  if (!c) return null;
  const n = (k: keyof CoverCounts) => c[k] ?? 0;
  const pending = n('waiting') + n('retry');
  return (
    <section className="card stack">
      <h2>Book covers</h2>
      <p className="small">
        {n('copied')} cover{n('copied') === 1 ? '' : 's'} kept in your own storage
        {n('photo') ? `, ${n('photo')} from your cover photos` : ''}.
        {n('waiting') ? ` ${n('waiting')} being copied…` : ''}
        {n('retry') ? ` ${n('retry')} couldn’t be reached last time.` : ''}
      </p>
      <p className="muted small">
        {n('no_cover') + n('missing')} book{n('no_cover') + n('missing') === 1 ? ' has' : 's have'} no cover in the book databases; a cover photo taken in Deeper look
        becomes their cover. New covers are copied after each scan, and the weekly job retries any that failed.
      </p>
      {pending > 0 && (
        <button
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              setC(await api<CoverCounts>('/covers/copy', { method: 'POST' }));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Starting…' : `Copy ${pending} cover${pending === 1 ? '' : 's'} now`}
        </button>
      )}
    </section>
  );
}

/** Jump straight to any earlier model comparison. */
function PastComparisons() {
  const nav = useNavigate();
  const [runs, setRuns] = useState<PastRun[] | null>(null);
  useEffect(() => {
    api<{ comparisons: PastRun[] }>('/comparisons').then((r) => setRuns(r.comparisons));
  }, []);
  if (!runs) return null;
  const label = (r: PastRun) => {
    const when = new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const where = `${r.room} › ${r.bookcase}${r.scope === 'all' ? '' : ` › shelf ${r.scope.join(', ')}`}${r.part !== 'whole' ? ` (${r.part} part)` : ''}`;
    const models = r.models.map((m) => MODELS.find((x) => x.id === m)?.label.replace(/ [0-9.]+$/, '') ?? m).join('/');
    return `${when} · ${where} · ${models} · $${(r.cost ?? 0).toFixed(2)}${r.status === 'running' ? ' · running' : ''}`;
  };
  return (
    <section className="card stack">
      <h2>Model comparisons</h2>
      {runs.length === 0 ? (
        <p className="muted small">None yet. Start one from a bookcase page: Photos › Compare models.</p>
      ) : (
        <>
          <select
            aria-label="Open a model comparison"
            value=""
            onChange={(e) => {
              const r = runs.find((x) => x.id === Number(e.target.value));
              if (r) nav(`/photos/${r.photo_id}/compare?run=${r.id}`);
            }}
          >
            <option value="" disabled>
              Open a past comparison ({runs.length})…
            </option>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {label(r)}
              </option>
            ))}
          </select>
          <p className="muted small">Newest first. New runs start from a bookcase page: Photos › Compare models.</p>
        </>
      )}
    </section>
  );
}
