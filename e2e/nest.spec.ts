import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Nesting: draw two parts, nest several of each onto sheets, then cut every
// sheet with one set of toolpaths.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-6 * 25.4, -6 * 25.4, 6 * 25.4, 6 * 25.4));
});

test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

async function clickAt(page: Page, xIn: number, yIn: number, shift = false) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min((box.width - 80) / (12 * 25.4), (box.height - 80) / (12 * 25.4));
  const [x, y] = [box.x + box.width / 2 + xIn * 25.4 * scale, box.y + box.height / 2 - yIn * 25.4 * scale];
  await page.mouse.move(x, y);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.click(x, y);
  if (shift) await page.keyboard.up('Shift');
}

const nest = (page: Page) => page.getByRole('group', { name: 'Nest' });
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const layout = (page: Page) => nest(page).getByRole('status', { name: 'Layout' });
const type = async (page: Page, label: string, v: string) => {
  await nest(page).getByLabel(label, { exact: true }).fill(v);
  await nest(page).getByLabel(label, { exact: true }).press('Enter');
};
interface Doc {
  sketch: { curves: Record<string, unknown> };
  sheets?: { count: number; active: number };
}
const doc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;

/** A 2" disc and a 3" x 2" rectangle. */
async function drawParts(page: Page) {
  await page.keyboard.press('c');
  await clickAt(page, -3, 0);
  await clickAt(page, -2, 0);
  await page.keyboard.press('r');
  await clickAt(page, 1, -1);
  await clickAt(page, 4, 1);
  await page.keyboard.press('Escape');
}

test('nests copies onto sheets as one undo step', async ({ page }) => {
  await drawParts(page);
  await page.getByRole('button', { name: 'Nest', exact: true }).click();
  // There is no default sheet.
  await expect(nest(page).getByText('Enter the sheet size')).toBeVisible();
  await expect(nest(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await type(page, 'Sheet width', '12');
  await type(page, 'Sheet length', '8');
  await expect(layout(page)).toContainText('2 parts · 1 sheet');
  await type(page, 'Quantity of Shape (1)', '9');
  await type(page, 'Quantity of Shape (2)', '9');
  await expect(layout(page)).toContainText('18 parts · 2 sheets');
  await nest(page).getByRole('button', { name: 'OK' }).click();

  await expect(cam(page).getByText('Sheet 1 of 2')).toBeVisible();
  let d = await doc(page);
  expect(Object.keys(d.sketch.curves)).toHaveLength(9 + 9 * 4);
  await page.keyboard.press('Control+z');
  d = await doc(page);
  expect(Object.keys(d.sketch.curves)).toHaveLength(5);
  expect(d.sheets).toBeUndefined();
});

test('says when a part is too big, and Escape leaves the job alone', async ({ page }) => {
  await drawParts(page);
  await page.getByRole('button', { name: 'Nest', exact: true }).click();
  await type(page, 'Sheet width', '3.5');
  await type(page, 'Sheet length', '3.5');
  await expect(nest(page).getByText('Shape (2) doesn’t fit the sheet')).toBeVisible();
  await expect(nest(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await type(page, 'Edge margin', '0.2');
  await expect(layout(page)).toContainText('2 parts · 2 sheets');
  await nest(page).getByText('Sheet', { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(nest(page)).toBeHidden();
  expect((await doc(page)).sheets).toBeUndefined();
});

test('one set of toolpaths cuts every sheet, each saved to its own file', async ({ page }) => {
  await drawParts(page);
  await clickAt(page, -2, 0);
  await clickAt(page, 1, 0, true);
  await clickAt(page, 4, 0, true);
  await clickAt(page, 2.5, 1, true);
  await clickAt(page, 2.5, -1, true);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await page.getByRole('group', { name: 'Build' }).getByRole('button', { name: 'OK' }).click();
  await page.getByRole('button', { name: 'Nest', exact: true }).click();
  await type(page, 'Sheet width', '12');
  await type(page, 'Sheet length', '8');
  await type(page, 'Quantity of Extrude1 (1)', '9');
  await type(page, 'Quantity of Extrude1 (2)', '9');
  await expect(layout(page)).toContainText('18 parts · 2 sheets');
  await nest(page).getByRole('button', { name: 'OK' }).click();

  // Stock starts as the sheet.
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await expect(setup.getByLabel('Width')).toHaveValue('12.000');
  await expect(setup.getByLabel('Length')).toHaveValue('8.000');
  await setup.getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Edit bits' }).click();
  const bits = page.getByRole('group', { name: 'Bits setup' });
  const bit = '1/4" Flat End Mill';
  await bits.getByRole('button', { name: bit }).click();
  for (const [box, v] of [['spindle speed', '18000'], ['feed rate', '60'], ['plunge rate', '20'], ['pass depth', '0.125']]) {
    await bits.getByLabel(`${bit} ${box}`).fill(v!);
    await bits.getByLabel(`${bit} ${box}`).press('Enter');
  }
  await bits.getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('toolpath-0')).toContainText('Extrude1 outline');
  await expect(page.getByTestId('toolpath-1')).toBeHidden();

  await cam(page).getByRole('button', { name: 'Next sheet' }).click();
  await expect(cam(page).getByText('Sheet 2 of 2')).toBeVisible();
  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();

  const files: string[] = [];
  const texts: string[] = [];
  page.on('download', async (f) => {
    texts.push(readFileSync((await f.path())!, 'utf8'));
    files.push(f.suggestedFilename());
  });
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await expect.poll(() => files.length).toBe(2);
  expect([...files].sort()).toEqual(['job-sheet-1-1-1-4in-flat-end-mill.tap', 'job-sheet-2-1-1-4in-flat-end-mill.tap']);
  // Each sheet is cut from its own front left corner.
  for (const t of texts) {
    const xs = [...t.matchAll(/X(-?[\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...xs)).toBeGreaterThan(0);
    expect(Math.max(...xs)).toBeLessThan(12);
  }
});
