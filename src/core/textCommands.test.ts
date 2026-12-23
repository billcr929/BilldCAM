import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { mirrorAbout, rotateAbout, scaleAbout, stretchAbout, translate } from './editCommands';
import { parseDocument, serializeDocument } from './file';
import { createDocument, type BilldDocument, type Profile, type TextSpec, type Toolpath } from './model';
import { profilesFromSelection } from './picks';
import { findLoops, findRegions } from './regions';
import type { AddCurves } from './sketchCommands';
import { loopsInText, textOf, wholeTexts } from './textCommands';

const SPEC: TextSpec = {
  text: 'OI',
  font: { family: 'Test', style: 'Regular' },
  height: 10,
  align: 'center',
  letterSpacing: 1,
  lineSpacing: 1,
  at: { x: 5, y: 5 },
  anchor: { fx: 0.5, fy: 0.5 },
  angle: 0,
};

/** Square letters: 'O' is a square with a hole, anything else a plain square. */
function letters(text: string, size = 10): Pick<AddCurves, 'points' | 'curves'> {
  const points: { x: number; y: number }[] = [];
  const curves: AddCurves['curves'][number][] = [];
  const square = (x: number, y: number, s: number) => {
    const n = points.length;
    points.push({ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s });
    for (let i = 0; i < 4; i++) curves.push({ kind: 'line', a: n + i, b: n + ((i + 1) % 4) });
  };
  [...text].forEach((ch, i) => {
    square(i * size * 1.5, 0, size);
    if (ch === 'O') square(i * size * 1.5 + size / 4, size / 4, size / 2);
  });
  return { points, curves };
}
const setText = (text: string, id?: string, size?: number): Command => ({ type: 'setText', id, spec: { ...SPEC, text }, ...letters(text, size) });

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const withText = (text = 'OI') => run(createDocument(), setText(text));
const keys = (doc: BilldDocument) => loopsInText(findLoops(doc, true), doc.texts[0]!).map((l) => l.key);
const pickAll = (doc: BilldDocument) => {
  const loops = findLoops(doc);
  return profilesFromSelection(doc.texts[0]!.curves, loops, findRegions(loops), doc.texts);
};
const cut = (profiles: readonly Profile[]): Command => ({ type: 'addStep', kind: 'cut', profiles, start: { kind: 'top' }, go: { kind: 'through' } });
const withToolpaths = (doc: BilldDocument, ...shapes: string[][]): BilldDocument => ({
  ...doc,
  toolpaths: shapes.map((s, i): Toolpath => ({ id: `T${900 + i}`, key: `T${900 + i}`, name: 'V-carve', op: 'vcarve', toolId: 'v', direction: 'climb', tabs: 0, enabled: true, shapes: s })),
});

describe('text in the job', () => {
  it('adds curves on the active layer and remembers the wording', () => {
    const doc = withText();
    expect(doc.texts).toHaveLength(1);
    expect(doc.texts[0]).toMatchObject({ ...SPEC, text: 'OI' });
    expect(doc.texts[0]!.curves).toHaveLength(12);
    expect(textOf(doc, doc.texts[0]!.curves[3]!)).toBe(doc.texts[0]);
    expect(wholeTexts(doc, [doc.texts[0]!.curves[3]!])).toHaveLength(12);
  });

  it('changes the wording in place, on its own layer', () => {
    const before = run(withText(), { type: 'addLayer' });
    const doc = run(before, setText('IOI', before.texts[0]!.id));
    expect(doc.texts).toHaveLength(1);
    expect(Object.keys(doc.sketch.curves)).toHaveLength(16);
    expect(new Set(Object.values(doc.sketch.curves).map((c) => c.layerId))).toEqual(new Set(['L1']));
    expect(doc.activeLayerId).toBe(before.activeLayerId);
  });

  it('refuses a locked layer and empty wording', () => {
    const locked = run(withText(), { type: 'setLayerLocked', id: 'L1', locked: true });
    expect(applyCommand(locked, setText('I', locked.texts[0]!.id))).toMatchObject({ ok: false, error: 'Layer 1 is locked' });
    expect(applyCommand(createDocument(), setText(' '))).toMatchObject({ ok: false, error: 'No text' });
    expect(applyCommand(withText(), setText('I', 'X99'))).toMatchObject({ ok: false, error: 'That text is gone' });
  });

  it('is saved and opened again', () => {
    const doc = withText();
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    const raw = JSON.parse(serializeDocument(doc)) as Record<string, unknown>;
    expect(parseDocument(JSON.stringify({ ...raw, texts: undefined })).texts).toEqual([]);
    expect(() => parseDocument(JSON.stringify({ ...raw, texts: [{ ...doc.texts[0], curves: ['C999'] }] }))).toThrow('Text 1 is damaged');
  });
});

describe('text that is moved', () => {
  const all = (doc: BilldDocument) => doc.texts[0]!.curves;

  it('follows a move, a turn and an even scale', () => {
    let doc = withText();
    doc = run(doc, { type: 'transformCurves', ids: all(doc), m: translate(10, 0) });
    doc = run(doc, { type: 'transformCurves', ids: all(doc), m: scaleAbout([0, 0], 2) });
    doc = run(doc, { type: 'transformCurves', ids: all(doc), m: rotateAbout([0, 0], 90) });
    expect(doc.texts[0]).toMatchObject({ height: 20, letterSpacing: 2, angle: 90 });
    expect(doc.texts[0]!.at.x).toBeCloseTo(-10, 9);
    expect(doc.texts[0]!.at.y).toBeCloseTo(30, 9);
    doc = run(doc, { type: 'transformCurves', ids: all(doc), m: rotateAbout([3, 4], 180) });
    expect(doc.texts[0]!.angle).toBe(-90);
  });

  it('becomes plain shapes when its letters change', () => {
    const doc = withText();
    const point = Object.keys(doc.sketch.points)[0]!;
    for (const cmd of [
      { type: 'transformCurves', ids: all(doc), m: mirrorAbout([0, 0], 'x') },
      { type: 'transformCurves', ids: all(doc), m: stretchAbout([0, 0], 2, 1) },
      { type: 'transformCurves', ids: all(doc).slice(0, 4), m: translate(1, 0) },
      { type: 'movePoints', moves: [{ id: point, x: -3, y: -3 }] },
      { type: 'deleteCurves', ids: all(doc).slice(0, 4) },
      { type: 'textToShapes', ids: [doc.texts[0]!.id] },
    ] satisfies Command[]) {
      const next = run(doc, cmd);
      expect(next.texts, cmd.type).toEqual([]);
      expect(Object.keys(next.sketch.curves).length, cmd.type).toBeGreaterThan(0);
    }
  });

  it('is untouched by work elsewhere in the sketch, and goes when deleted', () => {
    let doc = run(withText(), { type: 'addCurves', points: [{ x: 90, y: 90 }, { x: 95, y: 90 }], curves: [{ kind: 'line', a: 0, b: 1 }] });
    expect(doc.texts).toHaveLength(1);
    doc = run(doc, { type: 'deleteCurves', ids: all(doc) });
    expect(doc.texts).toEqual([]);
    expect(run(withText(), { type: 'addLayer' }, { type: 'removeLayer', id: 'L1' }).texts).toEqual([]);
  });
});

describe('what was built on text', () => {
  it('picks letters with their holes left open', () => {
    const [outer, hole, i] = keys(withText());
    expect(pickAll(withText())).toEqual([
      { kind: 'area', key: outer, holes: [hole] },
      { kind: 'area', key: i, holes: [] },
    ]);
  });

  it('follows new wording: features and toolpaths', () => {
    let doc = withText();
    const [outer, , i] = keys(doc);
    doc = run(doc, cut(pickAll(doc)), cut([{ kind: 'shape', key: outer! }, { kind: 'shape', key: i! }]));
    doc = withToolpaths(doc, keys(doc), [outer!, i!]);
    doc = run(doc, setText('IOOI', doc.texts[0]!.id));
    const now = keys(doc);
    expect(now).toHaveLength(6);
    expect(doc.steps[0]!.profiles).toEqual(pickAll(doc));
    expect(doc.steps[1]!.profiles.map((p) => p.key)).toEqual([now[0], now[1], now[3], now[5]]);
    expect(doc.toolpaths[0]!.shapes).toEqual(now);
    expect(doc.toolpaths[1]!.shapes).toEqual([now[0], now[1], now[3], now[5]]);
  });

  it('follows new wording where the letters are holes in a bigger shape', () => {
    let doc = withText();
    const [outer, , i] = keys(doc);
    const { points, curves } = letters('I', 200);
    doc = run(doc, { type: 'addCurves', points: points.map((p) => ('x' in p ? { x: p.x - 50, y: p.y - 50 } : p)), curves });
    const plate = findLoops(doc).sort((a, b) => b.area - a.area)[0]!.key;
    doc = run(doc, cut([{ kind: 'area', key: plate, holes: [outer!, i!] }]));
    doc = run(doc, setText('III', doc.texts[0]!.id));
    expect(doc.steps[0]!.profiles).toEqual([{ kind: 'area', key: plate, holes: keys(doc) }]);
  });

  it('one letter keeps its place while the letters pair up, else it asks again', () => {
    let doc = withText();
    const i = keys(doc)[2]!;
    doc = withToolpaths(doc, [i]);
    const bigger = run(doc, setText('OI', doc.texts[0]!.id, 20));
    expect(bigger.toolpaths[0]!.shapes).toEqual([keys(bigger)[2]]);
    const longer = run(doc, setText('OII', doc.texts[0]!.id));
    expect(longer.toolpaths[0]!.shapes).toEqual([i]);
    expect(keys(longer)).not.toContain(i);
  });
});

describe('text with the other tools', () => {
  const pattern = (doc: BilldDocument) => run(doc, { type: 'addPattern', ids: doc.texts[0]!.curves, layout: { kind: 'grid', cols: 3, rows: 1, dx: 100, dy: 50, angle: 0 } });
  it('new wording shows in every copy of a pattern', () => {
    const doc = pattern(withText('OI'));
    expect(findLoops(doc, true)).toHaveLength(9);
    const next = run(doc, setText('OOI', doc.texts[0]!.id));
    expect(next.patterns).toHaveLength(1);
    expect(findLoops(next, true)).toHaveLength(15);
    expect(next.texts).toHaveLength(1);
  });
  it('a pattern moved whole takes its text along', () => {
    const doc = pattern(withText());
    const next = run(doc, { type: 'transformCurves', ids: Object.keys(doc.sketch.curves), m: translate(7, 0) });
    expect(next.texts[0]!.at).toEqual({ x: 12, y: 5 });
  });
  it('text on a nested part stays text', () => {
    const doc = withText();
    const sheets = { box: { minX: 0, minY: 0, maxX: 200, maxY: 200 }, count: 1, active: 0, pitch: 220 };
    const next = run(doc, { type: 'applyNest', sheets: sheets as never, moves: [{ ids: doc.texts[0]!.curves, m: [0, -1, 1, 0, 100, 50], copy: false }] });
    expect(next.texts[0]).toMatchObject({ at: { x: 95, y: 55 }, angle: 90 });
  });
  it('two moves as one step keep it too', () => {
    const doc = withText();
    const move: Command = { type: 'transformCurves', ids: doc.texts[0]!.curves, m: translate(1, 1) };
    expect(run(doc, { type: 'batch', commands: [move, move] }).texts[0]!.at).toEqual({ x: 7, y: 7 });
  });
  it('follows new wording in toolpaths on stock that isn’t open', () => {
    const doc = withText();
    const parked = { ...withToolpaths(doc, keys(doc)), toolpaths: [], boards: [{ id: 'B1', name: 'Stock 1', setup: null }, { id: 'B2', name: 'Stock 2', setup: { stock: { size: { kind: 'box', minX: 0, minY: 0, maxX: 50, maxY: 50 }, xyZero: { kind: 'anchor', fx: 0, fy: 0 } }, toolpaths: withToolpaths(doc, keys(doc)).toolpaths } }] } as unknown as BilldDocument;
    const next = run(parked, setText('OIO', doc.texts[0]!.id));
    expect([...next.boards![1]!.setup!.toolpaths[0]!.shapes!].sort()).toEqual(keys(next).sort());
  });
  it('sizes and rounded corners don’t go on letters', () => {
    const doc = withText();
    const c = doc.texts[0]!.curves[0]!;
    const line = doc.sketch.curves[c]!;
    if (line.kind !== 'line') throw new Error();
    for (const cmd of [{ type: 'addDimension', kind: 'distance', refs: [c] }, { type: 'addFillet', kind: 'fillet', size: 1, points: [line.a] }] as Command[]) {
      const r = applyCommand(doc, cmd);
      expect(r.ok ? '' : r.error).toBe('Part of text; convert it to shapes first');
    }
  });
});
