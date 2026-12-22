// Extrude, Cut or Carve the picked shapes and areas: "start from X, go Y".
// Start and To can be a face of the model, picked by clicking it in the 2D
// view or in the feature list. The result shows in both views until OK.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, BuildStep, Go, Level, Profile, Side, StartFrom, StepKind } from '../core/model';
import { stepFace } from '../core/solid';
import { DEFAULT_WALL_ANGLE } from '../core/stepCommands';
import { formatLength, parseLength, parseNumber, type Units } from '../core/units';

export interface BuildTarget {
  /** The step being changed, or null for a new one. */
  readonly stepId: string | null;
  readonly kind: StepKind;
}

/** Which box a face click fills in. */
export type FaceSlot = 'start' | 'to';

interface Props {
  doc: BilldDocument;
  target: BuildTarget;
  /** What the step works on, from the current selection. */
  profiles: readonly Profile[];
  /** The box waiting for a face click, if any. */
  picking: FaceSlot | null;
  onPicking(slot: FaceSlot | null): void;
  /** The last face clicked: applied to the box that was waiting. `n` counts clicks. */
  picked: { slot: FaceSlot; level: Level; n: number } | null;
  /** The face a cut is made from, so the 2D view can show that one. */
  onSide(side: Side): void;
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

type StartMode = 'sketch' | 'top' | 'height' | 'face';
const defaultStart = (kind: StepKind): StartMode => (kind === 'extrude' ? 'sketch' : 'top');

export function valueLabel(step: BuildStep, value: 'top' | 'bottom'): string {
  return `${step.name} ${step.kind !== 'extrude' && value === stepFace(step) ? 'floor' : value}`;
}

function levelLabel(doc: BilldDocument, l: Level): string {
  if (l.kind === 'height') return `Height ${formatLength(l.z, doc.units)}`;
  const s = doc.steps.find((x) => x.id === l.stepId);
  return s ? valueLabel(s, l.value) : 'Missing step';
}

export function BuildBar(props: Props) {
  const { doc, target, profiles, picking, onPicking, picked, onSide, onPreview, previewError, onApply, onClose } = props;
  const editing = target.stepId ? doc.steps.find((s) => s.id === target.stepId) : undefined;
  const len = (mm: number) => formatLength(mm, doc.units, false);
  const startOf = (s: StartFrom | undefined): StartMode => (!s ? defaultStart(target.kind) : s.kind === 'value' ? 'face' : s.kind);

  const [kind, setKind] = useState<StepKind>(editing?.kind ?? target.kind);
  const [from, setFrom] = useState<Side>(editing?.side ?? 'top');
  const side: Side = kind === 'extrude' ? 'top' : from;
  useEffect(() => onSide(side), [side, onSide]);
  const [start, setStart] = useState<StartMode>(startOf(editing?.start));
  const [startZ, setStartZ] = useState(editing?.start.kind === 'height' ? len(editing.start.z) : '0');
  const [startFace, setStartFace] = useState<Level | null>(editing?.start.kind === 'value' ? editing.start : null);
  const [goKind, setGoKind] = useState<Go['kind']>(editing?.go.kind ?? 'distance');
  const [dist, setDist] = useState(editing?.go.kind === 'distance' ? len(editing.go.d) : DEFAULT_GO[doc.units][target.kind]);
  const editTo = editing?.go.kind === 'upTo' ? editing.go.level : null;
  const [toMode, setToMode] = useState<'height' | 'face'>(editTo?.kind === 'value' ? 'face' : 'height');
  const [toZ, setToZ] = useState(editTo?.kind === 'height' ? len(editTo.z) : '');
  const [toFace, setToFace] = useState<Level | null>(editTo?.kind === 'value' ? editTo : null);
  const [angle, setAngle] = useState(String(editing?.wallAngle ?? DEFAULT_WALL_ANGLE));

  // A face clicked in the 2D view or the feature list fills the box that was waiting for it.
  const pickCount = picked?.n;
  const firstPick = useRef(pickCount);
  useEffect(() => {
    // A click from before this bar opened belongs to an earlier step.
    if (!picked || picked.n === firstPick.current) return;
    if (picked.slot === 'start') {
      if (picked.level.kind === 'height') {
        setStart('height');
        setStartZ(formatLength(picked.level.z, doc.units, false));
      } else {
        setStart('face');
        setStartFace(picked.level);
      }
    } else if (picked.level.kind === 'height') {
      setToMode('height');
      setToZ(formatLength(picked.level.z, doc.units, false));
    } else {
      setToMode('face');
      setToFace(picked.level);
    }
    // Only a new click counts, not a re-render.
  }, [pickCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickKind = (k: StepKind) => {
    // A new step's start and distance follow the kind until they are changed.
    if (!editing && start === defaultStart(kind)) setStart(defaultStart(k));
    if (!editing && dist === DEFAULT_GO[doc.units][kind]) setDist(DEFAULT_GO[doc.units][k]);
    if (k === 'extrude' && goKind === 'through') setGoKind('distance');
    setKind(k);
  };
  const pickStart = (m: StartMode) => {
    setStart(m);
    onPicking(m === 'face' && !startFace ? 'start' : null);
  };

  const result = useMemo((): Command | string => {
    if (profiles.length === 0) return 'No shapes or areas selected';
    const height = (z: string): Level | string => {
      const v = parseLength(z, doc.units);
      return v === null ? 'Height is not a number' : { kind: 'height', z: v };
    };
    let s: StartFrom;
    if (start === 'sketch' || start === 'top') s = { kind: start };
    else if (start === 'face') {
      if (!startFace) return 'Click a face to start from';
      s = startFace;
    } else {
      const l = height(startZ);
      if (typeof l === 'string') return l;
      s = l;
    }
    let go: Go;
    if (goKind === 'distance') {
      const d = parseLength(dist, doc.units);
      if (d === null || d <= 0) return `${kind === 'extrude' ? 'Height' : 'Depth'} must be more than zero`;
      go = { kind: 'distance', d };
    } else if (goKind === 'upTo') {
      let l: Level | string;
      if (toMode === 'face') {
        if (!toFace) return 'Click a face to go to';
        l = toFace;
      } else l = height(toZ);
      if (typeof l === 'string') return l;
      go = { kind: 'upTo', level: l };
    } else go = { kind: 'through' };
    let wallAngle: number | undefined;
    if (kind === 'carve') {
      const a = parseNumber(angle.replace('°', ''));
      if (a === null || a < 0 || a >= 89) return 'Wall angle must be from 0° to less than 89°';
      wallAngle = a;
    }
    const spec = { kind, profiles, start: s, go, ...(wallAngle !== undefined ? { wallAngle } : {}), side: side === 'bottom' ? ('bottom' as const) : undefined };
    return editing ? { type: 'updateStep', id: editing.id, ...spec } : { type: 'addStep', ...spec };
  }, [profiles, start, startZ, startFace, goKind, dist, toMode, toZ, toFace, kind, side, angle, editing, doc.units]);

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
      if (picking) onPicking(null);
      else onClose();
    }
  };
  const up = kind === 'extrude';
  const faceButton = (slot: FaceSlot, face: Level | null) => (
    <button
      className={'btn small face-pick' + (picking === slot ? ' on' : '')}
      aria-label={slot === 'start' ? 'Start face' : 'To face'}
      aria-pressed={picking === slot}
      onClick={() => onPicking(picking === slot ? null : slot)}
    >
      {picking === slot ? 'Click a face…' : face ? levelLabel(doc, face) : 'Pick face'}
    </button>
  );
  const error = typeof result === 'string' ? (picking ? null : result) : previewError;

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
      {kind !== 'extrude' && (
        <div className="seg-group" role="group" aria-label="Cut from">
          {(['top', 'bottom'] as const).map((s) => (
            <button key={s} className={'seg' + (from === s ? ' on' : '')} aria-pressed={from === s} onClick={() => setFrom(s)}>
              {s === 'top' ? 'From top' : 'From bottom'}
            </button>
          ))}
        </div>
      )}
      <span className="opts-sep" />
      <span className="opt-label">Start</span>
      <div className="seg-group" role="group" aria-label="Start from">
        {(['sketch', 'top', 'height', 'face'] as const).map((m) => (
          <button key={m} className={'seg' + (start === m ? ' on' : '')} aria-pressed={start === m} onClick={() => pickStart(m)}>
            {m === 'sketch' ? 'Sketch' : m === 'top' ? (side === 'bottom' ? 'Bottom' : 'Top') : m === 'height' ? 'Height' : 'Face'}
          </button>
        ))}
      </div>
      {start === 'height' && <input className="fld num" aria-label="Start height" value={startZ} onChange={(e) => setStartZ(e.target.value)} />}
      {start === 'face' && faceButton('start', startFace)}
      <span className="opts-sep" />
      <label>
        {up || side === 'bottom' ? 'Up' : 'Down'}
        <select
          className="fld"
          aria-label="Go"
          value={goKind}
          onChange={(e) => {
            setGoKind(e.target.value as Go['kind']);
            if (picking === 'to') onPicking(null);
          }}
        >
          <option value="distance">{up ? 'Height' : 'Depth'}</option>
          <option value="upTo">To</option>
          {!up && <option value="through">Through</option>}
        </select>
      </label>
      {goKind === 'distance' && (
        <input className="fld num" aria-label="Distance" autoFocus value={dist} onChange={(e) => setDist(e.target.value)} onFocus={(e) => e.target.select()} />
      )}
      {goKind === 'upTo' && (
        <>
          <div className="seg-group" role="group" aria-label="To">
            <button
              className={'seg' + (toMode === 'height' ? ' on' : '')}
              aria-pressed={toMode === 'height'}
              onClick={() => {
                setToMode('height');
                onPicking(null);
              }}
            >
              Height
            </button>
            <button
              className={'seg' + (toMode === 'face' ? ' on' : '')}
              aria-pressed={toMode === 'face'}
              onClick={() => {
                setToMode('face');
                onPicking(toFace ? null : 'to');
              }}
            >
              Face
            </button>
          </div>
          {toMode === 'height' && <input className="fld num" aria-label="To height" value={toZ} onChange={(e) => setToZ(e.target.value)} />}
          {toMode === 'face' && faceButton('to', toFace)}
        </>
      )}
      {kind === 'carve' && (
        <label>
          Wall angle
          <input className="fld num" aria-label="Wall angle" value={angle} onChange={(e) => setAngle(e.target.value)} onFocus={(e) => e.target.select()} />
          °
        </label>
      )}
      {error && <span className="opts-error">{error}</span>}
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
