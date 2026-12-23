// Keeps every side setup true to its part: after each command its size and the
// lines that show the part from the side are worked out again. Lines and points
// keep their ids where they can, so what was drawn, dimensioned or cut from
// them stays tied to the same edge.

import type { Vec } from './geometry';
import type { BilldDocument, LineCurve, SideSize, SketchCurve, SketchPoint } from './model';
import { changeSetups } from './setups';
import { sideSizes } from './sides';
import { viewLines, type SideBody } from './sideView';
import { pruneOrphans } from './sketchCommands';
import { stoodUp } from './solid';

const LAYER = 'Side views';
/** mm: closer than this nothing moved. Turning a part leaves this much rounding. */
const STILL = 0.0025;
const near = (a: Vec, b: Vec, tol = STILL) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;

export function followSides(doc: BilldDocument): BilldDocument {
  const sizes = sideSizes(doc);
  if (sizes.length === 0) return doc;
  const bodies = stoodUp(doc, sizes);
  let next = doc;
  const now = new Map<SideSize, SideSize>();
  sizes.forEach((s, i) => {
    const r = follow(next, s, bodies[i]!);
    next = r.doc;
    now.set(s, r.size);
  });
  return changeSetups(next, {
    stock: (stock) => {
      const size = stock.size.kind === 'side' ? now.get(stock.size) : undefined;
      return size && size !== stock.size ? { ...stock, size } : stock;
    },
  });
}

function follow(doc: BilldDocument, s: SideSize, body: SideBody | null): { doc: BilldDocument; size: SideSize } {
  // With its part gone the lines stay as they were, until another side is picked.
  if (!body) return { doc, size: s.w === 0 && s.h === 0 ? s : { ...s, w: 0, l: 0, h: 0 } };
  const keep = (was: number, is: number) => (Math.abs(was - is) <= STILL ? was : is);
  const [w, l, h] = [keep(s.w, body.w), keep(s.l, body.l), keep(s.h, body.h)];
  const at = (p: Vec): Vec => [p[0] + s.x + s.margin, p[1] + s.y + s.margin];

  // The new lines as pairs of points.
  const spots: Vec[] = [];
  const spot = (p: Vec) => {
    const i = spots.findIndex((q) => near(p, q, 1e-6));
    return i >= 0 ? i : spots.push(p) - 1;
  };
  const pairs = viewLines(body).map(({ a, b }): [number, number] => [spot(at(a)), spot(at(b))]);

  // Old points take the new spot at the same place, or as far as before from a corner of the part.
  const old = s.curves.flatMap((id) => {
    const c = doc.sketch.curves[id];
    return c?.kind === 'line' ? [c] : [];
  });
  const oldPoints = [...new Set(old.flatMap((c) => [c.a, c.b]))].map((id) => doc.sketch.points[id]!);
  const ids: (string | undefined)[] = spots.map(() => undefined);
  const left = new Set(oldPoints);
  const box = (list: readonly Vec[]) => ({ x: [Math.min(...list.map((p) => p[0])), Math.max(...list.map((p) => p[0]))], y: [Math.min(...list.map((p) => p[1])), Math.max(...list.map((p) => p[1]))] });
  if (oldPoints.length) {
    const [was, is] = [box(oldPoints.map((p) => [p.x, p.y])), box(spots)];
    const corners = [0, 1].flatMap((i) => [0, 1].map((j) => ({ from: [was.x[i]!, was.y[j]!] as Vec, to: [is.x[i]!, is.y[j]!] as Vec })));
    const take = (p: SketchPoint, i: number) => {
      ids[i] = p.id;
      left.delete(p);
    };
    for (const { from, to } of corners) {
      const p = [...left].find((q) => near([q.x, q.y], from));
      const i = spots.findIndex((q, k) => ids[k] === undefined && near(q, to));
      if (p && i >= 0) take(p, i);
    }
    for (const { from, to } of corners) {
      for (const p of [...left]) {
        const i = spots.findIndex((q, k) => ids[k] === undefined && near(q, [p.x - from[0] + to[0], p.y - from[1] + to[1]]));
        if (i >= 0) take(p, i);
      }
    }
    // The same shape with other sizes: the points that are left pair up in order.
    const free = spots.map((_, i) => i).filter((i) => ids[i] === undefined);
    if (old.length === pairs.length && free.length === left.size) {
      const order = (a: Vec, b: Vec) => a[0] - b[0] || a[1] - b[1];
      const rest = [...left].sort((a, b) => order([a.x, a.y], [b.x, b.y]));
      free.sort((a, b) => order(spots[a]!, spots[b]!)).forEach((i, k) => take(rest[k]!, i));
    }
  }

  let nextId = doc.nextId;
  let layers = doc.layers;
  let layerId = old[0]?.layerId ?? sideSizes(doc).flatMap((o) => o.curves).map((id) => doc.sketch.curves[id]?.layerId).find((id) => id) ?? '';
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  const curves: Record<string, SketchCurve> = { ...doc.sketch.curves };
  let changed = false;
  spots.forEach(([x, y], i) => {
    const id = (ids[i] ??= `P${nextId++}`);
    const was = points[id];
    if (was && near([was.x, was.y], [x, y])) return;
    points[id] = { id, x, y };
    changed = true;
  });
  const reuse = new Set(old);
  const lines = pairs.map(([i, j]): string => {
    const [a, b] = [ids[i]!, ids[j]!];
    const same = [...reuse].find((c) => (c.a === a && c.b === b) || (c.a === b && c.b === a));
    if (same) {
      reuse.delete(same);
      return same.id;
    }
    if (!layers.some((x) => x.id === layerId)) {
      layerId = `L${nextId++}`;
      layers = [...layers, { id: layerId, name: LAYER, color: '#8A929C', visible: true, locked: false }];
    }
    const c: LineCurve = { id: `C${nextId++}`, layerId, kind: 'line', a, b };
    curves[c.id] = c;
    changed = true;
    return c.id;
  });
  for (const c of reuse) {
    delete curves[c.id];
    changed = true;
  }
  const sameLines = lines.length === s.curves.length && lines.every((id, i) => id === s.curves[i]);
  const size: SideSize = w === s.w && l === s.l && h === s.h && sameLines ? s : { ...s, w, l, h, curves: sameLines ? s.curves : lines };
  return { doc: changed ? { ...doc, layers, sketch: pruneOrphans({ points, curves }), nextId } : doc, size };
}
