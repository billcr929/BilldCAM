// One line down the middle of each stroke, for engraving line drawings.
//
// The ink is thinned to a skeleton one pixel wide, the skeleton is read as
// lines between ends and crossings, each point is moved to the true middle of
// its stroke, and the lines are fitted like any outline.

import { evenSteps, type Field, type Polyline } from './contour';
import { fitPieces, type FitOptions, type Piece, type Pt } from './fit';
import type { TracedShape, TraceSettings } from './trace';

/** Thin ink to lines one pixel wide without breaking it apart or eating slanted ends (Guo and Hall, 1989). */
export function thin(ink: Uint8Array, w: number, h: number): Uint8Array {
  const on = ink.slice();
  // The picture's rim is left clear so every pixel has eight neighbours.
  for (let x = 0; x < w; x++) on[x] = on[(h - 1) * w + x] = 0;
  for (let y = 0; y < h; y++) on[y * w] = on[y * w + w - 1] = 0;
  let live: number[] = [];
  for (let i = 0; i < on.length; i++) if (on[i]) live.push(i);
  const around = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
  for (let changed = true; changed; ) {
    changed = false;
    for (const pass of [0, 1]) {
      const drop: number[] = [];
      for (const i of live) {
        const [n, ne, e, se, south, sw, west, nw] = around.map((o) => on[i + o]!) as [number, number, number, number, number, number, number, number];
        const groups = (n ? 0 : ne | e) + (e ? 0 : se | south) + (south ? 0 : sw | west) + (west ? 0 : nw | n);
        if (groups !== 1) continue;
        const pairs = Math.min((nw | n) + (ne | e) + (se | south) + (sw | west), (n | ne) + (e | se) + (south | sw) + (west | nw));
        if (pairs < 2 || pairs > 3) continue;
        if (pass === 0 ? (south | sw | (nw ? 0 : 1)) & west : (n | ne | (se ? 0 : 1)) & e) continue;
        drop.push(i);
      }
      for (const i of drop) on[i] = 0;
      if (drop.length > 0) {
        changed = true;
        live = live.filter((i) => on[i]);
      }
    }
  }
  // Take out stair-step corners, so a line only touches its neighbours.
  for (const i of live) {
    const p = around.map((o) => on[i + o]!);
    let rises = 0;
    for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) rises++;
    const count = p.reduce((a, b) => a + b, 0);
    if (rises === 1 && count >= 2 && count <= 3 && ((p[0] && p[2]) || (p[2] && p[4]) || (p[4] && p[6]) || (p[6] && p[0]))) on[i] = 0;
  }
  return on;
}

/** Distance from each ink pixel to the nearest bare one, close enough for stroke widths (3-4 chamfer). */
function depthOf(ink: Uint8Array, w: number, h: number): Float32Array {
  const d = new Float32Array(ink.length);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : d[y * w + x]!);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (ink[y * w + x]) d[y * w + x] = Math.min(at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--)
      if (ink[y * w + x]) d[y * w + x] = Math.min(d[y * w + x]!, at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
  for (let i = 0; i < d.length; i++) d[i]! /= 3;
  return d;
}

interface Node {
  readonly id: number;
  p: Pt;
  /** Half the stroke's width here. */
  r: number;
}
interface Link {
  a: number;
  b: number;
  pts: Pt[];
}

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lengthOf = (pts: readonly Pt[]) => pts.reduce((sum, p, i) => (i === 0 ? 0 : sum + dist(pts[i - 1]!, p)), 0);

/** Read a skeleton as ends and crossings with lines between them. */
function graphOf(skeleton: Uint8Array, depth: Float32Array, w: number): { nodes: Map<number, Node>; links: Link[] } {
  const around = [-w, 1, w, -1, -w + 1, w + 1, w - 1, -w - 1];
  const neighbours = (i: number) => around.map((o) => i + o).filter((j) => skeleton[j]);
  const at = (i: number): Pt => [(i % w) + 0.5, Math.floor(i / w) + 0.5];
  const live: number[] = [];
  skeleton.forEach((v, i) => v && live.push(i));

  // Pixels that aren't simply along a line belong to nodes; touching ones make one node.
  const nodeOf = new Map<number, number>();
  const nodes = new Map<number, Node>();
  const special = new Set(live.filter((i) => neighbours(i).length !== 2));
  let next = 0;
  for (const i of special) {
    if (nodeOf.has(i)) continue;
    const group = [i];
    nodeOf.set(i, next);
    for (let k = 0; k < group.length; k++)
      for (const j of neighbours(group[k]!))
        if (special.has(j) && !nodeOf.has(j)) {
          nodeOf.set(j, next);
          group.push(j);
        }
    const p = group.map(at);
    nodes.set(next, {
      id: next,
      p: [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length],
      r: Math.max(...group.map((j) => depth[j]!)),
    });
    next++;
  }
  const links: Link[] = [];
  const used = new Set<number>();
  const walk = (from: number, first: number): void => {
    const pts: Pt[] = [nodes.get(from)!.p];
    let prev = -1;
    let here = first;
    for (;;) {
      const end = nodeOf.get(here);
      if (end !== undefined) {
        pts.push(nodes.get(end)!.p);
        links.push({ a: from, b: end, pts });
        return;
      }
      used.add(here);
      pts.push(at(here));
      const on = neighbours(here).filter((j) => j !== prev && !used.has(j));
      // Back to the node it set out from only when there is nowhere else to go.
      const go = on.find((j) => nodeOf.get(j) !== undefined && (nodeOf.get(j) !== from || pts.length > 3)) ?? on.find((j) => nodeOf.get(j) === undefined);
      if (go === undefined) {
        // A dead end inside a line: finish it with a node of its own.
        nodes.set(next, { id: next, p: at(here), r: depth[here]! });
        links.push({ a: from, b: next++, pts });
        return;
      }
      prev = here;
      here = go;
    }
  };
  for (const [i, n] of [...nodeOf]) for (const j of neighbours(i)) if (!nodeOf.has(j) && !used.has(j)) walk(n, j);
  // What's left are rings with no node on them.
  for (const i of live) {
    if (nodeOf.has(i) || used.has(i)) continue;
    nodes.set(next, { id: next, p: at(i), r: depth[i]! });
    nodeOf.set(i, next);
    walk(next, neighbours(i)[0]!);
    next++;
  }
  return { nodes, links };
}

/** Links at each node; a ring counts twice at its own node. */
function linksAt(links: readonly Link[]): Map<number, Link[]> {
  const out = new Map<number, Link[]>();
  for (const l of links) for (const n of [l.a, l.b]) out.set(n, [...(out.get(n) ?? []), l]);
  return out;
}

const turned = (l: Link): Link => ({ a: l.b, b: l.a, pts: [...l.pts].reverse() });

/** Join lines that meet end to end where nothing else does. */
function mergeThrough(links: Link[]): Link[] {
  const out = new Set(links);
  const at = linksAt(links);
  for (const [n, pair] of at) {
    if (pair.length !== 2 || pair[0] === pair[1]) continue;
    const [p, q] = pair as [Link, Link];
    const first = p.b === n ? p : turned(p);
    const then = q.a === n ? q : turned(q);
    const joined: Link = { a: first.a, b: then.b, pts: [...first.pts, ...then.pts.slice(1)] };
    out.delete(p);
    out.delete(q);
    out.add(joined);
    for (const end of [joined.a, joined.b]) at.set(end, at.get(end)!.map((l) => (l === p || l === q ? joined : l)));
    at.set(n, []);
  }
  return [...out];
}

/** Move a point to the middle of its stroke: halfway between the edges found straight out to each side. */
function centred(f: Field, p: Pt, side: Pt, most: number): Pt {
  const value = (x: number, y: number) => {
    const fx = Math.min(f.width - 1.001, Math.max(0, x - 0.5));
    const fy = Math.min(f.height - 1.001, Math.max(0, y - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const i = y0 * f.width + x0;
    const [u, v] = [fx - x0, fy - y0];
    return (f.data[i]! * (1 - u) + f.data[i + 1]! * u) * (1 - v) + (f.data[i + f.width]! * (1 - u) + f.data[i + f.width + 1]! * u) * v;
  };
  const edge = (dir: 1 | -1): number | null => {
    let before = value(p[0], p[1]);
    if (before < 0.5) return null;
    for (let d = 0.25; d <= most; d += 0.25) {
      const v = value(p[0] + side[0] * d * dir, p[1] + side[1] * d * dir);
      if (v < 0.5) return d - 0.25 * ((0.5 - v) / (before - v));
      before = v;
    }
    return null;
  };
  const left = edge(1);
  const right = edge(-1);
  if (left === null || right === null) return p;
  const k = (left - right) / 2;
  return [p[0] + side[0] * k, p[1] + side[1] * k];
}

export function centrelines(f: Field, s: TraceSettings, opt: FitOptions): TracedShape[] {
  const { width: w, height: h } = f;
  const ink = Uint8Array.from(f.data, (v) => (v >= 0.5 ? 1 : 0));
  dropSpecks(ink, w, h, Math.max(2, s.specks * s.specks));
  const depth = depthOf(ink, w, h);
  let { nodes, links } = graphOf(thin(ink, w, h), depth, w);

  // Thinning leaves whiskers where a stroke's edge has a bump or a corner. They are no longer than the
  // stroke is wide. Shortest first, looking again each time, since dropping one can join two others.
  for (;;) {
    const at = linksAt(links);
    let worst: Link | null = null;
    let least = 0;
    for (const l of links) {
      const ends = [l.a, l.b].filter((n) => at.get(n)!.length === 1);
      if (ends.length !== 1) continue;
      const root = nodes.get(ends[0] === l.a ? l.b : l.a)!;
      const over = lengthOf(l.pts) - (1.3 * root.r + 2 + s.smooth / 50);
      if (over < least) [worst, least] = [l, over];
    }
    if (!worst) break;
    links = mergeThrough(links.filter((l) => l !== worst));
  }
  // Two lines crossing at a slant thin to two nodes with a short bridge. Make them one again.
  for (;;) {
    const at = linksAt(links);
    const bridge = links.find((l) => l.a !== l.b && at.get(l.a)!.length > 2 && at.get(l.b)!.length > 2 && lengthOf(l.pts) < 1.1 * Math.max(nodes.get(l.a)!.r, nodes.get(l.b)!.r) + 1);
    if (!bridge) break;
    const [a, b] = [nodes.get(bridge.a)!, nodes.get(bridge.b)!];
    a.p = [(a.p[0] + b.p[0]) / 2, (a.p[1] + b.p[1]) / 2];
    a.r = Math.max(a.r, b.r);
    links = links.filter((l) => l !== bridge);
    for (const l of links) {
      if (l.a === b.id) l.a = a.id;
      if (l.b === b.id) l.b = a.id;
    }
  }

  // Put every point in the middle of its stroke, keeping clear of crossings, where the middle is not defined.
  const at = linksAt(links);
  const lines = links.map((l) => {
    const ring = l.a === l.b && at.get(l.a)!.length === 2;
    const crossing = (n: number) => at.get(n)!.length > 2;
    const even = evenSteps(toLine(l.pts), 1, false);
    let pts: Pt[] = Array.from(even.xs, (x, i) => [x, even.ys[i]!] as const);
    const total = pts.length;
    const lead = crossing(l.a) ? nodes.get(l.a)!.r * 1.15 + 1 : 0;
    const tail = crossing(l.b) ? nodes.get(l.b)!.r * 1.15 + 1 : 0;
    if (total - lead - tail >= 5) pts = pts.slice(Math.round(lead), total - Math.round(tail));
    for (let round = 0; round < 2; round++) {
      const from = pts;
      pts = from.map((p, i) => {
        const n = from.length;
        // On a ring the first and last points are the same one.
        const a = ring ? from[(i - 3 + 2 * (n - 1)) % (n - 1)]! : from[Math.max(0, i - 3)]!;
        const b = ring ? from[(i + 3) % (n - 1)]! : from[Math.min(n - 1, i + 3)]!;
        const long = dist(a, b) || 1;
        const r = depth[Math.floor(p[1]) * w + Math.floor(p[0])] ?? 1;
        const c = centred(f, p, [-(b[1] - a[1]) / long, (b[0] - a[0]) / long], 2 * r + 2);
        return dist(c, p) < r + 1 ? c : p;
      });
    }
    return { l, pts, ring };
  });

  // Each crossing goes where the lines into it, carried straight on, come closest to meeting.
  for (const [id, n] of nodes) {
    if ((at.get(id)?.length ?? 0) < 3) continue;
    let [xx, xy, yy, x, y] = [0.05, 0, 0.05, 0.05 * n.p[0], 0.05 * n.p[1]];
    for (const { l, pts } of lines)
      for (const end of [0, 1]) {
        if ((end === 0 ? l.a : l.b) !== id || pts.length < 4) continue;
        const near = end === 0 ? pts[0]! : pts[pts.length - 1]!;
        const span = Math.min(pts.length - 1, Math.round(4 + n.r));
        const far = end === 0 ? pts[span]! : pts[pts.length - 1 - span]!;
        const long = dist(near, far) || 1;
        const [nx, ny] = [-(far[1] - near[1]) / long, (far[0] - near[0]) / long];
        const off = nx * near[0] + ny * near[1];
        xx += nx * nx;
        xy += nx * ny;
        yy += ny * ny;
        x += nx * off;
        y += ny * off;
      }
    const det = xx * yy - xy * xy;
    if (Math.abs(det) < 1e-9) continue;
    const p: Pt = [(x * yy - y * xy) / det, (y * xx - x * xy) / det];
    if (dist(p, n.p) < n.r + 1.5) n.p = p;
  }

  const width = Math.max(1, ...lines.map(({ l }) => nodes.get(l.a)!.r).slice(0, 1000));
  const shapes: TracedShape[] = [];
  for (const { l, pts, ring } of lines) {
    const crossing = (n: number) => at.get(n)!.length > 2;
    const whole: Pt[] = ring ? pts.slice(0, -1) : [...(crossing(l.a) ? [nodes.get(l.a)!.p] : []), ...pts, ...(crossing(l.b) ? [nodes.get(l.b)!.p] : [])];
    if (whole.length < 2 || lengthOf(whole) < Math.max(1, s.specks)) continue;
    // Corners are rounded off over about half a stroke's width by the thinning.
    const soft: FitOptions = { ...opt, tolerance: opt.tolerance * 1.4, blur: Math.max(opt.blur, Math.min(3, width * 0.35)) };
    const fitted = fitPieces(evenSteps(toLine(whole), 1, ring), ring, soft);
    if (fitted.length === 0) continue;
    const pieces = ring ? fitted : pinned(fitted, crossing(l.a) ? whole[0]! : null, crossing(l.b) ? whole[whole.length - 1]! : null);
    shapes.push({ closed: ring, pieces });
  }
  return shapes;
}

const toLine = (pts: readonly Pt[]): Polyline => ({ xs: Float64Array.from(pts, (p) => p[0]), ys: Float64Array.from(pts, (p) => p[1]) });

/** Start and finish exactly on these points, so lines into one crossing share it. */
function pinned(pieces: readonly Piece[], a: Pt | null, b: Pt | null): Piece[] {
  const move = (p: Piece, from: Pt, to: Pt): Piece => {
    if (p.kind === 'line') return { ...p, a: from, b: to };
    if (p.kind === 'bezier')
      return { ...p, a: from, b: to, c1: [p.c1[0] + from[0] - p.a[0], p.c1[1] + from[1] - p.a[1]], c2: [p.c2[0] + to[0] - p.b[0], p.c2[1] + to[1] - p.b[1]] };
    if (p.kind === 'arc') {
      const long = dist(from, to) || 1;
      const mid: Pt = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      const side: Pt = [-(to[1] - from[1]) / long, (to[0] - from[0]) / long];
      const k = (p.center[0] - mid[0]) * side[0] + (p.center[1] - mid[1]) * side[1];
      return { ...p, a: from, b: to, center: [mid[0] + side[0] * k, mid[1] + side[1] * k] };
    }
    return p;
  };
  return pieces.map((p, i) => (p.kind === 'circle' ? p : move(p, (i === 0 && a) || p.a, (i === pieces.length - 1 && b) || p.b)));
}

/** Clear patches of ink with fewer pixels than `least`. */
function dropSpecks(ink: Uint8Array, w: number, h: number, least: number) {
  const seen = new Uint8Array(ink.length);
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i] || seen[i]) continue;
    const patch = [i];
    seen[i] = 1;
    for (let k = 0; k < patch.length; k++) {
      const x = patch[k]! % w;
      const y = Math.floor(patch[k]! / w);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const j = yy * w + xx;
          if (ink[j] && !seen[j]) {
            seen[j] = 1;
            patch.push(j);
          }
        }
    }
    if (patch.length < least) for (const j of patch) ink[j] = 0;
  }
}
