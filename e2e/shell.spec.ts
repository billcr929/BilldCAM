import { expect, test } from '@playwright/test';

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

test('opens on a blank 2D canvas with both panels', async ({ page }) => {
  await expect(page.getByRole('complementary', { name: 'Side panel' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'CAM panel' })).toBeVisible();
  await expect(page.getByText('Layer 1')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Stock setup' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '2D' })).toHaveAttribute('aria-pressed', 'true');
});

test('switches to 3D and back', async ({ page }) => {
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();
  await expect(page.getByTestId('view-2d')).toBeHidden();
  await page.getByRole('main').getByRole('button', { name: 'Top' }).click();
  await page.getByRole('button', { name: '2D', exact: true }).click();
  await expect(page.getByTestId('view-2d')).toBeVisible();
});

test('collapses and expands both side panels', async ({ page }) => {
  await page.getByRole('button', { name: 'Collapse panel' }).click();
  await expect(page.getByRole('complementary', { name: 'Side panel (collapsed)' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand panel' }).click();
  await expect(page.getByRole('complementary', { name: 'Side panel' })).toBeVisible();

  await page.getByRole('button', { name: 'Collapse CAM panel' }).click();
  await expect(page.getByRole('complementary', { name: 'CAM panel (collapsed)' })).toBeVisible();
  await page.getByRole('button', { name: 'Expand CAM panel' }).click();
  await expect(page.getByRole('complementary', { name: 'CAM panel' })).toBeVisible();
});

test('adds, renames, hides and deletes layers, with undo', async ({ page }) => {
  await page.getByRole('button', { name: 'Add layer' }).click();
  const row = page.getByTestId('layer-L2');
  await expect(row).toContainText('Layer 2');

  await row.getByRole('button', { name: 'Layer 2', exact: true }).dblclick();
  await page.getByLabel('Layer name').fill('Text');
  await page.getByLabel('Layer name').press('Enter');
  await expect(row).toContainText('Text');

  await row.getByRole('button', { name: 'Hide Text' }).click();
  await expect(row.getByRole('button', { name: 'Show Text' })).toBeVisible();

  await page.keyboard.press('Control+z');
  await expect(row).toContainText('Layer 2');

  await row.hover();
  await row.getByRole('button', { name: 'Delete Layer 2' }).click();
  await expect(page.getByTestId('layer-L2')).toHaveCount(0);
});

test('switches units', async ({ page }) => {
  await page.getByRole('button', { name: 'mm', exact: true }).click();
  await expect(page.getByRole('button', { name: 'mm', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('pans and zooms the 2D view without errors', async ({ page }) => {
  const canvas = page.getByTestId('view-2d');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -400);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2 + 50);
  await page.mouse.up({ button: 'middle' });
  await page.keyboard.press('Home');
});

test('the toolbar fits a narrow window', async ({ page }) => {
  for (const width of [1440, 1421, 1400, 1241, 1180, 1161, 1100, 900]) {
    await page.setViewportSize({ width, height: 700 });
    const tools = page.getByRole('toolbar', { name: 'Tools' });
    await expect(tools.getByRole('button', { name: 'V-carve' })).toBeVisible();
    for (const name of ['3D', 'Select']) await expect(tools.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    expect(await tools.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  }
});

test('the constraint solver loads', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (window as unknown as { billdcam: { solverReady(): boolean } }).billdcam.solverReady());
});
