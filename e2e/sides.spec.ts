import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openSetup, rightPanel, setup } from './ui';

// Cutting the side of a part: pick the side, draw on it, cut it from its own setup.

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  VIEW = { x0: -2, y0: -7, x1: 22, y1: 17 };
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
});
test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

interface Doc {
  stock: { endAt?: { x: number }; size: { kind: string; w: number; l: number; h: number; x: number; y: number } };
  steps: { name: string }[];
  boards?: { name: string; setup: unknown }[];
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const list = (page: Page) => cam(page).getByRole('list', { name: 'Stock list' });
async function type(page: Page, label: string, v: string) {
  const box = rightPanel(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
let VIEW = { x0: -2, y0: -7, x1: 22, y1: 17 };
const fit = (page: Page) => page.evaluate((v) => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(v.x0 * 25.4, v.y0 * 25.4, v.x1 * 25.4, v.y1 * 25.4), VIEW);
async function click(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min((box.width - 80) / (VIEW.x1 - VIEW.x0), (box.height - 80) / (VIEW.y1 - VIEW.y0));
  const [px, py] = [box.x + box.width / 2 + (x - (VIEW.x0 + VIEW.x1) / 2) * scale, box.y + box.height / 2 - (y - (VIEW.y0 + VIEW.y1) / 2) * scale];
  await page.mouse.move(px, py);
  await page.mouse.click(px, py);
}
async function rect(page: Page, x0: number, y0: number, x1: number, y1: number) {
  await page.keyboard.press('r');
  await click(page, x0, y0);
  await click(page, x1, y1);
  await page.keyboard.press('Escape');
}
async function build(page: Page, kind: 'Extrude' | 'Cut', at: readonly [number, number], d: string) {
  await click(page, ...at);
  await page.getByRole('button', { name: kind, exact: true }).click();
  const bar = page.getByRole('group', { name: 'Build' });
  await bar.getByLabel('Distance').fill(d);
  await bar.getByLabel('Distance').press('Enter');
  await expect(bar).toBeHidden();
}

/** A 6 x 3 x 3/4 board. */
async function part(page: Page) {
  await openSetup(page);
  await type(page, 'Width (X)', '8');
  await type(page, 'Depth (Y)', '6');
  await type(page, 'Thickness', '0.75');
  await setup(page).getByRole('button', { name: 'Go to', exact: true }).click();
  await type(page, 'End X', '1');
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await page.waitForTimeout(150);
  await fit(page);
  await rect(page, 1, 1, 7, 4);
  await build(page, 'Extrude', [2, 2], '0.75');
}

test('a side of a part gets its own stock, toolpaths and G-code', async ({ page }) => {
  await part(page);
  await cam(page).getByRole('button', { name: 'Add side' }).click();
  await expect(setup(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await click(page, 4, 1.1);
  await expect(setup(page).getByRole('textbox', { name: 'Stock name' })).toHaveValue('Extrude1 side');
  await expect(setup(page).getByRole('textbox', { name: 'Width (X)' })).toHaveValue('6.000');
  await expect(setup(page).getByRole('textbox', { name: 'Depth (Y)' })).toHaveValue('0.750');
  await setup(page).getByRole('button', { name: 'Y', exact: true }).click();
  await expect(setup(page).getByRole('textbox', { name: 'Width (X)' })).toHaveValue('0.750');
  await setup(page).getByRole('button', { name: 'X', exact: true }).click();
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(list(page).getByRole('button', { name: /^Extrude1 side/ })).toContainText('6.000" × 0.750" × 3.000"');
  await page.waitForTimeout(150);
  const { x, y } = (await getDoc(page)).stock.size;
  VIEW = { x0: x / 25.4 + 1, y0: y / 25.4 - 1.6, x1: x / 25.4 + 5, y1: y / 25.4 + 2.4 };
  await fit(page);

  // A mortise in the edge.
  await rect(page, x / 25.4 + 2, y / 25.4 + 0.125, x / 25.4 + 4, y / 25.4 + 0.625);
  await build(page, 'Cut', [x / 25.4 + 3, y / 25.4 + 0.375], '1');
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK', exact: true }).click();
  await expect(page.getByTestId('toolpath-0')).toContainText('1.000"');

  const files: Record<string, string> = {};
  page.on('download', async (f) => (files[f.suggestedFilename()] = readFileSync((await f.path())!, 'utf8')));
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'One file per bit' }).click();
  await expect.poll(() => Object.keys(files)).toEqual(['job-extrude1-side-1-1-4in-flat-end-mill.tap']);
  const zs = [...files['job-extrude1-side-1-1-4in-flat-end-mill.tap']!.matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1]));
  expect(Math.min(...zs)).toBeCloseTo(-1, 3);

  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  const sim = page.getByRole('region', { name: 'Simulator' });
  await expect(sim.getByRole('group', { name: 'Simulation' })).toContainText('Pocket1');
  await expect(sim.getByRole('list', { name: 'Problems' })).toHaveCount(0);
  await sim.getByRole('button', { name: 'Close' }).click();
});

test('the side follows the part, and goes away with undo', async ({ page }) => {
  await part(page);
  await page.getByRole('menuitem', { name: 'CAM' }).click();
  await page.getByRole('menuitem', { name: 'Add part side…' }).click();
  await click(page, 6.9, 2.5);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(list(page).getByRole('button', { name: /^Extrude1 side/ })).toContainText('3.000" × 0.750" × 6.000"');
  // The end position comes along from the first stock.
  expect((await getDoc(page)).stock.endAt?.x).toBeCloseTo(25.4, 6);
  await page.keyboard.press('Control+z');
  await expect(list(page).getByRole('button', { name: /^Extrude1 side/ })).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(list(page).getByRole('button', { name: /^Extrude1 side/ })).toHaveCount(1);
  await page.getByRole('list', { name: 'Features' }).getByText('Extrude1').dblclick();
  const bar = page.getByRole('group', { name: 'Build' });
  await bar.getByLabel('Distance').fill('0.5');
  await bar.getByLabel('Distance').press('Enter');
  await expect(list(page).getByRole('button', { name: /^Extrude1 side/ })).toContainText('3.000" × 0.500" × 6.000"');
});
