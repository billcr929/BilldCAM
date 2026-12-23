import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openSetup, pickTool, rightPanel, setup } from './ui';

// Several boards in one job: add one, cut each from its own setup, drag one, save them all.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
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
  stock: { size: { minX: number; minY: number } } | null;
  toolpaths: { name: string }[];
  boards?: { id: string; name: string; setup: { stock: { size: { minX: number; minY: number } }; toolpaths: unknown[] } | null }[];
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const boards = (page: Page) => cam(page).getByRole('list', { name: 'Stock list' });
async function type(page: Page, label: string, v: string) {
  const box = rightPanel(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
/** Show 24" across, from the first board's corner. */
const VIEW = { x0: -2, y0: -7, x1: 22, y1: 17 };
const fit = (page: Page) => page.evaluate((v) => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(v.x0 * 25.4, v.y0 * 25.4, v.x1 * 25.4, v.y1 * 25.4), VIEW);
async function spot(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min((box.width - 80) / 24, (box.height - 80) / 24);
  return [box.x + box.width / 2 + (x - (VIEW.x0 + VIEW.x1) / 2) * scale, box.y + box.height / 2 - (y - (VIEW.y0 + VIEW.y1) / 2) * scale] as const;
}
async function click(page: Page, x: number, y: number) {
  const [px, py] = await spot(page, x, y);
  await page.mouse.move(px, py);
  await page.mouse.click(px, py);
}
async function rect(page: Page, x0: number, y0: number, x1: number, y1: number) {
  await page.keyboard.press('r');
  await click(page, x0, y0);
  await click(page, x1, y1);
  await page.keyboard.press('Escape');
}
async function size(page: Page, w: string, l: string, t: string) {
  await type(page, 'Width', w);
  await type(page, 'Length', l);
  await type(page, 'Thickness', t);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await page.waitForTimeout(150);
  await fit(page);
}
/** Stock 1: 8 x 6 x 3/4. Stock 2: 6 x 6 x 1/4, beside it. */
async function twoBoards(page: Page) {
  await openSetup(page);
  await size(page, '8', '6', '0.75');
  await cam(page).getByRole('button', { name: 'Add stock' }).click();
  // The next board's size is the user's to enter too.
  for (const l of ['Width', 'Length', 'Thickness']) await expect(setup(page).getByRole('textbox', { name: l })).toHaveValue('');
  await expect(setup(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await type(page, 'Stock name', 'Bottom');
  await size(page, '6', '6', '0.25');
}
async function cutOut(page: Page, x: number, y: number) {
  await click(page, x, y);
  await cam(page).getByLabel('New toolpath').selectOption('profileOutside');
  await type(page, 'Cut depth', 'Stock.thickness');
}

test('two boards of different thickness, each with its own toolpaths and files', async ({ page }) => {
  await twoBoards(page);
  await expect(boards(page).getByRole('button', { name: /^Stock 1/ })).toContainText('8.000" × 6.000" × 0.750"');
  await expect(boards(page).getByRole('button', { name: /^Bottom/ })).toContainText('6.000" × 6.000" × 0.250"');
  await rect(page, 1, 1, 6, 4);
  await rect(page, 11, 1, 14, 4);

  // Bottom is open; its toolpath goes to it.
  await cutOut(page, 11, 2);
  for (const [l, v] of [['Spindle speed', '18000'], ['Feed rate', '60'], ['Plunge rate', '20'], ['Pass depth', '0.125']] as const) await type(page, l, v);
  await cam(page).getByRole('button', { name: 'Save to bit' }).click();
  // Shapes on the other board open that board, where the bit has the same numbers.
  await cutOut(page, 1, 2);
  await expect(boards(page).getByRole('button', { name: /^Stock 1/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  await expect(page.getByTestId('toolpath-0')).toContainText('Through (0.750")');
  await expect(page.getByTestId('toolpath-1')).toBeHidden();

  await boards(page).getByRole('button', { name: /^Bottom/ }).click();
  await expect(page.getByTestId('toolpath-0')).toContainText('Through (0.250")');

  const files: Record<string, string> = {};
  page.on('download', async (f) => (files[f.suggestedFilename()] = readFileSync((await f.path())!, 'utf8')));
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'One file per bit' }).click();
  await expect.poll(() => Object.keys(files)).toEqual(['job-bottom-1-1-4in-flat-end-mill.tap']);
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'All stock' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'One file per bit' }).click();
  await expect.poll(() => Object.keys(files).sort()).toContain('job-stock-1-1-1-4in-flat-end-mill.tap');
  const deepest = (t: string) => Math.min(...[...t.matchAll(/Z(-?[\d.]+)/g)].map((m) => Number(m[1])));
  expect(deepest(files['job-stock-1-1-1-4in-flat-end-mill.tap']!)).toBeCloseTo(-0.75, 3);
  expect(deepest(files['job-bottom-1-1-4in-flat-end-mill.tap']!)).toBeCloseTo(-0.25, 3);

  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();
});

test('a board’s name on the canvas opens it, and drags it with its parts', async ({ page }) => {
  await twoBoards(page);
  await rect(page, 11, 1, 14, 4);
  await cutOut(page, 11, 2);
  const name = async (x: number, y: number) => {
    const [px, py] = await spot(page, x, y);
    return [px + 8, py - 10] as const;
  };
  await page.mouse.click(...(await name(0, 6)));
  expect((await getDoc(page)).boards!.find((b) => b.setup === null)!.name).toBe('Stock 1');

  // Drag Bottom under Stock 1.
  const [fx, fy] = await name(10, 6);
  const [tx, ty] = await name(0, -0.5);
  await page.mouse.move(fx, fy);
  await page.mouse.down();
  await page.mouse.move((fx + tx) / 2, (fy + ty) / 2);
  await page.mouse.move(tx, ty);
  await page.mouse.up();
  const d = await getDoc(page);
  const box = d.boards!.find((b) => b.name === 'Bottom')!.setup!.stock.size;
  expect(box.minX / 25.4).toBeCloseTo(0, 1);
  expect(box.minY / 25.4).toBeCloseTo(-6.5, 1);
  await page.mouse.click(...(await name(0, -0.5)));
  await expect(page.getByTestId('toolpath-0')).not.toContainText('isn’t on this stock');
  await page.keyboard.press('Control+z');
  const back = (await getDoc(page)).boards!.find((b) => b.name === 'Bottom')!;
  expect(back.setup?.stock.size.minX ?? (await getDoc(page)).stock!.size.minX).toBeCloseTo(254, 6);

  // Dropped on another board, it stays where it was.
  await page.mouse.move(fx, fy);
  await page.mouse.down();
  await page.mouse.move(fx - 60, fy);
  await page.mouse.move(fx - 120, fy);
  await page.mouse.up();
  await expect(page.getByText('It would overlap Stock 1')).toBeVisible();
});

test('growing a board pushes the next one aside; Remove and New job leave nothing behind', async ({ page }) => {
  await twoBoards(page);
  await boards(page).getByRole('button', { name: /^Stock 1/ }).click();
  await boards(page).getByRole('button', { name: 'Edit' }).click();
  await type(page, 'Width', '20');
  await setup(page).getByRole('button', { name: 'OK' }).click();
  expect((await getDoc(page)).boards!.find((b) => b.name === 'Bottom')!.setup!.stock.size.minX / 25.4).toBeCloseTo(22, 6);
  await page.keyboard.press('Control+z');
  expect((await getDoc(page)).boards!.find((b) => b.name === 'Bottom')!.setup!.stock.size.minX / 25.4).toBeCloseTo(10, 6);

  await boards(page).getByRole('button', { name: 'Edit' }).click();
  await setup(page).getByRole('button', { name: 'Remove' }).click();
  await expect(boards(page).getByRole('listitem')).toHaveCount(1);
  await expect(boards(page)).toContainText('Bottom');

  page.on('dialog', (d) => void d.accept());
  await page.getByRole('menuitem', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: /^New/ }).click();
  await expect(boards(page)).toBeHidden();
  expect((await getDoc(page)).boards).toBeUndefined();
});

test('nesting more sheets on a board pushes the next one along; Split makes each sheet a board', async ({ page }) => {
  await twoBoards(page);
  await rect(page, 1, 1, 6, 4);
  await rect(page, 11, 1, 14, 4);
  await cutOut(page, 11, 2);
  await cutOut(page, 1, 2);
  // Nothing picked: only Stock 1's part is nested.
  await click(page, 4, 9);
  await pickTool(page, 'Nest');
  const nest = page.getByRole('group', { name: 'Nest' });
  await expect(page.getByTestId('nest-part-1')).toBeHidden();
  await nest.getByLabel('Quantity of Shape', { exact: true }).fill('5');
  await nest.getByLabel('Quantity of Shape', { exact: true }).press('Enter');
  await expect(nest.getByRole('status', { name: 'Layout' })).toContainText('5 parts · 3 sheets');
  await nest.getByRole('button', { name: 'OK' }).click();
  await expect(boards(page).getByRole('button', { name: /^Stock 1/ })).toContainText('3 sheets');
  // Three 8" sheets 2" apart, then 2" more.
  expect((await getDoc(page)).boards!.find((b) => b.name === 'Bottom')!.setup!.stock.size.minX / 25.4).toBeCloseTo(30, 6);
  await cam(page).getByRole('button', { name: 'Split' }).click();
  await expect(boards(page).getByRole('listitem')).toHaveCount(4);
  await expect(page.getByTestId('toolpath-0')).toContainText('Profile outside 1');
  await boards(page).getByRole('button', { name: /^Bottom/ }).click();
  await expect(cam(page).getByText('isn’t on this stock')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect((await getDoc(page)).boards!.find((b) => b.name === 'Bottom')!.setup?.stock.size.minX).toBeCloseTo(254, 6);
});

test('undoing the only stock while adding another leaves a first stock to set up', async ({ page }) => {
  await openSetup(page);
  await size(page, '8', '6', '0.75');
  await cam(page).getByRole('button', { name: 'Add stock' }).click();
  await expect(setup(page).getByRole('textbox', { name: 'Stock name' })).toHaveValue('Stock 2');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await getDoc(page)).stock).toBeNull();
  await size(page, '6', '6', '0.25');
  const doc = await getDoc(page);
  expect(doc.stock).not.toBeNull();
  expect(doc.boards ?? []).toHaveLength(0);
});
