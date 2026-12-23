import type { Paths64 } from 'clipper2-ts';
import { describe, expect, it } from 'vitest';
import { SCALE, areaMm2, minus, offset } from './clip';
import { mirror, straightInlay, vInlay, type VInlay, type VInlayJob } from './inlay';
import { Outline } from './medial';
import type { CutParams } from './pocket';
import { createGrid, heightAt, simulate } from './sim';
import { golden } from './testGolden';
import { SAFE, TOP, flatMill, program, vbit } from './testCuts';
import { SHAPES, box, circle, poly, scribble, star } from './testShapes';
import { wallSlope, type VCut } from './vcarve';

const V60: VCut = { bit: { angle: 60, diameter: 30 }, stepdown: 3, stepover: 0.4, climb: true };
const MILL: CutParams = { r: 1.5875, stepover: 1.2, stepdown: 2, climb: true };
const base = { top: TOP, pocketDepth: 5, glueGap: 0.8, sawGap: 1.5, margin: 3, cut: V60, clearing: MILL, safe: SAFE };

function inlay(region: Paths64, over: Partial<VInlayJob> = {}): { job: VInlayJob; cut: VInlay } {
  const job: VInlayJob = { ...base, region, ...over };
  const cut = vInlay(job);
  if (typeof cut === 'string') throw new Error(cut);
  return { job, cut };
}

/**
 * Cut both boards in the simulator, turn the plug over, press it in until its
 * face is `depthIn` below the surface, and measure every spot.
 */
function press(region: Paths64, over: Partial<VInlayJob> = {}, cell = 0.17) {
  const { job, cut } = inlay(region, over);
  const { board } = cut.plug;
  const v = vbit(job.cut.bit.angle, job.cut.bit.diameter);
  const run = (half: VInlay['pocket']) => {
    // Centred on the plug, so cells land on cells when it is turned over.
    const w = Math.ceil((board.maxX - board.minX) / cell) * cell;
    const g = createGrid({ ...board, minX: (board.minX + board.maxX - w) / 2, maxX: (board.minX + board.maxX + w) / 2 }, -100, TOP, cell);
    const r = simulate(g, [...program(half.clear, flatMill(job.clearing?.r ?? 1)), ...program(half.carve, v)], { x: 0, y: 0, z: TOP });
    if (typeof r === 'string') throw new Error(r);
    return g;
  };
  const pocket = run(cut.pocket);
  const plug = run(cut.plug);
  const o = new Outline(region);
  const free = new Outline(cut.plug.cutout);
  const slope = wallSlope(job.cut.bit.angle);
  const middle = board.minX + board.maxX;
  const out = { clash: 0, wall: 0, seam: 0, floorMin: Infinity, sawMin: Infinity };
  for (let j = 0; j < pocket.ny; j++)
    for (let i = 0; i < pocket.nx; i++) {
      const [x, y] = [pocket.x0 + i * cell, pocket.y0 + j * cell];
      if (!free.inside(middle - x, y)) continue;
      const h = heightAt(plug, middle - x, y)!;
      // How far below the work's surface: the pocket's bottom, and the plug's.
      const hole = TOP - pocket.h[j * pocket.nx + i]!;
      const wood = cut.plug.depthIn - (TOP - h);
      const gap = hole - wood;
      out.clash = Math.max(out.clash, -gap);
      const d = o.distance(x, y);
      if (o.inside(x, y)) {
        const deep = d / slope;
        if (deep < cut.plug.depthIn - 0.35) out.wall = Math.max(out.wall, gap);
        if (d < 0.2) out.seam = Math.max(out.seam, gap);
        if (deep > job.pocketDepth + 0.35) out.floorMin = Math.min(out.floorMin, gap);
      } else if (d > job.sawGap * slope + 0.2) out.sawMin = Math.min(out.sawMin, gap);
    }
  return { ...out, cut, job };
}

describe('V-carved inlay', () => {
  /** mm of height. On a 60° bit's wall it is about half this sideways. */
  const FIT = 0.03;

  it.each(SHAPES)('%s: the plug closes on the walls everywhere and never clashes', (_, region) => {
    const p = press(region);
    expect(p.clash).toBeLessThan(FIT);
    expect(p.wall).toBeLessThan(FIT);
    expect(p.seam).toBeLessThan(FIT);
    // Glue space under it and saw space round it; the V-bit's fine ridges take up a little.
    const ridge = V60.stepover / 2 / wallSlope(60);
    if (Number.isFinite(p.floorMin)) expect(p.floorMin).toBeGreaterThan(p.job.glueGap - ridge - 0.02);
    expect(p.sawMin).toBeGreaterThan(p.job.sawGap - ridge - 0.02);
  });

  it('works with the V-bit alone, and with a 90° bit', () => {
    for (const over of [{ clearing: null }, { cut: { ...V60, bit: { angle: 90, diameter: 40 } } }]) {
      const p = press(star(5, 20, 8), over);
      expect(p.clash).toBeLessThan(FIT);
      expect(p.wall).toBeLessThan(FIT);
    }
  });

  it('works on random shapes', { timeout: 60000 }, () => {
    for (let seed = 31; seed <= 42; seed++) {
      const p = press(scribble(seed), {}, 0.17);
      expect(p.clash, `seed ${seed}`).toBeLessThan(FIT);
      expect(p.wall, `seed ${seed}`).toBeLessThan(FIT);
    }
  });

  it('mirrors the plug about its own middle', () => {
    const L = poly([0, 0], [18, 0], [18, 5], [6, 5], [6, 25], [0, 25]);
    const m = mirror(L);
    expect(areaMm2(m)).toBeCloseTo(areaMm2(L), 6);
    // The upright was on the left; now it is on the right.
    const o = new Outline(m);
    expect([o.inside(3, 20), o.inside(15, 20)]).toEqual([false, true]);
    expect(areaMm2(minus(mirror(m), L))).toBe(0);
  });

  it('cuts the walls all round a bay whose mouth is too narrow for the floor to reach out of', () => {
    const bay = minus(minus(box(0, 0, 40, 30), box(6, 6, 34, 24)), box(19, -1, 20.5, 7));
    expect(press(bay).clash).toBeLessThan(FIT);
    expect(press(bay, { clearing: null }).clash).toBeLessThan(FIT);
  });

  it('cuts the plug exactly as deep as it goes in plus the saw gap, inside its board area', () => {
    const { cut } = inlay(star(5, 20, 8));
    expect(cut.plug.depthIn).toBeCloseTo(4.2, 9);
    expect(cut.plug.bottom).toBeCloseTo(TOP - 5.7, 6);
    expect(cut.pocket.bottom).toBeCloseTo(TOP - 5, 6);
    const { minX, minY, maxX, maxY } = cut.plug.board;
    for (const m of [...cut.plug.clear, ...cut.plug.carve]) {
      expect(m.x).toBeGreaterThanOrEqual(minX);
      expect(m.x).toBeLessThanOrEqual(maxX);
      expect(m.y).toBeGreaterThanOrEqual(minY);
      expect(m.y).toBeLessThanOrEqual(maxY);
    }
  });

  it.each([
    ['no pocket depth', { pocketDepth: 0 }, 'Pocket depth must be more than zero'],
    ['glue gap as deep as the pocket', { glueGap: 5 }, 'Glue gap must be less than the pocket depth'],
    ['no saw gap', { sawGap: 0 }, 'Saw gap must be more than zero'],
    ['V-bit too narrow for the pocket', { cut: { ...V60, bit: { angle: 60, diameter: 5 } } }, 'Pocket: The bit is too narrow to carve this deep'],
    ['V-bit too narrow for the plug', { cut: { ...V60, bit: { angle: 60, diameter: 6 } } }, 'Plug: The bit is too narrow to carve this deep'],
    ['empty shape', { region: [] }, 'Nothing to inlay'],
  ] as const)('explains: %s', (_, over, message) => {
    expect(vInlay({ ...base, region: box(0, 0, 40, 40), ...(over as Partial<VInlayJob>) })).toBe(message);
  });
});

describe('straight inlay', () => {
  const r = 1.5875;
  /** What an end mill of radius r leaves when it cuts right up to an outline from inside, or from outside. */
  const cutInside = (p: Paths64) => offset(offset(p, -r), r);
  const cutOutside = (p: Paths64) => offset(offset(p, r), -r);
  const differ = (a: Paths64, b: Paths64) => areaMm2(minus(a, b)) + areaMm2(minus(b, a));

  it.each([
    ['square', box(0, 0, 30, 30)],
    ['star', star(5, 30, 14)],
    ['letter L', poly([0, 0], [18, 0], [18, 8], [8, 8], [8, 25], [0, 25])],
    ['ring', minus(circle(0, 0, 20), box(-6, -6, 6, 6))],
  ] as const)('%s: the bit can cut both parts, and the gap is even all round', (_, region) => {
    const s = straightInlay(region, r, 0.1);
    if (typeof s === 'string') throw new Error(s);
    expect(differ(cutInside(s.pocket), s.pocket)).toBeLessThan(0.15);
    expect(differ(cutOutside(s.insert), s.insert)).toBeLessThan(0.15);
    const o = new Outline(s.pocket);
    const gaps = s.insert.flat().map((p) => o.distance(p.x / SCALE, p.y / SCALE));
    expect(Math.min(...gaps)).toBeGreaterThan(0.09);
    expect(Math.max(...gaps)).toBeLessThan(0.11);
    expect(areaMm2(minus(s.insert, s.pocket))).toBe(0);
  });

  it('says when the bit is too big, or would lose a part', () => {
    expect(straightInlay(box(0, 0, 30, 3), r, 0)).toBe('The bit is too big for this shape');
    const barbell = [...box(0, 0, 20, 20), ...box(20, 9, 40, 11), ...box(40, 0, 60, 20)];
    expect(straightInlay(offset(offset(barbell, 0.01), -0.01), r, 0)).toBe('The bit is too big for this shape');
  });
});

describe('golden G-code', () => {
  it.each([
    ['pocket', 'clear'],
    ['pocket', 'carve'],
    ['plug', 'clear'],
    ['plug', 'carve'],
  ] as const)('star inlay, %s, %s', (half, step) => {
    const { cut } = inlay(star(5, 20, 8));
    const [p] = program(cut[half][step], step === 'clear' ? flatMill(MILL.r) : vbit(60, 30));
    golden(`star-inlay-${half}-${step}.tap`, p!.gcode);
  });
});
