import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// A two-sided part: a block with a pocket on each face, from sketch to one
// G-code file for each side.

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

async function spot(page: Page, xIn: number, yIn: number): Promise<[number, number]> {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((box.width - 80) / side, (box.height - 80) / side);
  return [box.x + box.width / 2 + xIn * 25.4 * scale, box.y + box.height / 2 - yIn * 25.4 * scale];
}
async function clickAt(page: Page, xIn: number, yIn: number) {
  const [x, y] = await spot(page, xIn, yIn);
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}
async function rect(page: Page, x0: number, y0: number, x1: number, y1: number) {
  await page.keyboard.press('r');
  await clickAt(page, x0, y0);
  await clickAt(page, x1, y1);
  await page.keyboard.press('Escape');
}
const build = (page: Page) => page.getByRole('group', { name: 'Build' });
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const SHOTS = process.env.SHOTS;
const shot = (page: Page, name: string) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : undefined);

test('cuts a pocket on each face and saves a file for each side', async ({ page }) => {
  await rect(page, -3, -2, 3, 2);
  await rect(page, -2.5, -1, -1, 1);
  await rect(page, 0, -1.5, 2.5, 0);
  // A double-click takes the whole outline.
  await page.mouse.dblclick(...(await spot(page, -3, 1.5)));
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByLabel('Distance').fill('0.75');
  await build(page).getByRole('button', { name: 'OK' }).click();
  await clickAt(page, -2, 0.5);
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await build(page).getByLabel('Distance').fill('0.25');
  await build(page).getByRole('button', { name: 'OK' }).click();

  await clickAt(page, 1, -0.5);
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await build(page).getByRole('button', { name: 'From bottom' }).click();
  await build(page).getByLabel('Distance').fill('0.3');
  await page.getByRole('group', { name: 'Depth shading' }).getByRole('button', { name: 'Greyscale' }).click();
  // The shading shows the face being cut.
  await expect(page.getByText('Depth from bottom')).toBeVisible();
  await expect(page.getByLabel('Depth legend')).toContainText('0.300"');
  await shot(page, 'cut-from-bottom');
  await build(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('step-Pocket2')).toContainText('Bottom 0.300"');

  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByLabel('Margin').fill('1');
  await setup.getByLabel('Margin').press('Enter');
  await setup.getByLabel('Sides').getByRole('button', { name: 'Two' }).click();
  await expect(setup.getByTestId('second-zero')).toHaveText('Front right');
  await setup.getByRole('button', { name: 'Front to back' }).click();
  await expect(setup.getByTestId('second-zero')).toHaveText('Back left');
  await setup.getByRole('button', { name: 'Left to right' }).click();
  await setup.getByRole('button', { name: 'Pins' }).click();
  await expect(setup.getByTestId('second-zero')).toHaveText('Not moved');
  await setup.getByLabel('From back').fill('3');
  await setup.getByLabel('From back').press('Enter');
  await expect(setup.getByText('A pin is inside the part')).toBeVisible();
  await expect(setup.getByRole('button', { name: 'OK' })).toBeDisabled();
  await setup.getByLabel('From back').fill('0.5');
  await setup.getByLabel('From back').press('Enter');
  await setup.getByTestId('second-zero').scrollIntoViewIfNeeded();
  await shot(page, 'stock-setup');
  await setup.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('stock-summary')).toContainText('Top first · turn left to right');

  await cam(page).getByRole('button', { name: 'Edit bits' }).click();
  const bits = page.getByRole('group', { name: 'Bits setup' });
  const bit = '1/4" Flat End Mill';
  await bits.getByRole('button', { name: bit }).click();
  for (const [box, v] of [['spindle speed', '18000'], ['feed rate', '60'], ['plunge rate', '20'], ['pass depth', '0.125'], ['stepover', '40']]) {
    await bits.getByLabel(`${bit} ${box}`).fill(v);
    await bits.getByLabel(`${bit} ${box}`).press('Enter');
  }
  await bits.getByRole('button', { name: 'OK' }).click();

  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await expect(cam(page).getByText('Bottom · 1/4" Flat End Mill · 0.300"')).toBeVisible();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  const sides = cam(page).getByRole('group', { name: 'Side', exact: true });
  await expect(sides.getByRole('button')).toHaveText(['Top (2)', 'Bottom (2)']);
  await expect(cam(page).getByText('Pin holes')).toBeVisible();
  await expect(cam(page).getByText('Pocket2')).toHaveCount(0);
  await expect(page.getByTestId('stock-summary')).toContainText('Pins up to 1.000" long');
  await shot(page, 'top-toolpaths');
  await sides.getByRole('button', { name: 'Bottom' }).click();
  await expect(cam(page).getByText('Pocket2')).toBeVisible();
  await expect(cam(page).getByText('Pocket1')).toHaveCount(0);
  await expect(page.getByTestId('stock-summary')).toContainText('X/Y not moved');
  await shot(page, 'bottom-toolpaths');

  // The outline can be cut from the other face; the list follows it there.
  await cam(page).getByRole('button', { name: 'Settings for Extrude1 outline' }).click();
  await cam(page).getByLabel('Cut from').getByRole('button', { name: 'Top' }).click();
  await expect(sides.getByRole('button')).toHaveText(['Top (3)', 'Bottom (1)']);
  await cam(page).getByLabel('Cut from').getByRole('button', { name: 'Bottom' }).click();
  await expect(sides.getByRole('button')).toHaveText(['Top (2)', 'Bottom (2)']);

  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();
  await page.waitForTimeout(300);
  await shot(page, 'simulated-top');
  await page.locator('.view-buttons').getByRole('button', { name: 'Bottom', exact: true }).click();
  await shot(page, 'simulated-bottom');
  await cam(page).getByRole('button', { name: 'Stop' }).click();

  const got: { name: string; text: string }[] = [];
  page.on('download', async (d) => got.push({ name: d.suggestedFilename(), text: readFileSync((await d.path())!, 'utf8') }));
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await expect.poll(() => got.length).toBe(2);
  got.sort((a, b) => a.name.localeCompare(b.name));
  expect(got.map((f) => f.name)).toEqual(['job-side-1-top-1-1-4in-flat-end-mill.tap', 'job-side-2-bottom-1-1-4in-flat-end-mill.tap']);
  expect(got[0]!.text).toContain('Pin holes');
  expect(got[1]!.text).toContain('Pocket2');
  expect(got[1]!.text).not.toContain('Pocket1');
});
