// The ways to draw a shape, each with a picture: the shape and its clicks, numbered in order.

import { arcThrough, ccwSweep, angleOf, type Vec } from '../core/geometry';
import { SHAPE_MODES, modePreview, type ShapeMode } from '../views/shapeModes';
import type { DrawTool, PreviewShape } from '../views/tools';

const W = 72;
const H = 48;

/** Where the clicks go in each picture, Y up. The shape is what the tool itself makes of them. */
export const CLICKS: Readonly<Partial<Record<DrawTool, Readonly<Partial<Record<ShapeMode, readonly Vec[]>>>>>> = {
  rect: { corner: [[12, 9], [60, 39]], center: [[36, 24], [60, 39]], p3: [[12, 18], [50, 8], [56.1, 31.2]] },
  circle: { center: [[36, 24], [53, 24]], p2: [[19, 24], [53, 24]], p3: [[20, 18.2], [49, 13.1], [39, 40.7]] },
  arc: { p3: [[12, 12], [60, 12], [36, 36]], center: [[18, 10], [50, 10], [31.5, 39]] },
  poly: { corner: [[36, 24], [54, 24]], side: [[36, 24], [51.6, 24]], edge: [[27.5, 9.3], [44.5, 9.3]] },
};

const svgY = (p: Vec): Vec => [p[0], H - p[1]];

/** One piece of the shape as an SVG path. */
function path(s: PreviewShape): string {
  if (s.kind === 'line') return `M${svgY(s.a)}L${svgY(s.b)}`;
  if (s.kind === 'circle') {
    const [x, y] = svgY(s.center);
    return `M${x - s.r},${y}a${s.r},${s.r} 0 1 0 ${2 * s.r},0a${s.r},${s.r} 0 1 0 ${-2 * s.r},0`;
  }
  const arc = s.kind === 'arc3' ? arcThrough(s.start, s.end, s.through) : null;
  if (!arc) return '';
  const big = ccwSweep(angleOf(arc.center, arc.start), angleOf(arc.center, arc.end)) > Math.PI ? 1 : 0;
  return `M${svgY(arc.start)}A${arc.r},${arc.r} 0 ${big} 0 ${svgY(arc.end)}`;
}

function Picture({ tool, mode }: { tool: DrawTool; mode: ShapeMode }) {
  const clicks = CLICKS[tool]?.[mode];
  if (!clicks) return null;
  const shapes = modePreview(tool, { sides: 6, modes: { [tool]: mode } }, clicks.slice(0, -1).map((p) => ({ p })), { p: clicks[clicks.length - 1]! });
  // A radius or a line across is only a guide on a round shape.
  const guide = (s: PreviewShape) => s.kind === 'line' && (tool === 'circle' || tool === 'arc');
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {shapes.map((s, i) => (
        <path key={i} className={guide(s) ? 'guide' : undefined} d={path(s)} />
      ))}
      {clicks.map((p, i) => {
        const [x, y] = svgY(p);
        return (
          <g key={i}>
            <circle cx={x} cy={y} r={6} />
            <text x={x} y={y + 3.2}>
              {i + 1}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function ShapeWays({ tool, value, onChange }: { tool: DrawTool; value: ShapeMode; onChange(m: ShapeMode): void }) {
  return (
    <div className="shape-ways" role="group" aria-label="Draw from">
      {SHAPE_MODES[tool].map(([mode, name]) => (
        <button key={mode} className={'shape-way' + (mode === value ? ' on' : '')} aria-pressed={mode === value} onClick={() => onChange(mode)}>
          <Picture tool={tool} mode={mode} />
          {name}
        </button>
      ))}
    </div>
  );
}
