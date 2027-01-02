// Node editing in the 2D view: what clicks and drags do, and how nodes look.
// Click a shape to show its nodes. Click, Shift-click or box nodes to pick
// them; drag to move them; drag a curve handle to bend (Alt: that side only);
// double-click an outline to add a node. An open end dropped on another joins it.

import { useMemo, useRef } from 'react';
import type { Command } from '../core/commands';
import { boxOf, dist, inBox, sub, type Vec } from '../core/geometry';
import { curveEnds, type BilldDocument } from '../core/model';
import { chainsOf, curvesAtPoints, handleMoves, isSmooth, paramAt, type OpenEnd } from '../core/nodes';
import { curveAt, type ResolvedCurve, type SnapTarget } from '../core/sketchQuery';
import { theme } from '../ui/theme';
import { worldToScreen, type Camera2D, type Size } from './camera2d';

export interface NodeMode {
  readonly selected: ReadonlySet<string>;
  onSelect(ids: ReadonlySet<string>): void;
  /** Send a change to the shapes being edited. Returns an error message if it was refused. */
  run(cmd: Command): string | null;
}

interface Options {
  doc: BilldDocument;
  /** The document as the drag in progress would leave it. */
  shown: BilldDocument;
  cam: Camera2D | null;
  size: Size;
  pickable: readonly ResolvedCurve[];
  /** Curves picked in the sketch; their whole chains are edited. */
  picked: readonly string[];
  mode: NodeMode | null;
  targets: readonly SnapTarget[];
  snapAt(world: Vec, among: readonly SnapTarget[]): SnapTarget;
  onError(message: string): void;
  onPick(ids: ReadonlySet<string>): void;
  onDrag(cmd: Command | null): void;
  onBox(box: { from: Vec; to: Vec } | null): void;
}

const GRAB_PX = 7;
const DRAG_PX = 4;

type Press = { screen: Vec; world: Vec; moved: boolean } & (
  | { kind: 'node'; id: string; ids: readonly string[]; again: boolean }
  | { kind: 'handle'; id: string }
  | { kind: 'empty'; to: Vec }
);

export function useNodeEdit(o: Options) {
  const { doc, shown, cam, size, mode } = o;
  const press = useRef<Press | null>(null);
  const last = useRef<Command | null>(null);

  const on = mode !== null;
  const edited = useMemo(() => (on ? chainsOf(doc, o.picked) : new Set<string>()), [on, doc, o.picked]);
  const at = useMemo(() => (on ? curvesAtPoints(doc.sketch) : new Map()), [on, doc]) as ReturnType<typeof curvesAtPoints>;
  const atShown = useMemo(() => (shown === doc ? at : on ? curvesAtPoints(shown.sketch) : at), [on, shown, doc, at]);
  const nodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const id of edited) for (const e of curveEnds(doc.sketch.curves[id]!) ?? []) ids.add(e);
    return [...ids];
  }, [edited, doc]);

  const pos = (d: BilldDocument, id: string): Vec => [d.sketch.points[id]!.x, d.sketch.points[id]!.y];
  /** Handles on show: both ends of every curve that touches a picked node. */
  const handles = (d: BilldDocument, around: ReturnType<typeof curvesAtPoints>): { node: string; handle: string }[] => {
    const out = new Map<string, string>();
    for (const n of mode?.selected ?? []) {
      for (const c of around.get(n) ?? []) if (c.kind === 'bezier') out.set(c.c1, c.a).set(c.c2, c.b);
    }
    return [...out].filter(([h]) => d.sketch.points[h]).map(([handle, node]) => ({ node, handle }));
  };

  const drag = (cmd: Command | null) => {
    last.current = cmd;
    o.onDrag(cmd);
  };

  const down = (world: Vec, screen: Vec, shift: boolean) => {
    if (!cam || !mode) return;
    const tol = GRAB_PX / cam.scale;
    const nearest = (ids: readonly string[]) => {
      let best: string | null = null;
      let bestD = tol;
      for (const id of ids) {
        const d = dist(pos(doc, id), world);
        // Of two nodes in the same place, a picked one is the one in hand.
        if (d < bestD || (d <= bestD && mode.selected.has(id))) {
          best = id;
          bestD = d;
        }
      }
      return best && { id: best, d: bestD };
    };
    const node = nearest(nodeIds);
    const handle = shift ? null : nearest(handles(doc, at).map((h) => h.handle));
    const start = { screen, world, moved: false };
    if (handle && (!node || handle.d < node.d)) {
      press.current = { ...start, kind: 'handle', id: handle.id };
    } else if (node) {
      const has = mode.selected.has(node.id);
      let ids = has ? [...mode.selected] : [node.id];
      if (shift) {
        ids = has ? [...mode.selected].filter((x) => x !== node.id) : [...mode.selected, node.id];
        mode.onSelect(new Set(ids));
      } else if (!has) mode.onSelect(new Set(ids));
      press.current = { ...start, kind: 'node', id: node.id, ids, again: has && !shift };
    } else press.current = { ...start, kind: 'empty', to: world };
  };

  /** Returns what the drag has snapped to, to be marked. */
  const move = (world: Vec, screen: Vec, alt: boolean): SnapTarget | null => {
    const p = press.current;
    if (!p || !cam || !mode) return null;
    if (!p.moved && dist(p.screen, screen) <= DRAG_PX) return null;
    p.moved = true;
    if (p.kind === 'empty') {
      p.to = world;
      o.onBox({ from: p.world, to: world });
      return null;
    }
    const spots = o.targets.filter((t) => t.kind !== 'mid' && t.kind !== 'quad');
    if (p.kind === 'handle') {
      const s = o.snapAt(world, spots.filter((t) => t.pointId !== p.id));
      drag({ type: 'movePoints', moves: handleMoves(doc.sketch, at, p.id, s.p, alt) });
      return s;
    }
    if (!p.ids.includes(p.id)) return null;
    const moving = new Set(p.ids);
    const s = o.snapAt(world, spots.filter((t) => !t.pointId || !moving.has(t.pointId)));
    const open = (id: string | undefined) => (id ? at.get(id)?.length === 1 : false);
    if (p.ids.length === 1 && s.pointId && open(p.id) && open(s.pointId) && at.get(p.id)![0] !== at.get(s.pointId)![0]) {
      drag({ type: 'joinEnds', a: p.id, b: s.pointId, how: 'join', at: s.p });
      return s;
    }
    const d = sub(s.p, pos(doc, p.id));
    drag({
      type: 'movePoints',
      moves: p.ids.map((id) => {
        const q = pos(doc, id);
        return { id, x: q[0] + d[0], y: q[1] + d[1] };
      }),
    });
    return s;
  };

  const up = (shift: boolean) => {
    const p = press.current;
    press.current = null;
    if (!p || !cam || !mode) return;
    const cmd = last.current;
    drag(null);
    if (p.kind === 'empty') {
      o.onBox(null);
      const add = shift ? [...mode.selected] : [];
      if (p.moved) {
        const b = boxOf(p.world, p.to);
        mode.onSelect(new Set([...add, ...nodeIds.filter((id) => inBox(pos(doc, id), b))]));
        return;
      }
      const hit = curveAt(o.pickable, p.world, GRAB_PX / cam.scale);
      if (!hit) return mode.onSelect(new Set(add));
      if (edited.has(hit.id)) return mode.onSelect(new Set([...add, ...(curveEnds(doc.sketch.curves[hit.id]!) ?? [])]));
      // Another shape: edit that one, or both with Shift.
      o.onPick(chainsOf(doc, shift ? [...o.picked, hit.id] : [hit.id]));
      mode.onSelect(new Set(add));
      return;
    }
    if (!p.moved) {
      // A click on one of several picked nodes picks just that one.
      if (p.kind === 'node' && p.again) mode.onSelect(new Set([p.id]));
      return;
    }
    if (!cmd) return;
    const err = mode.run(cmd);
    if (err) o.onError(err);
    else if (cmd.type === 'joinEnds') mode.onSelect(new Set([cmd.b]));
  };

  /** Add a node where the outline was double-clicked. */
  const doubleClick = (world: Vec) => {
    if (!cam || !mode) return;
    const tol = GRAB_PX / cam.scale;
    if (nodeIds.some((id) => dist(pos(doc, id), world) <= tol)) return;
    const hit = curveAt(o.pickable.filter((c) => edited.has(c.id)), world, tol);
    if (!hit) return;
    const err = mode.run({ type: 'insertNodes', at: [{ curveId: hit.id, t: paramAt(hit, world) }] });
    if (err) o.onError(err);
    else mode.onSelect(new Set());
  };

  const draw = (ctx: CanvasRenderingContext2D) => {
    if (!cam || !mode) return;
    const screen = (id: string) => worldToScreen(cam, size, ...pos(shown, id));
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.accent;
    for (const { node, handle } of handles(shown, atShown)) {
      const [nx, ny] = screen(node);
      const [hx, hy] = screen(handle);
      ctx.beginPath();
      ctx.moveTo(nx, ny);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx, hy, 3.5, 0, 2 * Math.PI);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.stroke();
    }
    // Round for smooth, square for a corner, orange for an open end; filled when picked.
    ctx.lineWidth = 1.5;
    for (const id of nodeIds) {
      const around = atShown.get(id);
      if (!around || !shown.sketch.points[id]) continue;
      const [x, y] = screen(id);
      if (x < -10 || y < -10 || x > size.width + 10 || y > size.height + 10) continue;
      const color = around.length === 1 ? theme.open : theme.accent;
      ctx.strokeStyle = color;
      ctx.fillStyle = mode.selected.has(id) ? color : '#FFFFFF';
      ctx.beginPath();
      if (isSmooth(shown.sketch, around, id)) ctx.arc(x, y, 4, 0, 2 * Math.PI);
      else ctx.rect(x - 3.5, y - 3.5, 7, 7);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  };

  return { down, move, up, doubleClick, draw, busy: () => press.current !== null };
}

/** Rings around the ends that keep picked shapes from closing. */
export function drawOpenEnds(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, ends: readonly OpenEnd[]) {
  ctx.save();
  ctx.strokeStyle = theme.open;
  ctx.lineWidth = 2;
  for (const e of ends) {
    const [x, y] = worldToScreen(cam, size, e.p[0], e.p[1]);
    ctx.beginPath();
    ctx.arc(x, y, 6, 0, 2 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();
}
