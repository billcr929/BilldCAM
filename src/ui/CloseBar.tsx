// Close gaps in shapes. The gaps that will be closed show dashed until Close shapes.

import { useEffect, useMemo, useState } from 'react';
import type { Command } from '../core/commands';
import type { BilldDocument } from '../core/model';
import type { CloseHow } from '../core/nodeCommands';
import { openShapeCount, planGaps } from '../core/nodes';
import type { AddCurves } from '../core/sketchCommands';
import { readBox } from '../core/expr';
import { formatLength } from '../core/units';
import { variableLookup } from '../core/variables';
import { above, redBox, whyNot } from './fields';

interface Props {
  doc: BilldDocument;
  /** The picked shapes, or everything when nothing is picked. */
  curveIds: Iterable<string>;
  onPreview(cmd: AddCurves | null): void;
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  onClose(): void;
}

export function CloseBar({ doc, curveIds, onPreview, dispatch, onError, onClose }: Props) {
  const [text, setText] = useState(doc.units === 'in' ? '0.02' : '0.5');
  const [how, setHow] = useState<CloseHow>('join');

  const ids = useMemo(() => [...curveIds], [curveIds]);
  const read = readBox(text, 'length', doc.units, variableLookup(doc.variables));
  const gap = typeof read === 'string' ? null : read.value;
  const plan = useMemo(() => planGaps(doc, ids, gap !== null && gap > 0 ? gap : 0), [doc, ids, gap]);
  const open = useMemo(() => openShapeCount(doc, ids), [doc, ids]);

  useEffect(() => {
    // Gaps too small to draw a line across have nothing to show.
    const shown = plan.pairs.filter((p) => p.gap > 0.001);
    onPreview(
      shown.length === 0
        ? null
        : {
            type: 'addCurves',
            points: shown.flatMap(({ a, b }) => [{ id: a.pointId }, { id: b.pointId }]),
            curves: shown.map((_, i) => ({ kind: 'line' as const, a: 2 * i, b: 2 * i + 1 })),
          },
    );
  }, [plan, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const apply = () => {
    if (gap === null || gap <= 0 || plan.pairs.length === 0) return;
    const err = dispatch({ type: 'closeGaps', ids, gap, how });
    if (err) onError(err);
    else if (plan.left.length === 0) onClose();
  };

  // Rounded up, so typing the number shown does close the gap.
  const next = plan.next === null ? null : formatLength(plan.next + (doc.units === 'in' ? 0.0127 : 0.005), doc.units);
  const status = open === 0 ? '' : gap === null || gap <= 0 ? 'Gap must be more than zero' : next ? `Next gap ${next}` : '';

  return (
    <div className="tool-opts" role="group" aria-label="Close shapes">
      {open > 0 ? <span className="opts-open">{open} open</span> : <span className="strong">No open shapes</span>}
      <span className="opts-sep" />
      <label>
        Largest gap
        <input
          className="fld num"
          aria-label="Largest gap"
          autoFocus
          {...redBox(whyNot(text, read, above))}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              apply();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
        />
      </label>
      <div className="seg-group" role="group" aria-label="How">
        <button className={'seg' + (how === 'join' ? ' on' : '')} aria-pressed={how === 'join'} onClick={() => setHow('join')}>
          Move ends
        </button>
        <button className={'seg' + (how === 'line' ? ' on' : '')} aria-pressed={how === 'line'} onClick={() => setHow('line')}>
          Add line
        </button>
      </div>
      {status && <span className="muted">{status}</span>}
      <span className="opts-sep" />
      <button className="btn small pri" disabled={plan.pairs.length === 0} onClick={apply}>
        {plan.pairs.length === 0 ? 'Close gaps' : `Close ${plan.pairs.length} gap${plan.pairs.length === 1 ? '' : 's'}`}
      </button>
      <button className="btn small" onClick={onClose}>
        Done
      </button>
    </div>
  );
}
