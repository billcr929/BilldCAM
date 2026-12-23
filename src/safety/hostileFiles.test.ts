// Files made to do harm: job files and drawings from somebody else must never
// freeze the app, blank it, or put a move in the G-code that isn't a toolpath's.

import { DOMParser } from 'linkedom';
import { expect, it } from 'vitest';
import { parseDocument, serializeDocument } from '../core/file';
import { exportGcode } from '../cam/export';
import { planCam } from '../cam/plan';
import { MACHINES } from '../cam/post';
import { IN, centredStock, coasterWayA, run } from '../cam/testJobs';
import { importDrawing } from '../import/toSketch';

(globalThis as { DOMParser?: unknown }).DOMParser ??= DOMParser;

type Raw = { toolpaths: Record<string, unknown>[]; stock: { safeZ: number; material: { tools: Record<string, unknown>[] } } };

/** The coaster job after somebody edited the file, as G-code for one machine. */
function gcode(edit: (raw: Raw) => void, machine = MACHINES[0]!) {
  const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
  const job = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const raw = JSON.parse(serializeDocument(job)) as Raw;
  edit(raw);
  const next = parseDocument(JSON.stringify(raw));
  return exportGcode(next, planCam(next), 'job', 'perBit', machine);
}

it.each([1e-9, 1e-4])('a pass depth of %s mm is refused, not worked out', (stepdown) => {
  expect(gcode((j) => (j.toolpaths[0]!.stepdown = stepdown))).toMatch(/Pass depth is too small/);
});

it('no G-code when rapid moves would run at the height of the wood', () => {
  expect(gcode((j) => (j.stock.safeZ = 1e-9))).toMatch(/Safe Z/);
});

it.each([
  ['rpm', 1e22],
  ['feed', 1e22],
  ['plunge', 1e22],
])('%s of %s is refused', (key, value) => {
  expect(gcode((j) => (j.toolpaths[0]![key] = value))).toMatch(/too high/);
});

it.each([-5, 2.5, 1e21])('tool number %s is refused', (number) => {
  expect(gcode((j) => j.stock.material.tools.forEach((t) => (t.number = number)))).toMatch(/tool number/);
});

it.each(MACHINES.map((m) => [m.id, m] as const))('names never add a line or a control character: %s', (_id, machine) => {
  const clean = gcode((j) => (j.toolpaths[0]!.name = 'A'), machine);
  const files = gcode((j) => (j.toolpaths[0]!.name = 'A)\nG0 Z-50\r\u2028G0 Z-51\u0085\v\f\u001a\0(M3'), machine);
  if (typeof files === 'string' || typeof clean === 'string') throw new Error(String(files));
  files.forEach((f, i) => {
    expect(f.text.split(/[\n\v\f\r\u0085\u2028\u2029]/)).toHaveLength(clean[i]!.text.split('\n').length);
    // eslint-disable-next-line no-control-regex
    expect(f.text).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  });
});

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="1in" viewBox="0 0 1 1">${body}</svg>`;

it('a drawing that repeats itself without end is refused', () => {
  const groups = ['<g id="a0"><path d="M0 0L1 1"/></g>'];
  for (let i = 1; i < 8; i++) groups.push(`<g id="a${i}">${`<use href="#a${i - 1}"/>`.repeat(20)}</g>`);
  expect(() => importDrawing(svg(groups.join('')), 'x.svg')).toThrow(/too many shapes/);
});

it('a long style sheet with no brackets is read at once', () => {
  const start = performance.now();
  importDrawing(svg(`<style>${'a'.repeat(1_000_000)}</style><path d="M0 0L1 1"/>`), 'x.svg');
  expect(performance.now() - start).toBeLessThan(2000);
});
