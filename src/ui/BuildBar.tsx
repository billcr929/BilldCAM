// Extrude, Cut or Carve the picked shapes and areas: "start from X, go Y".
// The result shows in both views until OK.

import { useEffect, useMemo, useState } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, BuildStep, Go, Level, Profile, StartFrom, StepKind } from '../core/model';
import type { BuiltModel } from '../core/solid';
import { formatLength, parseLength, type Units } from '../core/units';

export interface BuildTarget {
  /** The step being changed, or null for a new one. */
  readonly stepId: string | null;
  readonly kind: StepKind;
}

interface Props {
  doc: BilldDocument;
  model: BuiltModel;
  target: BuildTarget;
  /** What the step works on, from the current selection. */
  profiles: readonly Profile[];
  onPreview(cmd: Command | null): void;
  /** Why the previewed step can't be built, if it can't. */
  previewError?: string | null;
  onApply(cmd: Command): void;
  onClose(): void;
}

const KINDS: [StepKind, string][] = [
  ['extrude', 'Extrude'],
  ['cut', 'Cut'],
  ['carve', 'Carve'],
];

/** Starting distances, as typed, for a new step. */
const DEFAULT_GO: Record<Units, Record<StepKind, string>> = {
  in: { extrude: '0.5', cut: '0.25', carve: '0.1' },
  mm: { extrude: '12', cut: '6', carve: '3' },
};

const defaultStart = (kind: StepKind): string => (kind === 'extrude' ? 'sketch' : 'top');

/** A value another step holds, as a select option: "value:S4:bottom". */
const valueKey = (l: { stepId: string; value: 'top' | 'bottom' }) => `value:${l.stepId}:${l.value}`;

function startKey(s: StartFrom): string {
  return s.kind === 'value' ? valueKey(s) : s.kind;
}

export function valueLabel(step: BuildStep, value: 'top' | 'bottom'): string {
  if (value === 'top') return `${step.name} top`;
  return `${step.name} ${step.kind === 'cut' ? 'floor' : 'bottom'}`;
}

export function BuildBar({ doc, model, target, profiles, onPreview, previewError, onApply, onClose }: Props) {
  const editing = target.stepId ? doc.steps.find((s) => s.id === target.stepId) : undefined;
  const index = editing ? doc.steps.indexOf(editing) : doc.steps.length;
  const len = (mm: number) => formatLength(mm, doc.units, false);

  const [kind, setKind] = useState<StepKind>(editing?.kind ?? target.kind);
  const [start, setStart] = useState(editing ? startKey(editing.start) : defaultStart(target.kind));
  const [startZ, setStartZ] = useState(editing?.start.kind === 'height' ? len(editing.start.z) : '0');
  const [goKind, setGoKind] = useState<Go['kind']>(editing?.go.kind ?? 'distance');
  const [dist, setDist] = useState(editing?.go.kind === 'distance' ? len(editing.go.d) : DEFAULT_GO[doc.units][target.kind]);
  const [upTo, setUpTo] = useState(editing?.go.kind === 'upTo' ? (editing.go.level.kind === 'height' ? 'height' : valueKey(editing.go.level)) : 'height');
  const [upToZ, setUpToZ] = useState(editing?.go.kind === 'upTo' && editing.go.level.kind === 'height' ? len(editing.go.level.z) : '');

  // Values of the steps above this one that can be started from or gone to.
  const values = useMemo(() => {
    const out: { key: string; label: string }[] = [];
    doc.steps.slice(0, index).forEach((s, i) => {
      if (model.steps[i]?.error) return;
      out.push({ key: valueKey({ stepId: s.id, value: 'top' }), label: valueLabel(s, 'top') });
      out.push({ key: valueKey({ stepId: s.id, value: 'bottom' }), label: valueLabel(s, 'bottom') });
    });
    return out;
  }, [doc.steps, index, model.steps]);

  const pickKind = (k: StepKind) => {
    // A new step's start and distance follow the kind until they are changed.
    if (!editing && start === defaultStart(kind)) setStart(defaultStart(k));
    if (!editing && dist === DEFAULT_GO[doc.units][kind]) setDist(DEFAULT_GO[doc.units][k]);
    if (k === 'extrude' && goKind === 'through') setGoKind('distance');
    setKind(k);
  };

  const result = useMemo((): Command | string => {
    if (profiles.length === 0) return 'No shapes or areas selected';
    const level = (key: string, z: string): Level | string => {
      if (key === 'height') {
        const v = parseLength(z, doc.units);
        return v === null ? 'Height is not a number' : { kind: 'height', z: v };
      }
      const [, stepId, value] = key.split(':');
      return { kind: 'value', stepId: stepId!, value: value === 'top' ? 'top' : 'bottom' };
    };
    let s: StartFrom;
    if (start === 'sketch' || start === 'top') s = { kind: start };
    else {
      const l = level(start, startZ);
      if (typeof l === 'string') return l;
      s = l;
    }
    let go: Go;
    if (goKind === 'distance') {
      const d = parseLength(dist, doc.units);
      if (d === null || d <= 0) return 'Distance must be more than zero';
      go = { kind: 'distance', d };
    } else if (goKind === 'upTo') {
      const l = level(upTo, upToZ);
      if (typeof l === 'string') return l;
      go = { kind: 'upTo', level: l };
    } else go = { kind: 'through' };
    return editing ? { type: 'updateStep', id: editing.id, kind, profiles, start: s, go } : { type: 'addStep', kind, profiles, start: s, go };
  }, [profiles, start, startZ, goKind, dist, upTo, upToZ, kind, editing, doc.units]);

  useEffect(() => {
    onPreview(typeof result === 'string' ? null : result);
  }, [result, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const apply = () => {
    if (typeof result !== 'string') onApply(result);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      apply();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };
  const up = kind === 'extrude';

  return (
    <div className="tool-opts" role="group" aria-label="Build" onKeyDown={keys}>
      <span className="strong">{editing ? editing.name : 'New step'}</span>
      <span className="opts-sep" />
      <div className="seg-group" role="group" aria-label="Kind">
        {KINDS.map(([k, label]) => (
          <button key={k} className={'seg' + (kind === k ? ' on' : '')} aria-pressed={kind === k} onClick={() => pickKind(k)}>
            {label}
          </button>
        ))}
      </div>
      <span className="opts-sep" />
      <label>
        Start
        <select className="fld" aria-label="Start from" value={start} onChange={(e) => setStart(e.target.value)}>
          <option value="sketch">Sketch</option>
          <option value="top">Top</option>
          <option value="height">Height</option>
          {values.map((v) => (
            <option key={v.key} value={v.key}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
      {start === 'height' && <input className="fld num" aria-label="Start height" value={startZ} onChange={(e) => setStartZ(e.target.value)} />}
      <label>
        {up ? 'Up' : 'Down'}
        <select className="fld" aria-label="Go" value={goKind} onChange={(e) => setGoKind(e.target.value as Go['kind'])}>
          <option value="distance">Distance</option>
          <option value="upTo">To</option>
          {!up && <option value="through">Through</option>}
        </select>
      </label>
      {goKind === 'distance' && <input className="fld num" aria-label="Distance" autoFocus value={dist} onChange={(e) => setDist(e.target.value)} onFocus={(e) => e.target.select()} />}
      {goKind === 'upTo' && (
        <>
          <select className="fld" aria-label="To" value={upTo} onChange={(e) => setUpTo(e.target.value)}>
            <option value="height">Height</option>
            {values.map((v) => (
              <option key={v.key} value={v.key}>
                {v.label}
              </option>
            ))}
          </select>
          {upTo === 'height' && <input className="fld num" aria-label="To height" value={upToZ} onChange={(e) => setUpToZ(e.target.value)} />}
        </>
      )}
      {(typeof result === 'string' || previewError) && <span className="opts-error">{typeof result === 'string' ? result : previewError}</span>}
      <span className="opts-sep" />
      <button className="btn small pri" disabled={typeof result === 'string'} onClick={apply}>
        OK
      </button>
      <button className="btn small" onClick={onClose}>
        Cancel
      </button>
    </div>
  );
}
