import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { findLoops } from '../core/regions';
import { openShapeCount } from '../core/nodes';
import { createDocument } from '../core/model';
import { dotsPerInch } from './dpi';
import type { Piece } from './fit';
import type { Picture } from './image';
import { but, circle, paint, photograph, polygon, rect, roundRect, sharpen, stroke } from './testPictures';
import { mergeClose } from './tidy';
import { shapesToSketch } from './toSketch';
import { DEFAULT_SETTINGS, suggest, Tracer, type TraceSettings } from './trace';

const BLACK = [0, 0, 0] as const;
const trace = (p: Picture, s: Partial<TraceSettings> = {}) => {
  const t = new Tracer(p);
  return t.trace({ ...DEFAULT_SETTINGS, ...suggest(t.analysis), ...s });
};
const shapesOf = (p: Picture, s: Partial<TraceSettings> = {}) => trace(p, s).layers.flatMap((l) => l.shapes);
const kinds = (pieces: readonly Piece[]) => pieces.map((p) => p.kind).sort();
const ends = (pieces: readonly Piece[]) => pieces.flatMap((p) => (p.kind === 'circle' ? [] : [p.a]));
/** Every true corner has a node on it, to within `off` pixels. */
const expectNodes = (pieces: readonly Piece[], at: readonly (readonly [number, number])[], off: number) => {
  for (const c of at) expect(Math.min(...ends(pieces).map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]))), `corner ${c}`).toBeLessThan(off);
};

describe('outlines', () => {
  it('traces a disc as one true circle', () => {
    const [s, ...more] = shapesOf(paint(120, 100, [[circle(60.3, 48.7, 31.4), BLACK]]));
    expect(more).toEqual([]);
    const c = s!.pieces[0]!;
    if (c.kind !== 'circle') throw new Error(c.kind);
    expect(c.center[0]).toBeCloseTo(60.3, 1);
    expect(c.center[1]).toBeCloseTo(48.7, 1);
    expect(Math.abs(c.r - 31.4)).toBeLessThan(0.05);
  });

  it('traces a box as four lines with square corners in the right place', () => {
    const [s] = shapesOf(paint(120, 100, [[rect(20.5, 15.25, 100, 80), BLACK]]));
    expect(kinds(s!.pieces)).toEqual(['line', 'line', 'line', 'line']);
    expectNodes(s!.pieces, [[20.5, 15.25], [100, 15.25], [100, 80], [20.5, 80]], 0.1);
    for (const p of s!.pieces) if (p.kind === 'line') expect(Math.min(Math.abs(p.a[0] - p.b[0]), Math.abs(p.a[1] - p.b[1]))).toBeLessThan(1e-9);
  });

  it('traces rounded corners as arcs tangent to the sides', () => {
    const [s] = shapesOf(paint(200, 160, [[roundRect(20, 20, 180, 140, 24), BLACK]]));
    expect(kinds(s!.pieces)).toEqual(['arc', 'arc', 'arc', 'arc', 'line', 'line', 'line', 'line']);
    for (const p of s!.pieces) if (p.kind === 'arc') {
      expect(Math.abs(Math.hypot(p.a[0] - p.center[0], p.a[1] - p.center[1]) - 24)).toBeLessThan(0.4);
      // Tangent: the radius at each end is level or upright.
      for (const e of [p.a, p.b]) expect(Math.min(Math.abs(e[0] - p.center[0]), Math.abs(e[1] - p.center[1]))).toBeLessThan(0.02);
    }
  });

  it('keeps the points of a star sharp', () => {
    const star = Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const r = i % 2 ? 40 : 90;
      return [100 + r * Math.cos(a), 100 + r * Math.sin(a)] as const;
    });
    const [s] = shapesOf(paint(200, 200, [[polygon(star), BLACK]]));
    expect(kinds(s!.pieces)).toEqual(Array(10).fill('line'));
    expectNodes(s!.pieces, star, 0.5);
  });

  it('finds the same shapes when the picture has no soft edges', () => {
    const [plate, ...holes] = shapesOf(paint(200, 160, [[but(roundRect(20, 20, 180, 140, 24), circle(60, 80, 15), circle(140, 80, 15)), BLACK]], { hard: true }));
    expect(kinds(plate!.pieces)).toEqual(['arc', 'arc', 'arc', 'arc', 'line', 'line', 'line', 'line']);
    expect(holes.map((h) => kinds(h.pieces))).toEqual([['circle'], ['circle']]);
  });

  it('uses few nodes on a flowing curve', () => {
    const ellipse = (x: number, y: number) => ((x - 150) / 120) ** 2 + ((y - 100) / 70) ** 2 < 1;
    const [s] = shapesOf(paint(300, 200, [[ellipse, BLACK]]));
    expect(s!.pieces.length).toBeLessThanOrEqual(6);
  });

  it('closes shapes that run off the edge of the picture', () => {
    const [s] = shapesOf(paint(100, 100, [[circle(0, 50, 30), BLACK]]));
    expect(s!.closed).toBe(true);
  });

  it('leaves out specks, and holes the same size', () => {
    const p = paint(120, 100, [[but(rect(20, 20, 100, 80), rect(50, 50, 53, 53)), BLACK], [rect(5, 5, 8, 8), BLACK]]);
    expect(shapesOf(p, { specks: 0 })).toHaveLength(3);
    expect(shapesOf(p, { specks: 6 })).toHaveLength(1);
  });

  it('traces light artwork on a dark picture', () => {
    const p = paint(120, 100, [[circle(60, 50, 30), [250, 250, 250]]], { paper: [20, 20, 30] });
    expect(new Tracer(p).analysis.lightInk).toBe(true);
    expect(kinds(shapesOf(p)[0]!.pieces)).toEqual(['circle']);
  });

  it('traces white artwork on a clear background', () => {
    const p = paint(120, 100, [[circle(60, 50, 30), [255, 255, 255]]], { paper: [0, 0, 0] });
    for (let i = 0; i < p.data.length; i += 4) {
      p.data[i + 3] = p.data[i]!;
      p.data[i] = p.data[i + 1] = p.data[i + 2] = 255;
    }
    expect(kinds(shapesOf(p)[0]!.pieces)).toEqual(['circle']);
  });

  it('finds nothing on a blank picture', () => {
    for (const mode of ['outline', 'centreline'] as const) expect(shapesOf(paint(60, 60, []), { mode })).toEqual([]);
  });
});

describe('photos', () => {
  it('takes out uneven light and still finds true shapes', () => {
    const p = photograph(paint(300, 200, [[but(rect(30, 30, 270, 170), circle(90, 100, 30), circle(210, 100, 30)), BLACK]]));
    expect(new Tracer(p).analysis.uneven).toBe(true);
    const shapes = shapesOf(p);
    expect(shapes).toHaveLength(3);
    expectNodes(shapes[0]!.pieces, [[30, 30], [270, 30], [270, 170], [30, 170]], 1);
    expect(shapes.slice(1).map((s) => kinds(s.pieces))).toEqual([['circle'], ['circle']]);
  });
});

describe('colours', () => {
  const RED = [200, 30, 30] as const;
  const GREY = [128, 128, 128] as const;
  const BLUE = [30, 60, 160] as const;

  it('gives each colour its own shapes, with no thin outline from blended edges', () => {
    // Grey is in the picture too, and is just what a black edge on white blends to.
    const p = paint(240, 120, [[circle(60, 60, 40), BLACK], [rect(120, 20, 170, 100), GREY], [circle(205, 60, 20), RED]]);
    const r = trace(p, { mode: 'colours' });
    expect(r.palette).toHaveLength(4);
    const of = (rgb: readonly number[]) => r.layers.find((l) => l.rgb!.every((v, i) => Math.abs(v - rgb[i]!) < 6))!.shapes.map((s) => kinds(s.pieces));
    expect(of(BLACK)).toEqual([['circle']]);
    expect(of(RED)).toEqual([['circle']]);
    expect(of(GREY)).toEqual([['line', 'line', 'line', 'line']]);
  });

  it('leaves the paper out until it is asked for', () => {
    const p = paint(200, 120, [[circle(60, 60, 30), RED], [circle(140, 60, 30), BLUE]]);
    expect(trace(p, { mode: 'colours' }).layers).toHaveLength(2);
    expect(trace(p, { mode: 'colours', skip: [] }).layers).toHaveLength(3);
  });

  it('traces picked colours as one shape', () => {
    const p = paint(200, 120, [[rect(20, 20, 100, 100), RED], [rect(100, 20, 180, 100), BLUE]]);
    const all = trace(p, { mode: 'colours' });
    const paper = all.palette.findIndex((c) => c.rgb[0] > 240 && c.rgb[1] > 240);
    const [layer, ...more] = trace(p, { mode: 'colours', skip: [paper], together: true }).layers;
    expect(more).toEqual([]);
    expect(layer!.shapes).toHaveLength(1);
    expectNodes(layer!.shapes[0]!.pieces, [[20, 20], [180, 20], [180, 100], [20, 100]], 0.2);
    expect(layer!.shapes[0]!.pieces).toHaveLength(4);
  });

  describe('in a sharpened picture', () => {
    const [SKY, SKIN, SHIRT] = [[94, 205, 254], [224, 205, 197], [240, 242, 254]] as const;
    // Skin and white both next to black, and a thin black line across the skin.
    const plain = paint(300, 200, [
      [rect(30, 20, 270, 180), BLACK],
      [polygon([[50, 40], [150, 30], [140, 165], [60, 150]]), SKIN],
      [polygon([[175, 40], [250, 45], [240, 160], [180, 150]]), SHIRT],
      [stroke([[70, 90], [130, 110]], 3), BLACK],
    ], { paper: SKY });
    const layerOf = (r: ReturnType<typeof trace>, rgb: readonly number[]) => r.layers.find((l) => Math.hypot(...rgb.map((v, i) => v - l.rgb![i]!)) < 20)!;

    it('traces no fringes: the same colours and shapes as before sharpening', () => {
      const before = trace(plain);
      const after = trace(sharpen(plain));
      expect(after.palette).toHaveLength(before.palette.length);
      for (const c of [BLACK, SKIN, SHIRT]) expect(layerOf(after, c).shapes, `${c}`).toHaveLength(layerOf(before, c).shapes.length);
      const shirt = layerOf(after, SHIRT).shapes;
      expect(shirt).toHaveLength(1);
      expectNodes(shirt[0]!.pieces, [[175, 40], [250, 45], [240, 160], [180, 150]], 1);
    });

    it('still finds a colour that is only in thin parts', () => {
      const RED = [200, 30, 40] as const;
      const r = trace(sharpen(paint(300, 200, [[rect(30, 20, 270, 180), SKIN], [stroke([[60, 100], [240, 110]], 6), RED]], { paper: SKY })));
      // Sharpening makes a thin line's own colour stronger, so only roughly red.
      expect(r.palette).toHaveLength(3);
      expect(r.palette.some((s) => Math.hypot(...RED.map((v, i) => v - s.rgb[i]!)) < 45)).toBe(true);
    });
  });

  it('meets along one line where colours touch, with no gap', () => {
    const r = trace(paint(200, 100, [[rect(20, 20, 90, 80), [200, 40, 40]], [rect(90, 20, 180, 80), [40, 60, 200]]]));
    expect(r.layers).toHaveLength(2);
    for (const l of r.layers) expectNodes(l.shapes[0]!.pieces, [[90, 20], [90, 80]], 0.3);
  });

  it('tells near-black from black when asked for one more colour', () => {
    const r = trace(paint(200, 100, [[rect(20, 20, 90, 80), [20, 20, 20]], [rect(110, 20, 180, 80), BLACK], [circle(100, 50, 8), [200, 40, 40]]]), { colours: 4 });
    expect(r.palette.map((s) => s.rgb.join())).toEqual(expect.arrayContaining(['20,20,20', '0,0,0']));
  });

  it('keeps the number of colours asked for', () => {
    const p = paint(240, 120, [[circle(60, 60, 40), BLACK], [rect(120, 20, 170, 100), GREY], [circle(205, 60, 20), RED]]);
    expect(trace(p, { mode: 'colours', colours: 3 }).palette).toHaveLength(3);
  });
});

describe('centrelines', () => {
  it('draws one line down the middle of a stroke, with its corner', () => {
    const p = paint(200, 150, [[stroke([[20, 30], [150, 30], [150, 120]], 9), BLACK]]);
    const [s, ...more] = shapesOf(p, { mode: 'centreline' });
    expect(more).toEqual([]);
    expect(s!.closed).toBe(false);
    expect(kinds(s!.pieces)).toEqual(['line', 'line']);
    expectNodes(s!.pieces, [[150, 30]], 0.5);
  });

  it('traces a drawn ring as one circle down its middle', () => {
    const [s, ...more] = shapesOf(paint(160, 160, [[but(circle(80, 80, 60), circle(80, 80, 52)), BLACK]]), { mode: 'centreline' });
    expect(more).toEqual([]);
    const c = s!.pieces[0]!;
    if (c.kind !== 'circle') throw new Error(c.kind);
    expect(Math.abs(c.r - 56)).toBeLessThan(0.3);
  });

  it('meets at one point where strokes cross', () => {
    const p = paint(200, 200, [[stroke([[20, 40], [180, 160]], 8), BLACK], [stroke([[20, 160], [180, 40]], 8), BLACK]]);
    const shapes = shapesOf(p, { mode: 'centreline' });
    expect(shapes).toHaveLength(4);
    const r = shapesToSketch(shapes, { x: 0, y: 0, scale: 0.5, height: 200 });
    const done = applyCommand(createDocument(), { type: 'importSketch', layerName: 'x', ...r });
    if (!done.ok) throw new Error(done.error);
    // Four arms: four loose ends and one shared point.
    expect(Object.keys(done.doc.sketch.points)).toHaveLength(5);
    const centre = Object.values(done.doc.sketch.points).find((q) => Math.hypot(q.x - 50, q.y - 50) < 0.5);
    expect(centre).toBeDefined();
  });
});

describe('merge closer than', () => {
  // A plate with one corner cut off by 5 pixels, a scrap beside it, and a pinhole.
  const plate = paint(200, 140, [
    [polygon([[20, 20], [175, 20], [180, 25], [180, 120], [20, 120]]), BLACK],
    [circle(60, 70, 3), [255, 255, 255]],
    [rect(188, 60, 194, 66), BLACK],
  ]);

  it('drops small shapes and fills small holes, and leaves the outline where it is', () => {
    const before = shapesOf(plate);
    expect(before).toHaveLength(3);
    expect(Math.max(...before.map((s) => s.pieces.length))).toBe(5);
    const [s, ...more] = shapesOf(plate, { merge: 10 });
    expect(more).toEqual([]);
    // Cutting the corner square moves the outline too far, so its two nodes stay.
    expect(s!.pieces).toHaveLength(5);
    expectNodes(s!.pieces, [[20, 20], [180, 120], [20, 120]], 0.2);
  });

  it('joins close nodes into the corner they belong to', () => {
    const line = (a: readonly [number, number], b: readonly [number, number]): Piece => ({ kind: 'line', a, b });
    const pts = [[0, 0], [98, 0], [99.2, 0.4], [100, 2], [100, 80], [0, 80]] as const;
    const [s] = mergeClose([{ closed: true, pieces: pts.map((p, i) => line(p, pts[(i + 1) % pts.length]!)) }], 5);
    expect(s!.pieces).toHaveLength(4);
    expectNodes(s!.pieces, [[0, 0], [100, 0], [100, 80], [0, 80]], 0.01);
  });

  it('keeps the width of thin lines', () => {
    const line = paint(200, 60, [[rect(20, 28, 180, 36), BLACK]]);
    const [s] = shapesOf(line, { merge: 12 });
    expect(kinds(s!.pieces)).toEqual(['line', 'line', 'line', 'line']);
    expectNodes(s!.pieces, [[20, 28], [180, 28], [180, 36], [20, 36]], 0.2);
  });

  it('gives a small patch of colour to what is around it', () => {
    const p = paint(200, 100, [[rect(20, 20, 180, 80), [200, 40, 40]], [rect(140, 40, 170, 70), [40, 60, 200]], [circle(60, 50, 4), [40, 60, 200]]]);
    expect(trace(p).layers.map((l) => l.shapes.length).sort()).toEqual([2, 3]);
    // Left: the red with one hole, and the blue in it.
    expect(trace(p, { merge: 12 }).layers.map((l) => l.shapes.length).sort()).toEqual([1, 2]);
  });

  it('keeps lines that meet joined', () => {
    const cross = paint(160, 160, [[stroke([[20, 80], [140, 80]], 6), BLACK], [stroke([[80, 20], [80, 140]], 6), BLACK]]);
    const strokes = shapesOf(cross, { mode: 'centreline', merge: 10 });
    expect(strokes).toHaveLength(shapesOf(cross, { mode: 'centreline' }).length);
    const tips = strokes.flatMap((s) => [s.pieces[0]!, s.pieces[s.pieces.length - 1]!]).flatMap((q) => (q.kind === 'circle' ? [] : [q.a, q.b]));
    expect(tips.filter((t) => Math.hypot(t[0] - 80, t[1] - 80) < 0.5).length).toBeGreaterThanOrEqual(strokes.length > 2 ? 4 : 0);
  });
});

describe('into the sketch', () => {
  it('adds closed shapes the right way up, on a layer per colour, as one step', () => {
    const p = paint(200, 160, [[roundRect(20, 20, 180, 100, 24), BLACK]]);
    const shapes = shapesOf(p);
    const r = shapesToSketch(shapes, { x: 10, y: 5, scale: 0.25, height: 160 });
    const doc = createDocument();
    const done = applyCommand(doc, { type: 'importLayers', layers: [{ name: 'a', color: '#112233', ...r }, { name: 'b', ...r }] });
    if (!done.ok) throw new Error(done.error);
    expect(done.doc.layers.map((l) => l.name)).toEqual(['a', 'b', 'Layer 1']);
    expect(done.doc.layers[0]!.color).toBe('#112233');
    expect(openShapeCount(done.doc, Object.keys(done.doc.sketch.curves))).toBe(0);
    const loops = findLoops(done.doc);
    expect(loops.length).toBeGreaterThan(0);
    const ys = loops[0]!.polygon.map((q) => q[1]);
    // Picture rows 20 to 100 of 160, from the top, at 0.25 mm and 5 mm up.
    expect(Math.min(...ys)).toBeCloseTo(5 + 60 * 0.25, 1);
    expect(Math.max(...ys)).toBeCloseTo(5 + 140 * 0.25, 1);
  });

  it('refuses an empty trace and leaves the job alone', () => {
    const doc = createDocument();
    const r = applyCommand(doc, { type: 'importLayers', layers: [] });
    expect(r.ok).toBe(false);
    expect(r.doc).toBe(doc);
  });
});

describe('dots per inch', () => {
  const png = (perMetre: number, unit: number) => {
    const b = new Uint8Array(8 + 25 + 21 + 12);
    const v = new DataView(b.buffer);
    v.setUint32(0, 0x89504e47);
    v.setUint32(8, 13);
    v.setUint32(33, 9);
    v.setUint32(37, 0x70485973);
    v.setUint32(41, perMetre);
    v.setUint32(45, perMetre);
    b[49] = unit;
    v.setUint32(58, 0x49444154);
    return b;
  };
  it('reads a PNG', () => {
    expect(dotsPerInch(png(11811, 1))).toBeCloseTo(300, 1);
    expect(dotsPerInch(png(1, 0))).toBeNull();
  });
  it('reads a JPEG, in inches or centimetres', () => {
    const jpeg = (unit: number, dots: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, unit, dots >> 8, dots & 255, 0, 0, 0, 0]);
    expect(dotsPerInch(jpeg(1, 200))).toBe(200);
    expect(dotsPerInch(jpeg(2, 118))).toBeCloseTo(299.7, 1);
  });
  it('gives nothing for other or cut-off files', () => {
    expect(dotsPerInch(new Uint8Array(3))).toBeNull();
    expect(dotsPerInch(Uint8Array.from([0xff, 0xd8, 0xff]))).toBeNull();
    expect(dotsPerInch(png(11811, 1).slice(0, 40))).toBeNull();
  });
});
