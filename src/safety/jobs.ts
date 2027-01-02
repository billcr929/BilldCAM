// Made-up jobs: random parts, pockets, holes, stock, bits and settings, put
// into the app with the same commands the screen uses. Each job also carries
// what the finished wood should look like, worked out here from the shapes.

import { applyCommand, type Command } from '../core/commands';
import { createDocument, type BilldDocument, type Material, type Stock, type Tool, type Toolpath } from '../core/model';
import { findLoops } from '../core/regions';
import { planCam } from '../cam/plan';
import type { FileMode } from '../cam/post';
import { Rand, circle, randomShape, type Shape } from './shapes';

export interface Cut {
  /** The step that made it; empty for a part's outline. */
  readonly stepId: string;
  /** Loop key of the shape it was drawn with. */
  readonly key: string;
  /** mm from the edge of the area: below zero inside. */
  readonly edge: (x: number, y: number) => number;
  /** Model height of its floor; -Infinity when it goes through. */
  readonly floor: number;
  /** For a round hole a bit's own size: that bit. */
  readonly bit?: Tool;
}

export interface Job {
  readonly seed: number;
  readonly doc: BilldDocument;
  readonly mode: FileMode;
  readonly partTop: number;
  readonly parts: readonly { readonly key: string; readonly edge: Shape['edge']; readonly outline: Shape['outline'] }[];
  readonly cuts: readonly Cut[];
  /** What it is, for reports. */
  readonly notes: readonly string[];
}

export function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(`${cmd.type}: ${r.error}`);
    doc = r.doc;
  }
  return doc;
}

/** Draw a shape and find the loop it made. */
export function draw(doc: BilldDocument, s: Shape): { doc: BilldDocument; key: string } {
  const before = new Set(findLoops(doc, true).map((l) => l.key));
  const next = run(doc, s.add);
  const made = findLoops(next, true).filter((l) => !before.has(l.key));
  if (made.length !== 1) throw new Error(`${s.what} made ${made.length} loops`);
  return { doc: next, key: made[0]!.key };
}

/** `inner` sits inside `area` with at least `wall` between their edges. */
const fits = (inner: Shape, area: (x: number, y: number) => number, wall: number) => inner.outline.every(([x, y]) => area(x, y) < -wall);

function randomBits(r: Rand): Tool[] {
  const sizes = [1.5875, 3, 3.175, 6, 6.35, 6.35, 9.525, 12.7];
  return Array.from({ length: 3 }, (_, i) => ({ id: `b${i}`, name: `Bit ${i + 1}`, type: 'flat' as const, diameter: r.pick(sizes), flutes: 2, number: i + 1 }));
}

/** `drill`: also put in round holes the size of one of the bits, in the part and in its pockets, cut with that bit. */
export function makeJob(seed: number, { drill = false } = {}): Job {
  const r = new Rand(seed * 7919 + 13);
  const notes: string[] = [];
  let doc = createDocument(r.chance(0.6) ? 'in' : 'mm');
  const height = r.num(4, 30);
  const bits = randomBits(r);

  // Parts.
  const size = r.num(35, 130);
  const shapes = [randomShape(r, 0, 0, size)];
  if (r.chance(0.25)) {
    const right = Math.max(...shapes[0]!.outline.map((p) => p[0]));
    for (let k = 0; k < 20; k++) {
      const s = randomShape(r, right + r.num(size * 0.3, size * 0.8), 0, size * 0.8);
      const apart = Math.min(...s.outline.map(([x, y]) => shapes[0]!.edge(x, y)), ...shapes[0]!.outline.map(([x, y]) => s.edge(x, y)));
      if (apart > (1.5)) {
        shapes.push(s);
        notes.push(`two parts ${apart.toFixed(1)} mm apart`);
        break;
      }
    }
  }
  const parts: { key: string; edge: Shape['edge']; outline: Shape['outline'] }[] = [];
  const steps: Command[] = [];
  const cuts: Cut[] = [];
  // Its own numbers, so the rest of the job comes out the same with and without.
  const own = new Rand(seed * 104729 + 7);
  const cutKeys: { bit?: Tool; key: string; holes: string[]; depth: number | null; edge: Shape['edge']; floor: number }[] = [];
  for (const s of shapes) {
    const d = draw(doc, s);
    doc = d.doc;
    parts.push({ key: d.key, edge: s.edge, outline: s.outline });
    steps.push({ type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: d.key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: height } });
    notes.push(`part: ${s.what}, ${height.toFixed(1)} thick`);
    // Pockets and holes in it, none overlapping, some with an island or a deeper pocket inside.
    const placed: Shape[] = [];
    for (let k = r.int(0, 3); k > 0; k--) {
      for (let tries = 0; tries < 25; tries++) {
        const [px, py] = r.pick(s.outline);
        const [qx, qy] = r.pick(s.outline);
        const p = randomShape(r, (px + qx) / 2, (py + qy) / 2, r.num(size * 0.12, size * 0.7));
        if (!fits(p, s.edge, 1)) continue;
        if (placed.some((o) => p.outline.some(([x, y]) => o.edge(x, y) < 1) || o.outline.some(([x, y]) => p.edge(x, y) < 1))) continue;
        placed.push(p);
        const a = draw(doc, p);
        doc = a.doc;
        const through = r.chance(0.3);
        const depth = through ? null : r.num(0.5, height * 0.6);
        const floor = depth === null ? -Infinity : height - depth;
        const inner = r.chance(0.4) ? randomShape(r, (px + qx) / 2, (py + qy) / 2, r.num(size * 0.08, size * 0.35)) : null;
        const me = { key: a.key, holes: [] as string[], depth, edge: p.edge, floor };
        cutKeys.push(me);
        notes.push(`${through ? 'hole' : `pocket ${depth!.toFixed(1)} deep`}: ${p.what}`);
        if (inner && !through && fits(inner, p.edge, 1)) {
          const b = draw(doc, inner);
          doc = b.doc;
          if (r.chance(0.5)) {
            me.holes.push(b.key);
            me.edge = (x, y) => Math.max(p.edge(x, y), -inner.edge(x, y));
            notes.push(`  island: ${inner.what}`);
          } else {
            const more = r.num(0.5, height * 0.3);
            cutKeys.push({ key: b.key, holes: [], depth: more, edge: inner.edge, floor: floor - more });
            notes.push(`  ${more.toFixed(1)} deeper inside: ${inner.what}`);
          }
        }
        break;
      }
    }
    const plain = cutKeys.filter((c) => c.depth !== null && !c.holes.length);
    for (let k = drill ? own.int(1, 5) : 0; k > 0; k--) {
      for (let tries = 0; tries < 40; tries++) {
        const bit = own.pick(bits);
        const [px, py] = own.pick(s.outline);
        const [qx, qy] = own.pick(s.outline);
        const t = own.num(0.2, 0.8);
        // The size typed is seldom exactly the bit's: rounding, or metric against inches.
        const hole = circle(px + (qx - px) * t, py + (qy - py) * t, bit.diameter / 2 + own.pick([0, 0, 0.005, -0.005, 0.01]));
        if (!fits(hole, s.edge, 1)) continue;
        // In a pocket's floor, or clear of everything.
        const under = plain.find((c) => fits(hole, c.edge, 1));
        if (cutKeys.some((c) => c !== under && hole.outline.some(([x, y]) => c.edge(x, y) < 1))) continue;
        const top = under ? under.floor : height;
        const depth = own.chance(0.5) ? null : own.num(0.3, top * 0.8);
        // A pocket goes round a hole right through its floor, so wood too narrow for its bit stays between that hole and the wall.
        if (under && depth === null && !fits(hole, under.edge, 1 + Math.max(...bits.map((b) => b.diameter)))) continue;
        const a = draw(doc, hole);
        doc = a.doc;
        cutKeys.push({ bit, key: a.key, holes: [], depth, edge: hole.edge, floor: depth === null ? -Infinity : top - depth });
        notes.push(`${hole.what} for a ${bit.diameter} bit, ${depth === null ? 'through' : `${depth.toFixed(1)} deep`}${under ? ', in a pocket' : ''}`);
        break;
      }
    }
  }
  doc = run(doc, ...steps);
  for (const c of cutKeys) {
    doc = run(doc, {
      type: 'addStep',
      kind: 'cut',
      profiles: [c.holes.length ? { kind: 'area', key: c.key, holes: c.holes } : { kind: 'shape', key: c.key }],
      start: { kind: 'top' },
      go: c.depth === null ? { kind: 'through' } : { kind: 'distance', d: c.depth },
    });
    cuts.push({ stepId: doc.steps[doc.steps.length - 1]!.id, key: c.key, edge: c.edge, floor: c.floor, ...(c.bit ? { bit: c.bit } : {}) });
  }

  // Stock, bits and numbers.
  const all = shapes.flatMap((s) => s.outline);
  // Sometimes room for the bit all round, sometimes a block barely bigger than the part.
  const m = r.chance(0.7) ? () => r.num(18, 40) : () => r.num(0, 18);
  const thick = r.chance(0.35) ? height + r.num(0.2, 10) : null;
  const rate = () => {
    const feed = r.num(400, 5000);
    return { rpm: r.int(80, 240) * 100, feed, plunge: r.num(0.1, 1) * feed, stepdown: r.num(0.5, 8), stepover: r.num(0.08, 0.9) };
  };
  const material: Material = {
    id: 'made-up',
    name: 'Made up',
    pocketTool: r.pick(bits).id,
    profileTool: r.pick(bits).id,
    tools: bits,
    cuts: bits.map((b) => ({ toolId: b.id, ...rate() })),
    tabWidth: r.num(2, 12),
    tabHeight: r.num(0.5, 6),
  };
  const anchor = () => r.pick([0, 0.5, 1] as const);
  const stock: Stock = {
    size: {
      kind: 'box',
      minX: Math.min(...all.map((p) => p[0])) - m(),
      minY: Math.min(...all.map((p) => p[1])) - m(),
      maxX: Math.max(...all.map((p) => p[0])) + m(),
      maxY: Math.max(...all.map((p) => p[1])) + m(),
    },
    thickness: thick === null ? { kind: 'model' } : { kind: 'custom', t: thick },
    modelAt: r.pick(['top', 'bottom'] as const),
    zZero: r.pick(['top', 'bottom'] as const),
    xyZero: r.chance(0.8) ? { kind: 'anchor', fx: anchor(), fy: anchor() } : { kind: 'xy', x: r.num(-50, 50), y: r.num(-50, 50) },
    safeZ: r.num(1.5, 15),
    material,
  };
  doc = run(doc, { type: 'setStock', stock });
  if (thick !== null) notes.push(`stock ${thick.toFixed(1)} thick, model at the ${stock.modelAt}`);

  // Take what smart CAM suggests, then change things as a user might.
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  for (const t of doc.toolpaths) {
    const patch: Record<string, unknown> = {};
    if (r.chance(0.3)) patch.toolId = r.pick(bits).id;
    if (r.chance(0.4)) patch.direction = 'conventional';
    if (r.chance(0.3)) Object.assign(patch, rate());
    if (t.op !== 'pocket' && r.chance(0.5)) patch.tabs = r.int(0, 8);
    if (t.op === 'profileInside' && r.chance(0.3)) Object.assign(patch, { op: 'pocket', tabs: 0 });
    if (r.chance(0.35)) patch.sideFinish = { passes: r.int(1, 3), step: r.num(0.05, 0.6), reverse: r.chance(0.5), ...(r.chance(0.4) ? { depth: r.num(1, 12) } : {}), ...(r.chance(0.5) ? { feed: r.num(300, 5000) } : {}), ...(r.chance(0.3) ? { repeat: true } : {}) };
    if ((patch.op ?? t.op) === 'pocket' && r.chance(0.35)) patch.bottomFinish = { passes: r.int(1, 3), leave: r.num(0, 1.5), ...(r.chance(0.6) ? { stepover: r.num(0.08, 0.6) } : {}) };
    if (r.chance(0.2)) patch.singleDepth = true;
    // Ramps and arcs come with PR 12; without it these two are ignored.
    if (r.chance(0.2)) patch.plungeStraight = true;
    else if (r.chance(0.4)) patch.rampAngle = r.num(0.5, 45);
    if (r.chance(0.08)) patch.enabled = false;
    const hole = cuts.find((c) => c.bit && t.key.split(/[^\w]/).includes(c.stepId));
    if (hole) patch.toolId = hole.bit!.id;
    if (Object.keys(patch).length) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: patch as Partial<Toolpath> });
  }
  // Tabs of their own size, at picked spots, and cuts that go on into the spoilboard or stop a hair short.
  for (const row of planCam(doc).rows) {
    const t = row.toolpath!;
    if (row.error || !row.through || !row.region || row.depth === null) continue;
    const patch: Record<string, unknown> = {};
    if (r.chance(0.35)) patch.cutDepth = row.depth + (t.op !== 'profileOutside' || r.chance(0.8) ? r.num(0.05, 5) : -0.1);
    if (t.tabs > 0) {
      if (r.chance(0.3)) patch.tabWidth = r.num(2, 12);
      if (r.chance(0.3)) patch.tabHeight = r.num(0.5, 6);
      if (r.chance(0.4)) patch.tabShape = r.pick(['angled', 'domed'] as const);
      if (r.chance(0.35)) {
        const line = r.pick(row.region).map((p) => ({ x: p.x / 1000, y: p.y / 1000 }));
        const apart = 3 * (12 + row.tool!.diameter);
        const spots: { x: number; y: number }[] = [];
        for (let k = 0; k < 12 && spots.length < t.tabs; k++) {
          const i = r.int(0, line.length - 1);
          const [a, b, t] = [line[i]!, line[(i + 1) % line.length]!, r.num(0.2, 0.8)];
          const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
          if (spots.every((q) => Math.hypot(p.x - q.x, p.y - q.y) > apart)) spots.push(p);
        }
        Object.assign(patch, { tabs: spots.length, tabPoints: spots });
        notes.push(`${t.name}: ${spots.length} picked tabs`);
      }
    }
    if (Object.keys(patch).length) doc = run(doc, { type: 'updateToolpath', id: t.id, patch: patch as Partial<Toolpath> });
  }
  if (cutKeys.length && r.chance(0.35)) {
    // One made by hand on a picked shape, cutting no deeper than the pocket there.
    const c = r.pick(cutKeys);
    const box = planCam(doc).stock;
    if (typeof box !== 'string') {
      const total = c.floor === -Infinity ? box.top - box.bottom : box.top - c.floor;
      const start = r.chance(0.3) ? 0 : r.num(0, total * 0.6);
      const op = c.holes.length ? 'profileInside' : r.pick(['pocket', 'profileInside'] as const);
      const shapes = [c.key, ...c.holes];
      // Sometimes with one that cuts the wood above its start, ticked or not.
      if (start > 0.1 && r.chance(0.5)) doc = run(doc, { type: 'addToolpath', toolpath: { name: 'Above', op: c.holes.length ? op : 'pocket', toolId: r.pick(bits).id, direction: 'climb', tabs: 0, enabled: r.chance(0.5), shapes, cutDepth: start } });
      const finish = {
        ...(r.chance(0.3) ? { sideFinish: { passes: r.int(1, 2), step: r.num(0.05, 0.6), reverse: r.chance(0.5) } } : {}),
        ...(op === 'pocket' && r.chance(0.3) ? { bottomFinish: { passes: r.int(1, 2), leave: r.num(0, 1.5) } } : {}),
      };
      doc = run(doc, {
        type: 'addToolpath',
        toolpath: { name: 'By hand', op, toolId: c.bit?.id ?? r.pick(bits).id, direction: 'climb', tabs: 0, enabled: true, shapes, startDepth: start, cutDepth: total - start, ...finish },
      });
      notes.push(`hand-made toolpath starting ${start.toFixed(1)} down`);
    }
  }
  // Drag some to another place in the cutting order.
  if (doc.toolpaths.length > 1 && r.chance(0.3)) {
    const t = r.pick(doc.toolpaths);
    doc = run(doc, { type: 'moveToolpath', id: t.id, to: r.int(0, doc.toolpaths.length - 1) });
    notes.push(`moved ${t.name}`);
  }
  // Told to turn tabs off (a hole the bit's size is drilled), the user does.
  for (const row of planCam(doc).rows) {
    if (!row.error?.endsWith('Turn tabs off.')) continue;
    notes.push(`tabs off: ${row.spec.name}`);
    doc = run(doc, { type: 'updateToolpath', id: row.toolpath!.id, patch: { tabs: 0, tabPoints: undefined } });
  }
  // A toolpath the app refuses (bit too big, say) can't be saved, so drop it as the user would.
  for (const row of planCam(doc).rows) {
    if (!row.error) continue;
    notes.push(`refused: ${row.spec.name}: ${row.error}`);
    doc = run(doc, { type: 'deleteToolpath', id: row.toolpath!.id });
  }
  return { seed, doc, mode: r.pick(['single', 'single', 'perBit', 'perBit', 'perTool', 'perToolpath'] as const), partTop: height, parts, cuts, notes };
}
