import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openSetup, rightPanel, setup } from './ui';

// An inlay from one panel: its plug gets stock of its own, and both halves follow the drawing.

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
  toolpaths: { name: string }[];
  inlays?: { name: string; kind: string; shapes: string[]; pocketDepth: number }[];
  boards?: { name: string; inlay?: string }[];
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const panel = (page: Page) => page.getByRole('group', { name: 'Inlay', exact: true });
const stockList = (page: Page) => cam(page).getByRole('list', { name: 'Stock list' });
async function type(page: Page, label: string, v: string) {
  const box = rightPanel(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
/** Show 24" across. */
const VIEW = { x0: -2, y0: -7, x1: 22, y1: 17 };
const fit = (page: Page) => page.evaluate((v) => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(v.x0 * 25.4, v.y0 * 25.4, v.x1 * 25.4, v.y1 * 25.4), VIEW);
async function click(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min((box.width - 80) / 24, (box.height - 80) / 24);
  const [px, py] = [box.x + box.width / 2 + (x - (VIEW.x0 + VIEW.x1) / 2) * scale, box.y + box.height / 2 - (y - (VIEW.y0 + VIEW.y1) / 2) * scale];
  await page.mouse.move(px, py);
  await page.mouse.click(px, py);
}
/** 8 x 6 x 3/4 stock with a 3 x 2 rectangle on it. */
async function start(page: Page) {
  await openSetup(page);
  for (const [l, v] of [['Width (X)', '8'], ['Depth (Y)', '6'], ['Thickness', '0.75']] as const) await type(page, l, v);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await page.waitForTimeout(150);
  await fit(page);
  await page.keyboard.press('r');
  await click(page, 1, 1);
  await click(page, 4, 3);
  await page.keyboard.press('Escape');
}
const ok = (page: Page) => panel(page).getByRole('button', { name: 'OK' }).click();

test('an inlay: shapes and a few lengths in, two halves out', async ({ page }) => {
  await start(page);
  await cam(page).getByLabel('New toolpath').selectOption('inlay');
  // Nothing was selected, so the shapes are clicked.
  await expect(panel(page).getByRole('button', { name: 'Pick shapes' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await click(page, 2, 2);
  await expect(panel(page)).toContainText('1 shape');
  await expect(panel(page).getByRole('textbox', { name: 'Thickness' })).toHaveValue('0.750');
  await expect(panel(page).getByTestId('plug-size')).not.toHaveText('—');
  await expect(panel(page).locator('.form-error')).toHaveCount(0);
  // Nothing is in the job until OK.
  expect((await getDoc(page)).inlays).toBeUndefined();
  await ok(page);

  const doc = await getDoc(page);
  expect(doc.inlays).toHaveLength(1);
  expect(doc.boards!.map((b) => b.name)).toEqual(['Stock 1', 'Inlay 1 plug']);
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);

  // The plug's side: its toolpaths send you to the inlay for what the inlay decides.
  await stockList(page).getByRole('button', { name: /^Inlay 1 plug/ }).click();
  await expect(cam(page).getByTestId('toolpath-0')).toContainText('Inlay 1 plug clearing');
  await expect(cam(page).getByTestId('toolpath-2')).toContainText('Inlay 1 cutout');
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  await cam(page).getByRole('button', { name: 'Settings for Inlay 1 cutout' }).click();
  await expect(cam(page).getByRole('textbox', { name: 'Cut depth' })).toHaveCount(0);
  await cam(page).getByRole('button', { name: 'Edit inlay', exact: true }).click();
  await type(page, 'Pocket depth', '0.25');
  await ok(page);
  expect((await getDoc(page)).inlays![0]!.pocketDepth).toBeCloseTo(6.35, 6);

  // Both halves' files.
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('button', { name: 'All stock' }).click();
  const files: string[] = [];
  page.on('download', async (d) => files.push(d.suggestedFilename() + '\n' + readFileSync((await d.path())!, 'utf8')));
  await page.getByRole('button', { name: 'One file, pauses to change bits' }).click();
  await expect.poll(() => files.length).toBe(2);
  expect(files.join('\n')).toContain('Inlay 1 pocket');
  expect(files.join('\n')).toContain('Inlay 1 cutout');
});

test('undo takes the whole inlay back; Delete does too', async ({ page }) => {
  await start(page);
  await click(page, 1, 2);
  await page.getByRole('menubar').getByText('CAM', { exact: true }).click();
  await page.getByText('Inlay…').click();
  await panel(page).getByRole('button', { name: 'Straight' }).click();
  await expect(panel(page).getByRole('textbox', { name: 'Clearance' })).toBeVisible();
  await expect(panel(page).getByRole('textbox', { name: 'Saw gap' })).toHaveCount(0);
  await ok(page);
  expect((await getDoc(page)).boards!.map((b) => b.name)).toEqual(['Stock 1', 'Inlay 1 insert']);
  await page.keyboard.press('Control+z');
  expect((await getDoc(page)).inlays).toBeUndefined();
  await page.keyboard.press('Control+y');
  await cam(page).getByRole('button', { name: 'Edit Inlay 1' }).click();
  await panel(page).getByRole('button', { name: 'Delete' }).click();
  const doc = await getDoc(page);
  expect(doc.inlays).toBeUndefined();
  expect(doc.toolpaths).toEqual([]);
  await expect(panel(page)).toHaveCount(0);
});

test('the plug’s stock: a margin, no size to type', async ({ page }) => {
  await start(page);
  await cam(page).getByLabel('New toolpath').selectOption('inlay');
  await click(page, 2, 2);
  await ok(page);
  await stockList(page).getByRole('button', { name: /^Inlay 1 plug/ }).click();
  await stockList(page).getByRole('button', { name: 'Edit' }).click();
  await expect(setup(page).getByRole('textbox', { name: 'Width (X)' })).toBeDisabled();
  await expect(setup(page).getByRole('button', { name: 'Pick point' })).toHaveCount(0);
  const before = Number(await setup(page).getByRole('textbox', { name: 'Width (X)' }).inputValue());
  await type(page, 'Margin', '1');
  await expect.poll(async () => Number(await setup(page).getByRole('textbox', { name: 'Width (X)' }).inputValue())).toBeCloseTo(before + 1, 2);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await expect(page.getByRole('status').filter({ hasText: 'plug' })).toBeVisible();
});
