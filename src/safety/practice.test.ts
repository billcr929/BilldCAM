// The practice jobs that come with the user guide. Each is opened as the app
// would open it, every stock, sheet and side is cut by the checker, and the
// wood is measured where the guide says what to find.

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exportGcode } from '../cam/export';
import { planCam, type PlannedRow } from '../cam/plan';
import { MACHINES } from '../cam/post';
import { openBoard } from '../core/boardCommands';
import { parseDocument, serializeDocument } from '../core/file';
import type { BilldDocument, Side } from '../core/model';
import { check, type Finding, type Grid, type ProgramFile } from './checker';
import type { Dialect } from './interpreter';
import { asked, cutJob } from './verify';

const FOLDER = 'guide/practice';
const IN = 25.4;
/** Any depth past the stock's bottom. */
const THROUGH = Infinity;

/** What to find on one stock: inches from its front left corner, as it lies when cut, and inches down from its top. */
type Spots = readonly (readonly [x: number, y: number, depth: number])[];

const coaster: Spots = [[2.5, 2.5, 0.2], [2.5, 4, 0.2], [2.5, 4.3, 0], [2.5, 4.6, THROUGH], [0.2, 0.2, 0]];

const EXPECTED: Record<string, Record<string, Spots>> = {
  coaster: { '': coaster },
  'round-stand': { '': [[2, 2, 0.25], [2, 0.7, 0], [2, 0.3, THROUGH], [0.2, 0.2, 0]] },
  'coaster-from-shapes': { '': coaster },
  'fit-test': { '': [[1.25, 1.5, 0.25], [1.25, 2.2, 0.25], [1.25, 2.3, 0], [3.5, 1.5, 0], [3.5, 2.24, 0], [3.5, 2.3, THROUGH]] },
  'coaster-with-ramps': { '': coaster },
  leaf: { '': [[3, 1.7, 0], [4.8, 1.68, 0], [3, 0.9, THROUGH], [3, 2.45, THROUGH], [1, 3, 0]] },
  'v-carved-ring': { '': [[3.375, 2, 0.21], [2, 0.625, 0.21], [2, 2, 0], [3.7, 2, 0]] },
  'v-carved-panel': { '': [[2, 1.5, 0.15], [1.2, 1.2, 0.15], [0.8, 1.5, 0]] },
  'tray-with-variables': { '': [[3, 2.5, 0.375], [1.25, 2.5, 0], [0.3, 0.3, 0]] },
  'bit-holder': { '': [[1, 1, 0.5], [2.25, 1, 0.5], [4.75, 3, 0.5], [1.6, 1, 0]] },
  'nested-tags': { 'sheet 1': [[1.25, 1.25, 0], [2.9, 1.25, THROUGH], [0.1, 0.1, 0]], 'sheet 2': [[1.25, 1.25, 0], [0.4, 1.25, THROUGH], [2.1, 1.25, THROUGH], [4, 3, 0]] },
  'base-and-lid': { 'Stock 1': [[2, 2, 0.5], [0.8, 2, 0]], Lid: [[2, 2, 0], [0.3, 0.3, 0]] },
  'trimmed-trivet': { '': [[3, 2, 0], [1.2, 2, 0], [0.9, 2, THROUGH], [5.1, 2, THROUGH], [3, 3.4, 0]] },
  'shelf-bracket': { '': [[2.6, 2.5, 0.25], [4, 2, 0], [1.02, 1.02, THROUGH]] },
  'shop-sign': { '': [[3.3, 1.5, 0.16], [2.6, 1.5, 0], [0.5, 1.5, 0], [7.5, 1.5, 0]] },
  inlay: { 'Stock 1': [[3, 2.5, 0.2], [1.8, 2.5, 0]], 'Inlay 1 plug': [[2.08, 1.58, 0], [0.9, 1.58, 0.28]] },
  'traced-star': { '': [[3, 2.93, THROUGH], [3, 4, 0], [1.55, 2.93, THROUGH], [0.4, 0.4, 0]] },
  'hinge-plate': { '': [[7, 2, 0.2], [5, 3.5, 0.4], [5.5, 3.5, THROUGH], [1.75, 5, 0.25], [2, 5, THROUGH], [7, 1, 0], [9.6, 7.6, 0]] },
  'two-sided-block': { top: [[2, 2.5, 0.25], [4, 2.5, 0]], bottom: [[2, 2.5, 0.25], [4, 2.5, 0]] },
  dome: { '': [[1.5, 1.5, 0], [2.9, 1.5, 0], [0.55, 0.55, 0.3]] },
  'coaster-end-position': { '': coaster },
  // The first spot is one only the small bit reaches.
  'rest-tray': { '': [[1.03, 1.03, 0.25], [3.97, 2.97, 0.25], [2.5, 2, 0.25], [0.95, 2, 0]] },
  'coat-rack': { '': [[8, 4.5, 0.4], [30, 4.5, 0.4], [52, 4.5, 0.4], [20, 6.4, 0.2], [28, 6.4, 0.2], [50, 6.4, 0.2], [28, 3, 0], [59.5, 4, 0]] },
};

/** Every way a job is put on the machine: one of its stocks, sheets and sides. */
function* setups(doc: BilldDocument): Generator<{ name: string; doc: BilldDocument }> {
  for (const b of doc.boards ?? [null]) {
    const open = b ? openBoard(doc, b.id) : doc;
    const sheets = open.sheets?.count ?? 1;
    for (let i = 0; i < sheets; i++) yield { name: [b?.name, sheets > 1 && `sheet ${i + 1}`].filter(Boolean).join(' '), doc: open.sheets ? { ...open, sheets: { ...open.sheets, active: i } } : open };
  }
}

interface Cut {
  readonly name: string;
  readonly findings: readonly Finding[];
  /** Depth at a spot, inches down from the top. */
  readonly depth: (x: number, y: number) => number;
}

/** Cut one setup with the G-code the app would save: once, or once for each side. */
function cut(doc: BilldDocument, machine = MACHINES[0]!): Cut[] {
  const plan = planCam(doc);
  const { stock } = plan;
  if (typeof stock === 'string') throw new Error(stock);
  expect(plan.rows.flatMap((r) => (r.error ? [`${r.spec.name}: ${r.error}`] : []))).toEqual([]);
  const saved = exportGcode(doc, plan, 'job', 'perBit', machine);
  if (typeof saved === 'string') throw new Error(saved);
  // The board slides between the files.
  if (doc.stock!.tiling) {
    const { findings, grid: g } = cutJob(doc, 'job', 'perBit', () => 1, machine);
    return [{ name: '', findings, depth: (u, v) => depthAt(g, u * IN, v * IN) / IN }];
  }
  const live = plan.rows.filter((r) => r.toolpath?.enabled && !r.nothing && !r.elsewhere);
  const two = plan.two && doc.stock!.twoSided!;
  const sides: (Side | null)[] = two ? (two.first === 'top' ? ['top', 'bottom'] : ['bottom', 'top']) : [null];
  let used = 0;
  const cuts = sides.map((side, i): Cut => {
    const rows: PlannedRow[] = side ? live.filter((r) => r.side === side) : live;
    let next = 0;
    const files = saved
      .filter((f) => !side || f.name.startsWith(`job-side-${i + 1}-${side}`))
      .map((f): ProgramFile => {
        const n = (f.text.match(/\(\s*Operation \d+:/g) ?? []).length;
        const operations = rows.slice(next, (next += n)).map(asked);
        return { gcode: f.text, bit: operations[0]!.bit, operations };
      });
    expect(next).toBe(rows.length);
    used += files.length;
    const { x, y, z } = side ? plan.two!.boxes[side].zero : stock.zero;
    const wide = Math.max(stock.maxX - stock.minX, stock.maxY - stock.minY);
    const { findings, grid: g } = check(files, { minX: stock.minX - x, maxX: stock.maxX - x, minY: stock.minY - y, maxY: stock.maxY - y, bottom: stock.bottom - z, top: stock.top - z }, Math.max(0.2, wide / 400), machine.id as Dialect);
    return { name: side ?? '', findings, depth: (u, v) => depthAt(g, u * IN, v * IN) / IN };
  });
  expect(used).toBe(saved.length);
  return cuts;
}

/** mm below the top at a spot, mm from the front left corner. */
function depthAt(g: Grid, x: number, y: number): number {
  const at = (v: number, n: number) => Math.min(n - 1, Math.max(0, Math.round(v / g.cell - 0.5)));
  return g.top - g.h[at(y, g.ny) * g.nx + at(x, g.nx)]!;
}

const jobs = readdirSync(FOLDER).filter((f) => f.endsWith('.billd')).map((f) => f.replace('.billd', '')).sort();

describe('the practice jobs of the user guide', () => {
  it('all have something to measure', () => {
    expect(jobs).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(jobs)('%s opens and is safe to run', (job) => {
    const text = readFileSync(`${FOLDER}/${job}.billd`, 'utf8');
    const doc = parseDocument(text);
    // Nothing in the file is lost by opening and saving it.
    expect(JSON.parse(serializeDocument(doc))).toEqual(JSON.parse(text));
    const seen: string[] = [];
    for (const setup of setups(doc)) {
      for (const c of cut(setup.doc)) {
        const name = setup.name || c.name;
        seen.push(name);
        expect(c.findings, name).toEqual([]);
        for (const [x, y, want] of EXPECTED[job]![name] ?? []) {
          const deep = Math.min(want, planThickness(setup.doc));
          expect(Math.abs(c.depth(x, y) - deep), `${name} at ${x}, ${y}: ${c.depth(x, y).toFixed(3)}, not ${deep}`).toBeLessThan(0.008);
        }
      }
    }
    expect(seen).toEqual(Object.keys(EXPECTED[job]!));
  }, 60_000);

  it.each(MACHINES.map((m) => [m.name, m] as const))('the coaster is safe on %s', (_, machine) => {
    const [c] = cut(parseDocument(readFileSync(`${FOLDER}/coaster-with-ramps.billd`, 'utf8')), machine);
    expect(c!.findings).toEqual([]);
    for (const [x, y, want] of coaster) expect(c!.depth(x, y)).toBeCloseTo(Math.min(want, 0.5), 2);
  });
});

function planThickness(doc: BilldDocument): number {
  const { stock } = planCam(doc);
  if (typeof stock === 'string') throw new Error(stock);
  return (stock.top - stock.bottom) / IN;
}
