import { describe, expect, it } from 'vitest';
import { chooseGrid, fitBox, homeCamera, pan, screenToWorld, worldToScreen, zoomAt } from './camera2d';

const size = { width: 800, height: 600 };
const cam = { cx: 10, cy: 20, scale: 4 };

describe('2D camera', () => {
  it('puts the camera centre in the middle of the screen, Y up', () => {
    expect(worldToScreen(cam, size, 10, 20)).toEqual([400, 300]);
    expect(worldToScreen(cam, size, 11, 21)).toEqual([404, 296]);
  });

  it('screenToWorld undoes worldToScreen', () => {
    const [sx, sy] = worldToScreen(cam, size, 3.5, -7.25);
    const [x, y] = screenToWorld(cam, size, sx, sy);
    expect(x).toBeCloseTo(3.5);
    expect(y).toBeCloseTo(-7.25);
  });

  it('pans with the mouse: dragging right moves the drawing right', () => {
    const moved = pan(cam, 40, 0);
    expect(worldToScreen(moved, size, 10, 20)[0]).toBeCloseTo(440);
  });

  it('zooms about the cursor', () => {
    const before = screenToWorld(cam, size, 123, 456);
    const z = zoomAt(cam, size, 123, 456, 2.5);
    expect(z.scale).toBeCloseTo(10);
    const after = screenToWorld(z, size, 123, 456);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it('limits zoom', () => {
    expect(zoomAt(cam, size, 0, 0, 1e9).scale).toBe(400);
    expect(zoomAt(cam, size, 0, 0, 1e-9).scale).toBe(0.02);
  });

  it('fits a box inside the margins', () => {
    const f = fitBox(size, 0, 0, 100, 50, 40);
    expect(f.cx).toBe(50);
    expect(f.cy).toBe(25);
    expect(f.scale).toBeCloseTo(7.2); // (800-80)/100
  });

  it('home view puts the origin in the middle and shows 12" across', () => {
    const h = homeCamera(size, 'in');
    expect(worldToScreen(h, size, 0, 0)).toEqual([size.width / 2, size.height / 2]);
    const [, top] = worldToScreen(h, size, 0, 6 * 25.4);
    expect(top).toBeCloseTo(40);
  });
});

describe('grid', () => {
  it('uses inch fractions in inches', () => {
    // 4 px/mm: 1/8" = 12.7 px is the first step >= 12 px
    expect(chooseGrid(4, 'in').minor).toBeCloseTo(25.4 / 8);
    expect(chooseGrid(4, 'in').major).toBeCloseTo(25.4);
  });

  it('uses 1-2-5 steps in mm', () => {
    expect(chooseGrid(4, 'mm')).toEqual({ minor: 5, major: 50 });
    expect(chooseGrid(1, 'mm')).toEqual({ minor: 20, major: 100 });
  });

  it('keeps minor lines at least the minimum apart at any zoom', () => {
    for (const units of ['in', 'mm'] as const) {
      for (let scale = 0.05; scale < 400; scale *= 1.3) {
        const g = chooseGrid(scale, units);
        expect(g.minor * scale).toBeGreaterThanOrEqual(12);
        const ratio = g.major / g.minor;
        expect(Math.abs(ratio - Math.round(ratio))).toBeLessThan(1e-6);
        expect(ratio).toBeGreaterThanOrEqual(3.99);
      }
    }
  });
});
