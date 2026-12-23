import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Straight from the drawing: set up stock, draw, make toolpaths, save G-code. Nothing is extruded.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await fit(page);
});

test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

const fit = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-6 * 25.4, -6 * 25.4, 6 * 25.4, 6 * 25.4));
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const setup = (page: Page) => page.getByRole('group', { name: 'Stock setup' });
type Doc = { steps: unknown[]; stock: unknown; toolpaths: { op: string; shapes: string[] }[] };
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;

async function clickAt(page: Page, xIn: number, yIn: number, button: 'left' | 'right' = 'left') {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min((box.width - 80) / 12, (box.height - 80) / 12);
  const [x, y] = [box.x + box.width / 2 + xIn * scale, box.y + box.height / 2 - yIn * scale];
  await page.mouse.move(x, y);
  await page.mouse.click(x, y, { button });
}
async function type(page: Page, label: string, v: string) {
  const box = cam(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
async function numbers(page: Page) {
  for (const [l, v] of [['Spindle speed', '18000'], ['Feed rate', '60'], ['Plunge rate', '20'], ['Pass depth', '0.125'], ['Stepover', '40']] as const) await type(page, l, v);
}
/** A 5" board, 1/2" thick, round 0,0. */
async function board(page: Page) {
  await type(page, 'Width', '5');
  await type(page, 'Length', '5');
  await type(page, 'Thickness', '0.5');
  await type(page, 'Left X', '-2.5');
  await type(page, 'Front Y', '-2.5');
  await setup(page).getByRole('button', { name: 'Centre' }).click();
  await setup(page).getByRole('button', { name: 'OK' }).click();
  // With nothing drawn, OK zooms to the board a moment later; let it, then set the known view.
  await page.waitForTimeout(150);
  await fit(page);
}
async function circle(page: Page, diameter: string) {
  await page.keyboard.press('c');
  await clickAt(page, 0, 0);
  await page.getByLabel('Diameter').fill(diameter);
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('Escape');
}

test('a new job opens on stock setup with empty sizes', async ({ page }) => {
  for (const l of ['Width', 'Length', 'Thickness']) await expect(setup(page).getByRole('textbox', { name: l })).toHaveValue('');
  await expect(setup(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await expect(setup(page).locator('.form-error')).toHaveCount(0);
  await type(page, 'Width', '24');
  await type(page, 'Length', '12');
  await expect(setup(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await type(page, 'Thickness', '0.75');
  expect((await getDoc(page)).stock).toBeNull();
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('stock-summary')).toContainText('24.000" × 12.000" × 0.750"');
});

test('cuts the coaster from its two circles, same G-code as the built one', async ({ page }) => {
  await board(page);
  await circle(page, '4');
  await circle(page, '3.25');

  // Selected shapes go straight into the toolpath.
  await clickAt(page, 1.625, 0);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await expect(cam(page).getByText('1 shape', { exact: true })).toBeVisible();
  await expect(cam(page).getByText('Enter the cut depth')).toBeVisible();
  await type(page, 'Cut depth', '0.2');
  await numbers(page);
  await cam(page).getByRole('button', { name: 'Save to bit' }).click();

  // The same from the right-click menu.
  await clickAt(page, 2, 0, 'right');
  await page.getByRole('menuitem', { name: 'Profile outside toolpath…' }).click();
  await expect(cam(page).getByLabel('Toolpath name')).toHaveValue('Profile outside 1');
  await type(page, 'Cut depth', 'Stock.thickness');
  await cam(page).getByLabel('Tabs', { exact: true }).click();
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  expect((await getDoc(page)).steps).toEqual([]);

  const [download] = await Promise.all([page.waitForEvent('download'), cam(page).getByRole('button', { name: 'Save G-code' }).click()]);
  // Only the names differ.
  const moves = (t: string) => t.split('\n').filter((l) => !l.includes('(')).join('\n');
  expect(moves(readFileSync((await download.path())!, 'utf8'))).toBe(moves(readFileSync('src/cam/golden/coaster-inch.tap', 'utf8')));
  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();
});

test('one side of a rectangle stands for the whole shape; a ring keeps its middle', async ({ page }) => {
  await board(page);
  await page.keyboard.press('r');
  await clickAt(page, -2, -2);
  await clickAt(page, 2, 2);
  await page.keyboard.press('Escape');
  await circle(page, '2');
  await clickAt(page, 2, 0.6);
  await page.getByRole('menuitem', { name: 'CAM' }).click();
  await page.getByRole('menuitem', { name: 'Profile outside…' }).click();
  await clickAt(page, -1.6, -1.6, 'right');
  await page.getByRole('menuitem', { name: 'Pocket toolpath…' }).click();
  const doc = await getDoc(page);
  expect(doc.toolpaths.map((t) => [t.op, t.shapes.length])).toEqual([['pocket', 2], ['profileOutside', 1]]);
});

test('building instead: Extrude puts the empty stock setup away', async ({ page }) => {
  await circle(page, '4');
  await expect(setup(page)).toBeVisible();
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await expect(setup(page)).toHaveCount(0);
  await page.getByRole('group', { name: 'Build' }).getByRole('button', { name: 'OK' }).click();
  // Stock then comes from the model, as before.
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await expect(setup(page).getByText('Circle 4.000" × 4.000"')).toBeVisible();
  await expect(setup(page).getByRole('button', { name: 'Model' })).toHaveAttribute('aria-pressed', 'true');
});

test('a toolpath with no stock asks for the stock', async ({ page }) => {
  await circle(page, '4');
  await setup(page).getByRole('button', { name: 'Cancel' }).click();
  await clickAt(page, 2, 0, 'right');
  await page.getByRole('menuitem', { name: 'Pocket toolpath…' }).click();
  await expect(page.getByRole('status')).toHaveText('Set up stock first');
  await expect(setup(page).getByText('Circle 4.000" × 4.000"')).toBeVisible();
  await expect(setup(page).getByRole('textbox', { name: 'Thickness' })).toHaveValue('');
});
