// Extrude, Cut or Carve the picked shapes and areas: "start from X, go Y".
// Start and To can be a face of the model, picked by clicking it in the 2D
// view or in the feature list. The result shows in both views until OK.

import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument, BuildStep, Go, Level, Profile, Side, StartFrom, StepKind } from '../core/model';
import { stepFace } from '../core/solid';
import { DEFAULT_WALL_ANGLE } from '../core/stepCommands';
import { formatLength, parseLength, type Units } from '../core/units';
import { readBox, type BoxValue } from '../core/expr';
import { variableLookup } from '../core/variables';
import { above, redBox, useLengthText, whyNot, type Accept } from './fields';
import { SectionsContext } from './sections';

export interface BuildTarget {
  /** The step being changed, or null for a new one. */
  readonly stepId: string | null;
  readonly kind: StepKind;
  /** The whole shape stands on something built, so a new extrude starts on that instead of the sketch. */
  readonly onTop?: boolean;
  /** Opened from the arrow on the shape: the box there gets the typing. */
  readonly fromShape?: boolean;
  /** Opened by dragging that arrow: the distance so far, mm. */
  readonly d?: number;
  /** Opened by typing in the box on the shape: what is in it so far. */
  readonly text?: string;
}

/** What the arrow on the shape shows of the step being built. */
export interface BuildState {
  readonly kind: StepKind;
  readonly side: Side;
  /** The distance as typed, or null when it goes to a height or through. */
  readonly text: string | null;
  /** Why that distance can't be used, or null. */
  readonly wrong: string | null;
  readonly ready: boolean;
}

/** What the arrow on the shape can change. */
export interface BuildHandle {
  setKind(kind: StepKind): void;
  setText(text: string): void;
  /** Dragged to this far above (or, below zero, under) where it starts, mm. */
  dragTo(mm: number): void;
  apply(): void;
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
  onState?(state: BuildState | null): void;
  ref?: Ref<BuildHandle>;
}

const wallAngleOk: Accept = (a) => (a >= 0 && a < 89 ? a : 'Wall angle must be from 0° to less than 89°');

export const KINDS: [StepKind, string][] = [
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

export function valueLabel(step: BuildStep, value: 'top' | 'bottom'): string {
  return `${step.name} ${step.kind !== 'extrude' && value === stepFace(step) ? 'floor' : value}`;
}

function levelLabel(doc: BilldDocument, l: Level): string {
  if (l.kind === 'height') return `Height ${formatLength(l.z, doc.units)}`;
  const s = doc.steps.find((x) => x.id === l.stepId);
  return s ? valueLabel(s, l.value) : 'Missing step';
}

export function BuildBar(props: Props) {
  const { doc, target, profiles, picking, onPicking, picked, onSide, onPreview, previewError, onApply, onClose, onState, ref } = props;
  const defaultStart = (kind: StepKind): StartMode => (kind === 'extrude' && !target.onTop ? 'sketch' : 'top');
  const sections = useContext(SectionsContext);
  const editing = target.stepId ? doc.steps.find((s) => s.id === target.stepId) : undefined;
  /** The equations it was built with; boxes show those instead of the number. */
  const was = editing?.exprs ?? {};
  const lookup = variableLookup(doc.variables);
  const startOf = (s: StartFrom | undefined): StartMode => (!s ? defaultStart(target.kind) : s.kind === 'value' ? 'face' : s.kind);

  const [kind, setKind] = useState<StepKind>(editing?.kind ?? target.kind);
  const [from, setFrom] = useState<Side>(editing?.side ?? 'top');
  const side: Side = kind === 'extrude' ? 'top' : from;
  useEffect(() => onSide(side), [side, onSide]);
  const [start, setStart] = useState<StartMode>(startOf(editing?.start));
  const startZ = useLengthText(doc.units, was.startZ ?? (editing?.start.kind === 'height' ? { mm: editing.start.z } : '0'), lookup);
  const [startFace, setStartFace] = useState<Level | null>(editing?.start.kind === 'value' ? editing.start : null);
  const [goKind, setGoKind] = useState<Go['kind']>(editing?.go.kind ?? 'distance');
  const dist = useLengthText(doc.units, was.d ?? (editing?.go.kind === 'distance' ? { mm: editing.go.d } : target.text !== undefined ? target.text : target.d !== undefined ? { mm: target.d } : DEFAULT_GO[doc.units][target.kind]), lookup);
  const editTo = editing?.go.kind === 'upTo' ? editing.go.level : null;
  const [toMode, setToMode] = useState<'height' | 'face'>(editTo?.kind === 'value' ? 'face' : 'height');
  const toZ = useLengthText(doc.units, was.toZ ?? (editTo?.kind === 'height' ? { mm: editTo.z } : ''), lookup);
  const [toFace, setToFace] = useState<Level | null>(editTo?.kind === 'value' ? editTo : null);
  const [angle, setAngle] = useState(was.wallAngle ?? String(editing?.wallAngle ?? DEFAULT_WALL_ANGLE));

  const readAngle = readBox(angle.replace('°', ''), 'number', doc.units, lookup);

  // A face clicked in the 2D view or the feature list fills the box that was waiting for it.
  const pickCount = picked?.n;
  const firstPick = useRef(pickCount);
  useEffect(() => {
    // A click from before this bar opened belongs to an earlier step.
    if (!picked || picked.n === firstPick.current) return;
    if (picked.slot === 'start') {
      if (picked.level.kind === 'height') {
        setStart('height');
        startZ.setMm(picked.level.z);
      } else {
        setStart('face');
        setStartFace(picked.level);
      }
    } else if (picked.level.kind === 'height') {
      setToMode('height');
      toZ.setMm(picked.level.z);
    } else {
      setToMode('face');
      setToFace(picked.level);
    }
    // Only a new click counts, not a re-render.
  }, [pickCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickKind = (k: StepKind) => {
    // A new step's start and distance follow the kind until they are changed.
    if (!editing && start === defaultStart(kind)) setStart(defaultStart(k));
    if (!editing && (['in', 'mm'] as const).some((u) => typeof dist.read !== 'string' && dist.read.value === parseLength(DEFAULT_GO[u][kind], u))) dist.setText(DEFAULT_GO[doc.units][k]);
    if (k === 'extrude' && goKind === 'through') setGoKind('distance');
    setKind(k);
  };
  const pickStart = (m: StartMode) => {
    setStart(m);
    onPicking(m === 'face' && !startFace ? 'start' : null);
  };

  const result = useMemo((): Command | string => {
    if (profiles.length === 0) return 'No shapes or areas selected';
    const exprs: Record<string, string> = {};
    /** Reads a box, keeping its equation if it has one. */
    const keep = (box: string, v: BoxValue | string): number | string => {
      if (typeof v === 'string') return v;
      if (v.expr) exprs[box] = v.expr;
      return v.value;
    };
    const height = (box: string, v: BoxValue | string): Level | string => {
      const z = keep(box, v);
      return typeof z === 'string' ? `Height: ${z}` : { kind: 'height', z };
    };
    let s: StartFrom;
    if (start === 'sketch' || start === 'top') s = { kind: start };
    else if (start === 'face') {
      if (!startFace) return 'Click a face to start from';
      s = startFace;
    } else {
      const l = height('startZ', startZ.read);
      if (typeof l === 'string') return l;
      s = l;
    }
    let go: Go;
    if (goKind === 'distance') {
      const d = keep('d', dist.read);
      const what = kind === 'extrude' ? 'Height' : 'Depth';
      if (typeof d === 'string') return `${what}: ${d}`;
      if (d <= 0) return `${what} must be more than zero`;
      go = { kind: 'distance', d };
    } else if (goKind === 'upTo') {
      let l: Level | string;
      if (toMode === 'face') {
        if (!toFace) return 'Click a face to go to';
        l = toFace;
      } else l = height('toZ', toZ.read);
      if (typeof l === 'string') return l;
      go = { kind: 'upTo', level: l };
    } else go = { kind: 'through' };
    let wallAngle: number | undefined;
    if (kind === 'carve') {
      const a = keep('wallAngle', readAngle);
      if (typeof a === 'string') return `Wall angle: ${a}`;
      const ok = wallAngleOk(a);
      if (typeof ok === 'string') return ok;
      wallAngle = a;
    }
    const spec = { kind, profiles, start: s, go, ...(wallAngle !== undefined ? { wallAngle } : {}), side: side === 'bottom' ? ('bottom' as const) : undefined, exprs };
    return editing ? { type: 'updateStep', id: editing.id, ...spec } : { type: 'addStep', ...spec };
  }, [profiles, start, startZ.text, startZ.mm, startFace, goKind, dist.text, dist.mm, toMode, toZ.text, toZ.mm, toFace, kind, side, angle, editing, doc.units, doc.variables]);

  useEffect(() => {
    onPreview(typeof result === 'string' ? null : result);
  }, [result, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const spec = typeof result !== 'string' && (result.type === 'addStep' || result.type === 'updateStep') ? result : null;
  const hasExpr = (box: string) => spec?.exprs?.[box] !== undefined;
  const boxClass = (box: string) => 'fld num' + (hasExpr(box) ? ' expr' : '');
  const wrongDistance = whyNot(dist.text, dist.read, above);
  /** What a box with an equation works out to, shown after it. */
  const worth = (box: string, v: number | undefined) =>
    hasExpr(box) && v !== undefined ? <span className="muted">= {box === 'wallAngle' ? `${+v.toFixed(2)}°` : formatLength(v, doc.units)}</span> : null;

  const apply = () => {
    if (typeof result !== 'string') onApply(result);
  };
  useImperativeHandle(ref, () => ({
    setKind: pickKind,
    setText: (text) => {
      setGoKind('distance');
      dist.setText(text);
    },
    dragTo: (mm) => {
      // Up from underneath stays a cut from there; otherwise up builds and down cuts.
      if (side === 'bottom' && mm < 0) return;
      const k: StepKind = side === 'bottom' ? kind : mm > 0 ? 'extrude' : kind === 'extrude' ? 'cut' : kind;
      if (k !== kind) pickKind(k);
      setGoKind('distance');
      dist.setMm(Math.abs(mm));
    },
    apply,
  }));
  const text = goKind === 'distance' ? dist.text : null;
  const ready = typeof result !== 'string';
  // Before the next key press, so typing at the shape never sees an old value.
  useLayoutEffect(() => onState?.({ kind, side, text, wrong: text === null ? null : wrongDistance, ready }), [kind, side, text, wrongDistance, ready, onState]);
  useLayoutEffect(() => () => onState?.(null), [onState]);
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
      {kind !== 'extrude' && sections.has('twoSided') && (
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
      {start === 'height' && (
        <>
          <input className={boxClass('startZ')} aria-label="Start height" {...redBox(whyNot(startZ.text, startZ.read))} value={startZ.text} onChange={(e) => startZ.setText(e.target.value)} />
          {worth('startZ', spec?.start?.kind === 'height' ? spec.start.z : undefined)}
        </>
      )}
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
        <>
          <input className={boxClass('d')} aria-label="Distance" data-keys="box" autoFocus={!target.fromShape} {...redBox(wrongDistance)} value={dist.text} onChange={(e) => dist.setText(e.target.value)} onFocus={(e) => e.target.select()} />
          {worth('d', spec?.go?.kind === 'distance' ? spec.go.d : undefined)}
        </>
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
          {toMode === 'height' && (
            <>
              <input className={boxClass('toZ')} aria-label="To height" data-keys="box" {...redBox(whyNot(toZ.text, toZ.read))} value={toZ.text} onChange={(e) => toZ.setText(e.target.value)} />
              {worth('toZ', spec?.go?.kind === 'upTo' && spec.go.level.kind === 'height' ? spec.go.level.z : undefined)}
            </>
          )}
          {toMode === 'face' && faceButton('to', toFace)}
        </>
      )}
      {kind === 'carve' && (
        <label>
          Wall angle
          <input className={boxClass('wallAngle')} aria-label="Wall angle" {...redBox(whyNot(angle, readAngle, wallAngleOk))} value={angle} onChange={(e) => setAngle(e.target.value)} onFocus={(e) => e.target.select()} />
          °
          {worth('wallAngle', spec?.wallAngle)}
        </label>
      )}
      {error && <span className="opts-error">{error}</span>}
      <span className="opts-sep" />
      <button className="btn small pri" data-keys="ok" disabled={typeof result === 'string'} onClick={apply}>
        OK
      </button>
      <button className="btn small" onClick={onClose}>
        Cancel
      </button>
    </div>
  );
}
