import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MODELS, SPINE_PROMPTS, TASKS, variantLabel, type ModelId, type SpinePromptId, type TaskId } from '../../shared/models';
import type { Me } from '../App';
import { api } from '../api';
import { clearCatalog } from '../catalog';
import { clearUnsent, unsentCount } from '../scanQueue';
import { parseMoney } from '../format';
import { Loading, messageOf, useLoad } from '../components/Loading';

interface Usage {
  budget: { spent: number; alert: number; cap: number; calls: number; month_spent: number; reset_at: string | null };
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
  const [resetting, setResetting] = useState(false);
  const [alert, setAlert] = useState('');
  const [cap, setCap] = useState('');
  const [saved, setSaved] = useState(false);
  const [spendError, setSpendError] = useState<string | null>(null);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const { error: loadError, reload: load } = useLoad(() =>
    api<Usage>('/usage').then((r) => {
      setU(r);
      setAlert(String(r.budget.alert));
      setCap(String(r.budget.cap));
    }),
  );

  return (
    <div className="stack">
      <header className="page-head">
        <h1>Settings</h1>
      </header>

      <section className="card stack">
        <h2>AI spending this month</h2>
        {(!u || loadError) && <Loading error={loadError} retry={load} />}
        {u && (
          <>
            <div className="meter">
              <div style={{ width: `${Math.min(100, (u.budget.spent / Math.max(u.budget.cap, 0.01)) * 100)}%` }} />
            </div>
            <p>
              <strong>${u.budget.spent.toFixed(2)}</strong> of ${u.budget.cap.toFixed(2)} cap
              {u.budget.reset_at ? ` since you reset it (${new Date(u.budget.reset_at.replace(' ', 'T') + 'Z').toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })})` : ''} ·{' '}
              {u.budget.calls} calls
            </p>
            <p className="muted small">
              ${u.budget.month_spent.toFixed(2)} this month in total · ${u.allTimeUsd.toFixed(2)} all time. The list below is the whole month.
            </p>
            <div className="row wrap">
              <button
                disabled={u.budget.spent <= 0 || resetting}
                onClick={async () => {
                  if (
                    !confirm(
                      `Reset AI spending to $0?\n\nThe app will let you spend up to your cap ($${u.budget.cap.toFixed(2)}) again from now. ` +
                        `This month's $${u.budget.month_spent.toFixed(2)} still counts on your Anthropic bill; the reset only lets the app continue.`,
                    )
                  )
                    return;
                  setResetting(true);
                  setSpendError(null);
                  try {
                    await api('/budget/reset', { method: 'POST' });
                    load();
                    onChange();
                  } catch (e) {
                    setSpendError(messageOf(e));
                  } finally {
                    setResetting(false);
                  }
                }}
              >
                {resetting ? 'Resetting…' : 'Reset spending'}
              </button>
              <span className="muted small">Starts the cap’s count from $0 again. It also starts over each month.</span>
            </div>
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
            setSpendError(null);
            const amounts = { monthly_alert_usd: parseMoney(alert), monthly_cap_usd: parseMoney(cap) };
            if (amounts.monthly_alert_usd === null || amounts.monthly_cap_usd === null) return setSpendError('Enter both amounts as numbers, e.g. 7.50.');
            try {
              await api('/settings', { method: 'PUT', json: amounts });
              setSaved(true);
              setTimeout(() => setSaved(false), 2000);
              load();
              onChange();
            } catch (err) {
              setSpendError(messageOf(err));
            }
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
        {spendError && <p className="error small">{spendError}</p>}
        <p className="muted small">
          At the cap, AI work (reading spines, Ask, plans) stops until next month, until you reset spending, or until you raise the cap. A scan
          already under way finishes the sections it has started; the rest wait, and Scan › Read the rest picks them up. Browsing and search
          keep working.
        </p>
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
        <BackupStatus me={me} onChange={onChange} />
        <button
          onClick={async () => {
            setSignOutError(null);
            const n = unsentCount();
            if (n && !confirm(`${n === 1 ? 'A photo hasn’t' : `${n} photos haven’t`} been sent yet (see Scan). Signing out deletes ${n === 1 ? 'it' : 'them'} from this phone. Sign out anyway?`)) return;
            try {
              await api('/logout', { method: 'POST' });
              clearCatalog(); // don't leave the book list, or photos, on a phone that's signed out
              await clearUnsent();
              onChange();
            } catch (e) {
              setSignOutError(`Still signed in. ${messageOf(e)}`);
            }
          }}
        >
          Sign out
        </button>
        {signOutError && <p className="error small">{signOutError}</p>}
      </section>
    </div>
  );
}

function ModelSettings({ me, onChange }: { me: Me; onChange: () => void }) {
  const [models, setModels] = useState<Record<TaskId, ModelId>>(me.models);
  const [spinePrompt, setSpinePrompt] = useState<SpinePromptId>(me.spine_prompt ?? 'standard');
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | string>('idle');
  const changed = TASKS.some((t) => models[t.id] !== me.models[t.id]) || spinePrompt !== (me.spine_prompt ?? 'standard');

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
          <tr>
            <td>
              Spine outlines
              <div className="muted small">which version of the spine-reading instructions</div>
            </td>
            <td className="num">
              <select aria-label="Spine outlines" value={spinePrompt} onChange={(e) => setSpinePrompt(e.target.value as SpinePromptId)}>
                {SPINE_PROMPTS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                    {p.id === 'standard' ? ' (default)' : ''}
                  </option>
                ))}
              </select>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="muted small">{MODELS.map((m) => `${m.label}: ${m.note}`).join(' · ')}</p>
      <p className="muted small">
        “Tighter outlines” asks for outlines round the visible spine only, and not to count a book’s own cover as another book. Try it first on a
        bookcase page: Photos › Compare models.
      </p>
      <div className="row">
        <button
          className="primary"
          disabled={!changed || state === 'saving'}
          onClick={async () => {
            setState('saving');
            try {
              await api('/settings', { method: 'PUT', json: { models, spine_prompt: spinePrompt } });
              setState('saved');
              onChange();
            } catch (e) {
              setState(messageOf(e));
            }
          }}
        >
          {state === 'saving' ? 'Saving…' : 'Save models'}
        </button>
        <button
          disabled={TASKS.every((t) => models[t.id] === t.default) && spinePrompt === 'standard'}
          onClick={() => {
            setModels(Object.fromEntries(TASKS.map((t) => [t.id, t.default])) as Record<TaskId, ModelId>);
            setSpinePrompt('standard');
          }}
        >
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
  const [error, setError] = useState<string | null>(null);
  const { error: loadError, reload } = useLoad(() => api<Child>('/child').then(setC));
  if (!c) return loadError ? <Loading error={`Reader: ${loadError}`} retry={reload} /> : null;
  const num = (v: string) => Math.max(0, Math.min(18, Number(v.replace(/[^0-9]/g, '')) || 0));
  return (
    <section className="card stack">
      <h2>Reader</h2>
      <p className="muted small">Used to suggest outgrown books and to plan shelves she can reach.</p>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          if (c.reading_min > c.reading_max) return setError('The reading level goes from the younger age to the older one.');
          try {
            await api('/child', { method: 'PUT', json: { name: c.name, age: c.age, birth_month: c.birth_month || null, reading_min: c.reading_min, reading_max: c.reading_max } });
            setSaved(true);
            setTimeout(() => setSaved(false), 2000);
          } catch (err) {
            setError(messageOf(err));
          }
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
            <span className="range">
              <input inputMode="numeric" aria-label="Reading level from" value={c.reading_min} onChange={(e) => setC({ ...c, reading_min: num(e.target.value) })} />
              to
              <input inputMode="numeric" aria-label="Reading level to" value={c.reading_max} onChange={(e) => setC({ ...c, reading_max: num(e.target.value) })} />
            </span>
          </label>
          <label className="stack">
            <span className="small">Birth month (optional)</span>
            <input type="month" value={c.birth_month ?? ''} onChange={(e) => setC({ ...c, birth_month: e.target.value || null })} />
          </label>
        </div>
        <p className="muted small">With a birth month, her age (and what counts as outgrown) moves up automatically each year.</p>
        <button>{saved ? 'Saved' : 'Save'}</button>
        {error && <p className="error small">{error}</p>}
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

type CoverCounts = Partial<Record<'copied' | 'photo' | 'waiting' | 'retry' | 'missing' | 'no_cover' | 'searching' | 'unsearched', number>>;

/** Covers kept in our own storage: counts, copying the rest now, and searching for missing ones. */
function CoverCopies() {
  const [c, setC] = useState<CoverCounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { error: loadError, reload: load } = useLoad(() => api<CoverCounts>('/covers/status').then(setC));
  const n = (k: keyof CoverCounts) => c?.[k] ?? 0;
  // While copying or searching, refresh the counts every few seconds.
  const active = n('waiting') > 0 || n('searching') > 0 || (started && n('unsearched') > 0);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(load, loadError ? 15_000 : 4000); // slower while the server can't be reached
    return () => clearTimeout(t);
  }, [c, active, loadError]);
  if (!c) return loadError ? <Loading error={`Book covers: ${loadError}`} retry={load} /> : null;
  const pending = n('waiting') + n('retry');
  const without = n('no_cover') + n('missing');
  const post = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      setC(await api<CoverCounts>(path, { method: 'POST' }));
      setStarted(true);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack">
      <h2>Book covers</h2>
      <p className="small">
        {n('copied')} cover{n('copied') === 1 ? '' : 's'} kept in your own storage
        {n('photo') ? `, ${n('photo')} from your photos` : ''}.
        {n('waiting') ? ` ${n('waiting')} being copied…` : ''}
        {n('retry') ? ` ${n('retry')} couldn’t be reached last time.` : ''}
        {active && n('searching') + n('unsearched') ? ` Searching the book databases for ${n('searching') + n('unsearched')} missing cover${n('searching') + n('unsearched') === 1 ? '' : 's'}…` : ''}
      </p>
      <p className="muted small">
        {n('unsearched') > 0 && !active
          ? `${n('unsearched')} book${n('unsearched') === 1 ? '' : 's'} without a cover ${n('unsearched') === 1 ? 'hasn’t' : 'haven’t'} been looked for yet beyond the record ${n('unsearched') === 1 ? 'it was' : 'they were'} matched to.${without ? ` ${without} more ${without === 1 ? 'has' : 'have'} none anywhere we’ve looked.` : ''}`
          : without
            ? `${without} book${without === 1 ? ' has' : 's have'} no cover anywhere we’ve looked (by ISBN, other editions, and title + author).`
            : active
              ? ''
              : 'Every book has a cover.'}{' '}
        Find › Filters › Cover › No cover lists books without one, with a 📷 button: your photo becomes the cover.
      </p>
      {!active && n('unsearched') > 0 && (
        <button className="primary" disabled={busy} onClick={() => post('/covers/search')}>
          Look for {n('unsearched')} missing cover{n('unsearched') === 1 ? '' : 's'}
        </button>
      )}
      {!active && n('unsearched') === 0 && without > 0 && (
        <button disabled={busy} onClick={() => post('/covers/search')}>
          Search again for missing covers
        </button>
      )}
      {pending > 0 && (
        <button disabled={busy} onClick={() => post('/covers/copy')}>
          {busy ? 'Starting…' : `Copy ${pending} cover${pending === 1 ? '' : 's'} now`}
        </button>
      )}
      {error && <p className="error small">{error}</p>}
    </section>
  );
}

/** When the catalog was last backed up, with a warning if it's overdue, and Back up now. */
function BackupStatus({ me, onChange }: { me: Me; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const b = me.backup;
  const when = b?.last_at
    ? new Date(b.last_at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;
  return (
    <div className="stack">
      <p className={`small ${b?.stale ? 'warn-text' : ''}`}>
        {when ? `Last backup: ${when}.` : 'No backup yet.'}
        {b?.stale && when ? ' That’s over a week ago: the weekly backup may have stopped running.' : ''}
      </p>
      <p className="muted small">
        The catalog is backed up every Sunday to Cloudflare R2 (last 8 kept). Use Find › Export CSV for a copy any time.
      </p>
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const before = me.backup?.last_at ?? null;
            await api('/backup', { method: 'POST' });
            // Each table is saved by its own background job: wait for the run to finish.
            for (let i = 0; i < 20; i++) {
              await new Promise((r) => setTimeout(r, 2000));
              const now = (await api<Me>('/me')).backup?.last_at ?? null;
              if (now !== before) break;
              if (i === 19) setError('The backup is taking longer than usual; it will show here once done.');
            }
            onChange();
          } catch (e) {
            setError(messageOf(e));
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Backing up…' : 'Back up now'}
      </button>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/** Jump straight to any earlier model comparison. */
function PastComparisons() {
  const nav = useNavigate();
  const [runs, setRuns] = useState<PastRun[] | null>(null);
  const { error, reload } = useLoad(() => api<{ comparisons: PastRun[] }>('/comparisons').then((r) => setRuns(r.comparisons)));
  if (!runs) return error ? <Loading error={`Model comparisons: ${error}`} retry={reload} /> : null;
  const label = (r: PastRun) => {
    const when = new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const where = `${r.room} › ${r.bookcase}${r.scope === 'all' ? '' : ` › shelf ${r.scope.join(', ')}`}${r.part !== 'whole' ? ` (${r.part} part)` : ''}`;
    const models = r.models.map((m) => variantLabel(m, true)).join(' / ');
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
