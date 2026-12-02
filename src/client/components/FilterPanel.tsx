// Find's filter panel: one row per category; tapping a row opens its checklist. Where lists bookcases
// grouped by room, and a room's box ticks all of its bookcases.
import { useEffect, useRef, useState } from 'react';
import type { Choice, FilterKey, Filters } from '../filters';
import { chipsFor, FILTER_KEYS, FILTER_LABELS, roomsOf, summaryFor } from '../filters';

type Choices = Record<FilterKey, Choice[]>;
type Counts = Map<FilterKey, Map<string, number>>;
type SetFilter = (key: FilterKey, values: string[]) => void;

export function FilterPanel({ filters, choices, counts, set, clearAll }: { filters: Filters; choices: Choices; counts: Counts; set: SetFilter; clearAll: () => void }) {
  const [openKey, setOpenKey] = useState<FilterKey | null>(null);
  const keys = FILTER_KEYS.filter((k) => choices[k].length > 0);

  return (
    <div className="card filter-panel">
      {keys.map((k) => {
        const isOpen = openKey === k;
        const picked = filters[k];
        const n = counts.get(k)!;
        return (
          <div key={k} className="filter-cat">
            <button className={`filter-row${picked.length ? ' on' : ''}`} aria-expanded={isOpen} onClick={() => setOpenKey(isOpen ? null : k)}>
              <span>{FILTER_LABELS[k]}</span>
              <span className="filter-summary">{summaryFor(k, filters, choices)}</span>
              <span aria-hidden="true">{isOpen ? '▴' : '▾'}</span>
            </button>
            {isOpen && (
              <div className="filter-choices">
                <div className="row small">
                  <button className="link" onClick={() => set(k, choices[k].filter((c) => n.get(c.value)! > 0 || picked.includes(c.value)).map((c) => c.value))}>
                    All
                  </button>
                  <button className="link" disabled={!picked.length} onClick={() => set(k, [])}>
                    Clear
                  </button>
                </div>
                {k === 'where' ? (
                  <WhereList cases={choices.where} picked={picked} counts={n} set={(vs) => set('where', vs)} />
                ) : (
                  choices[k].map((c) => <Check key={c.value} label={c.label} count={n.get(c.value)!} checked={picked.includes(c.value)} onChange={(on) => set(k, toggle(picked, [c.value], on))} />)
                )}
              </div>
            )}
          </div>
        );
      })}
      {FILTER_KEYS.some((k) => filters[k].length) && (
        <button className="link" onClick={clearAll}>
          Clear all filters
        </button>
      )}
    </div>
  );
}

function toggle(picked: string[], values: string[], on: boolean): string[] {
  return on ? [...new Set([...picked, ...values])] : picked.filter((p) => !values.includes(p));
}

function WhereList({ cases, picked, counts, set }: { cases: Choice[]; picked: string[]; counts: Map<string, number>; set: (vs: string[]) => void }) {
  return (
    <>
      {roomsOf(cases).map((r) => {
        const ids = r.cases.map((c) => c.value);
        const ticked = ids.filter((id) => picked.includes(id)).length;
        return (
          <div key={r.id} className="filter-room">
            <Check
              label={r.name}
              strong
              count={ids.reduce((sum, id) => sum + counts.get(id)!, 0)}
              checked={ticked === ids.length}
              mixed={ticked > 0 && ticked < ids.length}
              onChange={(on) => set(toggle(picked, ids, on))}
            />
            <div className="filter-cases">
              {r.cases.map((c) => (
                <Check key={c.value} label={c.label} count={counts.get(c.value)!} checked={picked.includes(c.value)} onChange={(on) => set(toggle(picked, [c.value], on))} />
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}

function Check({ label, count, checked, mixed, strong, onChange }: { label: string; count: number; checked: boolean; mixed?: boolean; strong?: boolean; onChange: (on: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = !!mixed;
  }, [mixed]);
  // A choice that would find nothing is greyed, but stays usable if it is already ticked.
  const empty = count === 0 && !checked;
  return (
    <label className={`filter-check${empty ? ' empty' : ''}${strong ? ' strong' : ''}`}>
      <input ref={ref} type="checkbox" checked={checked} disabled={empty && !mixed} onChange={(e) => onChange(mixed ? true : e.target.checked)} />
      <span>{label}</span>
      <span className="filter-count">{count}</span>
    </label>
  );
}

/** What is ticked, above the results: tap a chip to remove it. */
export function FilterChips({ filters, choices, set, clearAll }: { filters: Filters; choices: Choices; set: SetFilter; clearAll: () => void }) {
  const chips = FILTER_KEYS.flatMap((k) => chipsFor(k, filters, choices).map((c) => ({ ...c, key: k })));
  return (
    <div className="row wrap filter-chips">
      {chips.map((c) => (
        <button key={`${c.key}:${c.label}`} className="chip-button" aria-label={`Remove ${FILTER_LABELS[c.key]}: ${c.label}`} onClick={() => set(c.key, c.without)}>
          {c.label} ✕
        </button>
      ))}
      {chips.length > 1 && (
        <button className="link" onClick={clearAll}>
          Clear all
        </button>
      )}
    </div>
  );
}
