// 3D finishing: a ball nose goes back and forth in lines, its tip following the
// model's surface exactly (see drop.ts).
//
// It also looks at the wood that is really there. Where roughing left more than
// the pass depth, it first goes over just those places in lighter passes, so
// the bit never bites deeper than it was set to.

import { APPROACH, MoveList, type Move } from '../moves';
import type { Cutter } from './cutter';
import { DropIndex, meshBounds } from './drop';
import { cutAlong, gridAt, heightsAbove, restOn, spread, type HeightGrid } from './heights';
import { cellFor, grown, type CarveArea } from './rough';

export interface FinishSpec {
  readonly cutter: Cutter;
  /** mm between lines, and the deepest bite. */
  readonly stepover: number;
  readonly stepdown: number;
  /** Degrees the lines run from X. */
  readonly angle: number;
  readonly cross: boolean;
}

/** Largest gap between the true path and the straight moves that stand in for it, mm. */
const TOL = 0.004;
/** Pieces no longer than this aren't split further, mm: up first or down last instead. */
const SHORT = 0.02;
/** Give up rather than go over the same place more often than this. */
const MAX_LAYERS = 80;

interface Pt3 {
  /** Along the line, and the tip's height. */
  readonly u: number;
  readonly z: number;
}

/** One stretch of a line inside the carving area: evenly spaced spots with the surface height at each. */
interface Run {
  readonly v: number;
  readonly u: Float64Array;
  readonly z: Float64Array;
}

export function finishMoves(a: CarveArea, s: FinishSpec, wood: HeightGrid, progress?: (done: number) => void): { moves: readonly Move[] } | string {
  const { cutter } = s;
  const index = new DropIndex(a.all, cutter);
  const box = meshBounds(a.own);
  const cell = cellFor(grown(box, 2 * cutter.r), Math.min(0.25, cutter.r / 4), 2e6);
  const past = cutter.r + 2 * cell;
  const rect = grown(box, past + 3 * cell);
  const inside = a.area === 'box' ? null : spread(heightsAbove(a.own, rect, cell), past);
  const within = (x: number, y: number) =>
    inside ? gridAt(inside, x, y) > -Infinity : x >= box.minX - past && x <= box.maxX + past && y >= box.minY - past && y <= box.maxY + past;
  const surface = (x: number, y: number) => index.drop(x, y, a.floor);
  const out = new MoveList(a.safe);
  // Spots this far apart catch everything a round tip can touch; between them the path is split until it fits.
  const step = Math.min(0.3, (cutter.tip || cutter.r) / 5);

  const angles = s.cross ? [s.angle, s.angle + 90] : [s.angle];
  for (const [pass, angle] of angles.entries()) {
    const report = (f: number) => progress?.((pass + f) / angles.length);
    const rad = (angle * Math.PI) / 180;
    const [cos, sin] = [Math.cos(rad), Math.sin(rad)];
    const X = (u: number, v: number) => u * cos - v * sin;
    const Y = (u: number, v: number) => u * sin + v * cos;
    const at = (u: number, v: number) => surface(X(u, v), Y(u, v));

    // The lines, and the surface along them.
    const corners = [[rect.minX, rect.minY], [rect.maxX, rect.minY], [rect.maxX, rect.maxY], [rect.minX, rect.maxY]].map(([x, y]) => [x! * cos + y! * sin, -x! * sin + y! * cos] as const);
    const [u0, u1] = [Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0]))];
    const [v0, v1] = [Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[1]))];
    const rows = Math.floor((v1 - v0) / s.stepover) + 1;
    const spots = Math.floor((u1 - u0) / step) + 1;
    const first = v0 + (v1 - v0 - (rows - 1) * s.stepover) / 2;
    const lines: Run[][] = [];
    for (let k = 0; k < rows; k++) {
      const v = first + k * s.stepover;
      const runs: Run[] = [];
      let from = -1;
      for (let i = 0; i <= spots; i++) {
        const u = u0 + i * step;
        const ok = i < spots && within(X(u, v), Y(u, v));
        if (ok && from < 0) from = i;
        if (ok || from < 0) continue;
        const n = i - from;
        const us = Float64Array.from({ length: n }, (_, j) => u0 + (from + j) * step);
        if (n > 1) runs.push({ v, u: us, z: us.map((q) => at(q, v)) });
        from = -1;
      }
      lines.push(runs);
      if (k % 16 === 0) report((0.6 * k) / rows);
    }

    /** The path between two spots, split until straight pieces follow the surface. Points after the first. */
    const between = (p: Pt3, q: Pt3, v: number, put: (r: Pt3) => void) => {
      const len = Math.abs(q.u - p.u);
      if (len <= SHORT) {
        // At a wall: go up before going in, and come out before going down.
        if (Math.abs(q.z - p.z) > TOL) put(q.z > p.z ? { u: p.u, z: q.z } : { u: q.u, z: p.z });
        return put(q);
      }
      const u = (p.u + q.u) / 2;
      const mid = { u, z: at(u, v) };
      if (Math.abs(mid.z - (p.z + q.z) / 2) <= TOL) return put(q);
      between(p, mid, v, put);
      between(mid, q, v, put);
    };

    const go = (x: number, y: number, z: number) => {
      const same = Math.abs(x - out.x) < 1e-7 && Math.abs(y - out.y) < 1e-7;
      if (z < out.z - 1e-7 && !same) out.ramp(x, y, z);
      else out.cut(x, y, z);
    };
    /** Follow a path, from wherever the bit is: straight on when it is close by, else up and over. */
    const follow = (path: readonly Pt3[], v: number, hop: boolean) => {
      const p0 = path[0]!;
      const [x, y] = [X(p0.u, v), Y(p0.u, v)];
      const gap = Math.hypot(x - out.x, y - out.y);
      let linked = false;
      if (!Number.isNaN(out.z) && out.z < a.safe - 1e-9 && gap <= Math.max(4 * cutter.r, 1.5 * s.stepover)) {
        const n = Math.max(1, Math.ceil(gap / Math.min(step, 0.1)));
        const [fx, fy, fz] = [out.x, out.y, out.z];
        const pts: [number, number, number][] = [];
        let top = Math.max(fz, p0.z);
        linked = true;
        for (let i = 1; i <= n && linked; i++) {
          const [px, py] = [fx + ((x - fx) * i) / n, fy + ((y - fy) * i) / n];
          if (!within(px, py)) linked = false;
          let z = i === n ? p0.z : surface(px, py);
          if (hop) z = Math.max(z, restOn(wood, px, py, cutter, a.floor) - s.stepdown);
          pts.push([px, py, z]);
          top = Math.max(top, z);
        }
        if (linked && hop) {
          go(fx, fy, top);
          go(x, y, top);
          go(x, y, p0.z);
        } else if (linked) {
          for (const [px, py, z] of pts) {
            // Up before in, in before down.
            if (z > out.z) go(out.x, out.y, z);
            const before = out.z;
            go(px, py, before);
            if (z < before) go(px, py, z);
          }
        }
      }
      if (!linked) {
        const rest = Math.max(p0.z, restOn(wood, x, y, cutter, a.floor));
        out.travelTo(x, y, rest + APPROACH);
        out.plunge(p0.z);
      }
      for (const p of simplify(path)) go(X(p.u, v), Y(p.u, v), p.z);
    };
    const cutWood = (from: number) => {
      for (let i = Math.max(1, from); i < out.moves.length; i++) {
        const [p, q] = [out.moves[i - 1]!, out.moves[i]!];
        if (q.kind !== 'rapid') cutAlong(wood, [p.x, p.y, p.z], [q.x, q.y, q.z], cutter);
      }
    };

    // Lighter passes where there is more wood than one bite. Wider apart than the finish lines is
    // enough for most of it; then the finish lines themselves have the last word.
    const wide = Math.max(1, Math.floor((0.8 * (cutter.tip || cutter.r)) / s.stepover));
    let skip = wide;
    for (let n = 0; ; n++) {
      if (n > MAX_LAYERS) return 'Too much wood left for this bit; rough it first';
      const start = out.moves.length;
      let turn = false;
      for (let k = 0; k < lines.length; k += skip) {
        const row = turn ? [...lines[k]!].reverse() : lines[k]!;
        for (const run of row) {
          for (const path of tooTall(run, turn)) follow(path, run.v, true);
        }
        turn = !turn;
      }
      if (out.moves.length > start) {
        out.retract();
        cutWood(start);
        report(0.6 + 0.3 * (1 - 1 / (n + 2)));
      } else if (skip === 1) break;
      else skip = 1;
    }

    // Then the surface itself.
    const start = out.moves.length;
    lines.forEach((runs, k) => {
      const back = k % 2 === 1;
      for (const run of back ? [...runs].reverse() : runs) {
        const n = run.u.length;
        const spot = (i: number): Pt3 => (back ? { u: run.u[n - 1 - i]!, z: run.z[n - 1 - i]! } : { u: run.u[i]!, z: run.z[i]! });
        const path: Pt3[] = [spot(0)];
        for (let i = 1; i < n; i++) between(spot(i - 1), spot(i), run.v, (p) => path.push(p));
        follow(path, run.v, false);
      }
      if (k % 16 === 0) report(0.9 + (0.1 * k) / rows);
    });
    out.retract();
    if (pass < angles.length - 1) cutWood(start);

    /** The parts of a run where the bit would bite too deep, each as a path one bite down. */
    function tooTall(run: Run, back: boolean): Pt3[][] {
      const n = run.u.length;
      const rest = new Float64Array(n);
      const tall = new Uint8Array(n);
      let any = false;
      for (let i = 0; i < n; i++) {
        rest[i] = restOn(wood, X(run.u[i]!, run.v), Y(run.u[i]!, run.v), cutter, run.z[i]!);
        if (rest[i]! - run.z[i]! <= s.stepdown) continue;
        any = true;
        for (let j = Math.max(0, i - 1); j <= Math.min(n - 1, i + 1); j++) tall[j] = 1;
      }
      if (!any) return [];
      // A little under a full bite, since the wood is only known on its grid.
      const z = (i: number) => Math.max(run.z[i]!, rest[i]! - 0.9 * s.stepdown);
      const out: Pt3[][] = [];
      for (let i = 0; i < n; i++) {
        if (!tall[i]) continue;
        const path: Pt3[] = [{ u: run.u[i]!, z: z(i) }];
        for (; i + 1 < n && tall[i + 1]; i++) {
          const [p, q] = [{ u: run.u[i]!, z: z(i) }, { u: run.u[i + 1]!, z: z(i + 1) }];
          // Straight from spot to spot, but over anything of the model that stands higher in between.
          between({ u: p.u, z: run.z[i]! }, { u: q.u, z: run.z[i + 1]! }, run.v, (m) => {
            const line = p.z + ((q.z - p.z) * (m.u - p.u)) / (q.u - p.u);
            path.push({ u: m.u, z: Math.max(m.z, line) });
          });
        }
        if (path.length === 1) path.push({ ...path[0]! });
        out.push(path);
      }
      return back ? out.reverse().map((p) => p.reverse()) : out;
    }
  }
  return out.moves.length ? { moves: out.moves } : 'Nothing to finish';
}

/** Drop points that lie on the straight line between the ones kept, within a hair, never cutting under a peak. */
function simplify(path: readonly Pt3[]): Pt3[] {
  const n = path.length;
  if (n < 3) return [...path];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const todo: [number, number][] = [[0, n - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    const [p, q] = [path[a]!, path[b]!];
    const [du, dz] = [q.u - p.u, q.z - p.z];
    const L = Math.hypot(du, dz) || 1e-12;
    let far = 0;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const r = path[i]!;
      const d = Math.abs((r.u - p.u) * dz - (r.z - p.z) * du) / L;
      if (d > far) [far, at] = [d, i];
    }
    if (far <= TOL / 2) continue;
    keep[at] = 1;
    todo.push([a, at], [at, b]);
  }
  return path.filter((_, i) => keep[i]);
}
