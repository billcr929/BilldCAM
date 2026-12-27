// The other ways to draw each shape: same shapes as the plain tools make, from other clicks.

import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { circleThrough, dist, type Vec } from '../core/geometry';
import { createDocument, type BilldDocument, type Dimension } from '../core/model';
import { resolveCurve, type ResolvedCurve } from '../core/sketchQuery';
import { loadSolver } from '../core/solver';
import { deepFreeze } from '../core/store';
import { SHAPE_MODES, modeClicks, modeCommand, modeFields, modeOf, modePick, modePreview, modeReadout, modeSizes, modeValues, type ModePick, type ShapeMode } from './shapeModes';
import type { DrawTool, FieldValues, ToolOptions } from './tools';

beforeAll(() => loadSolver());

const with_ = (tool: DrawTool, mode: ShapeMode, sides = 6): ToolOptions => ({ sides, modes: { [tool]: mode } });
const start = deepFreeze(createDocument('mm'));

/** Clicks towards each place in turn, with what is typed before each click after the first. */
function draw(tool: DrawTool, opts: ToolOptions, clicks: Vec[], typed: FieldValues[] = []): BilldDocument | string {
  const picks: ModePick[] = [{ p: clicks[0]! }];
  for (let i = 1; i < clicks.length; i++) {
    const t = typed[i - 1] ?? {};
    const p = Object.keys(t).length ? modePick(tool, opts, picks.map((k) => k.p), clicks[i]!, t) : { p: clicks[i]! };
    if (!p) return 'no pick';
    picks.push(p);
  }
  expect(picks).toHaveLength(modeClicks(tool, opts));
  const cmd = modeCommand(tool, opts, picks);
  if (typeof cmd === 'string') return cmd;
  const r = applyCommand(start, { ...cmd, sizes: modeSizes(tool, opts, picks.map((k) => k.p), Object.assign({}, ...typed), {}, 5) });
  return r.ok ? deepFreeze(r.doc) : r.error;
}
const shape = (d: BilldDocument | string): ResolvedCurve[] => {
  if (typeof d === 'string') throw new Error(d);
  return Object.values(d.sketch.curves).map((c) => resolveCurve(d.sketch, c));
};
const corners = (d: BilldDocument | string) => shape(d).map((c) => (c.kind === 'line' ? c.a : ([NaN, NaN] as Vec)));
const dims = (d: BilldDocument | string) => (typeof d === 'string' ? [] : Object.values(d.constraints).filter((c): c is Dimension => 'value' in c).map((c) => [c.kind, c.value]));
const near = (a: readonly Vec[], b: readonly Vec[]) => {
  expect(a).toHaveLength(b.length);
  for (const p of b) expect(Math.min(...a.map((q) => dist(p, q))), `${p}`).toBeLessThan(1e-6);
};

it('starts on the way each tool always had', () => {
  expect((['rect', 'circle', 'arc', 'poly', 'line', 'curve'] as const).map((t) => modeOf(t, { sides: 6 }))).toEqual(['corner', 'center', 'p3', 'corner', undefined, undefined]);
  expect(modeOf('rect', { sides: 6, modes: { rect: 'gone' } })).toBe('corner');
});

describe('rectangle', () => {
  it('from the center, whichever way the second click goes', () => {
    for (const p of [[14, 7], [6, 7], [6, 3], [14, 3]] as Vec[]) near(corners(draw('rect', with_('rect', 'center'), [[10, 5], p])), [[6, 3], [14, 3], [14, 7], [6, 7]]);
  });
  it('from the center with typed sizes, which are whole widths and are kept', () => {
    const d = draw('rect', with_('rect', 'center'), [[10, 5], [3, 1]], [{ width: 20, height: 8 }]);
    near(corners(d), [[0, 1], [20, 1], [20, 9], [0, 9]]);
    expect(dims(d)).toEqual([['distance', 20], ['distance', 8]]);
  });
  it('from three points, to either side', () => {
    near(corners(draw('rect', with_('rect', 'p3'), [[0, 0], [30, 40], [-34, 38]])), [[0, 0], [30, 40], [-10, 70], [-40, 30]]);
    near(corners(draw('rect', with_('rect', 'p3'), [[0, 0], [10, 0], [3, -4]])), [[0, 0], [10, 0], [10, -4], [0, -4]]);
  });
  it('from three points with typed sizes, on a slant', () => {
    const d = draw('rect', with_('rect', 'p3'), [[5, 5], [50, 9], [0, 90]], [{ width: 40, angle: 30 }, { height: 10 }]);
    const c = corners(d);
    expect(dist(c[0]!, c[1]!)).toBeCloseTo(40, 6);
    expect(dist(c[1]!, c[2]!)).toBeCloseTo(10, 6);
    expect(Math.atan2(c[1]![1] - c[0]![1], c[1]![0] - c[0]![0])).toBeCloseTo(Math.PI / 6, 6);
    expect(dims(d)).toEqual([['distance', 40], ['distance', 10], ['angle', 30]]);
  });
  it('refuses one with no height', () => {
    expect(draw('rect', with_('rect', 'p3'), [[0, 0], [10, 0], [20, 0]])).toBe('Rectangle has no width or height');
  });
});

describe('circle', () => {
  it('across two points', () => {
    expect(shape(draw('circle', with_('circle', 'p2'), [[0, 0], [6, 8]]))).toMatchObject([{ kind: 'circle', center: [3, 4], r: 5 }]);
    const d = draw('circle', with_('circle', 'p2'), [[0, 0], [6, 8]], [{ diameter: 20 }]);
    expect(shape(d)).toMatchObject([{ kind: 'circle', center: [6, 8], r: 10 }]);
    expect(dims(d)).toEqual([['diameter', 20]]);
  });
  it('through three points', () => {
    const [c] = shape(draw('circle', with_('circle', 'p3'), [[10, 0], [0, 10], [-10, 0]]));
    expect(c?.kind === 'circle' && [c.r, ...c.center].map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([10, 0, 0]);
    expect(draw('circle', with_('circle', 'p3'), [[0, 0], [5, 5], [9, 9]])).toBe('The points are in a line');
  });
});

describe('arc from its center', () => {
  const arc = (d: BilldDocument | string) => {
    const [c] = shape(d);
    if (c?.kind !== 'arc') throw new Error('not an arc');
    return { sweep: (c.sweep * 180) / Math.PI, start: c.start, end: c.end, r: c.r };
  };
  it('goes round the side the last click is on, onto the circle', () => {
    const up = arc(draw('arc', with_('arc', 'center'), [[0, 0], [10, 0], [0, 25]]));
    expect(up.sweep).toBeCloseTo(90, 6);
    near([up.start, up.end], [[10, 0], [0, 10]]);
    const down = arc(draw('arc', with_('arc', 'center'), [[0, 0], [10, 0], [0, -3]]));
    expect(down.sweep).toBeCloseTo(90, 6);
    near([down.start], [[0, -10]]);
  });
  it('with a typed radius and angle, also past half a turn', () => {
    for (const angle of [45, 180, 270]) for (const y of [5, -5]) {
      const d = draw('arc', with_('arc', 'center'), [[0, 0], [3, 0], [1, y]], [{ radius: 12 }, { angle }]);
      const a = arc(d);
      expect(a.sweep, `${angle} ${y}`).toBeCloseTo(angle, 5);
      expect(a.r).toBeCloseTo(12, 6);
      expect(dims(d)).toEqual([['radius', 12]]);
    }
    expect(draw('arc', with_('arc', 'center'), [[0, 0], [3, 0], [1, 1]], [{}, { angle: 360 }])).toBe('no pick');
  });
});

describe('polygon', () => {
  it('to the middle of a side', () => {
    near(corners(draw('poly', with_('poly', 'side', 4), [[0, 0], [5, 0]])), [[5, 5], [-5, 5], [-5, -5], [5, -5]]);
  });
  it('from one side, on its left', () => {
    near(corners(draw('poly', with_('poly', 'edge', 4), [[0, 0], [10, 0]])), [[0, 0], [10, 0], [10, 10], [0, 10]]);
    const c = corners(draw('poly', with_('poly', 'edge', 5), [[1, 2], [3, 9]], [{ length: 7 }]));
    for (let i = 0; i < 5; i++) expect(dist(c[i]!, c[(i + 1) % 5]!)).toBeCloseTo(7, 6);
  });
});

it('joins the points it is clicked on', () => {
  const point = { p: [0, 0] as Vec, pointId: 'P1' };
  const other = { p: [10, 0] as Vec, pointId: 'P2' };
  const ids = (tool: DrawTool, mode: ShapeMode, ...picks: ModePick[]) => {
    const cmd = modeCommand(tool, with_(tool, mode), picks);
    return typeof cmd === 'string' ? cmd : cmd.points.flatMap((p) => ('id' in p ? [p.id] : []));
  };
  expect(ids('rect', 'p3', point, other, { p: [3, 4] })).toEqual(['P1', 'P2']);
  expect(ids('rect', 'center', { p: [-5, -5] }, other)).toEqual(['P2']);
  expect(ids('poly', 'edge', point, other)).toEqual(['P1', 'P2']);
  expect(ids('arc', 'center', point, other, { p: [0, 4] })).toEqual(['P1', 'P2']);
});

it('shows each shape while drawing just as it is then made', () => {
  const clicks: Vec[] = [[2, 3], [12, 8], [4, 15]];
  for (const tool of ['rect', 'circle', 'arc', 'poly'] as const) for (const [mode] of SHAPE_MODES[tool]) {
    const opts = with_(tool, mode);
    const n = modeClicks(tool, opts);
    const picks = clicks.slice(0, n - 1).map((p) => ({ p }));
    const cursor = { p: clicks[n - 1]! };
    const seen = modePreview(tool, opts, picks, cursor);
    const made = shape(draw(tool, opts, clicks.slice(0, n)));
    for (const c of made) {
      const same = seen.some((s) => {
        if (c.kind === 'line') return s.kind === 'line' && ((dist(s.a, c.a) < 1e-6 && dist(s.b, c.b) < 1e-6) || (dist(s.a, c.b) < 1e-6 && dist(s.b, c.a) < 1e-6));
        if (c.kind === 'circle') return s.kind === 'circle' && dist(s.center, c.center) < 1e-6 && Math.abs(s.r - c.r) < 1e-6;
        if (c.kind !== 'arc' || s.kind !== 'arc3') return false;
        const round = circleThrough(s.start, s.end, s.through)!;
        return dist(round.center, c.center) < 1e-6 && Math.min(dist(s.start, c.start), dist(s.start, c.end)) < 1e-6 && Math.min(dist(s.end, c.start), dist(s.end, c.end)) < 1e-6;
      });
      expect(same, `${tool} ${mode}`).toBe(true);
    }
    expect(modeReadout(tool, opts, picks, cursor, 'mm'), `${tool} ${mode}`).not.toMatch(/NaN|^$/);
    // The boxes and the hints in them go together.
    for (let k = 1; k < n; k++) for (const f of modeFields(tool, opts, k)) expect(modeValues(tool, opts, clicks.slice(0, k), clicks[k]!)[f.key], `${tool} ${mode} ${f.key}`).toBeGreaterThan(0);
  }
});
