import { expect, test, type Page } from '@playwright/test';
import { pickTool } from './ui';

// Patterns and the parameter table, used the way a person would: repeat a
// hole, cut it, change the numbers and see everything follow.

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

async function clickAt(page: Page, xIn: number, yIn: number, options: Parameters<Page['mouse']['click']>[2] = {}) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((box.width - 80) / side, (box.height - 80) / side);
  const x = box.x + box.width / 2 + xIn * 25.4 * scale;
  const y = box.y + box.height / 2 - yIn * 25.4 * scale;
  await page.mouse.move(x, y);
  await page.mouse.click(x, y, options);
}

const bar = (page: Page) => page.getByRole('group', { name: 'Pattern' });
const table = (page: Page) => page.getByRole('region', { name: 'Parameters' });
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const toast = (page: Page) => page.getByRole('status');
type Doc = { sketch: { curves: Record<string, { kind: string }> }; patterns: { layout: Record<string, unknown> }[] };
const circles = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument();
    return Object.values(doc.sketch.curves).filter((c) => c.kind === 'circle').length;
  });
const layout = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument().patterns[0]!.layout);

async function circleAt(page: Page, x: number, y: number, dia: string) {
  await page.getByRole('button', { name: 'Circle', exact: true }).click();
  await clickAt(page, x, y);
  await page.getByLabel('Diameter').fill(dia);
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('Escape');
}

test('repeats a hole in rows, and edits it later', async ({ page }) => {
  await circleAt(page, -4, -2, '0.5');
  await pickTool(page, 'Pattern');
  await expect(bar(page)).toContainText('No shapes selected');
  await clickAt(page, -4, -2);
  await expect(bar(page).getByLabel('Column spacing')).toHaveValue('1.000');
  await bar(page).getByLabel('Columns').fill('4');
  await bar(page).getByLabel('Rows').fill('2');
  await expect.poll(() => circles(page)).toBe(1);
  await bar(page).getByLabel('Rows').press('Enter');
  await expect.poll(() => circles(page)).toBe(8);
  await expect(page.getByTestId('pattern-Pattern1')).toContainText('4 × 2');

  // Delete one: its place stays empty, and can be restored.
  await clickAt(page, -2, -2);
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('pattern-Pattern1')).toContainText('4 × 2, 1 removed');
  await clickAt(page, -3, -2);
  await page.getByLabel('Move X').fill('1');
  await page.getByLabel('Move X').press('Enter');
  await expect(toast(page)).toHaveText('Part of Pattern1; edit the original');

  await page.getByTestId('pattern-Pattern1').getByText('Pattern1').click();
  await expect(bar(page).getByLabel('Columns')).toHaveValue('4');
  await bar(page).getByLabel('Columns').fill('5');
  await bar(page).getByRole('button', { name: 'Restore 1 removed' }).click();
  await bar(page).getByRole('button', { name: 'OK' }).click();
  await expect.poll(() => circles(page)).toBe(10);
  await page.keyboard.press('Control+z');
  await expect.poll(() => circles(page)).toBe(7);

  // From the right-click menu, then made into ordinary shapes.
  await clickAt(page, -3, -2, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit Pattern1…' }).click();
  await bar(page).getByRole('button', { name: 'Separate' }).click();
  await expect(page.getByTestId('pattern-Pattern1')).toHaveCount(0);
  await expect.poll(() => circles(page)).toBe(7);
});

test('repeats around a clicked centre, which it follows', async ({ page }) => {
  await circleAt(page, 1, 1, '6');
  await circleAt(page, 3, 1, '0.5');
  await clickAt(page, 3, 1);
  await pickTool(page, 'Pattern');
  await bar(page).getByRole('button', { name: 'Circle' }).click();
  await bar(page).getByLabel('Count').fill('8');
  await bar(page).getByRole('button', { name: 'Pick center' }).click();
  await clickAt(page, 1, 1);
  await expect(bar(page).getByLabel('Center X')).toHaveValue('1.000');
  await bar(page).getByLabel('Count').press('Enter');
  await expect.poll(() => circles(page)).toBe(9);
  expect(await layout(page)).toMatchObject({ kind: 'circle', count: 8, x: 25.4, y: 25.4, pointId: expect.any(String) });
  // On the big circle's edge, then moved by an inch.
  await clickAt(page, 1, 4);
  await page.getByLabel('Move X').fill('1');
  await page.getByLabel('Move X').press('Enter');
  await expect.poll(async () => (await layout(page)).x).toBeCloseTo(50.8);
});

test('the table drives a pattern, its pockets and their toolpath', async ({ page }) => {
  await page.getByRole('button', { name: 'Parameter table' }).click();
  await table(page).getByLabel('New parameter name').fill('width');
  await page.keyboard.press('Enter');
  await page.keyboard.type('4.5');
  await page.keyboard.press('Enter');
  await page.keyboard.type('gap');
  await page.keyboard.press('Enter');
  await page.keyboard.type('width / 4.5');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('param-gap')).toContainText('1in');
  await expect(page.getByTestId('param-width')).toContainText('gap');
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-6 * 25.4, -6 * 25.4, 6 * 25.4, 6 * 25.4));

  await pickTool(page, 'Rectangle');
  await clickAt(page, -5, -3);
  await page.getByRole('group', { name: 'Sizes' }).getByLabel('Width', { exact: true }).fill('10');
  await page.getByLabel('Height', { exact: true }).fill('4');
  await page.getByLabel('Height', { exact: true }).press('Enter');
  await page.keyboard.press('Escape');
  await clickAt(page, 3, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await page.keyboard.press('Enter');
  await circleAt(page, -4, -2, '0.5');
  // Only the original is cut, before the pattern exists.
  await clickAt(page, -4, -2);
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await page.keyboard.press('Enter');
  await clickAt(page, -4, -2);
  await pickTool(page, 'Pattern');
  await bar(page).getByLabel('Columns').fill('width / gap');
  await bar(page).getByLabel('Column spacing').fill('gap');
  await expect(bar(page)).toContainText('= 4');
  await bar(page).getByLabel('Column spacing').press('Enter');
  await expect.poll(() => circles(page)).toBe(4);

  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  await expect(cam(page).getByTestId(/^toolpath-/)).toHaveCount(2);

  // One number changed in the table: more holes, and no new toolpaths needed.
  await table(page).getByLabel('Equation of gap').fill('0.75');
  await table(page).getByLabel('Equation of gap').press('Enter');
  await expect.poll(() => circles(page)).toBe(6);
  await expect(page.getByTestId('param-Pattern1-Columns')).toContainText('6');
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await expect(cam(page)).not.toContainText('What it cut is gone');
  await expect(cam(page).getByText('New', { exact: true })).toHaveCount(0);

  // The model's own numbers are there too.
  await table(page).getByLabel('Pocket1 Distance').fill('gap / 3');
  await table(page).getByLabel('Pocket1 Distance').press('Enter');
  await expect(page.getByTestId('step-Pocket1')).toContainText('0.250"');
  await table(page).getByLabel('Extrude1 Distance').fill('-1');
  await table(page).getByLabel('Extrude1 Distance').press('Enter');
  await expect(toast(page)).toHaveText('Distance must be more than zero');
  // It stays in the box, red, until it is put right.
  await expect(table(page).getByLabel('Extrude1 Distance')).toHaveAttribute('aria-invalid', 'true');
  await table(page).getByLabel('Extrude1 Distance').press('Escape');
  await expect(table(page).getByLabel('Extrude1 Distance')).toHaveValue('0.5');
  await table(page).getByLabel('Equations only').check();
  await expect(page.getByTestId('param-Extrude1-Distance')).toHaveCount(0);
  await expect(page.getByTestId('param-Pocket1-Distance')).toBeVisible();
  await table(page).getByRole('button', { name: 'Close parameters' }).click();
  await expect(table(page)).toHaveCount(0);
});
