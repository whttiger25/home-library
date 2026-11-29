import { useEffect, useState } from 'react';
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

      <ModelSettings me={me} onChange={onChange} />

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
