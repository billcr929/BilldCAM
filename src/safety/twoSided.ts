// Made-up two-sided jobs: the parts from jobs.ts with cuts from underneath
// added, cut on both faces. Each face's files run over their own block of wood,
// as the board lies at the time, then the two are put back together and
// compared with what was asked. The turning over is done here again from
// scratch, not with src/cam/turn.ts.

import { operationsOf } from '../cam/post';
import { exportGcode } from '../cam/export';
import { planCam, type PlannedRow } from '../cam/plan';
import type { Side, TwoSided } from '../core/model';
import { check, type Grid, type ProgramFile } from './checker';
import { draw, makeJob, run, type Cut, type Job } from './jobs';
import { Rand, randomShape } from './shapes';
import { asked, type Issue } from './verify';

export interface TwoSidedJob extends Job {
  /** Cuts from underneath; `floor` is the height they go up to. */
  readonly under: readonly Cut[];
  /** Every cut the model asks for has a toolpath. */
  readonly complete: boolean;
}

const XY_TOL = 0.04;
const Z_TOL = 0.02;

export function makeTwoSidedJob(seed: number): TwoSidedJob {
  const base = makeJob(seed);
  const r = new Rand(seed * 104729 + 7);
  const notes = base.notes.filter((n) => !/^(refused|moved|hand-made)/.test(n));
  let doc = { ...base.doc, toolpaths: [] as typeof base.doc.toolpaths };
  const under: Cut[] = [];
  const part = base.parts[0]!;
  const xs = part.outline.map((p) => p[0]);
  const size = Math.max(...xs) - Math.min(...xs);
  for (let want = r.int(1, 3), tries = 0; under.length < want && tries < 80; tries++) {
    const [px, py] = r.pick(part.outline);
    const [qx, qy] = r.pick(part.outline);
    const s = randomShape(r, (px + qx) / 2, (py + qy) / 2, r.num(size * 0.12, size * 0.7));
    if (!s.outline.every(([x, y]) => part.edge(x, y) < -1)) continue;
    if (under.some((c) => s.outline.some(([x, y]) => c.edge(x, y) < 1)) || under.some((c) => c.edge((px + qx) / 2, (py + qy) / 2) < 0)) continue;
    const d = draw(doc, s);
    const up = r.num(0.5, base.partTop * 0.45);
    doc = run(d.doc, { type: 'addStep', kind: 'cut', side: 'bottom', profiles: [{ kind: 'shape', key: d.key }], start: { kind: 'height', z: 0 }, go: { kind: 'distance', d: up } });
    under.push({ stepId: doc.steps[doc.steps.length - 1]!.id, key: d.key, edge: s.edge, floor: up });
    notes.push(`from underneath, ${up.toFixed(1)} up: ${s.what}`);
  }

  const two: TwoSided = { turn: r.pick(['leftRight', 'frontBack'] as const), first: r.pick(['top', 'bottom'] as const) };
  const stock = doc.stock!;
  doc = run(doc, { type: 'setStock', stock: { ...stock, twoSided: two } });
  if (r.chance(0.6)) {
    const diameter = r.pick([6.35, 6, 9.525, r.pick(stock.material.tools).diameter]);
    const pins = { diameter, near: diameter / 2 + r.num(1, 6), far: diameter / 2 + r.num(1, 6), into: r.num(0, 10) };
    const pinned = run(doc, { type: 'setStock', stock: { ...stock, twoSided: { ...two, pins } } });
    if (typeof planCam(pinned).stock !== 'string') {
      doc = pinned;
      notes.push(`pins ${diameter.toFixed(2)}`);
    }
  }
  notes.push(`${two.turn}, ${two.first} first`);
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  let complete = true;
  for (const t of doc.toolpaths) {
    const patch: Record<string, unknown> = {};
    if (r.chance(0.3)) patch.toolId = r.pick(stock.material.tools).id;
    if (r.chance(0.4)) patch.direction = 'conventional';
    if (r.chance(0.25)) patch.sideFinish = { passes: r.int(1, 2), step: r.num(0.05, 0.6), reverse: r.chance(0.5) };
    if (r.chance(0.2)) patch.plungeStraight = true;
    else if (r.chance(0.3)) patch.rampAngle = r.num(0.5, 45);
    if (!/^pins/.test(t.key) && r.chance(0.2)) {
      // Wood left on purpose, so what is left standing can't be judged.
      patch.leaveSides = r.num(0, 0.6);
      if (r.chance(0.5)) patch.leaveBottom = r.num(0, 0.4);
      complete = false;
    }
    // Holes and outlines may be cut from either face.
    if (/^(hole|outline)/.test(t.key) && r.chance(0.35)) patch.side = t.side ? undefined : 'bottom';
    // A first face left unsurfaced leaves the board thicker than the second one is planned on.
    if (r.chance(t.key.startsWith('surface') ? 0.35 : 0.08)) {
      patch.enabled = false;
      complete = false;
    }
    if (Object.keys(patch).length) doc = run(doc, { type: 'updateToolpath', id: t.id, patch });
  }
  // Dropping one can change another (a board no longer surfaced), so look again until all are fine.
  for (let again = true; again; ) {
    again = false;
    for (const row of planCam(doc).rows) {
      if (!row.error) continue;
      notes.push(`refused: ${row.spec.name}: ${row.error}`);
      doc = run(doc, { type: 'deleteToolpath', id: row.toolpath!.id });
      again = true;
      complete = false;
      break;
    }
  }
  return { ...base, doc, under, notes, complete };
}

export function verifyTwoSided(job: TwoSidedJob): { issues: Issue[]; moves: number; faces: number } {
  const { doc } = job;
  const plan = planCam(doc);
  const stock = plan.stock;
  const two = doc.stock!.twoSided!;
  if (typeof stock === 'string' || !plan.two) throw new Error(String(stock));
  const live = plan.rows.filter((r) => r.toolpath?.enabled);
  if (live.length === 0) return { issues: [], moves: 0, faces: 0 };
  const saved = exportGcode(doc, plan, 'job', job.mode);
  if (typeof saved === 'string') throw new Error(saved);
  const issues: Issue[] = [];
  const add = (fault: Issue['fault'], detail: string) => issues.push({ fault, file: 0, line: 0, operation: '', detail });
  const cell = Math.min(Math.min(...live.map((r) => r.tool!.diameter)) / 5, Math.max(0.3, Math.max(stock.maxX - stock.minX, stock.maxY - stock.minY) / 300));
  const second: Side = two.first === 'top' ? 'bottom' : 'top';
  const grids: Partial<Record<Side, Grid>> = {};
  let moves = 0;
  /** What the first face's cutting really leaves for the board to lie on, down from the face. */
  let lost = 0;
  let lifted = false;
  for (const side of [two.first, second]) {
    const rows: PlannedRow[] = live.filter((r) => r.side === side);
    const names = saved.filter((f) => f.name.startsWith(`job-side-${side === two.first ? 1 : 2}-${side}`));
    if (rows.length === 0) {
      if (names.length) throw new Error(`Files for the ${side} with nothing to cut`);
      continue;
    }
    const table = stock.bottom + (side === second ? lost : 0);
    // With Z zero on the table, a board less cut down than planned stands that much higher.
    const higher = side === second && doc.stock!.zZero === 'bottom' ? plan.two.boxes[side].zero.z - table : 0;
    if (Math.abs(higher) > Z_TOL) lifted = true;
    let next = 0;
    const files: ProgramFile[] = names.map((f) => {
      const n = (f.text.match(/\(\s*Operation \d+:/g) ?? []).length;
      const operations = (operationsOf(f) ? operationsOf(f)!.map((op) => rows.find((r) => r.moves === op.moves)!) : rows.slice(next, next + n)).map(asked).map((a) => ({ ...a, passDepth: a.passDepth + Math.max(0, higher) }));
      next += n;
      return { gcode: f.text, bit: operations[0]!.bit, operations };
    });
    if (next !== rows.length) throw new Error(`${rows.length} toolpaths but ${next} in the files`);
    const zero = { ...plan.two.boxes[side].zero, z: plan.two.boxes[side].zero.z - higher };
    // Only pin holes may go on into the table.
    const into = rows.some((r) => r.feature?.kind === 'pins') ? two.pins!.into : 0;
    for (const r of rows) if (r.feature?.kind !== 'pins' && r.moves.some((m) => m.z - higher < table - (r.into ?? 0) - Z_TOL)) add('below-stock', `${r.spec.name} cuts into the table`);
    const run = check(
      files,
      { minX: stock.minX - zero.x, maxX: stock.maxX - zero.x, minY: stock.minY - zero.y, maxY: stock.maxY - zero.y, bottom: table - into - zero.z, top: stock.top - zero.z },
      cell,
    );
    moves += run.moves;
    issues.push(...run.findings.map(({ danger, ...f }) => ({ fault: danger, ...f, operation: `${side}: ${f.operation}` })));
    if (side === two.first) lost = stock.top - (run.grid.h.reduce((a, b) => Math.max(a, b), -Infinity) + zero.z);
    grids[side] = run.grid;
  }

  // Cut at another height than the model has it: only the moves can be judged.
  if (lifted) return { issues, moves, faces: Object.keys(grids).length };

  // Put the two faces back together, in the sketch's coordinates.
  const { minX, maxX, minY, maxY, top, bottom } = stock;
  const cut = (side: Side, x: number, y: number): number => {
    const g = grids[side];
    if (!g) return top;
    const { zero } = plan.two!.boxes[side];
    const u = side === 'bottom' && two.turn === 'leftRight' ? minX + maxX - x : x;
    const v = side === 'bottom' && two.turn === 'frontBack' ? minY + maxY - y : y;
    const i = Math.min(g.nx - 1, Math.max(0, Math.round((u - zero.x - g.x0) / g.cell)));
    const j = Math.min(g.ny - 1, Math.max(0, Math.round((v - zero.y - g.y0) / g.cell)));
    return g.h[j * g.nx + i]! + zero.z;
  };
  /** Looking up the nearest cell can be half a cell off, so stay that far from every edge. */
  const near = XY_TOL + cell * 0.75;
  const widest = Math.max(...live.map((r) => r.tool!.diameter));
  const over = live.filter((r) => r.spec.op === 'profileOutside').map((r) => r.tool!.diameter + (r.spec.sideFinish ? r.spec.sideFinish.passes * r.spec.sideFinish.step! : 0) + Math.max(0, r.spec.leaveSides ?? 0));
  const reach = Math.max(0, ...over);
  const flat = live.some((r) => r.feature?.kind === 'surface');
  const worst = { gouge: 0, 'not-cleared': 0, 'stray-cut': 0 };
  const where: Record<string, string> = {};
  const note = (fault: keyof typeof worst, by: number, x: number, y: number, what: string) => {
    if (by <= Math.max(Z_TOL, worst[fault])) return;
    worst[fault] = by;
    where[fault] = `${what}: ${by.toFixed(2)} mm at X${x.toFixed(2)} Y${y.toFixed(2)} (sketch, mm)`;
  };
  // Along each through-cut, just inside a hole or outside a part: how much of it goes all the way. Tabs stay.
  const thin = Math.min(...live.map((r) => r.tool!.diameter)) / 2;
  const lines = [
    ...job.parts.map((p) => ({ what: 'a part', edge: p.edge, seen: 0, open: 0 })),
    ...job.cuts.filter((c) => c.floor === -Infinity).map((c) => ({ what: 'a hole', edge: (x: number, y: number) => -c.edge(x, y), seen: 0, open: 0 })),
  ];
  for (let y = minY + cell / 2; y < maxY; y += cell)
    for (let x = minX + cell / 2; x < maxX; x += cell) {
      const edge = Math.min(...job.parts.map((p) => p.edge(x, y)));
      const hi = cut('top', x, y);
      const lo = top + bottom - cut('bottom', x, y);
      for (const l of lines) {
        const d = l.edge(x, y);
        if (d < near || d > near + thin) continue;
        l.seen++;
        if (hi <= lo + Z_TOL) l.open++;
      }
      if (edge < -near) {
        let keepTop = job.partTop;
        let keepBottom = 0;
        // Whether every edge here is far enough off for the widest bit to have been.
        let open = -edge > widest;
        for (const c of job.cuts) {
          const d = c.edge(x, y);
          if (d < near) keepTop = Math.min(keepTop, c.floor);
          if (Math.abs(d) < widest) open = false;
        }
        for (const c of job.under) {
          const d = c.edge(x, y);
          if (d < near) keepBottom = Math.max(keepBottom, c.floor);
          if (Math.abs(d) < widest) open = false;
        }
        if (keepTop > keepBottom + Z_TOL) {
          note('gouge', keepTop - hi, x, y, 'Top cut too deep');
          note('gouge', lo - keepBottom, x, y, 'Bottom cut too deep');
          if (open && job.complete) {
            // A lone cell is a whisker between passes set wide apart, as in verify.ts.
            const lone = (side: Side, h: number) => [[cell, 0], [-cell, 0], [0, cell], [0, -cell]].every(([dx, dy]) => cut(side, x + dx!, y + dy!) < h - Z_TOL);
            if (hi - keepTop > Z_TOL && !lone('top', hi)) note('not-cleared', hi - keepTop, x, y, 'Wood left on top');
            if (keepBottom - lo > Z_TOL && !lone('bottom', top + bottom - lo)) note('not-cleared', keepBottom - lo, x, y, 'Wood left underneath');
          }
        }
      } else if (edge > reach + near && !flat && !two.pins) {
        note('stray-cut', top - hi, x, y, 'Top cut away from the part');
        note('stray-cut', lo - bottom, x, y, 'Bottom cut away from the part');
      }
    }
  if (job.complete) for (const l of lines) if (l.seen > 20 && l.open < l.seen * 0.2) add('not-cleared', `The cut round ${l.what} goes through along ${Math.round((100 * l.open) / l.seen)}% of it`);
  for (const [fault, by] of Object.entries(worst)) if (by) add(fault as Issue['fault'], where[fault]!);
  return { issues, moves, faces: Object.keys(grids).length };
}
