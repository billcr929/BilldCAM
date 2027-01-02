import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { BIT_TYPES } from '../core/bits';
import { parseDocument, serializeDocument } from '../core/file';
import { MM_PER_INCH as IN } from '../core/units';
import { addBits, matchBit, readBitFile, writeBits, type BitFile, type Choice } from './bitFiles';
import { addBit, materialFrom, readLibrary, setCut, setStart, starterLibrary, updateBit, type BitLibrary } from './bitLibrary';
import { postJob } from './export';
import { planCam } from './plan';
import { HARD_MAPLE, centredStock, coasterWayA, run } from './testJobs';

const bytes = (v: unknown) => new Uint8Array(new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v)));
const read = async (v: unknown) => (await readBitFile(bytes(v))) as BitFile;
const all = (f: BitFile, c: Choice = 'add') => new Map(f.bits.map((_, i) => [i, c]));
const everyType = () => BIT_TYPES.reduce<BitLibrary>((l, { type }) => addBit(l, type).lib, starterLibrary());

const fusion = (type: string, geometry: object, more: object = {}) => ({ type, unit: 'inches', description: type, guid: type, geometry: { NOF: 2, ...geometry }, 'post-process': { number: 21 }, ...more });

describe('BilldCAM bit files', () => {
  it('brings every type and number back exactly on another computer', async () => {
    let lib = everyType();
    lib = setStart(lib, lib.tools.at(-1)!.id, 'rpm', 12000);
    lib = setCut(lib, 'pine', lib.tools.at(-2)!.id, 'feed', 1500);
    const file = await read(writeBits(lib));
    expect(file.skipped).toEqual([]);
    const out = addBits(starterLibrary(), file, new Map(file.bits.flatMap((f, i) => (matchBit(starterLibrary(), f).kind === 'same' ? [] : [[i, 'add' as Choice] as const]))));
    expect(out.tools).toEqual(lib.tools);
    expect(out.materials).toEqual(lib.materials);
    // And the result is a library that can be kept and put in a job.
    expect(readLibrary(JSON.parse(JSON.stringify(out)))).toEqual(out);
    expect(file.bits.every((f) => matchBit(out, f).kind === 'same')).toBe(true);
  });

  it('keeps or replaces a bit that is different here', async () => {
    const theirs = setCut(updateBit(starterLibrary(), 'em250', { number: 12 }), 'mdf', 'em250', 'feed', 900);
    const file = await read(writeBits(theirs));
    const i = file.bits.findIndex((f) => f.tool.id === 'em250');
    expect(matchBit(starterLibrary(), file.bits[i]!)).toEqual({ kind: 'differs', id: 'em250', touched: false });
    const mine = setCut(starterLibrary(), 'mdf', 'em250', 'feed', 500);
    expect(matchBit(mine, file.bits[i]!)).toMatchObject({ kind: 'differs', touched: true });

    const both = addBits(mine, file, new Map([[i, 'add']]));
    expect(both.tools).toHaveLength(9);
    expect(both.tools.find((t) => t.id === 'em250')).toEqual(mine.tools[0]);
    expect(both.materials.find((m) => m.id === 'mdf')!.cuts.map((c) => c.feed)).toEqual([500, 900]);
    expect(both.tools[8]!.name).toBe('1/4" Flat End Mill (imported)');

    const over = addBits(mine, file, new Map([[i, 'replace']]));
    expect(over.tools).toHaveLength(8);
    expect(over.tools[0]!.number).toBe(12);
    expect(over.materials.find((m) => m.id === 'mdf')!.cuts).toEqual([{ toolId: 'em250', feed: 900 }]);
    // Bits not chosen are left alone.
    expect(addBits(mine, file, new Map()).tools).toEqual(mine.tools);
  });

  it('never replaces the last end mill with another type', async () => {
    const one: BitLibrary = { ...starterLibrary(), tools: starterLibrary().tools.filter((t) => t.type !== 'flat' || t.id === 'em250') };
    const file = await read(writeBits(updateBit(starterLibrary(), 'em250', { type: 'ball' })));
    const out = addBits(one, file, new Map([[0, 'replace']]));
    expect(out.tools.find((t) => t.id === 'em250')!.type).toBe('flat');
  });

  it('refuses damaged and unknown files, and leaves out damaged bits', async () => {
    expect(await readBitFile(bytes('hello'))).toBe('Not a bit library file');
    expect(await readBitFile(bytes({ format: 'billdcam' }))).toBe('Not a bit library file');
    expect(await readBitFile(bytes({ format: 'billdcam-bits', version: 2 }))).toMatch(/newer/);
    expect(await readBitFile(new Uint8Array([0x50, 0x4b, 3, 4]))).toBe('Not a bit library file');
    const raw = JSON.parse(writeBits(starterLibrary()));
    raw.tools[1].diameter = -1;
    raw.tools[2].type = 'laser';
    raw.tools[3].start.rpm = -5;
    const f = await read(raw);
    expect(f.bits).toHaveLength(5);
    expect(f.skipped.map((s) => s.name)).toEqual(['1/8" Flat End Mill', '1/16" Flat End Mill', '1" Surfacing']);
  });
});

describe('Fusion tool libraries', () => {
  const preset = { name: 'Oak', n: 16000, v_f: 100, v_f_plunge: 30, stepdown: 0.125, stepover: 0.1, 'use-stepdown': true, 'use-stepover': true };

  it('reads the types BilldCAM has, in the file’s units', async () => {
    const f = await read({
      version: 24,
      data: [
        fusion('flat end mill', { DC: 0.25, RE: 0 }, { 'start-values': { presets: [preset, { ...preset, name: 'Pine' }] }, vendor: 'Acme', 'product-id': 'X1' }),
        fusion('ball end mill', { DC: 6 }, { unit: 'millimeters' }),
        fusion('bull nose end mill', { DC: 0.5, RE: 0.0625 }),
        fusion('tapered mill', { DC: 0.0625, RE: 0.03125, TA: 5.4, SFDM: 0.25 }),
        fusion('chamfer mill', { DC: 0.5, TA: 45, 'tip-diameter': 0 }),
        fusion('chamfer mill', { DC: 0.5, TA: 30, 'tip-diameter': 0.02 }),
        fusion('radius mill', { DC: 0.75, RE: 0.25, 'tip-diameter': 0.25 }),
        fusion('drill', { DC: 0.125, SIG: 118 }),
      ],
    });
    expect(f.skipped).toEqual([]);
    const t = f.bits.map((b) => b.tool);
    expect(t.map((x) => x.type)).toEqual(['flat', 'ball', 'bullnose', 'taperball', 'vbit', 'flatv', 'roundover', 'drill']);
    expect(t[0]).toMatchObject({ diameter: 0.25 * IN, number: 21, flutes: 2, notes: 'Acme X1' });
    expect(t[0]!.start!.rpm).toBe(16000);
    expect(t[0]!.start!.feed).toBeCloseTo(100 * IN);
    expect(t[0]!.start!.plunge).toBeCloseTo(30 * IN);
    expect(t[0]!.start!.stepdown).toBeCloseTo(0.125 * IN);
    // Fusion's stepover is a length, ours a share of the diameter.
    expect(t[0]!.start!.stepover).toBeCloseTo(0.4);
    expect(f.bits[0]!.note).toBe('First of 2 presets (Oak)');
    expect(t[1]!.diameter).toBe(6);
    expect(t[1]!.start).toBeUndefined();
    expect(t[3]).toMatchObject({ diameter: 0.25 * IN, tip: 0.0625 * IN, taper: 5.4 });
    expect(t[4]!.angle).toBe(90);
    expect(t[5]).toMatchObject({ angle: 60, tip: 0.02 * IN });
    expect(t[6]!.diameter).toBeCloseTo(0.75 * IN);
    expect(t[7]!.angle).toBe(118);
    // Both chamfer mills had the same guid; both are kept.
    const out = addBits(starterLibrary(), f, all(f));
    expect(new Set(out.tools.map((x) => x.id)).size).toBe(16);
    expect(readLibrary(JSON.parse(JSON.stringify(out)))).not.toBeNull();
    expect(matchBit(out, f.bits[0]!).kind).toBe('same');
  });

  it('leaves out what it can’t read exactly, with the reason, and skips unset numbers', async () => {
    const f = await read({
      data: [
        fusion('dovetail mill', { DC: 0.5, TA: 14 }),
        fusion('tapered mill', { DC: 0.25, RE: 0.03, TA: 5, SFDM: 0.25 }),
        fusion('radius mill', { DC: 2, RE: 0.25, 'tip-diameter': 0.25 }),
        fusion('flat end mill', { DC: 0.25 }, { unit: 'cubits' }),
        fusion('flat end mill', { DC: 0.25, NOF: 0 }),
        fusion('chamfer mill', { DC: 0.5 }),
        { type: 'holder', description: 'ER20' },
        fusion('flat end mill', { DC: 0.25 }, { 'start-values': { presets: [{ ...preset, 'use-stepdown': false, stepover: 0 }] } }),
      ],
    });
    expect(f.skipped.map((s) => s.why)).toEqual(['No such bit type here: dovetail mill', 'Tapered without a ball tip', 'Sizes don’t add up to a round-over', 'Unknown units', 'No flute count', 'Angle must be between 0° and 180°']);
    expect(Object.keys(f.bits[0]!.tool.start!)).toEqual(['rpm', 'feed', 'plunge']);
  });

  it('replacing keeps the numbers here when the Fusion bit has none', async () => {
    const f = await read({ data: [fusion('flat end mill', { DC: 0.25 }, { description: '1/4" Flat End Mill' })] });
    const out = addBits(starterLibrary(), f, all(f, 'replace'));
    expect(out.tools).toHaveLength(8);
    expect(out.tools[0]).toMatchObject({ id: 'em250', number: 21, start: starterLibrary().tools[0]!.start });
  });

  it('reads a zipped .tools file', async () => {
    const body = Buffer.from(JSON.stringify({ data: [fusion('flat end mill', { DC: 0.25 })] }));
    const zip = (method: 0 | 8) => {
      const packed = method ? deflateRawSync(body) : body;
      const name = Buffer.from('tools.json');
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(name.length, 26);
      const dir = Buffer.alloc(46);
      dir.writeUInt32LE(0x02014b50, 0);
      dir.writeUInt16LE(method, 10);
      dir.writeUInt32LE(packed.length, 20);
      dir.writeUInt32LE(body.length, 24);
      dir.writeUInt16LE(name.length, 28);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0);
      end.writeUInt16LE(1, 8);
      end.writeUInt16LE(1, 10);
      end.writeUInt32LE(56, 12);
      end.writeUInt32LE(30 + name.length + packed.length, 16);
      return new Uint8Array(Buffer.concat([local, name, packed, dir, name, end]));
    };
    for (const m of [0, 8] as const) expect(((await readBitFile(zip(m))) as BitFile).bits[0]!.tool.type).toBe('flat');
  });
});

describe('bits a toolpath can’t cut with', () => {
  it('refuses every type but end mills for every toolpath, writes no G-code, and the job still saves and opens', () => {
    const lib = everyType();
    const m = materialFrom(lib, 'hard-maple')!;
    const material = { ...m, cuts: m.tools.map((t) => ({ ...HARD_MAPLE.cuts[0]!, toolId: t.id })) };
    const stocked = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * 25.4, { material }) });
    const base = run(stocked, { type: 'acceptToolpaths', toolpaths: planCam(stocked).proposals.map((p) => p.spec) });
    expect(base.toolpaths.length).toBeGreaterThan(1);
    for (const t of lib.tools.slice(-BIT_TYPES.length)) {
      const doc = { ...base, toolpaths: base.toolpaths.map((p) => ({ ...p, toolId: t.id })) };
      const plan = planCam(doc);
      const job = postJob(doc, plan, 'x');
      if (t.type === 'flat') {
        expect(typeof job, String(job)).toBe('object');
        continue;
      }
      for (const r of plan.rows) {
        expect(r.error, t.type).toMatch(/^This needs an end mill/);
        expect(r.moves).toEqual([]);
      }
      expect(job).toMatch(/needs an end mill/);
      // Even if a plan let one through, no G-code comes out.
      const forced = { ...plan, rows: plan.rows.map((r) => ({ ...r, error: null, tool: t })) };
      expect(postJob(doc, forced, 'x')).toMatch(/needs an end mill/);
      expect(parseDocument(serializeDocument(doc)).stock!.material.tools).toEqual(lib.tools);
    }
  });
});
