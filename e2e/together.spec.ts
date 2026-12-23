import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { binaryStl, dome } from '../src/cam/relief/testMeshes';

// One job that uses everything at once: variables, a pattern, wood left on the
// sides, an inlay, lettering cleared and V-carved on a second stock, and a 3D
// model on a third. Then saved, opened again and cut from every stock.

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

interface Doc {
  sketch: { curves: Record<string, { kind: string }> };
  reliefs?: object[];
  inlays?: object[];
  texts?: object[];
  boards?: { name: string }[];
}
interface Billd {
  fitView(...b: number[]): void;
  getDocument(): Doc;
}
type W = { billdcam: Billd };
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as W).billdcam.getDocument());
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const setup = (page: Page) => page.getByRole('group', { name: 'Stock setup' });
const stocks = (page: Page) => cam(page).getByRole('list', { name: 'Stock list' });
const open = (page: Page, name: RegExp) => stocks(page).getByRole('button', { name }).click();
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
async function type(page: Page, label: string, v: string) {
  const box = cam(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
/** Click at inches from a stock's corner, with 12" x 12" from `left` in view. */
async function click(page: Page, left: number, x: number, y: number) {
  await page.evaluate((v) => (window as unknown as W).billdcam.fitView((v - 1) * 25.4, -2 * 25.4, (v + 11) * 25.4, 10 * 25.4), left);
  await page.waitForTimeout(50);
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min((box.width - 80) / 12, (box.height - 80) / 12);
  const [px, py] = [box.x + box.width / 2 + (x - 5) * scale, box.y + box.height / 2 - (y - 4) * scale];
  await page.mouse.move(px, py);
  await page.mouse.click(px, py);
}
async function rect(page: Page, left: number, x0: number, y0: number, x1: number, y1: number) {
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Rectangle', exact: true }).click();
  await click(page, left, x0, y0);
  await click(page, left, x1, y1);
  await page.keyboard.press('Escape');
}
async function size(page: Page, w: string, l: string, t: string) {
  await type(page, 'Width', w);
  await type(page, 'Length', l);
  await type(page, 'Thickness', t);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await page.waitForTimeout(150);
}
async function addVariable(page: Page, name: string, value: string) {
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
}
async function gcode(page: Page) {
  const files: Record<string, string> = {};
  const keep = async (f: import('@playwright/test').Download) => void (files[f.suggestedFilename()] = readFileSync((await f.path())!, 'utf8'));
  page.on('download', keep);
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'All stock' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'One file, tool changes' }).click();
  await expect.poll(() => Object.keys(files).length, { timeout: 30_000 }).toBe(4);
  page.off('download', keep);
  return files;
}
const LONG = { 'Cutting length': '1', 'Shank diameter': '0.25', 'Stick-out': '1.5', 'Collet nut diameter': '1.5' };

test('a job with everything in it: made, changed, saved, opened again and cut', async ({ page }) => {
  test.setTimeout(180_000);
  const noErrors = () => expect(cam(page).locator('.tp-error')).toHaveCount(0);
  await addVariable(page, 'thick', '0.75');
  await addVariable(page, 'deep', '0.25');
  await addVariable(page, 'skin', '0.02');
  await size(page, '10', '8', 'thick');

  // Stock 1: a row of pockets from one drawn, and an inlay.
  await rect(page, 0, 1, 1, 2, 2);
  await click(page, 0, 1.5, 1.5);
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Pattern' }).click();
  const bar = page.getByRole('group', { name: 'Pattern' });
  await bar.getByLabel('Columns').fill('3');
  await bar.getByLabel('Column spacing').fill('2.5');
  await bar.getByRole('button', { name: 'OK' }).click();
  await expect.poll(async () => Object.keys((await getDoc(page)).sketch.curves).length).toBe(12);
  await page.keyboard.press('Escape');
  await click(page, 0, 1.5, 1.5);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await type(page, 'Cut depth', 'deep');
  await type(page, 'Material to leave on sides', 'skin');
  await noErrors();
  await shot(page, '1-pattern');
  await rect(page, 0, 2, 4, 6, 6);
  await page.keyboard.press('Escape');
  await cam(page).getByLabel('New toolpath').selectOption('inlay');
  await click(page, 0, 4, 5);
  await page.getByRole('group', { name: 'Inlay', exact: true }).getByRole('button', { name: 'OK' }).click();
  await noErrors();
  await shot(page, '2-inlay');

  // Another stock, with lettering.
  await cam(page).getByRole('button', { name: 'Add stock' }).click();
  await type(page, 'Stock name', 'Sign');
  await size(page, '10', '8', 'thick');
  const at = async (name: string) =>
    page.evaluate((n) => {
      const d = (window as unknown as { billdcam: { getDocument(): { stock: { size: { minX: number } }; boards: { name: string; setup: { stock: { size: { minX: number } } } | null }[] } } }).billdcam.getDocument();
      const b = d.boards.find((x) => x.name === n)!;
      return (b.setup?.stock ?? d.stock).size.minX / 25.4;
    }, name);
  const sign = await at('Sign');
  await page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Text', exact: true }).click();
  const text = page.getByRole('complementary', { name: 'Text' });
  await page.getByTestId('font-file').setInputFiles('node_modules/@expo-google-fonts/roboto-slab/700Bold/RobotoSlab_700Bold.ttf');
  await text.getByRole('textbox', { name: 'Text', exact: true }).fill('SHOP');
  await text.getByLabel('Letter height').fill('2');
  await click(page, sign, 5, 4);
  await text.getByRole('button', { name: 'OK' }).click();
  await cam(page).getByLabel('New toolpath').selectOption('vcarve');
  await type(page, 'Flat depth', 'deep / 2');
  await cam(page).getByRole('checkbox', { name: 'Clear with end mill' }).check();
  await shot(page, '3-sign');
  await noErrors();

  // And one with a 3D model.
  await cam(page).getByRole('button', { name: 'Add stock' }).click();
  await type(page, 'Stock name', 'Dome');
  await size(page, '6', '6', '0.75');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Import STL…' }).click();
  await (await chooser).setFiles({ name: 'Bump.stl', mimeType: 'model/stl', buffer: Buffer.from(binaryStl(dome(25, 9))) });
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await cam(page).getByRole('button', { name: 'Bit library' }).click();
  for (const bit of [/1\/4" Flat/, /1\/4" Ball/]) {
    await page.getByRole('dialog').getByRole('button', { name: bit }).click();
    for (const [l, v] of Object.entries(LONG)) {
      const box = page.getByRole('dialog').getByRole('textbox', { name: l, exact: true });
      await box.fill(v);
      await box.press('Enter');
    }
  }
  await page.getByRole('dialog').getByRole('button', { name: 'OK' }).click();
  await cam(page).getByLabel('New toolpath').selectOption('relief3dRough');
  await expect(page.getByTestId('toolpath-0').locator('.tp-sub').first()).toContainText(/\d:\d\d/, { timeout: 30_000 });
  await noErrors();
  await shot(page, '4-dome');

  // One variable changes the pockets, both the sign's toolpaths, and all the thicknesses that use it.
  const list = page.getByRole('list', { name: 'Variables' });
  for (const [name, v] of [['thick', '1'], ['deep', '0.3']] as const) {
    await list.getByLabel(name, { exact: true }).fill(v);
    await list.getByLabel(name, { exact: true }).press('Enter');
  }
  await expect(stocks(page)).toContainText('10.000" × 8.000" × 1.000"');
  await open(page, /^Sign/);
  await noErrors();
  await expect(page.getByTestId('toolpath-1')).toContainText('0.150"');
  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(cam(page).getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(300);
  await shot(page, '5-sign-3d');
  await cam(page).getByRole('button', { name: 'Stop' }).click();
  await open(page, /^Stock 1/);
  await noErrors();
  await expect(page.getByTestId('toolpath-0')).toContainText('0.300"');
  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(cam(page).getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(300);
  await shot(page, '6-stock1-3d');
  await cam(page).getByRole('button', { name: 'Stop' }).click();
  await open(page, /^Dome/);
  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(cam(page).getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(300);
  await shot(page, '7-dome-3d');
  await cam(page).getByRole('button', { name: 'Stop' }).click();

  const before = await gcode(page);
  const doc = await getDoc(page);
  expect(doc.boards!.map((b) => b.name)).toEqual(['Stock 1', 'Inlay 1 plug', 'Sign', 'Dome']);
  const [saved] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  const path = (await saved.path())!;
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('billdcam.autosave')).length)).toBe(0);

  await page.reload();
  await expect(page.getByTestId('view-2d')).toBeVisible();
  const files = page.waitForEvent('filechooser');
  await page.keyboard.press('Control+o');
  await (await files).setFiles({ name: 'job.billd', mimeType: 'application/json', buffer: readFileSync(path) });
  await expect.poll(() => getDoc(page)).toEqual(doc);
  // Nothing in the file was left out.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('toolpath-0').locator('.tp-sub').first()).toContainText(/\d:\d\d/, { timeout: 30_000 });
  await noErrors();
  await shot(page, '8-opened');
  expect(await gcode(page)).toEqual(before);
});
