import { expect, test, type Page } from '@playwright/test';

// Named variables: make them in the side panel, use them in number boxes, and
// see everything follow when one changes.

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

async function clickAt(page: Page, xIn: number, yIn: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((box.width - 80) / side, (box.height - 80) / side);
  const x = box.x + box.width / 2 + xIn * 25.4 * scale;
  const y = box.y + box.height / 2 - yIn * 25.4 * scale;
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}

const list = (page: Page) => page.getByRole('list', { name: 'Variables' });
const build = (page: Page) => page.getByRole('group', { name: 'Build' });
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const toast = (page: Page) => page.getByRole('status');

async function addVariable(page: Page, name: string, value: string) {
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}
async function fill(page: Page, box: ReturnType<Page['locator']>, text: string) {
  await box.fill(text);
  await box.press('Enter');
}

test('makes, renames, refuses and deletes variables', async ({ page }) => {
  await addVariable(page, 'wall', '0.375');
  await expect(list(page).getByLabel('wall', { exact: true })).toHaveValue('0.375');
  await expect(toast(page)).toHaveCount(0);
  // Both at once, the way you'd write it down.
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.keyboard.type('gap = wall * 2');
  await page.keyboard.press('Enter');
  await expect(list(page).getByLabel('gap', { exact: true })).toHaveValue('wall * 2');
  await expect(page.getByTestId('variable-gap')).toContainText('= 0.75 in');

  // A name with a space stays in the box to be fixed.
  await addVariable(page, 'my wall', '1');
  await expect(toast(page)).toHaveText('No spaces in names');
  await page.keyboard.press('Escape');
  await expect(list(page).getByRole('listitem')).toHaveCount(2);

  await page.getByTestId('variable-wall').hover();
  await list(page).getByRole('button', { name: 'Delete wall' }).click();
  await expect(toast(page)).toHaveText('wall is used by gap');

  await list(page).getByRole('button', { name: 'wall', exact: true }).dblclick();
  await page.getByLabel('Variable name').press('Escape');
  await expect(page.getByTestId('variable-wall')).toBeVisible();
  await list(page).getByRole('button', { name: 'wall', exact: true }).dblclick();
  await fill(page, page.getByLabel('Variable name'), 'side');
  await expect(list(page).getByLabel('gap', { exact: true })).toHaveValue('side * 2');

  // Changing the job's units changes no sizes.
  await page.getByRole('button', { name: 'mm', exact: true }).click();
  await expect(list(page).getByLabel('side', { exact: true })).toHaveValue('9.525');
  await expect(page.getByTestId('variable-gap')).toContainText('= 19.05 mm');
});

test('number boxes take variables, and follow them', async ({ page }) => {
  await addVariable(page, 'dia', '4');
  await addVariable(page, 'thick', '0.5');
  await addVariable(page, 'speed', '18000');
  await list(page).getByLabel('Unit of speed').selectOption('number');

  // Drawing: the size is taken once.
  await page.keyboard.press('Escape');
  await page.getByTestId('view-2d').focus();
  await page.keyboard.press('c');
  await fill(page, page.getByLabel('Diameter'), 'dai');
  await expect(toast(page)).toHaveText('Diameter: No value called dai');
  await fill(page, page.getByLabel('Diameter'), 'dia');
  await page.keyboard.press('Escape');
  await clickAt(page, 2, 0);
  await expect(page.getByLabel('Diameter')).toHaveValue('4.000');

  // Building: the step keeps the equation.
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByLabel('Distance').fill('thick * 2');
  await expect(build(page)).toContainText('= 1.000"');
  await build(page).getByLabel('Distance').press('Enter');
  await expect(page.getByTestId('step-Extrude1')).toContainText('1.000"');
  await fill(page, list(page).getByLabel('thick', { exact: true }), '0.25');
  await expect(page.getByTestId('step-Extrude1')).toContainText('0.500"');
  await page.getByTestId('step-Extrude1').getByText('Extrude1').click();
  await expect(build(page).getByLabel('Distance')).toHaveValue('thick * 2');
  await build(page).getByRole('button', { name: 'Cancel' }).click();

  // A value the step can't take is refused.
  await fill(page, list(page).getByLabel('thick', { exact: true }), '-1');
  await expect(toast(page)).toHaveText('Extrude1: Distance must be more than zero');
  await expect(list(page).getByLabel('thick', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await list(page).getByLabel('thick', { exact: true }).press('Escape');
  await expect(list(page).getByLabel('thick', { exact: true })).toHaveValue('0.25');

  // Stock.
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await fill(page, setup.getByLabel('Margin'), 'thick');
  await expect(setup.getByLabel('Margin')).toHaveValue('thick');
  await expect(setup.getByLabel('Width (X)')).toHaveValue('4.500');
  await setup.getByRole('button', { name: 'OK' }).click();

  // A toolpath: the stepover is a percentage, the speed a plain number, and a length is refused there.
  await cam(page).getByLabel('New toolpath').selectOption('profileOutside');
  await clickAt(page, 2, 0);
  await fill(page, cam(page).getByLabel('Spindle speed'), 'thick');
  await expect(toast(page)).toHaveText('Spindle speed: That gives a length, not a plain number');
  await fill(page, cam(page).getByLabel('Spindle speed'), 'speed');
  await fill(page, cam(page).getByLabel('Feed rate'), '60');
  await fill(page, cam(page).getByLabel('Plunge rate'), '20');
  await fill(page, cam(page).getByLabel('Pass depth'), 'Extrude1.depth / 4');
  await expect(cam(page).getByLabel('Pass depth')).toHaveValue('Extrude1.depth / 4');
  await expect(cam(page).getByLabel('Spindle speed')).toHaveValue('speed');
  await expect(cam(page).getByRole('button', { name: 'Save G-code' })).toBeEnabled();

  await fill(page, list(page).getByLabel('thick', { exact: true }), '0.3');
  await expect(page.getByTestId('stock-summary')).toContainText('4.600" × 4.600" × 0.600"');
  await cam(page).getByLabel('Pass depth').hover();
  await expect(cam(page).getByLabel('Pass depth')).toHaveAttribute('title', 'Extrude1.depth / 4 = 0.150');
  // Back to the bit's own numbers.
  await cam(page).getByRole('button', { name: 'Save to bit' }).click();
  await expect(cam(page).getByLabel('Spindle speed')).toHaveValue('18000');
  await expect(cam(page).getByLabel('Pass depth')).toHaveValue('0.150');
});
