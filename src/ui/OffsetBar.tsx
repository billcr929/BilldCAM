// Offset the selected closed shapes. Shows the result dashed until Apply.

import { useEffect, useMemo, useState } from 'react';
import { offsetAreas } from '../core/areaOffset';
import type { BilldDocument } from '../core/model';
import { mergeAdds, offsetSelection, type Corners } from '../core/offset';
import type { Loop } from '../core/regions';
import type { AddCurves } from '../core/sketchCommands';
import { readBox } from '../core/expr';
import { variableLookup } from '../core/variables';

export type Side = 'out' | 'in';

interface Props {
  doc: BilldDocument;
  distance: string;
  side: Side;
  onDistance(text: string): void;
  onSide(side: Side): void;
  curveIds: ReadonlySet<string>;
  /** Picked areas that crossing lines bound. */
  areaKeys: readonly string[];
  loops: readonly Loop[];
  onPreview(cmd: AddCurves | null): void;
  onApply(cmd: AddCurves): void;
  onClose(): void;
}

// Distance and side live in App so a drag on the canvas can set them too.
export function OffsetBar({ doc, distance, side, onDistance: setDistance, onSide: setSide, curveIds, areaKeys, loops, onPreview, onApply, onClose }: Props) {
  const [corners, setCorners] = useState<Corners>('round');

  const result = useMemo(() => {
    if (curveIds.size === 0 && areaKeys.length === 0) return 'No shapes selected';
    if (!distance.trim()) return null;
    const d = readBox(distance, 'length', doc.units, variableLookup(doc.variables));
    if (typeof d === 'string') return `Distance: ${d}`;
    if (d.value <= 0) return 'Distance must be more than zero';
    const by = side === 'out' ? d.value : -d.value;
    const shapes = curveIds.size > 0 ? offsetSelection(doc, [...curveIds], loops, by, corners) : null;
    if (typeof shapes === 'string') return shapes;
    const areas = areaKeys.length > 0 ? offsetAreas(doc, areaKeys, by, corners) : null;
    if (typeof areas === 'string') return areas;
    return mergeAdds([shapes, areas].filter((a) => a !== null));
  }, [distance, side, corners, doc, curveIds, areaKeys, loops]);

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
