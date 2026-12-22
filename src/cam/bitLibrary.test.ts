import { describe, expect, it } from 'vitest';
import { checkMaterial } from '../core/camCommands';
import type { Material, Tool } from '../core/model';
import { addBit, copyBit, cutOf, freeNumber, fromMaterials, isLastEndMill, jobMaterial, jobOnlyBits, keepBit, materialFrom, needsNumbers, readLibrary, removeBit, setCut, setStart, starterLibrary, switchMaterial, updateBit, type BitLibrary } from './bitLibrary';
import { MATERIALS } from './materials';
import { HARD_MAPLE, IN } from './testJobs';

const none = new Set<string>();
const maple = (lib: BitLibrary) => materialFrom(lib, 'hard-maple')!;
const foreign: Tool = { id: 'shop-1', name: 'Shop bit', type: 'flat', diameter: 0.375 * IN, flutes: 3, number: 9 };

describe('bit library', () => {
  it('starts with cautious values per bit, and no numbers per material', () => {
    const lib = starterLibrary();
    expect(new Set(lib.tools.map((t) => t.number)).size).toBe(lib.tools.length);
    for (const t of lib.tools) {
      const s = t.start!;
      // At or under half the rules of thumb for wood: chip load 2.5% of the diameter, pass as deep as the radius.
      expect(s.feed! / (s.rpm! * t.flutes)).toBeLessThanOrEqual(0.0125 * t.diameter);
      expect(s.stepdown!).toBeLessThanOrEqual(t.diameter / 4 + 1e-9);
      expect(s.plunge!).toBeLessThan(s.feed! / 2);
      expect(needsNumbers(t, {})).toBe(false);
    }
    for (const m of lib.materials) {
      expect(m.cuts).toEqual([]);
      expect(checkMaterial(materialFrom(lib, m.id)!)).toBeNull();
    }
  });

  it('adds a bit to every material, with a free tool number and no numbers', () => {
    const { lib, id } = addBit(starterLibrary(), 'vbit');
    const t = lib.tools.find((x) => x.id === id)!;
    expect(t).toMatchObject({ type: 'vbit', number: 9 });
    expect(t.start).toBeUndefined();
    expect(needsNumbers(t, {})).toBe(true);
    for (const m of lib.materials) expect(cutOf(m, id)).toEqual({ toolId: id });
    expect(freeNumber([{ ...foreign, number: 1 }, { ...foreign, number: 3 }])).toBe(2);
  });

  it('copies a bit with its numbers in each material', () => {
    let lib = setCut(starterLibrary(), 'hard-maple', 'em250', 'feed', 1500);
    lib = setCut(lib, 'pine', 'em250', 'feed', 2500);
    const copy = copyBit(lib, 'em250');
    expect(cutOf(maple(copy.lib), copy.id).feed).toBe(1500);
    expect(cutOf(materialFrom(copy.lib, 'pine')!, copy.id).feed).toBe(2500);
    // The copy is its own bit.
    const edited = setCut(copy.lib, 'pine', copy.id, 'feed', 1);
    expect(cutOf(materialFrom(edited, 'pine')!, 'em250').feed).toBe(2500);
  });

  it('keeps numbers per material, and clears one', () => {
    const lib = setCut(starterLibrary(), 'hard-maple', 'em250', 'rpm', 18000);
    expect(cutOf(materialFrom(lib, 'pine')!, 'em250').rpm).toBeUndefined();
    expect(cutOf(maple(setCut(lib, 'hard-maple', 'em250', 'rpm', undefined)), 'em250')).toEqual({ toolId: 'em250' });
  });

  it('changes and clears starting values', () => {
    let lib = setStart(starterLibrary(), 'em250', 'feed', 1);
    expect(lib.tools[0]!.start!.feed).toBe(1);
    for (const k of ['rpm', 'feed', 'plunge', 'stepdown', 'stepover'] as const) lib = setStart(lib, 'em250', k, undefined);
    expect('start' in lib.tools[0]!).toBe(false);
  });

  it('never loses the last end mill, and moves the defaults when one goes', () => {
    // The 1/8" takes over, not the 1" surfacing bit.
    let lib = removeBit(starterLibrary(), 'em250');
    for (const m of lib.materials) expect(m.pocketTool).toBe('em125');
    lib = removeBit(removeBit(lib, 'em063'), 'sf1000');
    for (const m of lib.materials) expect(m.pocketTool).toBe('em125');
    expect(isLastEndMill(lib, 'em125')).toBe(true);
    expect(removeBit(lib, 'em125')).toBe(lib);
    expect(updateBit(lib, 'em125', { type: 'ball' })).toBe(lib);
    // A bit turned into a ball nose is no longer what pockets start with.
    lib = updateBit(starterLibrary(), 'em250', { type: 'ball' });
    for (const m of lib.materials) expect(m.pocketTool).toBe('em125');
  });

  it('gives an angle to V-bits only', () => {
    const v = updateBit(starterLibrary(), 'em125', { type: 'vbit' });
    expect(v.tools.find((t) => t.id === 'em125')!.angle).toBeGreaterThan(0);
    expect('angle' in updateBit(v, 'em125', { type: 'flat' }).tools.find((t) => t.id === 'em125')!).toBe(false);
  });
});

describe('a library change and the open job', () => {
  const job: Material = { ...HARD_MAPLE, tools: [...HARD_MAPLE.tools, foreign], cuts: [...HARD_MAPLE.cuts, { toolId: foreign.id, feed: 999 }] };
  const lib = starterLibrary();

  it('changes nothing in the job when nothing changed', () => {
    expect(jobMaterial(job, lib, lib, none)).toEqual(job);
  });

  it('leaves the numbers saved in the job alone unless they were edited', () => {
    const after = setCut(lib, 'hard-maple', 'em125', 'feed', 777);
    const m = jobMaterial(job, lib, after, none);
    expect(cutOf(m, 'em125').feed).toBe(777);
    expect(cutOf(m, 'em250')).toEqual(cutOf(HARD_MAPLE, 'em250'));
    // Another material's numbers don't reach this job.
    expect(jobMaterial(job, lib, setCut(lib, 'pine', 'em250', 'feed', 1), none)).toEqual(job);
  });

  it('brings new bits in, and a picked bit with the numbers shown', () => {
    const added = addBit(lib, 'flat');
    expect(jobMaterial(job, lib, added.lib, none).tools.map((t) => t.id)).toContain(added.id);
    const mine = setCut(lib, 'hard-maple', 'em250', 'feed', 1234);
    expect(cutOf(jobMaterial(job, mine, mine, none), 'em250').feed).toBe(60 * IN);
    expect(cutOf(jobMaterial(job, mine, mine, none, 'em250'), 'em250').feed).toBe(1234);
  });

  it('drops a deleted bit only when no toolpath uses it', () => {
    const after = removeBit(lib, 'em250');
    const free = jobMaterial(job, lib, after, none);
    expect(free.tools.some((t) => t.id === 'em250')).toBe(false);
    expect(checkMaterial(free)).toBeNull();
    const used = jobMaterial(job, lib, after, new Set(['em250']));
    expect(used.tools.some((t) => t.id === 'em250')).toBe(true);
    expect(cutOf(used, 'em250')).toEqual(cutOf(HARD_MAPLE, 'em250'));
    expect(jobOnlyBits(after, used).map((t) => t.id).sort()).toEqual(['em250', foreign.id]);
  });

  it('keeps a bit in use when the material is switched', () => {
    expect(switchMaterial(lib, job, 'pine', new Set([foreign.id])).tools).toContain(foreign);
    expect(switchMaterial(lib, job, 'pine', none).tools).not.toContain(foreign);
  });

  it('takes a job’s bit into the library with its numbers', () => {
    const kept = keepBit(lib, job, foreign.id)!;
    expect(kept.tools).toContain(foreign);
    expect(cutOf(maple(kept), foreign.id).feed).toBe(999);
    // A material the library has never seen comes along.
    expect(keepBit(lib, { ...job, id: 'walnut', name: 'Walnut' }, foreign.id)!.materials.map((m) => m.name)).toContain('Walnut');
  });

  it('won’t put a job’s numbers on a different bit that has the same id', () => {
    const other = { ...job, tools: job.tools.map((t) => (t.id === 'em250' ? { ...t, diameter: 0.5 * IN } : t)) };
    expect(keepBit(lib, other, 'em250')).toBeNull();
  });
});

describe('reading a saved library', () => {
  it('reads back what it wrote, and refuses damage', () => {
    const lib = addBit(setCut(starterLibrary(), 'mdf', 'em250', 'rpm', 16000), 'ball').lib;
    expect(readLibrary(JSON.parse(JSON.stringify(lib)))).toEqual(lib);
    expect(readLibrary(null)).toBeNull();
    expect(readLibrary({ ...lib, tools: [{ id: 'x' }] })).toBeNull();
    expect(readLibrary({ ...lib, materials: [{ ...lib.materials[0], cuts: [{ toolId: 'gone' }] }] })).toBeNull();
  });

  it('joins the old per-material bit lists', () => {
    const bit3: Tool = { ...foreign, id: 'bit3', number: 3 };
    const other3: Tool = { ...bit3, name: 'Other', diameter: 3 };
    const pine = MATERIALS.find((m) => m.id === 'pine')!;
    const noStart = ({ start: _start, ...t }: Tool): Tool => t;
    const renamed = HARD_MAPLE.tools.slice(0, 2).map((t) => (t.id === 'em250' ? { ...t, name: 'My 1/4' } : t));
    const lib = fromMaterials([
      { ...HARD_MAPLE, tools: [...renamed.map(noStart), bit3] },
      { ...pine, tools: [...pine.tools.slice(0, 2).map(noStart), other3], cuts: [{ toolId: 'bit3', feed: 5 }] },
      { ...pine, id: 'mdf', name: 'MDF', tools: [...pine.tools.slice(0, 2).map(noStart), bit3], cuts: [{ toolId: 'bit3', feed: 7 }] },
    ])!;
    // The renamed 1/4" stays one bit; the two different bit3s both stay.
    expect(lib.tools.slice(0, 4).map((t) => t.name)).toEqual(['My 1/4', '1/8" Flat End Mill', 'Shop bit', 'Other']);
    // The bits shipped since come after, without taking a tool number in use.
    expect(lib.tools.slice(4).map((t) => t.id)).toEqual(['em063', 'sf1000', 'bn125', 'bn250', 'vb60', 'vb90']);
    expect(lib.tools.filter((t) => t.number === 3).map((t) => t.name)).toEqual(['Shop bit', 'Other']);
    expect(lib.tools[0]!.start).toBeDefined();
    expect(lib.tools[2]!.start).toBeUndefined();
    expect(cutOf(maple(lib), 'em250').feed).toBe(60 * IN);
    expect(cutOf(materialFrom(lib, 'mdf')!, 'bit3').feed).toBe(7);
    const o = lib.tools.find((t) => t.name === 'Other')!;
    expect(cutOf(materialFrom(lib, 'pine')!, o.id).feed).toBe(5);
    expect(lib.materials.map((m) => m.id)).toContain('birch-ply');
    expect(readLibrary(lib)).toEqual(lib);
  });

  it('does not bring back a starter bit the user deleted', () => {
    const lib = fromMaterials([{ ...HARD_MAPLE, tools: HARD_MAPLE.tools.filter((t) => t.id === 'em250'), cuts: [] }])!;
    expect(lib.tools.map((t) => t.id)).not.toContain('em125');
  });
});
