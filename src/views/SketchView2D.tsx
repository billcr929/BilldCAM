// The 2D view. It only draws the model and sends commands.
// Pan: middle or right mouse drag, or Space + left drag. Zoom: mouse wheel.
// Select tool: click, Shift-click, or drag a box (left to right = fully inside,
// right to left = touching). Drawing tools: click points; Esc cancels.

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { arcThrough, dist, type Vec } from '../core/geometry';
import type { BilldDocument } from '../core/model';
import type { Command } from '../core/commands';
import {
  curveAt,
  curvesInBox,
  pickableCurves,
  snap,
  sketchBounds,
  snapTargets,
  visibleCurves,
  type ResolvedCurve,
  type SnapTarget,
} from '../core/sketchQuery';
import { formatLength } from '../core/units';
import { chooseGrid, fitBox, homeCamera, pan, screenToWorld, worldToScreen, zoomAt, type Camera2D, type Size } from './camera2d';
import { buildCommand, clicksNeeded, preview, readout, type Pick, type PreviewShape, type ToolId, type ToolOptions } from './tools';
import { theme } from '../ui/theme';

export interface ViewHandle {
  home(): void;
}

interface Props {
  doc: BilldDocument;
  tool: ToolId;
  options: ToolOptions;
  selection: ReadonlySet<string>;
  snapToGrid: boolean;
  onSelect(ids: ReadonlySet<string>): void;
  /** Send a command to the model. Returns an error message if it was refused. */
  dispatch(cmd: Command): string | null;
  onError(message: string): void;
  /** Esc with nothing in progress: go back to Select. */
  onToolDone(): void;
  ref?: Ref<ViewHandle>;
}

/** Snap and pick distance, in screen pixels. */
const SNAP_PX = 10;
const PICK_PX = 6;
const DRAG_PX = 4;

interface Hover {
  world: Vec;
  screen: Vec;
  snapped: SnapTarget | null;
  curveId: string | null;
}

export function SketchView2D({ doc, tool, options, selection, snapToGrid, onSelect, dispatch, onError, onToolDone, ref }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [cam, setCam] = useState<Camera2D | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [hover, setHover] = useState<Hover | null>(null);
  const [box, setBox] = useState<{ from: Vec; to: Vec } | null>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const press = useRef<{ screen: Vec; world: Vec } | null>(null);
  const spaceDown = useRef(false);
  const chainStart = useRef<Vec | null>(null);

  const targets = useMemo(() => snapTargets(doc), [doc]);
  const pickable = useMemo(() => pickableCurves(doc), [doc]);

  // A new tool starts fresh.
  useEffect(() => setPicks([]), [tool]);

  // Track the canvas size.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // First real size: start at the home view.
  useEffect(() => {
    if (!cam && size.width > 0 && size.height > 0) setCam(homeCamera(size, doc.units));
  }, [cam, size, doc.units]);

  // Home: fit the drawing, or the empty 12" x 12" area when nothing is drawn.
  const home = useCallback(() => {
    if (size.width === 0) return;
    const b = sketchBounds(doc);
    setCam(b ? fitBox(size, b.minX, b.minY, b.maxX, b.maxY, 60) : homeCamera(size, doc.units));
  }, [size, doc]);
  useImperativeHandle(ref, () => ({ home }), [home]);

  // Keys: Space held = pan with the left button. Esc cancels the current shape, then the tool.
  useEffect(() => {
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const down = (e: KeyboardEvent) => {
      if (typing(e)) return;
      if (e.code === 'Space') spaceDown.current = true;
      if (e.key === 'Escape' || (e.key === 'Enter' && tool === 'line')) {
        if (picks.length > 0) setPicks([]);
        else if (e.key === 'Escape') onToolDone();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDown.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [picks, tool, onToolDone]);

  // Wheel zoom needs a non-passive listener so the page does not scroll.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const factor = Math.pow(1.0015, -e.deltaY);
      setCam((c) => (c ? zoomAt(c, { width: r.width, height: r.height }, e.clientX - r.left, e.clientY - r.top, factor) : c));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // Draw.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || !cam || size.width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = Math.round(size.width * dpr);
    el.height = Math.round(size.height * dpr);
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawScene(ctx, cam, size, doc);
    drawSketch(ctx, cam, size, doc, selection, tool === 'select' ? hover?.curveId ?? null : null);
    if (tool !== 'select' && hover) {
      const cursor = hover.snapped?.p ?? hover.world;
      if (picks.length > 0) {
        drawPreview(ctx, cam, size, preview(tool, picks, cursor, options));
        const text = readout(tool, picks, cursor, doc.units);
        if (text) drawLabel(ctx, worldToScreen(cam, size, cursor[0], cursor[1]), text);
      }
      if (hover.snapped && hover.snapped.kind !== 'grid') drawSnap(ctx, worldToScreen(cam, size, hover.snapped.p[0], hover.snapped.p[1]), hover.snapped.kind);
    }
    if (box) drawBox(ctx, cam, size, box.from, box.to);
  }, [cam, size, doc, selection, hover, picks, tool, options, box]);

  const toWorld = (e: React.PointerEvent<HTMLCanvasElement>): { world: Vec; screen: Vec } => {
    const r = e.currentTarget.getBoundingClientRect();
    const screen: Vec = [e.clientX - r.left, e.clientY - r.top];
    return { screen, world: cam ? screenToWorld(cam, size, screen[0], screen[1]) : [0, 0] };
  };

  const snapAt = (world: Vec): SnapTarget => {
    if (!cam) return { kind: 'grid', p: world };
    return snap(targets, world, SNAP_PX / cam.scale, snapToGrid ? chooseGrid(cam.scale, doc.units).minor : null);
  };

  const click = (pick: Pick) => {
    if (tool === 'select') return;
    const next = [...picks, pick];
    if (next.length === 1) chainStart.current = pick.p;
    if (next.length < clicksNeeded(tool)) {
      setPicks(next);
      return;
    }
    const cmd = buildCommand(tool, next, options);
    if (typeof cmd === 'string') {
      onError(cmd);
      return;
    }
    const err = dispatch(cmd);
    if (err) {
      onError(err);
      setPicks([]);
      return;
    }
    if (tool === 'line') {
      // Keep drawing from the end just placed, until the chain closes on its own start.
      const start = chainStart.current;
      setPicks(start && dist(start, pick.p) < 1e-9 ? [] : [pick]);
    } else setPicks([]);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const panButton = e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown.current);
    e.currentTarget.focus();
    if (panButton) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.button !== 0 || !cam) return;
    const { world, screen } = toWorld(e);
    if (tool === 'select') {
      e.currentTarget.setPointerCapture(e.pointerId);
      press.current = { screen, world };
      return;
    }
    const s = snapAt(world);
    click({ p: s.p, pointId: s.pointId });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (d) {
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      drag.current = { x: e.clientX, y: e.clientY };
      setCam((c) => (c ? pan(c, dx, dy) : c));
      return;
    }
    if (!cam) return;
    const { world, screen } = toWorld(e);
    const pr = press.current;
    if (pr && dist(pr.screen, screen) > DRAG_PX) setBox({ from: pr.world, to: world });
    setHover({
      world,
      screen,
      snapped: tool === 'select' ? null : snapAt(world),
      curveId: tool === 'select' && !pr ? curveAt(pickable, world, PICK_PX / cam.scale)?.id ?? null : null,
    });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag.current) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      drag.current = null;
      return;
    }
    const pr = press.current;
    press.current = null;
    if (!pr || !cam) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    const { world } = toWorld(e);
    let ids: string[];
    if (box) {
      ids = curvesInBox(pickable, box.from, box.to, box.to[0] >= box.from[0], 0.5 / cam.scale);
      setBox(null);
    } else {
      const hit = curveAt(pickable, world, PICK_PX / cam.scale);
      ids = hit ? [hit.id] : [];
    }
    if (e.shiftKey) {
      const next = new Set(selection);
      // Shift-click toggles one curve; a Shift box adds.
      if (ids.length === 1 && !box && next.has(ids[0]!)) next.delete(ids[0]!);
      else for (const id of ids) next.add(id);
      onSelect(next);
    } else onSelect(new Set(ids));
  };

  const onDoubleClick = () => {
    // Double-click ends a chain of lines.
    if (tool === 'line') setPicks([]);
  };

  const cursor = tool === 'select' ? (hover?.curveId ? 'pointer' : 'default') : 'crosshair';

  return (
    <canvas
      ref={canvasRef}
      tabIndex={0}
      data-testid="view-2d"
      aria-label="2D sketch view"
      style={{ display: 'block', width: '100%', height: '100%', background: theme.canvas, touchAction: 'none', cursor, outline: 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => setHover(null)}
      onDoubleClick={onDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}

function drawScene(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, doc: BilldDocument) {
  const { width, height } = size;
  ctx.fillStyle = theme.canvas;
  ctx.fillRect(0, 0, width, height);

  const [x0, y1] = screenToWorld(cam, size, 0, 0);
  const [x1, y0] = screenToWorld(cam, size, width, height);
  const grid = chooseGrid(cam.scale, doc.units);

  const lines = (step: number, color: string) => {
    ctx.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const sx = Math.round(worldToScreen(cam, size, x, 0)[0]) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, height);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const sy = Math.round(worldToScreen(cam, size, 0, y)[1]) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(width, sy);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  lines(grid.minor, theme.gridMinor);
  lines(grid.major, theme.gridMajor);

  // Origin axes: X red, Y green, as in the approved screens.
  const [ox, oy] = worldToScreen(cam, size, 0, 0);
  const axis = 40;
  ctx.lineWidth = 2;
  ctx.strokeStyle = theme.axisX;
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  ctx.lineTo(ox + axis, oy);
  ctx.stroke();
  ctx.strokeStyle = theme.axisY;
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  ctx.lineTo(ox, oy - axis);
  ctx.stroke();

  // Major grid labels along the bottom and left edges.
  ctx.fillStyle = theme.textMuted;
  ctx.font = `11px ${theme.font}`;
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'center';
  for (let x = Math.ceil(x0 / grid.major) * grid.major; x <= x1; x += grid.major) {
    const sx = worldToScreen(cam, size, x, 0)[0];
    if (sx > 30 && sx < width - 20) ctx.fillText(formatLength(x, doc.units, false), sx, height - 4);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let y = Math.ceil(y0 / grid.major) * grid.major; y <= y1; y += grid.major) {
    const sy = worldToScreen(cam, size, 0, y)[1];
    if (sy > 12 && sy < height - 24) ctx.fillText(formatLength(y, doc.units, false), 4, sy);
  }
}

/** Add a curve to the current canvas path, using true arcs for circles and arcs. */
function traceCurve(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, c: ResolvedCurve) {
  if (c.kind === 'line') {
    tracePath(ctx, cam, size, [c.a, c.b]);
    return;
  }
  const [sx, sy] = worldToScreen(cam, size, c.center[0], c.center[1]);
  const r = c.r * cam.scale;
  if (c.kind === 'circle') {
    ctx.moveTo(sx + r, sy);
    ctx.arc(sx, sy, r, 0, 2 * Math.PI);
    return;
  }
  // Screen Y points down, so a counter-clockwise world arc is drawn anticlockwise from -a0.
  const [ax, ay] = worldToScreen(cam, size, c.start[0], c.start[1]);
  ctx.moveTo(ax, ay);
  ctx.arc(sx, sy, r, -c.a0, -(c.a0 + c.sweep), true);
}

function tracePath(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, pts: readonly Vec[]) {
  pts.forEach((p, i) => {
    const [sx, sy] = worldToScreen(cam, size, p[0], p[1]);
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  });
}

/** Sketch curves, layer by layer, skipping hidden layers. */
function drawSketch(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, doc: BilldDocument, selection: ReadonlySet<string>, hoverId: string | null) {
  const colors = new Map(doc.layers.map((l) => [l.id, l.color]));
  const curves = visibleCurves(doc);
  const stroke = (c: ResolvedCurve, color: string, width: number) => {
    ctx.beginPath();
    traceCurve(ctx, cam, size, c);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const c of curves) {
    if (selection.has(c.id)) continue;
    stroke(c, c.id === hoverId ? theme.accentLine : colors.get(c.layerId) ?? theme.text, c.id === hoverId ? 3 : 1.5);
  }
  // Selected on top, in the accent colour.
  for (const c of curves) if (selection.has(c.id)) stroke(c, theme.accent, 2.5);

  // Sketch points of selected curves.
  ctx.fillStyle = theme.accent;
  const seen = new Set<string>();
  for (const c of Object.values(doc.sketch.curves)) {
    if (!selection.has(c.id)) continue;
    const ids = c.kind === 'line' ? [c.a, c.b] : c.kind === 'arc' ? [c.start, c.end] : [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      const p = doc.sketch.points[id];
      if (!p) continue;
      const [sx, sy] = worldToScreen(cam, size, p.x, p.y);
      ctx.fillRect(sx - 2.5, sy - 2.5, 5, 5);
    }
  }
}

function drawPreview(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, shapes: readonly PreviewShape[]) {
  ctx.save();
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = theme.accent;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const s of shapes) {
    if (s.kind === 'line') tracePath(ctx, cam, size, [s.a, s.b]);
    else if (s.kind === 'circle') {
      traceCurve(ctx, cam, size, { id: '', layerId: '', kind: 'circle', center: s.center, r: s.r });
    } else {
      const arc = arcThrough(s.start, s.end, s.through);
      if (!arc) continue;
      const a0 = Math.atan2(arc.start[1] - arc.center[1], arc.start[0] - arc.center[0]);
      const a1 = Math.atan2(arc.end[1] - arc.center[1], arc.end[0] - arc.center[0]);
      let sweep = (a1 - a0) % (2 * Math.PI);
      if (sweep <= 0) sweep += 2 * Math.PI;
      traceCurve(ctx, cam, size, { id: '', layerId: '', kind: 'arc', center: arc.center, r: arc.r, a0, sweep, start: arc.start, end: arc.end });
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawSnap(ctx: CanvasRenderingContext2D, [x, y]: Vec, kind: SnapTarget['kind']) {
  ctx.save();
  ctx.strokeStyle = theme.accent;
  ctx.fillStyle = '#FFFFFF';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  const r = 5;
  if (kind === 'end') ctx.rect(x - r, y - r, 2 * r, 2 * r);
  else if (kind === 'mid') {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y + r);
    ctx.lineTo(x - r, y + r);
    ctx.closePath();
  } else if (kind === 'center') ctx.arc(x, y, r, 0, 2 * Math.PI);
  else {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  }
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawLabel(ctx: CanvasRenderingContext2D, [x, y]: Vec, text: string) {
  ctx.save();
  ctx.font = `12px ${theme.font}`;
  const w = ctx.measureText(text).width + 12;
  const lx = x + 14;
  const ly = y + 14;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(lx, ly, w, 20, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = theme.text;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, lx + 6, ly + 10.5);
  ctx.restore();
}

function drawBox(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, from: Vec, to: Vec) {
  const [ax, ay] = worldToScreen(cam, size, from[0], from[1]);
  const [bx, by] = worldToScreen(cam, size, to[0], to[1]);
  const window = to[0] >= from[0];
  ctx.save();
  ctx.fillStyle = window ? 'rgba(23,114,116,0.08)' : 'rgba(46,139,58,0.08)';
  ctx.strokeStyle = window ? theme.accent : theme.axisY;
  ctx.lineWidth = 1;
  if (!window) ctx.setLineDash([5, 3]);
  ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
  ctx.strokeRect(Math.min(ax, bx) + 0.5, Math.min(ay, by) + 0.5, Math.abs(bx - ax), Math.abs(by - ay));
  ctx.restore();
}
