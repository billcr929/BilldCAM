// The boxes on a picked shape, in both views: its size (Dia for a circle), and
// right under that how far to build it, with extrude, cut and carve beside.
// Click one, drag it as far as wanted, or type. In 3D an arrow also stands on
// the face being moved. The step itself belongs to the build bar; this only
// shows it at the shape and passes changes on.

import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import type { Box, Vec } from '../core/geometry';
import type { StepKind } from '../core/model';
import type { SizeField } from '../core/shapeSize';
import { MM_PER_INCH, type Units } from '../core/units';
import { KINDS, type BuildState } from './BuildBar';
import { redBox, useBoxText } from './fields';
import { Icon, type IconName } from './icons';
import { SizeBox } from './SelectionBar';

interface Props {
  /** In 3D: `at` is on the face being moved, and an arrow stands there. */
  onFace: boolean;
  /** Where the arrow or the boxes go, px. */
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
const ICON: Record<StepKind, IconName> = { extrude: 'ext', cut: 'cut', carve: 'carve' };
/** Room kept for the bars along the top, and for the boxes, px. */
const TOP = 120;
const BOXES = { w: 262, h: 84 };
/** Where the boxes start, right of the arrow. */
const BESIDE = 38;
/** From the shape to its boxes, and how far above their spot they start, px. */
const GAP = 16;
const LIFT = 26;
/** The furthest they go to get past a shape in the way, px. */
const PAST = 150;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The length a drag of `by` px gives, in whole steps. `up` is what one mm up is on the screen. */
export function draggedTo(from: number, by: Vec, up: Vec, units: Units): number {
  const mm = from + (by[0] * up[0] + by[1] * up[1]) / (up[0] ** 2 + up[1] ** 2);
  return Math.round(mm / STEP[units]) * STEP[units];
}

/**
 * Where the boxes go in 2D, px: by the shape's top right corner, unless they
 * would cover another shape there. Then further down the side, past a shape
 * that is near, or above, left of or below the picked one. With no clear spot, by the corner.
 * `inWay` gives the box around each line that some boxes would cover.
 */
export function boxSpot(shape: Box, view: { readonly w: number; readonly h: number }, inWay: (boxes: Box) => readonly Box[]): Vec {
  const boxes = ([x, y]: Vec): Box => ({ minX: x, minY: y - LIFT, maxX: x + BOXES.w, maxY: y - LIFT + BOXES.h });
  const right = shape.maxX + GAP;
  const beside: Vec = [clamp(right, 8, Math.max(8, view.w - BOXES.w - 8)), 0];
  // Pushed back over the shape, they go below the handle at its corner.
  const corner: Vec = [beside[0], clamp(shape.minY + (beside[0] < right ? 30 : 0), TOP, Math.max(TOP, view.h - BOXES.h))];
  const near = inWay(boxes(corner));
  if (!near.length) return corner;
  const above = shape.minY - GAP - BOXES.h + LIFT;
  const past = near.map((b) => b.maxX + GAP).filter((x) => x > corner[0] && x - corner[0] <= PAST);
  const rows = [corner[1], (shape.minY + shape.maxY - BOXES.h) / 2 + LIFT, shape.maxY - BOXES.h + LIFT];
  const spots: Vec[] = [
    ...[corner[0], ...new Set(past.sort((a, b) => a - b))].flatMap((x) => rows.map((y): Vec => [x, y])),
    [shape.maxX - BOXES.w, above],
    [shape.minX, above],
    [shape.minX - GAP - BOXES.w, corner[1]],
    [shape.minX, shape.maxY + GAP + LIFT],
  ];
  const fits = ([x, y]: Vec) => x >= 8 && x + BOXES.w + 8 <= view.w && y >= TOP && y + BOXES.h <= view.h;
  return spots.find((s) => fits(s) && !inWay(boxes(s)).length) ?? corner;
}

export function ShapeArrow({ onFace, at, up, view, units, sizes, of, state, length, onSize, onKind, onText, onDrag, onApply, onClose }: Props) {
  const down = state !== null && state.kind !== 'extrude' && state.side === 'top';
  const [text, setText] = useBoxText(state?.text ?? '');
  const box = useRef<HTMLInputElement>(null);
  const w = BOXES.w + (onFace ? BESIDE : 0);
  // Room for OK is kept before it shows, so nothing moves under the cursor when a step opens.
  const x = clamp(at[0], 8, Math.max(8, view.w - w - 8));
  const y = clamp(at[1], TOP, Math.max(TOP, view.h - BOXES.h));

  // A step opened with the mouse waits for its distance; one opened by typing already has the cursor.
  const open = state !== null;
  useLayoutEffect(() => {
    if (!open || document.activeElement instanceof HTMLInputElement) return;
    box.current?.focus();
    box.current?.select();
  }, [open]);

  /** Dragging any of them pulls; a plain click does `click`. */
  const grab = (click: () => void) => (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    // The cursor stays in the box, not on the button.
    e.preventDefault();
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
      if (last === null && ev.type === 'pointerup') click();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const keyed = (click: () => void) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    click();
  };
  const flip = () => onKind(state?.kind === 'extrude' ? 'cut' : 'extrude');

  return (
    <div
      className="shape-arrow"
      role="group"
      aria-label="On the shape"
      style={{ transform: `translate(${x}px, ${y - LIFT}px)` }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !state || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
    >
      {onFace && (
        <button className={'pull' + (down ? ' cut' : '')} aria-label={!state ? 'Pull up or down' : down ? 'Goes down' : 'Goes up'} onPointerDown={grab(flip)} onKeyDown={keyed(flip)}>
          <svg width="26" height="48" viewBox="0 0 26 48" style={{ transform: `rotate(${(Math.atan2(up[0], -up[1]) * 180) / Math.PI + (down ? 180 : 0)}deg)` }}>
            <path d="M13 2 L24 18 H17 V46 H9 V18 H2 Z" />
          </svg>
        </button>
      )}
      <div className="shape-tag" style={{ left: onFace ? BESIDE : 0, top: 0 }}>
        {sizes.length > 0 && (
          <div>
            {sizes.map(([field, label, mm]) => (
              <SizeBox key={field + of} label={SHORT[field] ?? label} name={`Shape ${SHORT[field] ?? label}`} mm={mm} units={units} onSet={(text) => onSize(field, text)} />
            ))}
          </div>
        )}
        <div>
          <label>
            {down ? 'Down' : 'Up'}
            <input
              ref={box}
              className="fld num"
              aria-label="How far"
              {...redBox(state?.wrong ?? null)}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                onText(e.target.value);
              }}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || !state) return;
                e.preventDefault();
                onApply();
              }}
            />
          </label>
          <div className="seg-group" role="group" aria-label="Kind">
            {KINDS.map(([k, label]) => (
              <button key={k} className={'seg pick' + (state?.kind === k ? ' on' : '')} aria-label={`${label} shape`} title={label} aria-pressed={state?.kind === k} onPointerDown={grab(() => onKind(k))} onKeyDown={keyed(() => onKind(k))}>
                <Icon name={ICON[k]} />
              </button>
            ))}
          </div>
          {state && (
            <button className="btn small pri" disabled={!state.ready} onClick={onApply}>
              OK
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
