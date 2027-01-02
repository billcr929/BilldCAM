import { describe, expect, it } from 'vitest';
import { applyCommand } from '../../core/commands';
import { parseDocument, serializeDocument } from '../../core/file';
import { createDocument, type BilldDocument, type Tool } from '../../core/model';
import { exportGcode, postJob, simPrograms } from '../export';
import { planCam } from '../plan';
import { createGrid, simulate } from '../sim';
import { IN, centredStock, HARD_MAPLE, run } from '../testJobs';
import { importedRelief } from './place';
import { PENDING } from './plan';
import { dome } from './testMeshes';

const LONG = { cutLength: 25, shank: 6.35, stickOut: 40, nut: 28 };
const bits = (over: Partial<Tool> = {}): Tool[] => HARD_MAPLE.tools.map((t) => (t.id === 'em250' ? { ...t, ...LONG } : t.id === 'bn250' ? { ...t, ...LONG, ...over } : t));

/** A dome 40 mm across on a 3" board, roughed and finished. */
function domeJob(ball: Partial<Tool> = {}, height = 11): BilldDocument {
  const spec = importedRelief('Dome', dome(20, height - 1), 'mm', 'z');
  return run(
    createDocument('in'),
    { type: 'setStock', stock: centredStock(3 * IN, { thickness: { kind: 'custom', t: 38 }, material: { ...HARD_MAPLE, tools: bits(ball) } }) },
    { type: 'addRelief', relief: { ...spec, x: 0, y: 0 } },
    { type: 'addToolpath', toolpath: { name: 'Rough', op: 'relief3dRough', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, carve: { relief: 'R2', area: 'outline', leave: 0.5 } } },
    { type: 'addToolpath', toolpath: { name: 'Finish', op: 'relief3dFinish', toolId: 'bn250', direction: 'climb', tabs: 0, enabled: true, stepover: 0.1, carve: { relief: 'R2', area: 'outline', angle: 45 } } },
  );
}
const refused = (doc: BilldDocument, cmd: Parameters<typeof applyCommand>[1]) => {
  const r = applyCommand(doc, cmd);
  return r.ok ? null : r.error;
};

describe('3D models in a job', { timeout: 30000 }, () => {
  it('save and open again exactly, toolpaths and bit sizes too', () => {
    const doc = domeJob();
    const back = parseDocument(serializeDocument(doc));
    expect(back).toEqual(doc);
    expect(exportGcode(back, planCam(back), 'x', 'perBit')).toEqual(exportGcode(doc, planCam(doc), 'x', 'perBit'));
  });

  it('a job with none has nothing new in its file', () => {
    expect(serializeDocument(createDocument())).not.toContain('relief');
    const doc = run(domeJob(), { type: 'deleteRelief', id: 'R2' });
    expect(doc.reliefs).toBeUndefined();
    expect(planCam(doc).rows.map((r) => r.error)).toEqual(['The 3D model it carved is gone', 'The 3D model it carved is gone']);
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('damaged triangles still open, and stop the toolpaths', () => {
    const raw = JSON.parse(serializeDocument(domeJob())) as { reliefs: { mesh: { tris: string } }[] };
    raw.reliefs[0]!.mesh.tris = 'AAAA';
    const doc = parseDocument(JSON.stringify(raw));
    expect(planCam(doc).rows[0]!.error).toBe('The 3D model Dome is damaged');
  });

  it('refuses sizes and places that make no sense', () => {
    const doc = domeJob();
    const patch = (p: object) => refused(doc, { type: 'updateRelief', id: 'R2', patch: p });
    expect(patch({ size: [10, 0, 5] })).toMatch(/more than zero/);
    expect(patch({ size: [10, NaN, 5] })).toMatch(/more than zero/);
    expect(patch({ x: NaN })).toMatch(/not a number/);
    expect(patch({ depth: -1 })).toMatch(/less than zero/);
    expect(patch({ name: ' ' })).toMatch(/empty/);
    expect(patch({ size: [10, 10, 5], angle: 30 })).toBeNull();
    expect(refused(doc, { type: 'updateRelief', id: 'R9', patch: {} })).toMatch(/gone/);
  });

  it('two of the same name get told apart', () => {
    const spec = importedRelief('Dome', dome(5, 2, 8), 'in', 'z');
    expect(spec.size[0]).toBeCloseTo(254, 3);
    expect(run(domeJob(), { type: 'addRelief', relief: { ...spec, x: 0, y: 0 } }).reliefs!.map((r) => r.name)).toEqual(['Dome', 'Dome 2']);
  });
});

describe('3D toolpaths in the plan', { timeout: 60000 }, () => {
  it('rough, then finish, with times and depths', () => {
    const { rows } = planCam(domeJob());
    expect(rows.map((r) => r.error)).toEqual([null, null]);
    expect(rows.every((r) => r.seconds > 10 && Math.abs(r.depth! - 11) < 1e-4)).toBe(true);
  });

  it('nothing is saved while one is still being worked out', () => {
    const doc = domeJob();
    const plan = planCam(doc, (r) => r.ops.map(() => null));
    expect(plan.rows.map((r) => [r.pending, r.error])).toEqual([[true, PENDING], [true, PENDING]]);
    expect(exportGcode(doc, plan, 'x', 'perBit')).toBe(`Rough: ${PENDING}`);
  });

  it('asks for the right kind of bit, and for its sizes', () => {
    const doc = domeJob();
    const why = (p: object, i = 1) => planCam(run(doc, { type: 'updateToolpath', id: doc.toolpaths[i]!.id, patch: p })).rows[i]!.error;
    expect(why({ toolId: 'em250' })).toMatch(/ball nose/);
    expect(why({ toolId: 'bn125' })).toMatch(/^Enter cutting length, shank diameter, stick-out, collet nut diameter for/);
    expect(why({ toolId: 'bn250' }, 0)).toMatch(/end mill/);
  });

  it('a max depth stops it there', () => {
    const doc = domeJob();
    const plan = planCam(run(doc, { type: 'updateToolpath', id: doc.toolpaths[1]!.id, patch: { cutDepth: 6 } }));
    expect(Math.min(...plan.rows[1]!.moves.map((m) => m.z))).toBeCloseTo(plan.rows[0]!.moves.length ? 32 : 0, 6);
  });
});

describe('simulating 3D jobs from their G-code', { timeout: 60000 }, () => {
  const sim = (doc: BilldDocument, change: (t: Tool) => Tool = (t) => t) => {
    const plan = planCam(doc);
    const job = postJob(doc, plan, 'x');
    if (typeof job === 'string' || typeof plan.stock === 'string') throw new Error(String(job));
    const st = plan.stock;
    const grid = createGrid(st, st.bottom, st.top, 0.4);
    const programs = simPrograms(job).map((p) => ({ ...p, tool: change(p.tool!) }));
    const res = simulate(grid, programs, st.zero);
    if (typeof res === 'string') throw new Error(res);
    return { grid, hits: res.hits };
  };

  it('leaves the dome, with nothing hit', () => {
    const { grid, hits } = sim(domeJob());
    expect(hits).toEqual([]);
    let worst = 0;
    for (let j = 0; j < grid.ny; j++)
      for (let i = 0; i < grid.nx; i++) {
        const d = Math.hypot(grid.x0 + i * grid.cell, grid.y0 + j * grid.cell);
        if (d < 12) worst = Math.max(worst, Math.abs(grid.h[j * grid.nx + i]! - (28 + 10 * Math.sqrt(1 - (d / 20) ** 2))));
      }
    expect(worst).toBeLessThan(0.08);
  });

  it('sees the shank and the collet nut hit, though the program was made for a longer bit', () => {
    const { hits } = sim(domeJob(), (t) => (t.type === 'ball' ? { ...t, cutLength: 5, shank: 12, stickOut: 8 } : t));
    expect(hits.map((h) => h.part).sort()).toEqual(['nut', 'shank']);
    expect(hits.every((h) => h.need > 5 && h.need < 11.1)).toBe(true);
  });
});
