// What sits on top of the sketch: dimensions, constraint marks, corner sizes,
// and the small box that opens when one of them is clicked.

import { useContext, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { isDimension } from '../core/constraints';
import { labelAt } from '../core/dimensionPlace';
import { readBox } from '../core/expr';
import { byDiameter, finishedSketch } from '../core/fillets';
import { dimensionBox } from '../core/formulas';
import { add, dist, len, mul, sub, type Vec } from '../core/geometry';
import { curvePointIds, ORIGIN, X_AXIS, Y_AXIS, type BilldDocument, type Constraint, type Dimension, type Fillet, type GeometricConstraint } from '../core/model';
import { originalOf } from '../core/patterns';
import { curvePolyline, resolveCurve } from '../core/sketchQuery';
import { formatLength } from '../core/units';
import { screenToWorld, worldToScreen, type Camera2D, type Size } from '../views/camera2d';
import { dimensionText, formatAngle, layoutDimension } from '../views/dimensionLayout';
import { buttonFor } from './constraintKinds';
import { BoxNamesContext, redBox, useRefused } from './fields';
import { Icon, ICONS } from './icons';
import { theme } from './theme';
import type { SketchTools } from './useSketchTools';

interface Props {
  /** The sketch as drawn right now, with any drag in progress. */
  doc: BilldDocument;
  cam: Camera2D;
  size: Size;
  tools: SketchTools;
  /** Curves picked in the Select tool: their constraint marks are shown. */
  selected: ReadonlySet<string>;
  /** Marks can be clicked. Off while something else is using the clicks. */
  active: boolean;
  onError(message: string): void;
}

const DRAG_PX = 4;
const CHAR = 6.9; // px, 12px Inter with tabular figures
const MANY_CORNERS = 400;

export function SketchMarks({ doc, cam, size, tools, selected, active, onError }: Props) {
  const root = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ id: string; label: [number, number] } | null>(null);
  const { sketch } = doc;
  const s = (p: Vec): Vec => worldToScreen(cam, size, p[0], p[1]);
  const { mode } = tools;

  // The wheel still zooms with the cursor over a label.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const pass = (e: WheelEvent) => {
      e.preventDefault();
      el.parentElement?.querySelector('canvas')?.dispatchEvent(new WheelEvent('wheel', e));
    };
    el.addEventListener('wheel', pass, { passive: false });
    return () => el.removeEventListener('wheel', pass);
  }, []);

  const shown = shownIds(doc);
  const visible = (c: Constraint) => c.refs.every((id) => id === ORIGIN || id === X_AXIS || id === Y_AXIS || shown.has(id));
  const all = Object.values(doc.constraints).filter(visible);
  const dimensions = all.filter(isDimension);
  const marks = all.filter((c): c is GeometricConstraint => !isDimension(c)).filter((c) => mode === 'dim' || mode === 'con' || tools.open === c.id || (active && !mode && c.refs.some((id) => selected.has(id))));

  const at = (e: PointerEvent): Vec => {
    const r = root.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  /** Click opens the box; a drag moves the number. */
  const grab = (d: Dimension, label: Vec) => (e: PointerEvent<SVGGElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const from = at(e);
    let to: [number, number] | null = null;
    const onMove = (ev: globalThis.PointerEvent) => {
      const r = root.current!.getBoundingClientRect();
      const p: Vec = [ev.clientX - r.left, ev.clientY - r.top];
      if (!to && dist(p, from) <= DRAG_PX) return;
      const spot = add(label, sub(p, from));
      to = labelAt(sketch, d, screenToWorld(cam, size, spot[0], spot[1]));
      setDrag({ id: d.id, label: to });
    };
    const end = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      setDrag(null);
      if (to) tools.send({ type: 'moveDimension', id: d.id, label: to });
      else tools.setOpen(d.id);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  };

  let box: ReactNode = null;
  const dimension = (d: Dimension, ghost = false) => {
    const shownAs = drag?.id === d.id ? { ...d, label: drag.label } : d;
    const g = layoutDimension(sketch, shownAs, cam, size);
    const color = ghost || tools.open === d.id ? theme.accent : d.value === null ? theme.textMuted : theme.textSoft;
    const text = ghost ? dimensionText(sketch, d, doc.units).slice(1, -1) : dimensionText(sketch, d, doc.units);
    if (!ghost && tools.open === d.id) {
      box = <DimensionBox key={d.id} doc={doc} d={d} spot={g.label} tools={tools} onError={onError} />;
    }
    return (
      <g key={d.id || 'ghost'}>
        <path d={g.lines} stroke={color} fill="none" />
        <path d={g.arrows} fill={color} />
        <Label at={g.label} text={text} color={color} name={`Dimension ${text}`} active={active && !ghost} onPointerDown={ghost ? undefined : grab(d, g.label)} />
      </g>
    );
  };

  // Constraint marks: one by each curve or point they are on, side by side when there are several.
  const taken = new Map<string, number>();
  const spots: { c: GeometricConstraint; p: Vec }[] = [];
  for (const c of marks) {
    for (const id of c.refs) {
      const p = markSpot(doc, id);
      if (!p) continue;
      const n = taken.get(id) ?? 0;
      taken.set(id, n + 1);
      const [x, y] = s(p);
      // Beside a line on its right; on the left of points and circles, whose sizes usually sit on the right.
      const side = sketch.curves[id] && sketch.curves[id]!.kind !== 'circle' ? 1 : -1;
      spots.push({ c, p: [x + side * (14 + n * 19), y - 14] });
    }
  }
  const openMark = spots.find((x) => x.c.id === tools.open);
  if (openMark) {
    box = <ConstraintBox c={openMark.c} spot={openMark.p} tools={tools} />;
  }

  const { corners: finished, sketch: done, problems } = finishedSketch(doc);
  const cornerLabel = (f: Fillet) => {
    const pointId = f.points.find((p) => done.curves[`${f.id}:${p}`] && shown.has(p));
    if (!pointId) return null;
    const c = resolveCurve(done, done.curves[`${f.id}:${pointId}`]!);
    const pts = curvePolyline(c, 0.01);
    const mid = c.kind === 'line' ? mul(add(c.a, c.b), 0.5) : pts[Math.floor(pts.length / 2)]!;
    const corner = sketch.points[pointId]!;
    const [m, k] = [s(mid), s([corner.x, corner.y])];
    // Out past the corner, on the far side from the curve; a dog bone's curve is on the corner already.
    const out = c.kind === 'arc' ? sub(m, s(c.center)) : sub(k, m);
    const dir: Vec = len(out) > 0.5 ? mul(out, 1 / len(out)) : [0.7, -0.7];
    const text = `${f.points.length > 1 ? `${f.points.length} × ` : ''}${f.kind === 'fillet' ? 'R ' : byDiameter(f.kind) ? '⌀ ' : 'C '}${formatLength(byDiameter(f.kind) ? 2 * f.size : f.size, doc.units)}`;
    const spot: Vec = add(m, [dir[0] * (24 + (text.length * CHAR) / 2), dir[1] * 24]);
    const color = tools.form.id === f.id && mode === 'fil' ? theme.accent : theme.textSoft;
    return (
      <g key={f.id}>
        <path d={`M${m[0]} ${m[1]}L${spot[0]} ${spot[1]}`} stroke={color} fill="none" />
        <Label at={spot} text={text} color={color} name={`Corners ${text}`} active={active && !mode} onPointerDown={(e) => (e.stopPropagation(), tools.editFillet(doc.fillets.find((x) => x.id === f.id)!))} />
      </g>
    );
  };

  const ring = (p: Vec, r: number, color: string, key: string, fill = 'none', title?: string) => {
    const [x, y] = s(p);
    return (
      <circle key={key} cx={x} cy={y} r={r} stroke={color} strokeWidth={1.5} fill={fill}>
        {title && <title>{title}</title>}
      </circle>
    );
  };
  const pointOf = (id: string): Vec | null => (id === ORIGIN ? [0, 0] : sketch.points[id] ? [sketch.points[id]!.x, sketch.points[id]!.y] : null);
  const axis = (id: string) => (id === X_AXIS || id === Y_AXIS ? id : null);

  return (
    <>
      <svg ref={root} className="marks" width={size.width} height={size.height} aria-label="Dimensions and constraints">
        {/* Rounded corners can't be picked as curves; clicking one opens its fillet. */}
        {active &&
          !mode &&
          [...finished].map(([id, c]) => {
            const f = doc.fillets.find((x) => x.id === c.filletId)!;
            if (!shown.has(c.pointId)) return null;
            const pts = curvePolyline(resolveCurve(done, done.curves[id]!), 0.05).map(s);
            return <polyline key={id} className="hit" points={pts.map((p) => p.join(',')).join(' ')} onPointerDown={(e) => e.button === 0 && (e.stopPropagation(), tools.editFillet(f))} />;
          })}
        {doc.fillets.map(cornerLabel)}
        {dimensions.map((d) => dimension(d))}
        {tools.ghost && dimension(tools.ghost, true)}
        {spots.map(({ c, p }, i) => (
          <g
            key={`${c.id}:${i}`}
            className={active ? 'mark on' : 'mark'}
            role="button"
            aria-label={`${buttonFor(c.kind).label} constraint`}
            transform={`translate(${p[0] - 8} ${p[1] - 8})`}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              tools.setOpen(c.id);
            }}
          >
            <title>{buttonFor(c.kind).label}</title>
            <rect width={16} height={16} rx={3} fill={tools.open === c.id ? theme.accentTint : '#fff'} stroke={tools.open === c.id ? theme.accent : theme.border} />
            <path d={ICONS[buttonFor(c.kind).icon]} transform="translate(2 2) scale(0.5)" fill="none" stroke={theme.accent} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ))}
        {problems.filter((p) => shown.has(p.pointId)).map((p) => ring(pointOf(p.pointId)!, 7, theme.warn, `bad:${p.pointId}`, 'none', p.reason))}
        {mode === 'fil' && (
          <g>
            {tools.corners.length <= MANY_CORNERS && tools.corners.filter((c) => !tools.form.points.has(originalOf(doc, c.pointId))).map((c) => ring(c.p, 4, theme.accentLine, c.pointId, '#fff'))}
            {tools.corners.filter((c) => tools.form.points.has(originalOf(doc, c.pointId))).map((c) => ring(c.p, 4.5, theme.accent, c.pointId, theme.accent))}
          </g>
        )}
        {(mode === 'dim' || mode === 'con') &&
          [...new Set([...tools.picks, ...(tools.hot ? [tools.hot] : [])])].map((id) => {
            const color = tools.picks.includes(id) ? theme.accent : theme.accentLine;
            const p = pointOf(id);
            if (p) return ring(p, 6, color, `pick:${id}`, '#fff');
            const a = axis(id);
            if (!a) return null;
            const [x, y] = s([0, 0]);
            return <path key={id} d={a === X_AXIS ? `M${x} ${y}h40` : `M${x} ${y}v-40`} stroke={color} strokeWidth={4} />;
          })}
        {mode === 'fil' && tools.hot && pointOf(tools.hot) && ring(pointOf(tools.hot)!, 8, theme.accent, 'hot')}
      </svg>
      {box}
    </>
  );
}

function Label({ at, text, color, name, active, onPointerDown }: { at: Vec; text: string; color: string; name: string; active: boolean; onPointerDown?(e: PointerEvent<SVGGElement>): void }) {
  const w = text.length * CHAR + 8;
  return (
    <g className={active ? 'mark on' : 'mark'} role="button" aria-label={name} onPointerDown={onPointerDown}>
      <rect x={at[0] - w / 2} y={at[1] - 9} width={w} height={18} rx={3} fill={theme.canvas} fillOpacity={0.92} />
      <text x={at[0]} y={at[1] + 4} textAnchor="middle" fill={color}>
        {text}
      </text>
    </g>
  );
}

/** Runs `leave` when the mouse goes down anywhere outside the element. */
function useOutside(leave: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(leave);
  useEffect(() => {
    latest.current = leave;
  });
  useEffect(() => {
    const down = (e: globalThis.PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) latest.current();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, []);
  return ref;
}

function ConstraintBox({ c, spot, tools }: { c: GeometricConstraint; spot: Vec; tools: SketchTools }) {
  const box = useOutside(() => tools.setOpen(null));
  return (
    <div ref={box} className="mark-box" style={{ left: spot[0], top: spot[1] + 14 }} role="group" aria-label="Constraint">
      <span className="strong">{buttonFor(c.kind).label}</span>
      <button className="ib" aria-label="Delete constraint" title="Delete" onClick={() => tools.send({ type: 'deleteConstraints', ids: [c.id] })}>
        <Icon name="trash" />
      </button>
    </div>
  );
}

/** The size, whether it is only a reference, and delete. Enter sets it, Esc leaves it. */
function DimensionBox({ doc, d, spot, tools, onError }: { doc: BilldDocument; d: Dimension; spot: Vec; tools: SketchTools; onError(message: string): void }) {
  const shown = (v: number) => (d.kind === 'angle' ? formatAngle(v, false) : formatLength(v, doc.units, false));
  const now = d.value === null ? '' : d.expr ?? shown(d.value);
  const [text, setText] = useState(now);
  const { lookup } = useContext(BoxNamesContext);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setText(now);
    input.current?.focus();
    input.current?.select();
  }, [now]);
  const [refused, setRefused] = useRefused(text);
  const commit = (): boolean => {
    if (d.value === null || !text.trim() || text.trim() === now) return true;
    const r = readBox(text.replace('°', ''), dimensionBox(d), doc.units, lookup);
    if (typeof r === 'string') {
      onError(r);
      setRefused(r);
      return false;
    }
    const taken = tools.send({ type: 'setDimension', id: d.id, ...r });
    if (!taken) setRefused('Can’t be this size');
    return taken;
  };
  const box = useOutside(() => {
    // A size that can't be used gets one look before a second click drops it.
    if (commit() || refused) tools.setOpen(null);
  });
  const close = () => {
    tools.setOpen(null);
    document.querySelector<HTMLElement>('[data-testid="view-2d"]')?.focus();
  };
  return (
    <div
      ref={box}
      className="mark-box"
      style={{ left: spot[0], top: spot[1] + 12 }}
      role="group"
      aria-label="Dimension"
    >
      {d.value !== null && (
        <input
          ref={input}
          className="fld num"
          aria-label="Size"
          {...redBox(refused)}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (commit()) close();
              else e.currentTarget.select();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        />
      )}
      <button
        className={'btn small' + (d.value === null ? ' on' : '')}
        aria-pressed={d.value === null}
        onClick={() => tools.send({ type: 'setDimensionReference', id: d.id, reference: d.value !== null })}
      >
        Reference
      </button>
      <button className="ib" aria-label="Delete dimension" title="Delete" onClick={() => tools.send({ type: 'deleteConstraints', ids: [d.id] })}>
        <Icon name="trash" />
      </button>
    </div>
  );
}

/** Curves on shown layers, and the points on them. */
function shownIds(doc: BilldDocument): Set<string> {
  const layers = new Set(doc.layers.filter((l) => l.visible).map((l) => l.id));
  const out = new Set<string>();
  for (const c of Object.values(doc.sketch.curves)) {
    if (!layers.has(c.layerId)) continue;
    out.add(c.id);
    for (const p of curvePointIds(c)) out.add(p);
  }
  return out;
}

function markSpot(doc: BilldDocument, id: string): Vec | null {
  const p = doc.sketch.points[id];
  if (p) return [p.x, p.y];
  if (id === ORIGIN) return [0, 0];
  const c = doc.sketch.curves[id];
  if (!c) return null;
  const r = resolveCurve(doc.sketch, c);
  if (r.kind === 'line') return mul(add(r.a, r.b), 0.5);
  if (r.kind === 'circle') return [r.center[0] - r.r * Math.SQRT1_2, r.center[1] + r.r * Math.SQRT1_2];
  const pts = curvePolyline(r, 0.05);
  return pts[Math.floor(pts.length / 2)]!;
}
