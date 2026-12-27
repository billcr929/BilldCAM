// Repeat the picked shapes in rows and columns or around a centre, or change a
// pattern made before. The copies show dashed, and in 3D, until OK.

import { useEffect, useMemo, useState } from 'react';
import type { Command } from '../core/commands';
import { readBox } from '../core/expr';
import { PATTERN_BOXES } from '../core/formulas';
import type { BilldDocument, PatternLayout } from '../core/model';
import { livePlaces, wholeCounts } from '../core/patterns';
import { boundsOf, resolveCurve } from '../core/sketchQuery';
import { MM_PER_INCH, formatLength } from '../core/units';
import { variableLookup } from '../core/variables';
import { errorFor, redBox } from './fields';

/** A centre clicked on the canvas; `n` counts clicks. */
export interface PickedCenter {
  readonly x: number;
  readonly y: number;
  readonly pointId?: string;
  readonly n: number;
}

interface Props {
  doc: BilldDocument;
  /** The pattern being changed, or null for a new one. */
  id: string | null;
  /** The curves a new pattern repeats. */
  curveIds: ReadonlySet<string>;
  picking: boolean;
  onPicking(on: boolean): void;
  center: PickedCenter | null;
  onPreview(cmd: Command | null): void;
  /** Why the previewed pattern can't be made, if it can't. */
  previewError: string | null;
  onApply(cmd: Command): void;
  onClose(): void;
}

const SHOWN = {
  grid: ['cols', 'dx', 'rows', 'dy', 'angle'],
  circle: ['count', 'x', 'y', 'sweep'],
} as const;
type Box = (typeof SHOWN)['grid' | 'circle'][number];

export function PatternBar(props: Props) {
  const { doc, id, curveIds, picking, onPicking, center, onPreview, previewError, onApply, onClose } = props;
  const pattern = id ? doc.patterns.find((p) => p.id === id) : undefined;
  const len = (mm: number) => formatLength(mm, doc.units, false);

  const [kind, setKind] = useState<PatternLayout['kind']>(pattern?.layout.kind ?? 'grid');
  /** What was typed, by box; a box not here shows what is in use. */
  const [typed, setTyped] = useState<Partial<Record<Box, string>>>({});
  const [turn, setTurn] = useState(pattern?.layout.kind === 'circle' ? pattern.layout.turn : true);
  const [pointId, setPointId] = useState(pattern?.layout.kind === 'circle' ? pattern.layout.pointId : undefined);
  const [cuts, setCuts] = useState(pattern?.cuts ?? true);
  const [skip, setSkip] = useState(pattern?.skip ?? []);

  // A new pattern starts with room for the shape and a half-inch gap.
  const start = useMemo((): Record<Box, string> => {
    const curves = (pattern?.sources ?? [...curveIds]).flatMap((c) => doc.sketch.curves[c] ?? []);
    const b = boundsOf(curves.map((c) => resolveCurve(doc.sketch, c)));
    const gap = doc.units === 'in' ? MM_PER_INCH / 2 : 10;
    const out: Record<Box, string> = {
      cols: '3',
      dx: len((b ? b.maxX - b.minX : 0) + gap),
      rows: '1',
      dy: len((b ? b.maxY - b.minY : 0) + gap),
      angle: '0',
      count: '6',
      x: '0',
      y: '0',
      sweep: '360',
    };
    for (const [k, v] of Object.entries(pattern?.layout ?? {})) {
      const box = PATTERN_BOXES[k];
      if (box && typeof v === 'number') out[k as Box] = pattern!.exprs?.[k] ?? (box.kind === 'length' ? len(v) : String(+v.toFixed(4)));
    }
    return out;
  }, [doc, pattern, curveIds]); // eslint-disable-line react-hooks/exhaustive-deps
  const text = (k: Box) => typed[k] ?? start[k];
  const type = (k: Box, v: string) => {
    setTyped((t) => ({ ...t, [k]: v }));
    // A typed centre lets go of the point it was on.
    if (k === 'x' || k === 'y') setPointId(undefined);
  };

  const clicks = center?.n;
  const [seen, setSeen] = useState(clicks);
  useEffect(() => {
    if (!center || center.n === seen) return;
    setSeen(center.n);
    setTyped((t) => ({ ...t, x: len(center.x), y: len(center.y) }));
    setPointId(center.pointId);
  }, [clicks]); // eslint-disable-line react-hooks/exhaustive-deps

  const result = useMemo((): { cmd: Command; layout: PatternLayout; exprs: Record<string, string> } | string => {
    if (!pattern && curveIds.size === 0) return 'No shapes selected';
    const lookup = variableLookup(doc.variables);
    const exprs: Record<string, string> = {};
    const numbers: Record<string, number> = {};
    for (const k of SHOWN[kind]) {
      const box = PATTERN_BOXES[k]!;
      // Boxes left alone keep the exact number, not the rounded one on screen.
      const was = (pattern?.layout as unknown as Record<string, unknown> | undefined)?.[k];
      if (typeof was === 'number' && (typed[k] === undefined || typed[k] === start[k])) {
        numbers[k] = was;
        if (pattern!.exprs?.[k] !== undefined) exprs[k] = pattern!.exprs[k]!;
        continue;
      }
      const v = readBox(text(k).replace(/°$/, ''), box.kind, doc.units, lookup);
      if (typeof v === 'string') return `${box.label}: ${v}`;
      numbers[k] = v.value;
      if (v.expr) exprs[k] = v.expr;
    }
    // The exact spot that was clicked, too.
    if (kind === 'circle' && pointId !== undefined && doc.sketch.points[pointId]) Object.assign(numbers, { x: doc.sketch.points[pointId]!.x, y: doc.sketch.points[pointId]!.y });
    const layout = { kind, ...numbers, ...(kind === 'circle' ? { turn, ...(pointId !== undefined ? { pointId } : {}) } : {}) } as unknown as PatternLayout;
    const cmd: Command = pattern
      ? { type: 'updatePattern', id: pattern.id, layout, exprs, cuts, ...(kind === pattern.layout.kind ? { skip } : {}) }
      : { type: 'addPattern', ids: [...curveIds], layout, exprs, cuts };
    return { cmd, layout: wholeCounts(layout, exprs), exprs };
  }, [doc, pattern, curveIds, kind, typed, start, turn, pointId, cuts, skip]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    onPreview(typeof result === 'string' ? null : result.cmd);
  }, [result, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const error = typeof result === 'string' ? result : previewError;
  const apply = () => {
    if (typeof result !== 'string') onApply(result.cmd);
  };
  /** The error, for a box it is about. */
  const wrongIn = (k: Box) => {
    if (!text(k).trim()) return null;
    if (error?.startsWith('A pattern can have')) return k === 'cols' || k === 'rows' || k === 'count' ? error : null;
    return errorFor(PATTERN_BOXES[k]!.label, error);
  };
  const field = (k: Box, label: string) => {
    const box = PATTERN_BOXES[k]!;
    const linked = typeof result !== 'string' && result.exprs[k] !== undefined;
    const v = typeof result === 'string' ? undefined : (result.layout as unknown as Record<string, number>)[k];
    return (
      <>
        <label>
          {label}
          <input className={'fld num' + (linked ? ' expr' : '')} aria-label={box.label} autoFocus={k === 'cols' || k === 'count'} {...redBox(wrongIn(k))} value={text(k)} onChange={(e) => type(k, e.target.value)} onFocus={(e) => e.target.select()} />
        </label>
        {linked && v !== undefined && <span className="muted">= {box.kind === 'length' ? formatLength(v, doc.units) : +v.toFixed(3)}</span>}
      </>
    );
  };
  // Places left empty that the numbers typed now still have.
  const removed = pattern && typeof result !== 'string' && kind === pattern.layout.kind ? livePlaces({ ...pattern, layout: result.layout, skip: [] }).filter((x) => skip.includes(x)).length : 0;

  return (
    <div
      className="tool-opts"
      role="group"
      aria-label="Pattern"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          apply();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (picking) onPicking(false);
          else onClose();
        }
      }}
    >
      <span className="strong">{pattern ? pattern.name : 'New pattern'}</span>
      <span className="opts-sep" />
      <div className="seg-group" role="group" aria-label="Layout">
        {(['grid', 'circle'] as const).map((k) => (
          <button
            key={k}
            className={'seg' + (kind === k ? ' on' : '')}
            aria-pressed={kind === k}
            onClick={() => {
              setKind(k);
              onPicking(false);
            }}
          >
            {k === 'grid' ? 'Rows' : 'Circle'}
          </button>
        ))}
      </div>
      <span className="opts-sep" />
      {kind === 'grid' ? (
        <>
          {field('cols', 'Columns')}
          {field('dx', 'Spacing')}
          <span className="opts-sep" />
          {field('rows', 'Rows')}
          {field('dy', 'Spacing')}
          <span className="opts-sep" />
          {field('angle', 'Angle °')}
        </>
      ) : (
        <>
          {field('count', 'Count')}
          {field('sweep', 'Angle °')}
          <span className="opts-sep" />
          {field('x', 'Center X')}
          {field('y', 'Y')}
          <button className={'btn small face-pick' + (picking ? ' on' : '')} aria-pressed={picking} onClick={() => onPicking(!picking)}>
            Pick center
          </button>
          <span className="opts-sep" />
          <label className="check">
            <input type="checkbox" checked={turn} onChange={(e) => setTurn(e.target.checked)} />
            Rotate copies
          </label>
        </>
      )}
      <span className="opts-sep" />
      <label className="check">
        <input type="checkbox" checked={cuts} onChange={(e) => setCuts(e.target.checked)} />
        Repeat cuts
      </label>
      {removed > 0 && (
        <>
          <span className="opts-sep" />
          <button className="btn small" onClick={() => setSkip([])}>
            Restore {removed} removed
          </button>
        </>
      )}
      {error && <span className="opts-error">{error}</span>}
      <span className="opts-sep" />
      <button className="btn small pri" data-build="keep" disabled={!!error} onClick={apply}>
        OK
      </button>
      <button className="btn small" onClick={onClose}>
        Cancel
      </button>
      {pattern && (
        <button className="btn small" title="Make the copies ordinary shapes" onClick={() => onApply({ type: 'deletePattern', id: pattern.id, keep: true })}>
          Separate
        </button>
      )}
    </div>
  );
}
