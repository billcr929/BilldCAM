// "Merge closer than": nodes nearer to each other than a set distance become
// one, and shapes smaller than it go. Works on finished shapes, so what is left
// keeps its lines, arcs and curves.

import { arcSweep, pointsOn, type Piece, type Pt } from './fit';
import type { Mix } from './image';
import type { TracedShape } from './trace';

type Open = Exclude<Piece, { kind: 'circle' }>;

const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const cross = (a: Pt, b: Pt) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Pt, b: Pt) => a[0] * b[0] + a[1] * b[1];

/** The longer side of the box round a shape. */
function sizeOf(pieces: readonly Piece[]): number {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of pieces)
    for (const [x, y] of pointsOn(p)) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  return Math.max(x1 - x0, y1 - y0);
}

/** Direction of travel at the start or end of a piece. */
function heading(p: Open, end: 'a' | 'b'): Pt {
  if (p.kind === 'line') return sub(p.b, p.a);
  if (p.kind === 'arc') {
    const r = sub(p[end], p.center);
    return p.turn === 1 ? [-r[1], r[0]] : [r[1], -r[0]];
  }
  const d = end === 'a' ? sub(p.c1, p.a) : sub(p.b, p.c2);
  return Math.hypot(d[0], d[1]) > 1e-6 ? d : sub(p.b, p.a);
}

/** The same piece between new ends: arcs keep how far they turn, curves their form. */
function between(p: Open, a: Pt, b: Pt): Open {
  if (p.kind === 'line') return { kind: 'line', a, b };
  const d = sub(b, a);
  if (p.kind === 'arc') {
    const k = 1 / (2 * Math.tan(arcSweep(p) / 2));
    return { ...p, a, b, center: [(a[0] + b[0]) / 2 - d[1] * k, (a[1] + b[1]) / 2 + d[0] * k] };
  }
  const was = sub(p.b, p.a);
  const l2 = dot(was, was);
  if (l2 < 1e-9) return { kind: 'line', a, b };
  // Turn and scale the handles along with the line between the ends.
  const [cos, sin] = [dot(was, d) / l2, cross(was, d) / l2];
  const move = (q: Pt): Pt => {
    const [x, y] = sub(q, p.a);
    return [a[0] + x * cos - y * sin, a[1] + x * sin + y * cos];
  };
  return { kind: 'bezier', a, c1: move(p.c1), c2: move(p.c2), b };
}

/** Where a group of nodes goes: the corner its two sides make, or else its sharpest node. */
function meetingPoint(nodes: readonly Pt[], into: Open, out: Open, within: number): Pt {
  const [first, last] = [nodes[0]!, nodes[nodes.length - 1]!];
  if (nodes.length === 1) return first;
  const mid: Pt = [nodes.reduce((n, p) => n + p[0], 0) / nodes.length, nodes.reduce((n, p) => n + p[1], 0) / nodes.length];
  const [u, v] = [heading(into, 'b'), heading(out, 'a')];
  const turn = cross(u, v) / (Math.hypot(...u) * Math.hypot(...v));
  if (Math.abs(turn) > 0.3) {
    const k = cross(sub(last, first), v) / cross(u, v);
    const p: Pt = [first[0] + u[0] * k, first[1] + u[1] * k];
    if (dist(p, mid) < within) return p;
  }
  return nodes.reduce((best, p) => (dist(p, mid) < dist(best, mid) ? p : best));
}

/** Joining nodes may move the outline this many pixels. */
const MOST_DRIFT = 0.8;

/** How far the old pieces get from the new ones that take their place. */
function drift(old: readonly Open[], now: readonly Open[]): number {
  const lines = now.map((p) => pointsOn(p, 1));
  let worst = 0;
  for (const p of old) {
    const pts = p.kind === 'line' ? [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].map((t): Pt => [p.a[0] + (p.b[0] - p.a[0]) * t, p.a[1] + (p.b[1] - p.a[1]) * t]) : pointsOn(p, 2);
    for (const q of pts) {
      let near = Infinity;
      for (const l of lines)
        for (let i = 1; i < l.length; i++) {
          const d = sub(l[i]!, l[i - 1]!);
          const l2 = dot(d, d);
          const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(q, l[i - 1]!), d) / l2)) : 0;
          near = Math.min(near, dist(q, [l[i - 1]![0] + d[0] * t, l[i - 1]![1] + d[1] * t]));
        }
      worst = Math.max(worst, near);
    }
  }
  return worst;
}

function mergeNodes(shape: TracedShape, within: number): TracedShape | null {
  const pieces = shape.pieces as readonly Open[];
  const n = pieces.length;
  const { closed } = shape;
  // Start a closed shape at a node with room before it, so no group runs across the start.
  let start = 0;
  if (closed) {
    let most = -1;
    pieces.forEach((p, i) => {
      if (dist(p.a, p.b) > most) [most, start] = [dist(p.a, p.b), (i + 1) % n];
    });
  }
  const at = (i: number) => pieces[(start + i) % n]!;
  const nodes: Pt[] = Array.from({ length: n }, (_, i) => at(i).a);
  if (!closed) nodes.push(pieces[n - 1]!.b);
  const before = (i: number) => at((i - 1 + n) % n);
  /** One node for from..to, or null when the outline would not stay where it is. */
  const spotFor = (from: number, to: number): Pt | null => {
    // The ends of an open line stay where they are: other lines may meet them there.
    if (!closed && (from === 0 || to === n)) return nodes[from === 0 ? 0 : n]!;
    const [into, out] = [before(from), at(to)];
    if (into === out) return null;
    const [u, v] = [heading(into, 'b'), heading(out, 'a')];
    // Turning back on itself: this is the end of a thin line, whose width has to stay.
    if (dot(u, v) < -0.5 * Math.hypot(...u) * Math.hypot(...v) && dist(nodes[from]!, nodes[to]!) > 1) return null;
    const p = meetingPoint(nodes.slice(from, to + 1), into, out, within);
    const old = Array.from({ length: to - from }, (_, k) => at(from + k));
    return drift([into, ...old, out], [between(into, into.a, p), between(out, p, out.b)]) <= MOST_DRIFT ? p : null;
  };
  // Groups of nodes in a row that are all close together: as many as can go at once.
  const groups: { to: number; p: Pt }[] = [];
  for (let from = 0; from < nodes.length; ) {
    let to = from;
    while (to + 1 < nodes.length && nodes.slice(from, to + 1).every((q) => dist(nodes[to + 1]!, q) < within) && sizeOf([at(to)]) < within) to++;
    let p: Pt | null = null;
    while (to > from && !(p = spotFor(from, to))) to--;
    groups.push({ to, p: p ?? nodes[from]! });
    from = to + 1;
  }
  if (groups.length === nodes.length) return shape;
  if (groups.length < 2) return null;
  const out = groups.slice(0, closed ? undefined : -1).map((g, k) => between(at(g.to), g.p, groups[(k + 1) % groups.length]!.p));
  if (closed && out.length === 2 && out.every((p) => p.kind === 'line')) return null;
  return { closed, pieces: out };
}

/** Merge nodes closer than `within` pixels, and drop shapes smaller than that. */
export function mergeClose(shapes: readonly TracedShape[], within: number): TracedShape[] {
  if (within <= 0) return [...shapes];
  // How many open lines end at each spot, to tell a loose scrap from a link between lines.
  const key = (p: Pt) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`;
  const met = new Map<string, number>();
  const endsOf = (s: TracedShape) => [s.pieces[0], s.pieces[s.pieces.length - 1]].map((p, i) => (p && p.kind !== 'circle' ? key(i === 0 ? p.a : p.b) : ''));
  for (const s of shapes) if (!s.closed) for (const k of endsOf(s)) met.set(k, (met.get(k) ?? 0) + 1);
  const out: TracedShape[] = [];
  for (const s of shapes) {
    const link = !s.closed && endsOf(s).every((k) => met.get(k)! > 1);
    if (!link && sizeOf(s.pieces) < within) continue;
    const merged = s.pieces.some((p) => p.kind === 'circle') ? s : mergeNodes(s, within);
    if (merged) out.push(merged);
    else if (link) out.push(s);
  }
  return out;
}

/** Pixels with this much of a colour join the patches of it either side. */
const LINKED = 0.2;

/**
 * Patches of colour smaller than `size` pixels become part of the colour they
 * touch most, so that what is around them closes over the spot.
 */
export function absorbPatches(mix: Mix, size: number): Mix {
  if (size <= 0) return mix;
  const { width: w, height: h } = mix;
  const n = w * h;
  const first = mix.first.slice();
  const second = mix.second.slice();
  const part = mix.part.slice();
  const main = Uint8Array.from({ length: n }, (_, i) => (part[i]! >= 0.5 ? first[i]! : second[i]!));
  const shareOf = (i: number, k: number) => (first[i] === k ? part[i]! : 0) + (second[i] === k ? 1 - part[i]! : 0);
  // Which patch last looked at each pixel. Soft pixels can belong to a patch of either of their colours.
  const seen = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  for (let start = 0; start < n; start++) {
    if (done[start]) continue;
    const k = main[start]!;
    const patch = [start];
    seen[start] = start;
    let [x0, y0, x1, y1] = [w, h, 0, 0];
    const touching = new Map<number, number>();
    for (let at = 0; at < patch.length; at++) {
      const i = patch[at]!;
      if (main[i] === k) done[i] = 1;
      const x = i % w;
      const y = (i - x) / w;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++)
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const j = yy * w + xx;
          if (main[j] !== k) touching.set(main[j]!, (touching.get(main[j]!) ?? 0) + 1);
          // A thin line is only half its own colour in places; it is still one line.
          if (seen[j] !== start && shareOf(j, k) >= LINKED) {
            seen[j] = start;
            patch.push(j);
          }
        }
    }
    if (Math.max(x1 - x0, y1 - y0) + 1 >= size || touching.size === 0) continue;
    const to = [...touching].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    for (const i of patch) if (main[i] === k) main[i] = to;
    // The soft rim around the patch still holds some of its colour.
    for (let y = Math.max(0, y0 - 2); y <= Math.min(h - 1, y1 + 2); y++)
      for (let x = Math.max(0, x0 - 2); x <= Math.min(w - 1, x1 + 2); x++) {
        const i = y * w + x;
        if (main[i] === k) continue;
        if (first[i] === k) first[i] = to;
        if (second[i] === k) second[i] = to;
      }
  }
  return { width: w, height: h, first, second, part };
}
