// Exact moves for the current selection: move by X/Y, rotate, scale, flip.
// Turns, scales and flips go about the centre of the selection's box.

import { useRef, useState } from 'react';
import type { Command } from '../core/commands';
import { mirrorAbout, rotateAbout, scaleAbout, translate, type Affine } from '../core/editCommands';
import type { Vec } from '../core/geometry';
import type { BilldDocument } from '../core/model';
import { boundsOf, resolveCurve } from '../core/sketchQuery';
import { resizeCommand, selectionSize, type SelectionSize, type SizeField } from '../core/shapeSize';
import { AnchorGrid } from './AnchorGrid';
import { backToDrawing, redBox, useBoxText, useLengthText, useRefused } from './fields';
import { formatLength, type Units } from '../core/units';
import { readBox, type BoxKind } from '../core/expr';
import { variableLookup } from '../core/variables';

interface Props {
  doc: BilldDocument;
  selection: ReadonlySet<string>;
  /** How many things are picked (an area counts once), for the label. */
  count: number;
  /** The spot on what is picked that a drag goes by. */
  dragFrom: { readonly fx: number; readonly fy: number };
  onDragFrom(fx: number, fy: number): void;
  /** Width and height change together. */
  lock: boolean;
  onLock(lock: boolean): void;
  /** Picked shapes with a gap in their outline. */
  open: number;
  onCloseShapes(): void;
  /** Text is among what is picked: it only sizes in proportion. */
  hasText: boolean;
  /** Given when one text is all that is picked. */
  onEditText?(): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
}

export function SelectionBar({ doc, selection, count, dragFrom, onDragFrom, lock, onLock, open, onCloseShapes, hasText, onEditText, dispatch, onError }: Props) {
  const names = variableLookup(doc.variables);
  const dx = useLengthText(doc.units, '', names);
  const dy = useLengthText(doc.units, '', names);
  const [angle, setAngle] = useState('');
  const [scale, setScale] = useState('');

  const ids = [...selection];
  const curves = ids.map((id) => doc.sketch.curves[id]).filter((c) => c !== undefined);
  const b = boundsOf(curves.map((c) => resolveCurve(doc.sketch, c)));
  const center: Vec = b ? [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2] : [0, 0];

  const [wrongX, refuseX] = useRefused(dx.text);
  const [wrongY, refuseY] = useRefused(dy.text);
  const [wrongAngle, refuseAngle] = useRefused(angle);
  const [wrongScale, refuseScale] = useRefused(scale);

  /** These say whether what was typed was taken; the box it was typed in turns red if not. */
  const refuse = (message: string, red?: (why: string) => void): false => {
    onError(message);
    red?.(message);
    return false;
  };
  const send = (m: Affine, red?: (why: string) => void): boolean => {
    const err = dispatch({ type: 'transformCurves', ids, m });
    return err ? refuse(err, red) : true;
  };

  /** What is typed in a box; variables and equations work, and the drawing gets the number. */
  const read = (text: string, kind: BoxKind = 'length'): number | string => {
    const v = readBox(text, kind, doc.units, names);
    return typeof v === 'string' ? v : v.value;
  };
  const move = (): boolean => {
    const x = dx.text.trim() ? dx.read : { value: 0 };
    const y = dy.text.trim() ? dy.read : { value: 0 };
    if (typeof x === 'string') return refuse(`Move X: ${x}`, refuseX);
    if (typeof y === 'string') return refuse(`Move Y: ${y}`, refuseY);
    if (x.value === 0 && y.value === 0) return true;
    if (!send(translate(x.value, y.value), x.value !== 0 ? refuseX : refuseY)) return false;
    dx.setText('');
    dy.setText('');
    return true;
  };
  const rotate = (): boolean => {
    const a = read(angle.replace('°', ''), 'number');
    if (typeof a === 'string') return refuse(`Rotate: ${a}`, refuseAngle);
    if (!send(rotateAbout(center, a), refuseAngle)) return false;
    setAngle('');
    return true;
  };
  const resize = (): boolean => {
    const k = read(scale.replace('%', ''), 'number');
    if (typeof k === 'string') return refuse(`Scale: ${k}`, refuseScale);
    if (k <= 0) return refuse('Scale must be more than 0%', refuseScale);
    if (!send(scaleAbout(center, k / 100), refuseScale)) return false;
    setScale('');
    return true;
  };

  const size = selectionSize(doc, ids);
  const setSize = (field: SizeField, text: string) => {
    const err = typeSize(doc, ids, field, text, lock || hasText, dispatch);
    if (err) onError(err);
    return err;
  };
  const sizeFields = sizeFieldsOf(size);

  const enter = (fn: () => boolean) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (fn()) backToDrawing(e.currentTarget);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      backToDrawing(e.currentTarget);
    }
  };

  return (
    <div className="tool-opts" role="group" aria-label="Selection">
      {onEditText ? (
        <button className="btn small" onClick={onEditText}>
          Edit text
        </button>
      ) : (
        <span className="strong">{count} selected</span>
      )}
      <span className="opts-sep" />
      {sizeFields.map(([field, label, mm]) => (
        <SizeBox key={field + ids.join()} label={label} mm={mm} units={doc.units} onSet={(text) => setSize(field, text)} />
      ))}
      {size?.kind === 'box' && !size.even && !hasText && (
        <button className={'btn small' + (lock ? ' on' : '')} aria-pressed={lock} title="Keep proportions" onClick={() => onLock(!lock)}>
          Lock
        </button>
      )}
      {sizeFields.length > 0 && <span className="opts-sep" />}
      <label>
        Move X
        <input className="fld num" aria-label="Move X" {...redBox(wrongX)} value={dx.text} onChange={(e) => dx.setText(e.target.value)} onKeyDown={enter(move)} />
      </label>
      <label>
        Y
        <input className="fld num" aria-label="Move Y" {...redBox(wrongY)} value={dy.text} onChange={(e) => dy.setText(e.target.value)} onKeyDown={enter(move)} />
      </label>
      <span className="opts-sep" />
      <label>
        Rotate
        <input className="fld num" aria-label="Rotate" placeholder="°" {...redBox(wrongAngle)} value={angle} onChange={(e) => setAngle(e.target.value)} onKeyDown={enter(rotate)} />
      </label>
      <label>
        Scale
        <input className="fld num" aria-label="Scale" placeholder="%" {...redBox(wrongScale)} value={scale} onChange={(e) => setScale(e.target.value)} onKeyDown={enter(resize)} />
      </label>
      <span className="opts-sep" />
      <button className="btn small" onClick={() => send(mirrorAbout(center, 'x'))}>
        Flip H
      </button>
      <button className="btn small" onClick={() => send(mirrorAbout(center, 'y'))}>
        Flip V
      </button>
      <span className="opts-sep" />
      <span className="drag-from">
        Drag from
        <AnchorGrid label="Drag from" fx={dragFrom.fx} fy={dragFrom.fy} onPick={onDragFrom} />
      </span>
      {open > 0 && (
        <>
          <span className="opts-sep" />
          <span className="opts-open">{open} open</span>
          <button className="btn small" onClick={onCloseShapes}>
            Close shapes…
          </button>
        </>
      )}
    </div>
  );
}

/** The sizes to show for a selection: which one, its label, and how big it is now. */
export function sizeFieldsOf(size: SelectionSize | null): [SizeField, string, number][] {
  if (!size) return [];
  if (size.kind === 'circle') return [['diameter', 'Diameter', size.diameter]];
  if (size.kind === 'arc') return [['radius', 'Radius', size.radius]];
  if (size.kind === 'line') return [['length', 'Length', size.length]];
  return [
    ['width', 'W', size.width],
    ['height', 'H', size.height],
  ];
}

/** Give what is selected the size typed in a box. Returns why it can't be done, or null. */
export function typeSize(doc: BilldDocument, ids: readonly string[], field: SizeField, text: string, lock: boolean, dispatch: (cmd: Command) => string | null): string | null {
  const v = readBox(text, 'length', doc.units, variableLookup(doc.variables));
  if (typeof v === 'string') return v;
  const cmd = resizeCommand(doc, ids, field, v.value, lock);
  return typeof cmd === 'string' ? cmd : dispatch(cmd);
}

/** A box that shows the current size and sets a new one on Enter or when you leave it. `onSet` returns why it can't be that, or null. */
export function SizeBox({ label, name = label, mm, units, onSet }: { label: string; /** For screen readers, when the label is short. */ name?: string; mm: number; units: Units; onSet(text: string): string | null }) {
  const shown = formatLength(mm, units, false);
  const [text, setText] = useBoxText(shown);
  const dropped = useRef(false);
  const [refused, setRefused] = useRefused(text);
  /** Returns whether the box is done with. */
  const commit = (): boolean => {
    const why = text.trim() && text.trim() !== shown ? onSet(text) : null;
    if (why) setRefused(why);
    // Back to the size in use; the one just taken comes back as the new size.
    else setText(shown);
    return !why;
  };
  const leave = (el: HTMLElement) => {
    dropped.current = true;
    backToDrawing(el);
    dropped.current = false;
  };
  return (
    <label>
      {label}
      <input
        className="fld num"
        aria-label={name}
        {...redBox(refused)}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.target.select()}
        // A box that is already red has said why.
        onBlur={() => !dropped.current && !refused && commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (commit()) leave(e.currentTarget);
            else e.currentTarget.select();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setText(shown);
            leave(e.currentTarget);
          }
        }}
      />
    </label>
  );
}
