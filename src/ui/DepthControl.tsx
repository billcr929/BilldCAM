// Depth shading switch for the 2D view, with a legend of the depths shown.

import type { Shape } from '../core/solid';
import { formatLength, type Units } from '../core/units';
import { depthColor, depthT, type DepthMode } from '../views/depthColors';

interface Props {
  mode: DepthMode;
  onMode(mode: DepthMode): void;
  levels: readonly { z: number; shapes: readonly Shape[] }[];
  units: Units;
  /** Showing depths from underneath. */
  under?: boolean;
}

const MODES: [DepthMode, string][] = [
  ['off', 'Off'],
  ['grey', 'Greyscale'],
  ['heat', 'Heat map'],
];

/** Legend rows: at most this many depths are listed; more show as a scale from top to deepest. */
const MAX_ROWS = 8;

export function DepthControl({ mode, onMode, levels, units, under }: Props) {
  const zs = [...new Set(levels.map((l) => Number(l.z.toFixed(4))))].sort((a, b) => b - a);
  const top = zs[0] ?? 0;
  const low = zs[zs.length - 1] ?? 0;
  const rows = zs.length <= MAX_ROWS ? zs : [top, low];
  return (
    <div className="depth-box" role="group" aria-label="Depth shading">
      {mode !== 'off' && (
        <div className="depth-legend" aria-label="Depth legend">
          <div className="lbl">{under ? 'Depth from bottom' : 'Depth'}</div>
          {zs.length === 0 && <div className="muted">No model</div>}
          {zs.length > MAX_ROWS && (
            <div className="depth-scale" style={{ background: `linear-gradient(to right, ${depthColor(mode, 0)}, ${depthColor(mode, 0.5)}, ${depthColor(mode, 1)})` }} />
          )}
          {rows.map((z) => (
            <div key={z} className="depth-row">
              <span className="depth-swatch" style={{ background: depthColor(mode, depthT(z, top, low)) }} />
              <span>{formatLength(top - z, units)}</span>
            </div>
          ))}
        </div>
      )}
      <div className="seg-group">
        {MODES.map(([m, label]) => (
          <button key={m} className={'seg' + (mode === m ? ' on' : '')} aria-pressed={mode === m} onClick={() => onMode(m)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
