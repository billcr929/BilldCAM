import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openSetup, setup } from './ui';

// Faults found in the 12-22 bug hunt, as they showed on screen.

let errors: string[] = [];

type Doc = {
  units: string;
  sketch: { curves: Record<string, unknown> };
  steps: { name: string; go: { d: number } }[];
  stock: { safeZ: number; size: { kind: string }; material: { tools: { name: string }[] } } | null;
  toolpaths: { name: string; shapes?: string[]; tabs: number }[];
};
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const build = (page: Page) => page.getByRole('group', { name: 'Build' });
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });

async function ready(page: Page) {
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-6 * 25.4, -6 * 25.4, 6 * 25.4, 6 * 25.4));
}

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await ready(page);
});
test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

async function clickAt(page: Page, xIn: number, yIn: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min(box.width - 80, box.height - 80) / (12 * 25.4);
  const [x, y] = [box.x + box.width / 2 + xIn * 25.4 * scale, box.y + box.height / 2 - yIn * 25.4 * scale];
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}

async function circle(page: Page, x: number, r: number) {
  await page.keyboard.press('c');
  await clickAt(page, x, 0);
  await clickAt(page, x + r, 0);
  await page.keyboard.press('Escape');
}

/** A 4" disc, picked and extruded, with stock set up. */
async function disc(page: Page) {
  await circle(page, 0, 2);
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByRole('button', { name: 'OK' }).click();
  await openSetup(page);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('stock-summary')).toBeVisible();
}

/** Press Ctrl+S and read the job it saved. */
async function save(page: Page): Promise<Doc> {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), page.keyboard.press('Control+s')]);
  return JSON.parse(readFileSync((await d.path())!, 'utf8')) as Doc;
}

test('Ctrl+S saves from inside a number box, with what was typed in it', async ({ page }) => {
  await disc(page);
  await cam(page).getByLabel('New toolpath').selectOption('profileOutside');
  await clickAt(page, 0, 0);
  await page.keyboard.press('Escape');
  await cam(page).getByLabel('Tabs', { exact: true }).click();
  // After a checkbox too.
  expect((await save(page)).toolpaths[0]!.tabs).toBe(4);
  await cam(page).getByLabel('Number of tabs').fill('6');
  expect((await save(page)).toolpaths[0]!.tabs).toBe(6);
  await expect(page.getByText('Saved job.billd')).toBeVisible();
  await expect(cam(page).getByLabel('Number of tabs')).toBeFocused();
});

test('Delete and letters in a dropdown leave the drawing alone', async ({ page }) => {
  await disc(page);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await clickAt(page, 0, 0);
  await page.keyboard.press('Escape');
  await clickAt(page, 2, 0);
  await expect(page.getByText('1 selected')).toBeVisible();
  const box = cam(page).getByLabel('Bit', { exact: true });
  await box.focus();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(1);
  await page.keyboard.press('c');
  await expect(page.getByText('1 selected')).toBeVisible();
});

test('closing the window with unsaved work asks first', async ({ page }) => {
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.accept();
  });
  await page.reload();
  expect(asked).toEqual([]);
  await ready(page);
  await circle(page, 0, 2);
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('switching units keeps the size typed in the Extrude bar', async ({ page }) => {
  await circle(page, 0, 2);
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByLabel('Distance').fill('0.125');
  await page.getByRole('button', { name: 'mm', exact: true }).click();
  await expect(build(page).getByLabel('Distance')).toHaveValue('3.17');
  await build(page).getByRole('button', { name: 'OK' }).click();
  // The box is rounded; the size isn't.
  expect((await getDoc(page)).steps[0]!.go.d).toBeCloseTo(3.175, 9);
});

test('opening a feature and pressing OK changes nothing', async ({ page }) => {
  await circle(page, 0, 2);
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByLabel('Distance').fill('18mm');
  await build(page).getByRole('button', { name: 'OK' }).click();
  await page.getByText('Extrude1', { exact: true }).dblclick();
  await expect(build(page).getByLabel('Distance')).toHaveValue('0.709');
  await build(page).getByRole('button', { name: 'OK' }).click();
  expect((await getDoc(page)).steps[0]!.go.d).toBe(18);
});

test('the offset distance follows the units', async ({ page }) => {
  await circle(page, 0, 2);
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Offset', exact: true }).click();
  const bar = page.getByRole('group', { name: 'Offset' });
  await bar.getByLabel('Distance').fill('0.5');
  await page.getByRole('button', { name: 'mm', exact: true }).click();
  await expect(bar.getByLabel('Distance')).toHaveValue('12.70');
});

test('a new job forgets what was picked in the old one', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await disc(page);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await expect(cam(page).getByTestId('tp-pending')).toBeVisible();
  await page.getByRole('menuitem', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: 'New' }).click();
  expect((await getDoc(page)).stock).toBeNull();
  await disc(page);
  await expect(cam(page).getByTestId('tp-pending')).toHaveCount(0);
  await expect(cam(page).getByRole('button', { name: 'Pick shapes' })).toHaveCount(0);
  await clickAt(page, 2, 0);
  await expect(page.getByText('1 selected')).toBeVisible();
});

test('Esc or a drawing tool ends picking shapes', async ({ page }) => {
  await disc(page);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  // Esc before any shape is clicked: no toolpath at all.
  await expect(cam(page).getByTestId('tp-pending')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cam(page).getByTestId('tp-pending')).toHaveCount(0);
  expect((await getDoc(page)).toolpaths).toHaveLength(0);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await clickAt(page, 0, 0);
  const pick = cam(page).getByRole('button', { name: 'Pick shapes' });
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await circle(page, -4, 1);
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  const doc = await getDoc(page);
  expect(Object.keys(doc.sketch.curves)).toHaveLength(2);
  expect(doc.toolpaths[0]!.shapes).toHaveLength(1);
});

test('stock covers both parts, and a toolpath off the stock says so', async ({ page }) => {
  await circle(page, -3, 1);
  await circle(page, 3, 1.5);
  await page.keyboard.press('Control+a');
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByRole('button', { name: 'OK' }).click();
  await openSetup(page);
  await expect(setup(page).getByLabel('Width (X)')).toHaveValue('9.500');
  await setup(page).getByLabel('Width (X)').fill('5');
  await setup(page).getByLabel('Width (X)').press('Enter');
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await expect(cam(page).getByText('Extrude1 outline')).toHaveCount(1);
  await expect(cam(page).getByText('Part of it is outside the stock')).toBeVisible();
});

test('keys leave the drawing alone behind a small dialog, and Esc closes it', async ({ page }) => {
  await circle(page, 0, 2);
  await clickAt(page, 2, 0);
  await page.getByRole('menuitem', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: 'About BilldCAM' }).click();
  const about = page.getByRole('dialog');
  await expect(about).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+z');
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(about).toHaveCount(0);
  await page.keyboard.press('Delete');
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(0);
});

test('Delete leaves the shapes alone during stock setup', async ({ page }) => {
  await circle(page, 0, 2);
  await clickAt(page, 2, 0);
  await openSetup(page);
  await page.getByTestId('view-2d').focus();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('status')).toHaveText('Stock setup is still open');
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(1);
});

test('tabs can go at picked spots, with their own width and height (Bill, 12-27)', async ({ page }) => {
  await disc(page);
  await cam(page).getByLabel('New toolpath').selectOption('profileOutside');
  await clickAt(page, 0, 0);
  await page.keyboard.press('Escape');
  await cam(page).getByLabel('Tabs', { exact: true }).click();
  await cam(page).getByLabel('Tab placing').getByText('Picked').click();
  await expect(cam(page).getByRole('button', { name: 'Done' })).toBeVisible();
  await clickAt(page, 2.1, 0);
  await clickAt(page, -2.1, 0);
  await clickAt(page, 0, 2.1);
  await cam(page).getByRole('button', { name: 'Done' }).click();
  await expect(cam(page).getByText('3 tabs')).toBeVisible();
  await cam(page).getByLabel('Tab width').fill('0.4');
  await cam(page).getByLabel('Tab height').fill('0.2');
  await cam(page).getByLabel('Tab height').press('Tab');
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  const doc = (await getDoc(page)) as unknown as { toolpaths: { tabPoints?: unknown[]; tabWidth?: number; tabHeight?: number }[] };
  expect(doc.toolpaths[0]!.tabPoints).toHaveLength(3);
  expect(doc.toolpaths[0]!.tabWidth).toBeCloseTo(0.4 * 25.4, 3);
  expect(doc.toolpaths[0]!.tabHeight).toBeCloseTo(0.2 * 25.4, 3);
  expect(errors).toEqual([]);
});

/** Pick the first toolpath row (a click on a picked row lets go of it). */
async function pickRow(page: Page) {
  const row = cam(page).locator('.tp-row').first();
  if ((await row.getAttribute('class'))!.includes('picked')) await row.locator('.tp-main').click();
  await row.locator('.tp-main').click();
  await expect(row).toHaveClass(/picked/);
}

test('Delete takes the picked toolpath, never the shapes behind it (Bill, 12-28)', async ({ page }) => {
  await disc(page);
  for (const op of ['profileOutside', 'pocket']) {
    await cam(page).getByLabel('New toolpath').selectOption(op);
    await clickAt(page, 0, 0);
    await page.keyboard.press('Escape');
  }
  const curves = Object.keys((await getDoc(page)).sketch.curves).length;
  expect((await getDoc(page)).toolpaths).toHaveLength(2);
  // Shapes picked, a toolpath made from them, then Delete: the new toolpath goes, not the shapes.
  await clickAt(page, 2, 0);
  await cam(page).getByLabel('New toolpath').selectOption('profileOutside');
  expect((await getDoc(page)).toolpaths).toHaveLength(3);
  await page.locator('body').press('Delete');
  expect((await getDoc(page)).toolpaths).toHaveLength(2);
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(curves);
  // Shapes picked in the drawing first, then the row: the row wins.
  await clickAt(page, 2, 0);
  await pickRow(page);
  await page.keyboard.press('Delete');
  expect((await getDoc(page)).toolpaths).toHaveLength(1);
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(curves);
  // With its settings open too.
  await cam(page).getByRole('button', { name: /^Settings for/ }).first().click();
  await pickRow(page);
  await page.keyboard.press('Backspace');
  expect((await getDoc(page)).toolpaths).toHaveLength(0);
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(curves);
  // Undo brings it back.
  await page.keyboard.press('Control+z');
  expect((await getDoc(page)).toolpaths).toHaveLength(1);
  // Select all after the row: now it is the drawing's turn.
  await pickRow(page);
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(0);
  expect(errors).toEqual([]);
});
