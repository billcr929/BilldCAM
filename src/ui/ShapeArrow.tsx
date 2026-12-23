// The arrow on a picked shape, in both views. Beside it is the shape's size
// (Dia for a circle). Click the arrow to build up, click again to cut down, or
// drag it as far as wanted. The step itself belongs to the build bar; this
// only shows it at the shape and passes changes on.

import type { PointerEvent } from 'react';
import type { Vec } from '../core/geometry';
import type { StepKind } from '../core/model';
import type { SizeField } from '../core/shapeSize';
import { MM_PER_INCH, type Units } from '../core/units';
import { KINDS, type BuildState } from './BuildBar';
import { redBox, useBoxText } from './fields';
import { SizeBox } from './SelectionBar';

interface Props {
  /** Where the arrow goes, px. */
  at: Vec;
  /** How far, and which way, one mm up is on the screen, px. */
  up: Vec;
  view: { readonly w: number; readonly h: number };
  units: Units;
  sizes: readonly [SizeField, string, number][];
  /** What the sizes are of. */
  of: string;
  /** The step being built, or null before there is one. */
  state: BuildState | null;
  /** How far it goes, up from where it starts (down is below zero), mm. */
  length: number;
  /** Returns why it can't be that size, or null. */
  onSize(field: SizeField, text: string): string | null;
  onKind(kind: StepKind): void;
  onText(text: string): void;
  onDrag(mm: number): void;
  onApply(): void;
  onClose(): void;
}

const SHORT: Partial<Record<SizeField, string>> = { diameter: 'Dia', radius: 'R', length: 'L' };
const DRAG_PX = 4;
/** Dragging goes in steps of this much. */
const STEP: Record<Units, number> = { in: 0.05 * MM_PER_INCH, mm: 1 };
/** Room kept for the bars along the top, and for the arrow with its size boxes, px. */
const TOP = 120;
const ROOM = { w: 170, h: 130 };
/** Width of the boxes while a step is being built, and where they go beside the arrow or under it, px. */
const OPEN_W = 310;
const BESIDE = 38;
const UNDER = 56;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The length a drag of `by` px gives, in whole steps. `up` is what one mm up is on the screen. */
export function draggedTo(from: number, by: Vec, up: Vec, units: Units): number {
  const mm = from + (by[0] * up[0] + by[1] * up[1]) / (up[0] ** 2 + up[1] ** 2);
  return Math.round(mm / STEP[units]) * STEP[units];
}

export function ShapeArrow({ at, up, view, units, sizes, of, state, length, onSize, onKind, onText, onDrag, onApply, onClose }: Props) {
  const down = state !== null && state.kind !== 'extrude' && state.side === 'top';
  const [text, setText] = useBoxText(state?.text ?? '');
  const x = clamp(at[0], 8, Math.max(8, view.w - ROOM.w));
  const y = clamp(at[1], TOP, Math.max(TOP, view.h - ROOM.h));
  // The arrow stays under the cursor for the next click; the boxes go under it when there is no room beside it.
  const beside = !state || x + BESIDE + OPEN_W <= view.w;

  const grab = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const from: Vec = [e.clientX, e.clientY];
    let last: number | null = null;
    const move = (ev: globalThis.PointerEvent) => {
      const by: Vec = [ev.clientX - from[0], ev.clientY - from[1]];
      if (last === null && Math.hypot(...by) <= DRAG_PX) return;
      const mm = draggedTo(length, by, up, units);
      if (mm === last) return;
      last = mm;
      // Nothing is zero high; it stays as it was until the next step.
      if (Math.abs(mm) > 1e-6) onDrag(mm);
    };
    const end = (ev: globalThis.PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (last === null && ev.type === 'pointerup') flip();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const flip = () => onKind(state?.kind === 'extrude' ? 'cut' : 'extrude');

  return (
    <div
      className="shape-arrow"
      role="group"
      aria-label="On the shape"
      style={{ transform: `translate(${x}px, ${y - 26}px)` }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !state || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
    >
      <button
        className={'pull' + (down ? ' cut' : '')}
        aria-label={!state ? 'Pull up or down' : down ? 'Goes down' : 'Goes up'}
        onPointerDown={grab}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          flip();
        }}
      >
        <svg width="26" height="48" viewBox="0 0 26 48" style={{ transform: `rotate(${(Math.atan2(up[0], -up[1]) * 180) / Math.PI + (down ? 180 : 0)}deg)` }}>
          <path d="M13 2 L24 18 H17 V46 H9 V18 H2 Z" />
        </svg>
      </button>
      <div className="shape-tag" style={beside ? { left: BESIDE, top: 0 } : { left: Math.max(8, view.w - OPEN_W - 8) - x, top: UNDER }}>
        {sizes.length > 0 && (
          <div>
            {sizes.map(([field, label, mm]) => (
              <SizeBox key={field + of} label={SHORT[field] ?? label} name={`Shape ${SHORT[field] ?? label}`} mm={mm} units={units} onSet={(text) => onSize(field, text)} />
            ))}
          </div>
        )}
        {state && (
          <div>
            <div className="seg-group" role="group" aria-label="Kind">
              {KINDS.map(([k, label]) => (
                <button key={k} className={'seg' + (state.kind === k ? ' on' : '')} aria-pressed={state.kind === k} onClick={() => onKind(k)}>
                  {label}
                </button>
              ))}
            </div>
            <input
              className="fld num"
              aria-label="How far"
              autoFocus
              {...redBox(state.wrong)}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                onText(e.target.value);
              }}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                onApply();
              }}
            />
            <button className="btn small pri" disabled={!state.ready} onClick={onApply}>
              OK
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
