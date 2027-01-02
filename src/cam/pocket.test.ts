import { describe, expect, it } from 'vitest';
import { areaMm2, minus, offset, sweptByLines, sweptByLoops } from './clip';
import { MoveList, moveSeconds, type Move } from './moves';
import { insideArea, pocket, pocketRings } from './pocket';

const circle = (r: number, n = 360, cx = 0, cy = 0) => Array.from({ length: n }, (_, i) => ({ x: Math.round((cx + Math.cos((i / n) * 2 * Math.PI) * r) * 1000), y: Math.round((cy + Math.sin((i / n) * 2 * Math.PI) * r) * 1000) }));
const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0 * 1000, y: y0 * 1000 },
  { x: x1 * 1000, y: y0 * 1000 },
  { x: x1 * 1000, y: y1 * 1000 },
  { x: x0 * 1000, y: y1 * 1000 },
];

const SAFE = 30;
const p = { r: 3.175, stepover: 0.4 * 6.35, stepdown: 3, climb: true };
const cut = (region: ReturnType<typeof minus>, passes = 1, params: Parameters<typeof pocket>[3] = p) => {
  const out = new MoveList(SAFE);
  expect(pocket(region, 18, 18 - 3 * passes, params, out)).toBeNull();
  return out.moves;
};
const lifts = (moves: readonly Move[]) => moves.filter((m, i) => i > 0 && m.kind === 'rapid' && m.z > moves[i - 1]!.z).length;
const pt = (m: Move) => ({ x: Math.round(m.x * 1000), y: Math.round(m.y * 1000) });
/** The flat moves at one height, as lines. */
const flat = (moves: readonly Move[], z: number) => moves.flatMap((m, i) => (i > 0 && m.kind === 'cut' && Math.abs(m.z - z) < 1e-6 && Math.abs(moves[i - 1]!.z - z) < 1e-6 ? [[pt(moves[i - 1]!), pt(m)]] : []));

/** Lines that follow on from each other as one. */
const joined = (lines: ReturnType<typeof flat>) => {
  const out: ReturnType<typeof flat> = [];
  for (const [a, b] of lines) {
    const last = out[out.length - 1];
    const end = last?.[last.length - 1];
    if (end && end.x === a!.x && end.y === a!.y) last!.push(b!);
    else out.push([a!, b!]);
  }
  return out;
};

/** Bill's job (12-27): a round pocket with a rectangle standing in its middle. */
const roundWithBlock = minus([circle(41.275)], [rect(-28.575, -12.7, 28.575, 12.7)]);
const shapes = {
  'round with a block': roundWithBlock,
  'four islands': minus([rect(0, 0, 130, 70)], [circle(14, 200, 28, 35), rect(55, 20, 70, 50), circle(10, 200, 100, 45), rect(90, 10, 115, 20)]),
  'two rooms and a neck': [[[0, 0], [45, 0], [45, 20], [70, 20], [70, 0], [120, 0], [120, 60], [85, 60], [85, 32], [45, 32], [45, 50], [0, 50]].map(([x, y]) => ({ x: x! * 1000, y: y! * 1000 }))],
  'thin slot': [rect(0, 0, 90, 8)],
  circle: [circle(41.275, 120)],
};

describe('the order a pocket is cut in', () => {
  it.each(Object.entries(shapes))('%s: every pass takes all the wood in reach and stays inside the walls', (_what, region) => {
    for (const stepover of [0.2, 0.4, 0.5, 0.8]) {
      const params = { ...p, climb: stepover !== 0.5, stepover: stepover * 6.35 };
      const moves = cut(region, 2, params);
      const allowed = offset(region, -p.r);
      const slack = offset(allowed, 0.02);
      for (const m of moves) if (m.z < 18) expect(insideArea(slack, m.x, m.y)).toBe(true);
      for (const z of [15, 12]) {
        const left = minus(offset(allowed, p.r), sweptByLines(joined(flat(moves, z)), p.r));
        expect(areaMm2(offset(left, -0.02)), `stepover ${stepover} at ${z}`).toBeLessThan(0.01);
      }
      // Rapids stay above the floor of the pass before.
      for (const m of moves) if (m.kind === 'rapid') expect(m.z).toBeGreaterThan(15);
    }
  });

  it('goes round a block in the middle without hopping between its sides', () => {
    const moves = cut(roundWithBlock, 1);
    // Eight lifts and 1912 mm when rings went by distance from the wall alone.
    expect(lifts(moves)).toBeLessThanOrEqual(4);
    const mm = moves.reduce((s, m, i) => (i && m.kind === 'cut' ? s + Math.hypot(m.x - moves[i - 1]!.x, m.y - moves[i - 1]!.y) : s), 0);
    expect(mm).toBeLessThan(1350);
  });

  it('goes down into wood once for two rooms joined by a neck', () => {
    const moves = cut(shapes['two rooms and a neck'], 1);
    const downs = moves.flatMap((m, i) => (m.kind === 'plunge' ? [i] : []));
    // Later ways down are onto floor the bit has already been along.
    const before = (i: number) => sweptByLines(joined(flat(moves.slice(0, i), 15)), 0.05);
    for (const i of downs.slice(1)) expect(insideArea(before(i), moves[i]!.x, moves[i]!.y)).toBe(true);
    expect(downs.length).toBeLessThanOrEqual(3);
  });

  it('goes over floor it has already cut as a rapid, unless it is only a little way', () => {
    // Bill (12-28): it needs to be told when it's cutting and not cutting.
    for (const region of Object.values(shapes)) {
      const moves = cut(region, 3);
      moves.forEach((m, i) => {
        const next = moves.slice(i + 1).find((n) => n.x !== m.x || n.y !== m.y);
        // From the end of a pass to the start of the one below.
        if (m.kind === 'plunge' && m.z < 14.9 && next) expect(moves[i - 1]!.kind === 'rapid' || Math.hypot(m.x - moves[i - 2]!.x, m.y - moves[i - 2]!.y) <= 2 * p.stepover + 0.01).toBe(true);
      });
    }
  });

  it('never crosses wood on a long link', () => {
    // Off the rings it only takes short steps, or goes over floor cut before in the pass.
    const rings = pocketRings(roundWithBlock, p);
    if (typeof rings === 'string') throw new Error(rings);
    const onRings = offset(sweptByLoops(rings.loops.map((l) => l.pts.map(([x, y]) => ({ x: Math.round(x * 1000), y: Math.round(y * 1000) }))), 0.02), 0.01);
    const off = flat(cut(roundWithBlock, 1), 15).filter(([a, b]) => !insideArea(onRings, (a!.x + b!.x) / 2000, (a!.y + b!.y) / 2000));
    for (const [a, b] of off) expect(Math.hypot(a!.x - b!.x, a!.y - b!.y) / 1000).toBeLessThanOrEqual(2 * p.stepover);
  });

  it('cuts the walls last, all the way round, with the wood on the right for climb', () => {
    const moves = flat(cut([circle(41.275)], 1), 15);
    const wall = moves.filter(([a, b]) => Math.hypot(a!.x + b!.x, a!.y + b!.y) / 2000 > 38.0);
    expect(moves.slice(-wall.length)).toEqual(wall);
    expect(wall.every(([a, b]) => a!.x * b!.y - a!.y * b!.x > 0)).toBe(true);
  });

  it('parts the bit can’t get between are finished one at a time', () => {
    const two = [rect(0, 0, 30, 30), rect(40, 0, 70, 30)];
    const moves = cut(two, 4);
    const sides = moves.filter((m) => m.kind === 'cut').map((m) => m.x > 35);
    expect(sides.filter((s, i) => i > 0 && s !== sides[i - 1])).toHaveLength(1);
  });

  it('is quicker than lifting to every ring', () => {
    const rates = { feed: 2032, plunge: 508, rapid: 5000 };
    expect(moveSeconds(cut(shapes['four islands'], 1), rates)).toBeLessThan(100);
  });
});
