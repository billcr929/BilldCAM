// Offset the selected closed shapes. Shows the result dashed until Apply.

import { useEffect, useMemo, useState } from 'react';
import type { BilldDocument } from '../core/model';
import { offsetSelection, type Corners } from '../core/offset';
import type { Loop } from '../core/regions';
import type { AddCurves } from '../core/sketchCommands';
import { parseLength } from '../core/units';

interface Props {
  doc: BilldDocument;
  curveIds: ReadonlySet<string>;
  loops: readonly Loop[];
  onPreview(cmd: AddCurves | null): void;
  onApply(cmd: AddCurves): void;
  onClose(): void;
}

export function OffsetBar({ doc, curveIds, loops, onPreview, onApply, onClose }: Props) {
  const [distance, setDistance] = useState('');
  const [side, setSide] = useState<'out' | 'in'>('out');
  const [corners, setCorners] = useState<Corners>('round');

  const result = useMemo(() => {
    const d = parseLength(distance, doc.units);
    if (!distance.trim()) return null;
    if (d === null || d <= 0) return 'Distance must be more than zero';
    return offsetSelection(doc, [...curveIds], loops, side === 'out' ? d : -d, corners);
  }, [distance, side, corners, doc, curveIds, loops]);

  useEffect(() => {
    onPreview(result && typeof result !== 'string' ? result : null);
  }, [result, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const apply = () => {
    if (result && typeof result !== 'string') onApply(result);
  };

  return (
    <div className="tool-opts" role="group" aria-label="Offset">
      <span className="strong">Offset</span>
      <span className="opts-sep" />
      <label>
        Distance
        <input
          className="fld num"
          aria-label="Distance"
          autoFocus
          value={distance}
          onChange={(e) => setDistance(e.target.value)}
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
      <div className="seg-group" role="group" aria-label="Side">
        <button className={'seg' + (side === 'out' ? ' on' : '')} aria-pressed={side === 'out'} onClick={() => setSide('out')}>
          Outside
        </button>
        <button className={'seg' + (side === 'in' ? ' on' : '')} aria-pressed={side === 'in'} onClick={() => setSide('in')}>
          Inside
        </button>
      </div>
      <div className="seg-group" role="group" aria-label="Corners">
        <button className={'seg' + (corners === 'round' ? ' on' : '')} aria-pressed={corners === 'round'} onClick={() => setCorners('round')}>
          Round
        </button>
        <button className={'seg' + (corners === 'sharp' ? ' on' : '')} aria-pressed={corners === 'sharp'} onClick={() => setCorners('sharp')}>
          Sharp
        </button>
      </div>
      {typeof result === 'string' && <span className="opts-error">{result}</span>}
      <span className="opts-sep" />
      <button className="btn small pri" disabled={!result || typeof result === 'string'} onClick={apply}>
        Apply
      </button>
      <button className="btn small" onClick={onClose}>
        Close
      </button>
    </div>
  );
}
