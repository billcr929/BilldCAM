import { expect, test, type Locator, type Page } from '@playwright/test';
import { openSetup, setup } from './ui';

// A number that can't be used turns its box red, the same way on every screen.
// The number in use stays as it was until the box is put right.

let errors: string[] = [];

type Doc = {
  stock: { safeZ: number } | null;
  steps: { go: { d: number } }[];
  toolpaths: { feed?: number }[];
  variables: { name: string; value: number }[];
  sketch: { points: Record<string, unknown>; curves: Record<string, { r?: number }> };
};
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const build = (page: Page) => page.getByRole('group', { name: 'Build' });
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const RED = 'rgb(198, 40, 40)';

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

async function isRed(box: Locator, why?: RegExp) {
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(box).toHaveCSS('border-top-color', RED);
  if (why) await expect(box).toHaveAttribute('title', why);
}
const notRed = (box: Locator) => expect(box).not.toHaveAttribute('aria-invalid', /.*/);

async function clickAt(page: Page, xIn: number, yIn: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min(box.width - 80, box.height - 80) / (12 * 25.4);
  const [x, y] = [box.x + box.width / 2 + xIn * 25.4 * scale, box.y + box.height / 2 - yIn * 25.4 * scale];
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}

/** A 4" circle, picked. */
async function circle(page: Page) {
  await page.keyboard.press('c');
  await clickAt(page, 0, 0);
  await clickAt(page, 2, 0);
  await page.keyboard.press('Escape');
  await clickAt(page, 2, 0);
}
async function disc(page: Page) {
  await circle(page);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByRole('button', { name: 'OK' }).click();
  await openSetup(page);
}

test('stock: a wrong number stays in its red box, and OK goes to it', async ({ page }) => {
  await disc(page);
  const box = setup(page).getByLabel('Safe Z');
  const inUse = await box.inputValue();
  await box.fill('0');
  await notRed(box);
  await box.press('Enter');
  await isRed(box, /more than zero/);
  await expect(box).toHaveValue('0');
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(box).toBeFocused();
  await isRed(box);
  expect((await getDoc(page)).stock).toBeNull();
  // Typing clears it, and Esc brings back the number in use.
  await box.press('Escape');
  await notRed(box);
  await expect(box).toHaveValue(inUse);
  await box.fill('0.3');
  await box.press('Enter');
  await expect(box).toHaveValue('0.300');
  await notRed(box);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  expect((await getDoc(page)).stock!.safeZ).toBeCloseTo(7.62);
});

test('toolpath: leaving the box turns it red, and no G-code is saved until it is right', async ({ page }) => {
  await disc(page);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByLabel('New toolpath').selectOption('profileOutside');
  await clickAt(page, 2, 0);
  await page.keyboard.press('Escape');
  for (const [name, v] of [['Spindle speed', '18000'], ['Feed rate', '100'], ['Plunge rate', '30'], ['Pass depth', '0.125']] as const) {
    await cam(page).getByLabel(name).fill(v);
    await cam(page).getByLabel(name).press('Enter');
  }
  const box = cam(page).getByLabel('Feed rate');
  await box.fill('fast');
  await cam(page).getByLabel('Toolpath name').click();
  await isRed(box);
  let saved = false;
  page.on('download', () => (saved = true));
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await expect(box).toBeFocused();
  expect(saved).toBe(false);
  await box.fill('60');
  await box.press('Enter');
  await notRed(box);
  expect((await getDoc(page)).toolpaths[0]!.feed).toBeCloseTo(1524);
});

test('build, offset and pattern: red while the number typed can’t be used', async ({ page }) => {
  await circle(page);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  const far = build(page).getByLabel('Distance');
  await far.fill('0');
  await isRed(far, /more than zero/);
  await expect(build(page).getByText('Height must be more than zero')).toBeVisible();
  await far.fill('2 *');
  await isRed(far);
  await far.fill('');
  await notRed(far);
  await far.fill('0.5');
  await notRed(far);
  await far.press('Escape');

  await page.keyboard.press('Escape');
  await clickAt(page, 2, 0);
  await page.keyboard.press('o');
  const offset = page.getByRole('group', { name: 'Offset' });
  await offset.getByLabel('Distance').fill('abc');
  await isRed(offset.getByLabel('Distance'));
  await offset.getByLabel('Distance').fill('0.5');
  await notRed(offset.getByLabel('Distance'));
});

test('sketch: sizes being drawn, and the size and move boxes of a picked shape', async ({ page }) => {
  await page.keyboard.press('c');
  const sizes = page.getByRole('group', { name: 'Sizes' });
  await sizes.getByLabel('Diameter').fill('4x');
  await sizes.getByLabel('Diameter').press('Enter');
  await isRed(sizes.getByLabel('Diameter'));
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await circle(page);
  const bar = page.getByRole('group', { name: 'Selection' });
  const size = bar.getByLabel('Diameter');
  await size.fill('-1');
  await size.press('Enter');
  await isRed(size);
  await expect(size).toBeFocused();
  await size.fill('3');
  await size.press('Enter');
  await expect(size).toHaveValue('3.000');
  await notRed(size);
  await bar.getByLabel('Move X').fill('left');
  await bar.getByLabel('Move X').press('Enter');
  await isRed(bar.getByLabel('Move X'), /Move X/);
  await notRed(bar.getByLabel('Move Y'));
  await bar.getByLabel('Scale').fill('0');
  await bar.getByLabel('Scale').press('Enter');
  await isRed(bar.getByLabel('Scale'));
});

test('variables: the box with the fault turns red, in the list and in the table', async ({ page }) => {
  const list = page.getByRole('list', { name: 'Variables' });
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.keyboard.type('my wall');
  await page.keyboard.press('Enter');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await isRed(list.getByLabel('New variable name'));
  await notRed(list.getByLabel('New variable value'));
  await list.getByLabel('New variable name').fill('wall');
  await list.getByLabel('New variable value').fill('1 +');
  await list.getByLabel('New variable value').press('Enter');
  await isRed(list.getByLabel('New variable value'));
  await notRed(list.getByLabel('New variable name'));
  await list.getByLabel('New variable value').fill('1');
  await list.getByLabel('New variable value').press('Enter');

  const wall = list.getByLabel('wall', { exact: true });
  await wall.fill('gap * 2');
  await wall.press('Enter');
  await isRed(wall);
  await expect(wall).toHaveValue('gap * 2');
  await wall.press('Escape');
  await notRed(wall);
  await expect(wall).toHaveValue('1');

  await page.getByRole('button', { name: 'Parameter table' }).click();
  const equation = page.getByLabel('Equation of wall');
  await equation.fill('wall * 2');
  await equation.press('Enter');
  await isRed(equation);
  await equation.fill('2');
  await equation.press('Enter');
  await notRed(equation);
  expect((await getDoc(page)).variables[0]!.value).toBeCloseTo(50.8);
});

test('bits: a size that makes no sense turns its box red', async ({ page }) => {
  await page.getByRole('menuitem', { name: 'CAM' }).click();
  await page.getByRole('menuitem', { name: 'Bit library…' }).click();
  const dialog = page.getByRole('dialog', { name: /bit/i });
  const box = dialog.getByLabel('Flutes');
  await box.fill('2.5');
  await box.press('Enter');
  await isRed(box, /whole number/);
  await dialog.getByRole('button', { name: 'OK', exact: true }).click();
  await expect(box).toBeFocused();
  await expect(dialog).toBeVisible();
  await box.press('Escape');
});
