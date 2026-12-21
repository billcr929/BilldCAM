import { expect, test, type Page } from '@playwright/test';

// Building the sketch into 3D: the coaster from the spec, the feature list,
// editing a step, and depth shading. Each test shows a 12" x 12" area with
// the origin in the middle.

let errors: string[] = [];

interface Step {
  id: string;
  name: string;
  enabled: boolean;
}
interface Doc {
  steps: Step[];
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument());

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

async function at(page: Page, xIn: number, yIn: number): Promise<[number, number]> {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((box.width - 80) / side, (box.height - 80) / side);
  return [box.x + box.width / 2 + xIn * 25.4 * scale, box.y + box.height / 2 - yIn * 25.4 * scale];
}
async function clickAt(page: Page, xIn: number, yIn: number) {
  const [x, y] = await at(page, xIn, yIn);
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}

/** A 4" circle, a 3.25" circle inside it, and a small rectangle in the middle. */
async function drawCoaster(page: Page) {
  await page.keyboard.press('c');
  await clickAt(page, 0, 0);
  await clickAt(page, 2, 0);
  await clickAt(page, 0, 0);
  await page.getByLabel('Diameter').fill('3.25');
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('r');
  await clickAt(page, -0.75, -0.25);
  await clickAt(page, 0.75, 0.25);
  await page.keyboard.press('Escape');
}

const build = (page: Page) => page.getByRole('group', { name: 'Build' });
const features = (page: Page) => page.getByRole('list', { name: 'Features' });

test('builds the coaster: extrude, pocket, carve from the pocket floor', async ({ page }) => {
  await drawCoaster(page);
  await clickAt(page, 2, 0); // the outer circle
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await expect(build(page).getByLabel('Distance')).toHaveValue('0.5');
  await build(page).getByRole('button', { name: 'OK' }).click();

  await clickAt(page, 1, 1); // the area between the inner circle and the rectangle
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await build(page).getByLabel('Distance').fill('0.2');
  await build(page).getByLabel('Distance').press('Enter');

  await clickAt(page, 0, 0.1); // inside the rectangle
  await page.getByRole('button', { name: 'Carve', exact: true }).click();
  // Start from a face: click Face, then click the pocket floor in the 2D view.
  await build(page).getByRole('button', { name: 'Face', exact: true }).click();
  await expect(build(page).getByLabel('Start face')).toHaveText('Click a face…');
  await clickAt(page, 1, 1);
  await expect(build(page).getByLabel('Start face')).toHaveText('Pocket 1 floor');
  await expect(build(page).getByLabel('Wall angle')).toHaveValue('30');
  await build(page).getByLabel('Wall angle').fill('0');
  await build(page).getByLabel('Distance').fill('0.1');
  await build(page).getByRole('button', { name: 'OK' }).click();

  await expect(features(page)).toContainText('Extrude 1');
  await expect(features(page).getByTestId('step-Pocket 1')).toContainText('0.200"');
  await expect(features(page).getByTestId('step-Carve 1')).toContainText('0.100"');
  expect((await getDoc(page)).steps.map((s) => s.name)).toEqual(['Extrude 1', 'Pocket 1', 'Carve 1']);

  // Depth shading lists the three depths from the top.
  await page.getByRole('button', { name: 'Heat map' }).click();
  const legend = page.getByLabel('Depth legend');
  await expect(legend).toContainText('0.000"');
  await expect(legend).toContainText('0.200"');
  await expect(legend).toContainText('0.300"');

  // Make it thicker: the pocket and carve follow, so the depths stay the same.
  await features(page).getByRole('button', { name: /^Extrude 1 / }).click();
  await build(page).getByLabel('Distance').fill('0.75');
  await build(page).getByRole('button', { name: 'OK' }).click();
  await expect(features(page).getByTestId('step-Extrude 1')).toContainText('0.750"');
  await expect(legend).toContainText('0.300"');

  await page.getByRole('button', { name: '3D', exact: true }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();
  // Top view is orthographic, so straight walls look straight from above.
  const ortho = page.getByRole('button', { name: 'Orthographic' });
  const persp = page.getByRole('button', { name: 'Perspective' });
  await expect(persp).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  await expect(ortho).toHaveAttribute('aria-pressed', 'true');
  await persp.click();
  await expect(persp).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('view-3d')).toBeVisible();
});

test('turns a step off, renames it, and shows a red step when its shape is deleted', async ({ page }) => {
  await drawCoaster(page);
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByRole('button', { name: 'OK' }).click();
  await clickAt(page, 0, 0.1);
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await build(page).getByLabel('Go').selectOption('through');
  await build(page).getByRole('button', { name: 'OK' }).click();
  await expect(features(page)).toContainText('Cutout 1');

  await page.getByRole('button', { name: 'Turn off Cutout 1' }).click();
  expect((await getDoc(page)).steps[1]!.enabled).toBe(false);
  await page.keyboard.press('Control+z');
  expect((await getDoc(page)).steps[1]!.enabled).toBe(true);

  await features(page).getByRole('button', { name: /^Cutout 1 / }).dblclick();
  await page.getByLabel('Feature name').fill('Slot');
  await page.getByLabel('Feature name').press('Enter');
  await expect(features(page)).toContainText('Slot');
  await page.keyboard.press('Escape');

  // Delete the outer circle: Extrude 1 has lost its shape.
  await clickAt(page, 2, 0);
  await page.keyboard.press('Delete');
  await expect(features(page).getByTestId('step-Extrude 1')).toContainText('pick again');
});

test('carves with sloped walls, starting from a face picked in the feature list', async ({ page }) => {
  await drawCoaster(page);
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByRole('button', { name: 'OK' }).click();
  await clickAt(page, 0, 0.1);
  await page.getByRole('button', { name: 'Carve', exact: true }).click();
  await build(page).getByRole('button', { name: 'Face', exact: true }).click();
  await features(page).getByRole('button', { name: /^Extrude 1 / }).click();
  await expect(build(page).getByLabel('Start face')).toHaveText('Extrude 1 top');
  await build(page).getByLabel('Distance').fill('0.1');
  await build(page).getByRole('button', { name: 'OK' }).click();
  const doc = await page.evaluate(() => (window as unknown as { billdcam: { getDocument(): { steps: { wallAngle?: number; start: unknown }[] } } }).billdcam.getDocument());
  expect(doc.steps[1]).toMatchObject({ wallAngle: 30, start: { kind: 'value', value: 'top' } });
  // The sloped walls show as many depths from the top down to 0.100".
  await page.getByRole('button', { name: 'Greyscale' }).click();
  await expect(page.getByLabel('Depth legend')).toContainText('0.100"');
});
