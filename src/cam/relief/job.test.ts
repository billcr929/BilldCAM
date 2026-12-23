import { describe, expect, it } from 'vitest';
import { Cutter } from './cutter';
import { carve, cutMoves, type CarveJob, type CarveOp } from './job';
import { DropIndex, type Mesh } from './drop';
import { gridAt, makeGrid } from './heights';
import { dome, reliefMesh } from './testMeshes';

const inch = 25.4;
const EM = { type: 'flat' as const, diameter: 6.35, cutLength: 25, shank: 6.35, stickOut: 40, nut: 28 };
const BALL = { type: 'ball' as const, diameter: 3.175, cutLength: 20, shank: 3.175, stickOut: 40, nut: 28 };

/** Move a mesh's top to z = top. */
function sunk(m: Mesh, top: number): Mesh {
  const verts = m.verts.slice();
  let hi = -Infinity;
  for (let i = 2; i < verts.length; i += 3) hi = Math.max(hi, verts[i]!);
  for (let i = 2; i < verts.length; i += 3) verts[i]! += top - hi;
  return { verts, tris: m.tris };
}
const base = { mesh: 0, area: 'outline' as const, climb: true, ramp: {}, angle: 0, cross: false, leave: 0.5 };
const rough = (o: Partial<CarveOp> = {}): CarveOp => ({ ...base, key: 'r', kind: 'rough', floor: -11, bit: EM, stepover: 2.54, stepdown: 1.6, ...o });
const finish = (o: Partial<CarveOp> = {}): CarveOp => ({ ...base, key: 'f', kind: 'finish', floor: -11, bit: BALL, stepover: 0.3175, stepdown: 0.8, ...o });
const stock = { minX: -30, minY: -30, maxX: 30, maxY: 30, bottom: -0.75 * inch, top: 0, safe: 5 };

function check(job: CarveJob) {
  const res = carve(job);
  const wood = makeGrid(stock, 0.2, stock.top);
  job.ops.forEach((op, i) => {
    expect(res[i]!.problem).toBeNull();
    cutMoves(wood, res[i]!.moves, Cutter.of(op.bit)!);
  });
  // A needle: the model's true height at a spot.
  const true_ = new DropIndex(job.meshes[0]!, Cutter.flat(1e-3));
  let gouge = 0;
  let left = 0;
  const ball = new DropIndex(job.meshes[0]!, Cutter.ball(1.5875));
  for (let y = -19; y <= 19; y += 0.61)
    for (let x = -19; x <= 19; x += 0.61) {
      const [gx, gy] = [wood.x0 + Math.round((x - wood.x0) / 0.2) * 0.2, wood.y0 + Math.round((y - wood.y0) / 0.2) * 0.2];
      const z = gridAt(wood, gx, gy);
      const t = true_.drop(gx, gy, -11);
      gouge = Math.max(gouge, t - z);
      if (Math.abs(ball.drop(gx, gy, -11) - t) < 0.02) left = Math.max(left, z - t);
    }
  return { res, gouge, left };
}

describe('3D carving', { timeout: 60000 }, () => {
  const m = sunk(dome(20, 10), 0);

  it('roughs then finishes a dome: no gouges, and smooth where the bit reaches', () => {
    const { res, gouge, left } = check({ stock, meshes: [m], ops: [rough(), finish()] });
    expect(gouge).toBeLessThan(0.02);
    expect(left).toBeLessThan(0.03);
    expect(Math.min(...res[0]!.moves.map((p) => p.z))).toBeCloseTo(-10.5, 6);
    expect(Math.min(...res[1]!.moves.map((p) => p.z))).toBeCloseTo(-11, 6);
  });

  it('finishes with no roughing by going down in light passes', () => {
    const { gouge, res } = check({ stock, meshes: [m], ops: [finish({ stepdown: 3 })] });
    expect(gouge).toBeLessThan(0.02);
    // First time down is no deeper than a bite.
    const first = res[0]!.moves.find((p) => p.kind === 'plunge')!;
    expect(first.z).toBeGreaterThanOrEqual(-3.001);
  });

  it('keeps clear of another model beside the one it carves', () => {
    const post = sunk(reliefMesh(4, 4, 2, 2, () => 11), 0);
    const beside: Mesh = { verts: post.verts.map((v, i) => (i % 3 === 0 ? v + 24 : v)), tris: post.tris };
    const res = carve({ stock, meshes: [m, beside], ops: [rough(), finish()] });
    const wood = makeGrid(stock, 0.2, 0);
    cutMoves(wood, res[0]!.moves, Cutter.flat(3.175));
    cutMoves(wood, res[1]!.moves, Cutter.ball(1.5875));
    for (let y = -1.7; y < 1.8; y += 0.2) for (let x = 22.3; x < 25.8; x += 0.2) expect(gridAt(wood, x, y)).toBeGreaterThan(-0.01);
  });

  it('refuses when the collet nut or the shank would reach the wood, and says how much is needed', () => {
    const nut = carve({ stock, meshes: [m], ops: [rough({ bit: { ...EM, stickOut: 9 } })] })[0]!;
    expect(nut.problem).toMatchObject({ kind: 'stickOut' });
    expect((nut.problem as { need: number }).need).toBeCloseTo(10.5, 1);
    const shank = carve({ stock, meshes: [m], ops: [rough(), finish({ bit: { ...BALL, cutLength: 5, shank: 6.35 } })] })[1]!;
    expect(shank.problem).toMatchObject({ kind: 'cutLength' });
    expect(shank.moves).toEqual([]);
    // The size it asks for is enough.
    const need = (shank.problem as { need: number }).need;
    expect(carve({ stock, meshes: [m], ops: [rough(), finish({ bit: { ...BALL, cutLength: need + 0.01, shank: 6.35 } })] })[1]!.problem).toBeNull();
  });

  it('refuses to cut through the stock, or off it', () => {
    expect(carve({ stock, meshes: [m], ops: [rough({ floor: stock.bottom })] })[0]!.problem).toMatchObject({ text: expect.stringMatching(/through the stock/) });
    const away: Mesh = { verts: m.verts.map((v, i) => (i % 3 === 0 ? v + 200 : v)), tris: m.tris };
    expect(carve({ stock, meshes: [away], ops: [rough()] })[0]!.problem).toMatchObject({ text: 'The 3D model is not on the stock' });
  });
});
