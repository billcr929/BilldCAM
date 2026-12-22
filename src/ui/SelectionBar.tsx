// Exact moves for the current selection: move by X/Y, rotate, scale, flip.
// Turns, scales and flips go about the centre of the selection's box.

import { useState } from 'react';
import type { Command } from '../core/commands';
import { mirrorAbout, rotateAbout, scaleAbout, translate, type Affine } from '../core/editCommands';
import type { Vec } from '../core/geometry';
import type { BilldDocument } from '../core/model';
import { boundsOf, resolveCurve } from '../core/sketchQuery';
import { resizeCommand, selectionSize, type SizeField } from '../core/shapeSize';
import { useBoxText, useLengthText } from './fields';
import { formatLength, parseLength, parseNumber, type Units } from '../core/units';

interface Props {
  doc: BilldDocument;
  selection: ReadonlySet<string>;
  /** How many things are picked (an area counts once), for the label. */
  count: number;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
}

export function SelectionBar({ doc, selection, count, dispatch, onError }: Props) {
  const dx = useLengthText(doc.units, '');
  const dy = useLengthText(doc.units, '');
  const [angle, setAngle] = useState('');
  const [scale, setScale] = useState('');

  const ids = [...selection];
  const curves = ids.map((id) => doc.sketch.curves[id]).filter((c) => c !== undefined);
  const b = boundsOf(curves.map((c) => resolveCurve(doc.sketch, c)));
  const center: Vec = b ? [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2] : [0, 0];

  const send = (m: Affine | string) => {
    if (typeof m === 'string') return onError(m);
    const err = dispatch({ type: 'transformCurves', ids, m });
    if (err) onError(err);
    return err === null;
  };

  const move = () => {
    const x = dx.text.trim() ? dx.mm : 0;
    const y = dy.text.trim() ? dy.mm : 0;
    if (x === null || y === null) return onError('Not a length');
    if (x === 0 && y === 0) return;
    if (send(translate(x, y))) {
      dx.setText('');
      dy.setText('');
    }
  };
  const rotate = () => {
    const a = parseNumber(angle);
    if (a === null) return onError('Not an angle');
    if (send(rotateAbout(center, a))) setAngle('');
  };
  const resize = () => {
    const k = parseNumber(scale.replace('%', ''));
    if (k === null || k <= 0) return onError('Scale must be more than 0%');
    if (send(scaleAbout(center, k / 100))) setScale('');
  };

  const size = selectionSize(doc, ids);
  const setSize = (field: SizeField, text: string) => {
    const mm = parseLength(text, doc.units);
    if (mm === null) return onError('Not a length');
    const cmd = resizeCommand(doc, ids, field, mm);
    if (typeof cmd === 'string') return onError(cmd);
    const err = dispatch(cmd);
    if (err) onError(err);
  };
  const sizeFields: [SizeField, string, number][] = !size
    ? []
    : size.kind === 'circle'
      ? [['diameter', 'Diameter', size.diameter]]
      : size.kind === 'arc'
        ? [['radius', 'Radius', size.radius]]
        : size.kind === 'line'
          ? [['length', 'Length', size.length]]
          : [
              ['width', 'W', size.width],
              ['height', 'H', size.height],
            ];

  const enter = (fn: () => void) => (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      fn();
    }
  };

  return (
    <div className="tool-opts" role="group" aria-label="Selection">
      <span className="strong">{count} selected</span>
      <span className="opts-sep" />
      {sizeFields.map(([field, label, mm]) => (
        <SizeBox key={field} label={label} mm={mm} units={doc.units} onSet={(text) => setSize(field, text)} />
      ))}
      {sizeFields.length > 0 && <span className="opts-sep" />}
      <label>
        Move X
        <input className="fld num" aria-label="Move X" value={dx.text} onChange={(e) => dx.setText(e.target.value)} onKeyDown={enter(move)} />
      </label>
      <label>
        Y
        <input className="fld num" aria-label="Move Y" value={dy.text} onChange={(e) => dy.setText(e.target.value)} onKeyDown={enter(move)} />
      </label>
      <span className="opts-sep" />
      <label>
        Rotate
        <input className="fld num" aria-label="Rotate" placeholder="°" value={angle} onChange={(e) => setAngle(e.target.value)} onKeyDown={enter(rotate)} />
      </label>
      <label>
        Scale
        <input className="fld num" aria-label="Scale" placeholder="%" value={scale} onChange={(e) => setScale(e.target.value)} onKeyDown={enter(resize)} />
      </label>
      <span className="opts-sep" />
      <button className="btn small" onClick={() => send(mirrorAbout(center, 'x'))}>
        Flip H
      </button>
      <button className="btn small" onClick={() => send(mirrorAbout(center, 'y'))}>
        Flip V
      </button>
    </div>
  );
}

/** A box that shows the current size and sets a new one on Enter or when you leave it. */
function SizeBox({ label, mm, units, onSet }: { label: string; mm: number; units: Units; onSet(text: string): void }) {
  const shown = formatLength(mm, units, false);
  const [text, setText] = useBoxText(shown);
  const commit = () => {
    // Back to the size in use; if this one is taken, it comes back as the new size.
    setText(shown);
    if (text.trim() && text.trim() !== shown) onSet(text);
  };
  return (
    <label>
      {label}
      <input
        className="fld num"
        aria-label={label}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setText(shown);
          }
        }}
      />
    </label>
  );
}
