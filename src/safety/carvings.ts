// Made-up 3D carving jobs. The models are written out as STL files and brought
// in the way the app does it. What the wood should look like afterwards is
// worked out here from the same triangles with its own turning, sizing and
// height maths, sharing nothing with src/cam/relief.

import type { BilldDocument, Material, ReliefUp, Stock, Tool } from '../core/model';
import { createDocument } from '../core/model';
import { planCam } from '../cam/plan';
import type { FileMode } from '../cam/post';
import { importedRelief } from '../cam/relief/place';
import { LEFT_OPEN, readStl } from '../cam/relief/stl';
import type { Fault, Issue } from './verify';
import { cutJob } from './verify';
import { bitRise, type Bit, type Grid } from './checker';
import { run } from './jobs';
import { Rand } from './shapes';

/** Nine numbers a triangle: a model as an STL file holds it. */
type Soup = number[];

export interface Carving {
  readonly seed: number;
  readonly doc: BilldDocument;
  readonly mode: FileMode;
  /** The triangles each model was made from, before the file was damaged, in the file's units. */
  readonly soups: readonly Soup[];
  readonly notes: readonly string[];
  readonly refused: number;
}

const tri = (s: Soup, a: readonly number[], b: readonly number[], c: readonly number[]) => s.push(a[0]!, a[1]!, a[2]!, b[0]!, b[1]!, b[2]!, c[0]!, c[1]!, c[2]!);

/** A closed block with f(x, y) as its top. */
function landscape(w: number, l: number, n: number, f: (x: number, y: number) => number): Soup {
  const s: Soup = [];
  const m = Math.max(2, Math.round((n * l) / w));
  const at = (i: number, j: number) => {
    const [x, y] = [(i / n) * w, (j / m) * l];
    return [x, y, f(x, y)];
  };
  const low = (p: readonly number[]) => [p[0]!, p[1]!, 0];
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      tri(s, a, b, c);
      tri(s, a, c, d);
      tri(s, low(a), low(c), low(b));
      tri(s, low(a), low(d), low(c));
    }
  const wall = (p: readonly number[], q: readonly number[]) => (tri(s, p, low(p), low(q)), tri(s, p, low(q), q));
  for (let i = 0; i < n; i++) wall(at(i + 1, 0), at(i, 0)), wall(at(i, m), at(i + 1, m));
  for (let j = 0; j < m; j++) wall(at(0, j), at(0, j + 1)), wall(at(n, j + 1), at(n, j));
  return s;
}

/** A ball stretched three ways, or a cone, drum or block: rings of corners from bottom to top. */
function turned(r: Rand, cx: number, cy: number, cz: number, size: number): { soup: Soup; what: string } {
  const what = r.pick(['ball', 'cone', 'drum', 'block'] as const);
  const [ax, ay, az] = [r.num(0.4, 1) * size, r.num(0.4, 1) * size, r.num(0.3, 1) * size];
  const n = what === 'block' ? 4 : r.int(8, 40);
  const m = what === 'ball' ? r.int(5, 20) : 1;
  const start = r.num(0, 6);
  const at = (i: number, k: number) => {
    const a = start + ((i % n) / n) * 2 * Math.PI;
    const t = k / m;
    const [q, h] = what === 'ball' ? [Math.sin(Math.PI * t), -Math.cos(Math.PI * t)] : [what === 'cone' ? 1 - t * 0.98 : 1, 2 * t - 1];
    return [cx + ax * q * Math.cos(a), cy + ay * q * Math.sin(a), cz + az * h];
  };
  const soup: Soup = [];
  for (let k = 0; k < m; k++) for (let i = 0; i < n; i++) tri(soup, at(i, k), at(i + 1, k), at(i + 1, k + 1)), tri(soup, at(i, k), at(i + 1, k + 1), at(i, k + 1));
  if (what !== 'ball') for (const k of [0, m]) for (let i = 1; i < n - 1; i++) tri(soup, at(0, k), at(i, k), at(i + 1, k));
  return { soup, what };
}

function makeModel(r: Rand): { soup: Soup; what: string } {
  const [w, l] = [r.num(18, 55), r.num(18, 55)];
  if (r.chance(0.55)) {
    const h = r.num(2, 16);
    const bumps = Array.from({ length: r.int(1, 5) }, () => ({ x: r.num(0, w), y: r.num(0, l), q: r.num(0.08, 0.4) * w, h: r.num(0.2, 1), sharp: r.pick([1, 2, 8]) }));
    const [wx, wy] = [r.num(0, 0.5), r.num(0, 0.5)];
    const f = (x: number, y: number) => 1 + h * Math.max(0, ...bumps.map((b) => b.h * Math.max(0, 1 - (Math.hypot(x - b.x, y - b.y) / b.q) ** b.sharp))) + 0.08 * h * (1 + Math.sin(wx * x) * Math.cos(wy * y));
    return { soup: landscape(w, l, r.int(12, 70), f), what: `landscape ${w.toFixed(0)} × ${l.toFixed(0)}, ${h.toFixed(1)} high` };
  }
  // Solids run through each other, with undercuts and faces left inside.
  const parts = Array.from({ length: r.int(1, 4) }, () => turned(r, r.num(-w / 3, w / 3), r.num(-l / 3, l / 3), r.num(-6, 6), r.num(5, 16)));
  return { soup: parts.flatMap((p) => p.soup), what: parts.map((p) => p.what).join(' + ') };
}

/** The STL file: some with faces wound backwards, and some with triangles missing. */
function toFile(r: Rand, soup: Soup, holes: number): ArrayBuffer {
  const n = soup.length / 9;
  const gone = new Set(Array.from({ length: holes }, () => r.int(0, n - 1)));
  const flip = r.chance(0.5) ? r.num(0, 1) : 0;
  const kept = Array.from({ length: n }, (_, i) => i).filter((i) => !gone.has(i));
  const v = new DataView(new ArrayBuffer(84 + kept.length * 50));
  v.setUint32(80, kept.length, true);
  kept.forEach((i, k) => {
    const order = r.chance(flip) ? [0, 2, 1] : [0, 1, 2];
    order.forEach((c, at) => [0, 1, 2].forEach((a) => v.setFloat32(84 + k * 50 + 12 + at * 12 + a * 4, soup[i * 9 + c * 3 + a]!, true)));
  });
  return v.buffer;
}

export function makeCarving(seed: number): Carving {
  const r = new Rand(seed * 6271 + 29);
  const notes: string[] = [];
  let doc = createDocument(r.chance(0.5) ? 'in' : 'mm');
  const soups: Soup[] = [];
  const count = r.chance(0.25) ? 2 : 1;
  let right = 0;
  for (let k = 0; k < count; k++) {
    const { soup, what } = makeModel(r);
    const units = r.chance(0.25) ? 'in' : 'mm';
    const own = units === 'in' ? soup.map((v) => v / 25.4) : soup;
    let holes = r.chance(0.25) ? r.int(1, 3) : 0;
    let read = readStl(toFile(r, own, holes));
    // With a large part gone the user is told so, and there is no saying what the model should be.
    if (typeof read !== 'string' && holes && read.notes.includes(LEFT_OPEN)) [read, holes] = [readStl(toFile(r, own, 0)), 0];
    if (typeof read === 'string') throw new Error(read);
    const up = r.chance(0.5) ? 'z' : r.pick(['-z', 'x', '-x', 'y', '-y'] as const);
    const spec = importedRelief(`Model ${k + 1}`, read.mesh, units, up);
    // Sized freely, then kept to something a small job can carve.
    let size = spec.size.map((v) => v * r.pick([1, 1, r.num(0.6, 1.4)])) as [number, number, number];
    const big = Math.max(size[0], size[1]) / 60;
    if (big > 1) size = size.map((v) => v / big) as [number, number, number];
    if (size[2] > 25) size = [size[0], size[1], r.num(5, 25)];
    const angle = r.chance(0.5) ? 0 : r.num(-180, 180);
    const far = Math.hypot(size[0], size[1]) / 2;
    // A second one stands close by, so it's in the way.
    const x = k === 0 ? 0 : right + far * r.num(0.8, 1.1) + 2;
    right = x + far;
    doc = run(doc, { type: 'addRelief', relief: { ...spec, size, angle, x, y: k === 0 ? 0 : r.num(-10, 10), depth: r.chance(0.5) ? 0 : r.num(0.1, 4), visible: r.chance(0.9) } });
    soups.push(own);
    notes.push(`${what}, ${units}, ${up} up, ${size.map((v) => v.toFixed(1)).join(' × ')} at ${angle.toFixed(0)}°${holes ? `, ${holes} triangles missing` : ''}`);
  }

  // Bits long enough for most jobs; the app must refuse the rest.
  const tallest = Math.max(...doc.reliefs!.map((x) => x.size[2] + x.depth));
  const body = (d: number) => {
    const cutLength = r.chance(0.8) ? tallest + r.num(0.5, 15) : r.num(3, 12);
    return { cutLength, shank: r.pick([d, 3.175, 6.35, 12.7]), stickOut: cutLength + (r.chance(0.8) ? r.num(5, 25) : r.num(0, 3)), nut: r.num(18, 42) };
  };
  const [rd, fd] = [r.pick([3.175, 6, 6.35, 9.525]), r.pick([2, 3.175, 6.35])];
  const tapered = r.chance(0.35);
  const tip = r.pick([1.5, 2, 3.175]);
  const bits: Tool[] = [
    { id: 'rough', name: 'Rough', type: 'flat', diameter: rd, flutes: 2, number: 1, ...body(rd) },
    tapered ? { id: 'finish', name: 'Finish', type: 'taperball', diameter: 6.35, tip, taper: r.num(2, 12), flutes: 2, number: 2, ...body(6.35) } : { id: 'finish', name: 'Finish', type: 'ball', diameter: fd, flutes: 2, number: 2, ...body(fd) },
  ];
  const rate = (stepover: number) => {
    const feed = r.num(400, 5000);
    return { rpm: r.int(80, 240) * 100, feed, plunge: r.num(0.1, 1) * feed, stepdown: r.num(0.6, 5), stepover };
  };
  const material: Material = { id: 'made-up', name: 'Made up', pocketTool: 'rough', profileTool: 'rough', tools: bits, cuts: [{ toolId: 'rough', ...rate(r.num(0.15, 0.7)) }, { toolId: 'finish', ...rate(r.num(0.12, 0.3)) }], tabWidth: 5, tabHeight: 2 };
  const room = r.chance(0.8) ? () => r.num(6, 20) : () => r.num(-4, 6);
  const [a, b] = [doc.reliefs![0]!, doc.reliefs![count - 1]!];
  const [fa, fb] = [Math.hypot(a.size[0], a.size[1]) / 2, Math.hypot(b.size[0], b.size[1]) / 2];
  const stock: Stock = {
    size: { kind: 'box', minX: a.x - fa - room(), maxX: b.x + fb + room(), minY: Math.min(a.y - fa, b.y - fb) - room(), maxY: Math.max(a.y + fa, b.y + fb) + room() },
    thickness: { kind: 'custom', t: tallest + r.num(0.5, 12) },
    modelAt: 'top',
    zZero: r.pick(['top', 'bottom'] as const),
    xyZero: { kind: 'anchor', fx: r.pick([0, 0.5, 1] as const), fy: r.pick([0, 0.5, 1] as const) },
    safeZ: r.num(1.5, 12),
    material,
  };
  doc = run(doc, { type: 'setStock', stock });
  doc.reliefs!.forEach((relief, k) => {
    const area = r.pick(['outline', 'outline', 'box'] as const);
    const deep = r.chance(0.15) ? { cutDepth: relief.depth + r.num(0.3, 1) * relief.size[2] } : {};
    const common = { tabs: 0, enabled: true, ...deep };
    if (r.chance(0.92))
      doc = run(doc, {
        type: 'addToolpath',
        toolpath: {
          name: `Rough ${k + 1}`, op: 'relief3dRough', toolId: 'rough', direction: r.pick(['climb', 'conventional'] as const), ...common,
          ...(r.chance(0.2) ? { plungeStraight: true } : r.chance(0.4) ? { rampAngle: r.num(0.5, 45) } : {}),
          carve: { relief: relief.id, area, leave: r.pick([0, 0.2, 0.5, r.num(0, 1.5)]) },
        },
      });
    if (r.chance(0.85))
      doc = run(doc, {
        type: 'addToolpath',
        toolpath: { name: `Finish ${k + 1}`, op: 'relief3dFinish', toolId: 'finish', direction: 'climb', ...common, carve: { relief: relief.id, area, angle: r.pick([0, 0, 45, 90, r.num(-90, 90)]), ...(r.chance(0.2) ? { cross: true } : {}) } },
      });
  });
  // What the app refuses can't be saved. Taking one away changes the wood the next ones meet, so look again.
  let refused = 0;
  for (;;) {
    const bad = planCam(doc).rows.find((x) => x.error);
    if (!bad) break;
    refused++;
    notes.push(`refused: ${bad.spec.name}: ${bad.error}`);
    doc = run(doc, { type: 'deleteToolpath', id: bad.toolpath!.id });
  }
  return { seed, doc, mode: r.pick(['single', 'single', 'perBit', 'perBit', 'perTool', 'perToolpath'] as const), soups, notes, refused };
}

type V3 = readonly [number, number, number];
const QUARTER: Record<ReliefUp, readonly ['x' | 'y', number]> = { z: ['x', 0], '-z': ['x', 2], y: ['x', 1], '-y': ['x', 3], x: ['y', 3], '-x': ['y', 1] };

/** Quarter turns about X or Y, right-handed. */
function quarter([x, y, z]: V3, [axis, n]: readonly ['x' | 'y', number]): V3 {
  for (let k = 0; k < n; k++) [x, y, z] = axis === 'x' ? [x, -z, y] : [z, y, -x];
  return [x, y, z];
}

/** The triangles where the job puts them: turned side up, stretched to size, spun, and hung from the stock top. */
export function placed(soup: Soup, x: NonNullable<BilldDocument['reliefs']>[number], top: number): Float64Array {
  const pts: V3[] = [];
  for (let i = 0; i < soup.length; i += 3) pts.push(quarter([soup[i]!, soup[i + 1]!, soup[i + 2]!], QUARTER[x.up]));
  const lo = [0, 1, 2].map((a) => pts.reduce((m, p) => Math.min(m, p[a]!), Infinity));
  const hi = [0, 1, 2].map((a) => pts.reduce((m, p) => Math.max(m, p[a]!), -Infinity));
  const spin = (x.angle / 180) * Math.PI;
  const out = new Float64Array(soup.length);
  pts.forEach((p, i) => {
    // 0 to 1 across the model's box, then out to size from its middle.
    const [u, v, w] = [0, 1, 2].map((a) => (p[a]! - lo[a]!) / (hi[a]! - lo[a]!)) as [number, number, number];
    const [px, py] = [(u - 0.5) * x.size[0], (v - 0.5) * x.size[1]];
    const [far, turn] = [Math.hypot(px, py), Math.atan2(py, px) + spin];
    out.set([x.x + far * Math.cos(turn), x.y + far * Math.sin(turn), top - x.depth - (1 - w) * x.size[2]], i * 3);
  });
  return out;
}

/** The highest face over every cell of a grid whose first cell sits at (x0, y0). -Infinity where there is none. */
function skyline(soup: Float64Array, g: Grid, x0: number, y0: number): Float64Array {
  const out = new Float64Array(g.nx * g.ny).fill(-Infinity);
  for (let t = 0; t < soup.length; t += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = soup.subarray(t, t + 9) as unknown as [number, number, number, number, number, number, number, number, number];
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-12) continue;
    const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - x0) / g.cell - 1e-9));
    const i1 = Math.min(g.nx - 1, Math.floor((Math.max(ax, bx, cx) - x0) / g.cell + 1e-9));
    const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / g.cell - 1e-9));
    const j1 = Math.min(g.ny - 1, Math.floor((Math.max(ay, by, cy) - y0) / g.cell + 1e-9));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const [x, y] = [x0 + i * g.cell, y0 + j * g.cell];
        const p = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
        const q = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
        if (p < -1e-9 || q < -1e-9 || p + q > 1 + 1e-9) continue;
        out[j * g.nx + i] = Math.max(out[j * g.nx + i]!, p * az + q * bz + (1 - p - q) * cz);
      }
  }
  return out;
}

/** Position error allowed, mm: the G-code is rounded, and the STL's numbers are too. */
const XY_TOL = 0.03;
const Z_TOL = 0.025;

export interface CarvingVerdict {
  readonly issues: readonly Issue[];
  readonly toolpaths: number;
  readonly moves: number;
  /** Cells looked at for wood left standing. */
  readonly judged: number;
  readonly files: readonly { readonly text: string }[];
}

/** The same job stopped after one roughing toolpath, to look at the wood it leaves; null if it has none. */
export function roughOnly(c: Carving): Carving | null {
  const rough = c.doc.toolpaths.find((t) => t.op === 'relief3dRough' && t.enabled);
  return rough ? { ...c, doc: { ...c.doc, toolpaths: [rough] } } : null;
}

/** `against` is the job the wood is compared with, when not the one the G-code is made from: for testing this check. */
export function verifyCarving(c: Carving, against = c.doc): CarvingVerdict {
  const { doc } = c;
  const { findings, grid: g, moves, live, stock, files } = cutJob(doc, `carving ${c.seed}`, c.mode, (rows, s) =>
    Math.max(Math.sqrt(((s.maxX - s.minX) * (s.maxY - s.minY)) / 160_000), Math.min(0.3, ...rows.map((x) => (x.tool!.tip ?? x.tool!.diameter) / 8))),
  );
  const issues: Issue[] = findings.map(({ danger, ...f }) => ({ fault: danger, ...f }));
  if (live.length === 0) return { issues, toolpaths: 0, moves: 0, judged: 0, files };
  const add = (fault: Fault, detail: string, operation = '') => issues.push({ fault, file: 0, line: 0, operation, detail });
  const { zero } = stock;
  const [x0, y0] = [g.x0 + zero.x, g.y0 + zero.y];
  const reliefs = against.reliefs!;
  const soups = reliefs.map((x, k) => placed(c.soups[k]!, x, stock.top));
  const n = g.nx * g.ny;
  const wood = g.h.map((h) => h + zero.z);
  const spot = (k: number) => `X${(x0 + (k % g.nx) * g.cell).toFixed(2)} Y${(y0 + Math.floor(k / g.nx) * g.cell).toFixed(2)}`;
  const worst = (by: (k: number) => number) => {
    let [at, most] = [-1, 0];
    for (let k = 0; k < n; k++) {
      const v = by(k);
      if (v > most) [at, most] = [k, v];
    }
    return { by: most, at: at < 0 ? '' : spot(at) };
  };

  // No model is cut into. A steep face may sit a hair to the side, so each cell takes the lowest of five spots.
  const around = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  const skies = soups.map((s) => around.map(([a, b]) => skyline(s, g, x0 + a * XY_TOL, y0 + b * XY_TOL)));
  const surface = skies.map((five) => Float64Array.from({ length: n }, (_, k) => Math.min(...five.map((s) => s[k]!))));
  surface.forEach((s, m) => {
    const gouge = worst((k) => s[k]! - wood[k]!);
    if (gouge.by > Z_TOL) add('gouge', `${reliefs[m]!.name} cut ${gouge.by.toFixed(3)} mm too deep at ${gouge.at} (sketch, mm)`);
  });

  const deepestOf = (x: (typeof live)[number]) => {
    const m = reliefs.find((q) => q.id === x.spec.carve!.relief)!;
    return stock.top - Math.min(m.depth + m.size[2], x.spec.cutDepth ?? Infinity);
  };
  const floor = Math.min(...live.map(deepestOf));
  const under = worst((k) => floor - wood[k]!);
  if (under.by > Z_TOL) add('gouge', `Cut ${under.by.toFixed(3)} mm below the depth asked for at ${under.at}`);

  // Wood well away from every carved model isn't touched: further than the widest a bit reaches past the edge.
  const boxes = live.map((x) => {
    const m = reliefs.findIndex((q) => q.id === x.spec.carve!.relief);
    const xs = soups[m]!.filter((_, i) => i % 3 === 0);
    const ys = soups[m]!.filter((_, i) => i % 3 === 1);
    const past = x.tool!.diameter * 1.4 + (x.spec.carve!.leave ?? 0) + 3;
    return [xs.reduce((a, b) => Math.min(a, b)) - past, xs.reduce((a, b) => Math.max(a, b)) + past, ys.reduce((a, b) => Math.min(a, b)) - past, ys.reduce((a, b) => Math.max(a, b)) + past] as const;
  });
  const stray = worst((k) => {
    const [x, y] = [x0 + (k % g.nx) * g.cell, y0 + Math.floor(k / g.nx) * g.cell];
    return boxes.some(([a, b, c, d]) => x >= a && x <= b && y >= c && y <= d) ? 0 : stock.top - wood[k]!;
  });
  if (stray.by > Z_TOL) add('stray-cut', `Stock away from the model cut ${stray.by.toFixed(2)} mm at ${stray.at}`);

  // Finishing takes everything the ball can reach, down to the ridges between its lines.
  let judged = 0;
  // What the bit must clear: the model over the whole of each cell, not just its middle.
  const half = g.cell / 2;
  const nine = [-half, 0, half].flatMap((a) => [-half, 0, half].map((b) => [a, b] as const));
  const all = new Float64Array(n).fill(-Infinity);
  for (const s of soups) for (const [a, b] of nine) skyline(s, g, x0 + a, y0 + b).forEach((z, k) => (all[k] = Math.max(all[k]!, z)));
  for (const row of live) {
    const m = reliefs.findIndex((q) => q.id === row.spec.carve!.relief);
    if (row.spec.op === 'relief3dRough') {
      // Roughing leaves what it was told to, unless something finishes after it.
      if (live.some((q) => q !== row)) continue;
      const leave = row.spec.carve!.leave!;
      const thin = worst((k) => (skies[m]![0]![k]! === -Infinity ? 0 : Math.max(0, Math.min(leave, stock.top - skies[m]![0]![k]!)) - (wood[k]! - skies[m]![0]![k]!)));
      if (thin.by > 0.05) add('gouge', `Roughing left ${thin.by.toFixed(2)} mm less than asked at ${thin.at}`, row.spec.name);
      continue;
    }
    const { type, diameter, number, tip, taper } = row.tool!;
    const bit = { type, diameter, number, tip, taper } as Bit;
    const ball = tip ?? diameter;
    const step = row.cut!.stepover * ball;
    const bottom = deepestOf(row);
    // Where the tip can go: as low as the bit's shape lets it down on the model.
    const R = Math.ceil(diameter / 2 / g.cell);
    const shape: (readonly [number, number, number])[] = [];
    for (let b = -R; b <= R; b++) for (let a = -R; a <= R; a++) {
      const d = Math.hypot(a, b) * g.cell;
      if (d <= diameter / 2) shape.push([a, b, bitRise(bit, d)]);
    }
    const tips = new Float64Array(n).fill(NaN);
    const tipAt = (i: number, j: number) => {
      const k = j * g.nx + i;
      if (Number.isNaN(tips[k]!)) {
        let z = bottom;
        for (const [a, b, up] of shape) if (i + a >= 0 && j + b >= 0 && i + a < g.nx && j + b < g.ny) z = Math.max(z, all[k + b * g.nx + a]! - up);
        tips[k] = z;
      }
      return tips[k]!;
    };
    // The lines may miss a spot by up to half the space between them.
    const miss = [[0, 0], ...[1, 2].flatMap((q) => Array.from({ length: 8 }, (_, t) => [Math.cos((t * Math.PI) / 4), Math.sin((t * Math.PI) / 4)].map((v) => Math.round((v * q * step) / 4 / g.cell))))];
    const linesAt = (i: number, j: number) => {
      let z = -Infinity;
      for (const [a, b] of miss) {
        const [p, q] = [i + a!, j + b!];
        if (p >= 0 && q >= 0 && p < g.nx && q < g.ny) z = Math.max(z, tipAt(p, q));
      }
      return z;
    };
    let left = { by: 0, at: '' };
    for (let k = 0; k < n; k += 7) {
      if (skies[m]![0]![k]! === -Infinity) continue;
      const [i, j] = [k % g.nx, Math.floor(k / g.nx)];
      if (i < R + 1 || j < R + 1 || i >= g.nx - R - 1 || j >= g.ny - R - 1) continue;
      // The lowest surface the bit can make here, and which way that spot of the bit faces.
      let [low, best] = [Infinity, 0];
      for (const [a, b, up] of shape) {
        const z = linesAt(i + a, j + b) + up;
        if (z < low) [low, best] = [z, Math.hypot(a, b) * g.cell];
      }
      // On the steep part of the ball the ridges grow tall; look only where it is under about 50°.
      if (best > ball * 0.38) continue;
      judged++;
      const slant = Math.cos(Math.asin((2 * best) / ball));
      const ridge = step ** 2 / (4 * ball) / slant ** 3;
      // The grid can't place the bit closer than half a cell, which matters more the steeper it is.
      const by = wood[k]! - Math.max(low, bottom) - 1.3 * ridge - (0.03 + g.cell * 0.5 * Math.tan(Math.acos(slant)) + g.cell ** 2 / ball);
      if (by > left.by) left = { by, at: spot(k) };
    }
    if (left.by > Z_TOL) add('not-cleared', `${left.by.toFixed(2)} mm left standing where the ball fits at ${left.at}`, row.spec.name);
  }
  return { issues, toolpaths: live.length, moves, judged, files };
}
