import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { binaryStl, reliefMesh } from '../src/cam/relief/testMeshes';
import { openSetup, rightPanel, setup } from './ui';

// 3D carving: import an STL, place it on the stock, rough it, finish it, simulate, save G-code.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
});

test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const side = (page: Page) => page.getByRole('complementary', { name: 'Side panel' });
type Doc = { reliefs?: { x: number; y: number; size: number[]; angle: number; up: string }[]; toolpaths: { op: string; name: string }[] };
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
/** For looking at by eye: SHOTS=folder npx playwright test relief */
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

async function type(page: Page, label: string, v: string) {
  const box = rightPanel(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
async function board(page: Page, thickness = '0.75') {
  await openSetup(page);
  for (const [l, v] of [['Width', '4'], ['Length', '4'], ['Thickness', thickness]] as const) await type(page, l, v);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('stock-summary')).toBeVisible();
}
/** A flower 3" across and 0.4" high, in mm. */
const flower = () =>
  Buffer.from(
    binaryStl(
      reliefMesh(76.2, 76.2, 120, 120, (x, y) => {
        const [r, a] = [Math.hypot(x, y) / 38.1, Math.atan2(y, x)];
        const petal = Math.max(0, 1 - (r / (0.6 + 0.35 * Math.abs(Math.cos(2.5 * a)))) ** 3);
        return 2 + 5.5 * petal * (0.45 + 0.55 * r) + 2.6 * Math.max(0, 1 - (r / 0.28) ** 2);
      }),
    ),
  );
async function importStl(page: Page, buffer: Buffer, name = 'Flower.stl') {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import STL…' }).click();
  await (await chooser).setFiles({ name, mimeType: 'model/stl', buffer });
}
/** Give a bit its four sizes in the bit library. */
async function measure(page: Page, bit: RegExp, sizes: Record<string, string>) {
  await cam(page).getByRole('button', { name: 'Bit library' }).click();
  const lib = page.getByRole('dialog');
  await lib.getByRole('button', { name: bit }).click();
  for (const [l, v] of Object.entries(sizes)) {
    const box = lib.getByRole('textbox', { name: l, exact: true });
    await box.fill(v);
    await box.press('Enter');
  }
  await shot(page, 'bits');
  await lib.getByRole('button', { name: 'OK' }).click();
}
const LONG = { 'Cutting length': '1', 'Shank diameter': '0.25', 'Stick-out': '1.5', 'Collet nut diameter': '1.5' };

test('imports, places, roughs, finishes, simulates and saves a 3D carving', async ({ page }) => {
  test.setTimeout(120_000);
  await board(page);
  await importStl(page, flower());
  const dialog = page.getByRole('dialog', { name: 'Import Flower' });
  await expect(dialog.getByTestId('stl-size')).toHaveText(/^3\.000" × 3\.000" × 0\.\d+"$/);
  await shot(page, 'import');
  await dialog.getByRole('button', { name: 'Import' }).click();
  await expect(side(page).getByRole('group', { name: 'Flower settings' })).toBeVisible();
  const [r] = (await getDoc(page)).reliefs!;
  expect([r!.x, r!.y]).toEqual([50.8, 50.8]);
  await page.waitForTimeout(150);
  await shot(page, 'placed');

  await measure(page, /1\/4" Flat/, LONG);
  await measure(page, /1\/8" Ball/, LONG);
  await cam(page).getByLabel('New toolpath').selectOption('relief3dRough');
  await expect(page.getByTestId('toolpath-0').locator('.tp-sub').first()).toContainText(/\d:\d\d/, { timeout: 30_000 });
  await shot(page, 'rough');
  await cam(page).getByLabel('New toolpath').selectOption('relief3dFinish');
  await expect(page.getByTestId('toolpath-1').locator('.tp-sub').first()).toContainText(/\d:\d\d/, { timeout: 60_000 });
  await expect(cam(page).getByTestId('ridge')).toHaveText('0.0003" high');
  await shot(page, 'finish');
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await page.waitForTimeout(200);
  await shot(page, 'paths3d');

  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(cam(page).getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 60_000 });
  await expect(cam(page).getByRole('alert')).toHaveCount(0);
  await page.waitForTimeout(300);
  await shot(page, 'simulated');

  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'One file, tool changes' }).click();
  const text = readFileSync((await (await download).path())!, 'utf8');
  expect(text.match(/^T\d+ ?M0?6|M0?6 ?T\d+/gm)?.length ?? 0).toBeGreaterThan(0);
  expect(text.length).toBeGreaterThan(100_000);
});

test('sizes and turns a model, and drags it on the stock', async ({ page }) => {
  await importStl(page, flower());
  await page.getByRole('dialog').getByLabel('Side up').selectOption('y');
  await expect(page.getByTestId('stl-size')).toHaveText(/^3\.000" × 0\.\d+" × 3\.000"$/);
  await page.getByRole('dialog').getByLabel('Side up').selectOption('z');
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  const form = side(page).getByRole('group', { name: 'Flower settings' });
  const set = async (label: string, v: string) => {
    await form.getByLabel(label, { exact: true }).fill(v);
    await form.getByLabel(label, { exact: true }).press('Enter');
  };
  await set('Model width', '1.5');
  let r = (await getDoc(page)).reliefs![0]!;
  expect(r.size[1]).toBeCloseTo(38.1, 3);
  await form.getByLabel('Keep proportions').uncheck();
  await set('Model height', '0.25');
  r = (await getDoc(page)).reliefs![0]!;
  expect(r.size[0]).toBeCloseTo(38.1, 3);
  expect(r.size[2]).toBeCloseTo(6.35, 3);
  await set('Rotation', '30');
  await page.getByRole('button', { name: 'Home view' }).click();
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 4 });
  await page.mouse.up();
  const moved = (await getDoc(page)).reliefs![0]!;
  expect(moved.x).toBeGreaterThan(4);
  expect(Math.abs(moved.y)).toBeLessThan(3);
  await page.getByTestId('view-2d').press('Control+z');
  expect((await getDoc(page)).reliefs![0]!.x).toBe(0);
  // Clicking away lets go of it; Delete then leaves it alone.
  await page.mouse.click(box.x + 20, box.y + box.height - 40);
  await expect(form).toHaveCount(0);
});

test('says what a bit is missing, and when its shank or collet nut would hit', async ({ page }) => {
  test.setTimeout(60_000);
  await board(page, '1.5');
  await importStl(page, flower());
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await side(page).getByLabel('Keep proportions').uncheck();
  await side(page).getByLabel('Model height').fill('1.25');
  await side(page).getByLabel('Model height').press('Enter');
  await measure(page, /1\/4" Flat/, { ...LONG, 'Cutting length': '1.5', 'Stick-out': '1.75' });
  await cam(page).getByLabel('New toolpath').selectOption('relief3dRough');
  await cam(page).getByLabel('New toolpath').selectOption('relief3dFinish');
  await expect(page.getByTestId('toolpath-1').locator('.tp-error')).toHaveText(/^Enter cutting length, shank diameter, stick-out, collet nut diameter for/);
  await expect(cam(page).getByRole('button', { name: 'Save G-code' })).toBeDisabled();
  await measure(page, /1\/8" Ball/, { ...LONG, 'Cutting length': '0.5', 'Stick-out': '0.75' });
  await expect(page.getByTestId('toolpath-1').locator('.tp-error')).toHaveText(/The collet nut would hit the wood\. .* has to stick out 1\.\d+"/, { timeout: 40_000 });
  await expect(cam(page).getByRole('button', { name: 'Save G-code' })).toBeDisabled();
});

test('refuses a file that is not an STL', async ({ page }) => {
  await importStl(page, Buffer.from('not a model at all'), 'notes.stl');
  await expect(page.locator('.toast')).toBeVisible();
  expect((await getDoc(page)).reliefs).toBeUndefined();
});
