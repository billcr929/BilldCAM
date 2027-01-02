// Made-up jobs longer than the machine: the jobs from jobs.ts on a machine
// that reaches only part of the way along the board. verify.ts runs the tiles'
// files over one block, slid as the user is told to, and compares it with what
// was asked. Here the files are also read for what only matters when the board
// moves: that no tile needs more travel than there is, and that the pins'
// holes land on each other and stay clear of the bit.

import { planCam } from '../cam/plan';
import type { StockBox } from '../cam/stock';
import { layoutTiles } from '../cam/tiles';
import type { Tiling } from '../core/model';
import { interpret, type Pos } from './interpreter';
import { makeJob, run, type Job } from './jobs';
import { Rand } from './shapes';
import { cutJob, tiledPins, type Verdict } from './verify';

/** Null when the job can't be tiled at any of the lengths tried. */
export function makeTiledJob(seed: number, from: (seed: number) => Job = makeJob): Job | null {
  const base = from(seed);
  const r = new Rand(seed * 6151 + 3);
  const stock = base.doc.stock!;
  const box = planCam(base.doc).stock as StockBox;
  for (let tries = 0; tries < 12; tries++) {
    const axis = r.pick(['x', 'y'] as const);
    const length = axis === 'x' ? box.maxX - box.minX : box.maxY - box.minY;
    const d = r.pick([6, 6.35, 3.175, 9.525]);
    const pins = r.chance(0.5) ? { diameter: d, end: d / 2 + r.num(0.5, 4), near: d / 2 + r.num(0.5, 4), far: d / 2 + r.num(0.5, 4), into: r.num(0, 10) } : undefined;
    const tiling: Tiling = { axis, reach: length * r.num(0.3, 0.9), ...(pins ? { pins } : {}) };
    const end = r.pick([0, 1] as const);
    const xyZero = { kind: 'anchor', fx: axis === 'x' ? end : 0.5, fy: axis === 'y' ? end : 0.5 } as const;
    // Measured from the machine's zero, some of it past the end of the board.
    const spot = r.num(-0.1, 0.4) * length * (end ? -1 : 1);
    const endAt = r.chance(0.3) ? { x: axis === 'x' ? spot : 0, y: axis === 'y' ? spot : 0, z: r.num(1, 60) } : undefined;
    const doc = run(base.doc, { type: 'setStock', stock: { ...stock, xyZero, tiling, ...(endAt ? { endAt } : {}) } });
    const tiles = layoutTiles(doc, planCam(doc));
    if (!tiles || typeof tiles === 'string' || tiles.count < 2) continue;
    return { ...base, doc, notes: [...base.notes, `${tiles.count} tiles along ${axis}, slide ${tiles.dir * tiles.step} mm${pins ? `, pins ${d}` : ''}${endAt ? ', end position' : ''}`] };
  }
  return null;
}

/** The parts of a made-up job, V-carved: some shapes to full depth, some with a flat floor, cleared by an end mill or not. */
export function makeCarvedJob(seed: number): Job {
  const base = makeJob(seed);
  const r = new Rand(seed * 40503 + 11);
  const stock = base.doc.stock!;
  const angle = r.pick([60, 90]);
  const vbit = { id: 'v', name: 'V-bit', type: 'vbit' as const, diameter: r.pick([12.7, 25.4]), angle, flutes: 2, number: 9 };
  const cut = { toolId: 'v', rpm: 16000, feed: 2000, plunge: 600, stepdown: r.num(0.8, 4), stepover: r.num(0.03, 0.2) + 0.03 };
  const material = { ...stock.material, tools: [...stock.material.tools, vbit], cuts: [...stock.material.cuts, cut] };
  let doc = run({ ...base.doc, steps: [], toolpaths: [] }, { type: 'setStock', stock: { ...stock, thickness: { kind: 'custom', t: 30 }, material } });
  const notes = [`V-bit ${angle}°`];
  for (const [i, c] of [...base.cuts, { key: base.parts[0]!.key }].entries()) {
    if (doc.toolpaths.some((t) => t.shapes?.includes(c.key)) || (i === base.cuts.length && i > 0)) continue;
    const flat = r.chance(0.6) ? r.num(1, 6) : undefined;
    const shaped = run(doc, { type: 'addToolpath', toolpath: { name: `V${i}`, op: 'vcarve', toolId: 'v', direction: 'climb', tabs: 0, enabled: true, shapes: [c.key], ...(flat ? { cutDepth: flat } : {}) } });
    const id = shaped.toolpaths[shaped.toolpaths.length - 1]!.id;
    const cleared = flat && r.chance(0.6) ? run(shaped, { type: 'setClearing', id, toolId: r.pick(stock.material.tools).id }) : shaped;
    const ready = [cleared, shaped].find((d) => planCam(d).rows.every((w) => !w.error));
    if (!ready) continue;
    doc = ready;
    notes.push(`carved ${flat ? `${flat} deep` : 'full'}${ready === cleared && ready !== shaped ? ', cleared' : ''}`);
  }
  return { ...base, doc, notes };
}

/** The most the wood differs between the job cut in tiles and in one go, mm, away from the pins. */
export function unlikeWhole(job: Job, size = 0.4): { by: number; at: string; findings: readonly unknown[] } {
  const { tiling: _tiling, ...stock } = job.doc.stock!;
  void _tiling;
  const cell = () => size;
  const tiled = cutJob(job.doc, 'job', 'perBit', cell);
  const whole = cutJob(run(job.doc, { type: 'setStock', stock }), 'job', 'perBit', cell);
  const hole = tiledPins(job.doc);
  const g = whole.grid;
  const known = new Set(whole.findings.map((f) => f.danger));
  // V-carving may trip the checker in one go too; only what tiling adds counts.
  const out = { by: 0, at: '', findings: tiled.findings.filter((f) => !known.has(f.danger)) };
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      const [x, y] = [g.x0 + i * g.cell + whole.stock.zero.x, g.y0 + j * g.cell + whole.stock.zero.y];
      if (hole(x, y)) continue;
      const by = Math.abs(g.h[j * g.nx + i]! - tiled.grid.h[j * g.nx + i]!);
      if (by > out.by) Object.assign(out, { by, at: `X${x.toFixed(2)} Y${y.toFixed(2)}` });
    }
  return out;
}

/** What is wrong with the way the board is moved. */
export function slideTrouble(job: Job, files: Verdict['files']): string[] {
  const out: string[] = [];
  const { tiling } = job.doc.stock!;
  const { axis, reach, pins } = tiling!;
  const plan = planCam(job.doc);
  const tiles = layoutTiles(job.doc, plan);
  if (!tiles || typeof tiles === 'string') throw new Error('Not tiled');
  const box = plan.stock as StockBox;
  const zTop = box.top - box.zero.z;
  const slid = tiles.step * tiles.dir;
  /** Holes that go into the table, as [along, across] on the machine. */
  const table: [number, number][] = [];
  /** Holes in the board, on the board. */
  const board: [number, number][] = [];
  const across = axis === 'x' ? 'y' : 'x';
  let [least, most] = [0, 0]; // X0 Y0 has to be reached to set it.
  const tileOf = (name: string) => Number(/-tile-(\d+)-of-/.exec(name)![1]) - 1;
  for (let k = 0; k < tiles.count; k++) {
    const programs = files.filter((f) => tileOf(f.name) === k).map((f) => ({ ...f, ...interpret(f.text) }));
    // Pins standing in the table while this tile is cut.
    const standing = k === 0 || !pins ? [] : board.map(([a, c]): [number, number] => [a - k * slid, c]).filter(([a, c]) => table.some(([p, q]) => Math.hypot(p - a, q - c) < 0.02));
    if (pins && k > 0 && standing.length < 2) out.push(`Only ${standing.length} pins line up for tile ${k + 1}`);
    for (const f of programs) {
      const names = [...f.text.matchAll(/\( Operation \d+: (.*) \)/g)].map((m) => m[1]);
      const holes: Pos[][] = [];
      for (const m of f.motions) {
        for (const p of [m.from, ...m.path]) {
          if (Number.isNaN(p[axis])) continue;
          least = Math.min(least, p[axis]);
          most = Math.max(most, p[axis]);
        }
        if (names[m.operation - 1] === 'Pin holes') {
          if (m.kind === 'rapid' && (m.to.x !== m.from.x || m.to.y !== m.from.y)) holes.push([]);
          else if (m.kind === 'feed') (holes[holes.length - 1] ?? holes[holes.push([]) - 1]!).push(...m.path);
        } else if (m.kind === 'feed' && Math.min(m.from.z, m.to.z) < zTop && standing.length) {
          const r = Number(plan.rows.find((x) => x.spec.name === names[m.operation - 1])!.tool!.diameter) / 2;
          for (const p of m.path) for (const [a, c] of standing) if (Math.hypot(p[axis] - a, p[across] - c) < r + pins!.diameter / 2) out.push(`Tile ${k + 1} hits a pin`);
        }
      }
      // A hole's middle is the middle of the room its moves take.
      for (const h of holes.filter((x) => x.length)) {
        const mid = (v: 'x' | 'y') => (Math.min(...h.map((p) => p[v])) + Math.max(...h.map((p) => p[v]))) / 2;
        table.push([mid(axis), mid(across)]);
        board.push([mid(axis) + k * slid, mid(across)]);
      }
    }
  }
  if (most - least > reach + 0.01) out.push(`Needs ${(most - least).toFixed(2)} mm of travel, the machine has ${reach.toFixed(2)}`);
  return [...new Set(out)];
}
