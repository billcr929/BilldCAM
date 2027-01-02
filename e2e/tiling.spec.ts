import { expect, test, type Page } from '@playwright/test';

// A coat rack 60" long on a machine that moves 32", from stock setup to a file for each tile.

const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const setup = (page: Page) => page.getByRole('group', { name: 'Stock setup' });
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : undefined);
async function type(page: Page, box: string, v: string) {
  await setup(page).getByLabel(box, { exact: true }).fill(v);
  await setup(page).getByLabel(box, { exact: true }).press('Enter');
}
/** Opens the job in coat-rack.billd: a groove, five peg holes and the outline. */
async function openRack(page: Page, url = '/') {
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  await page.goto(url);
  await expect(page.getByText('Untitled.billd')).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
  await chooser.setFiles('e2e/coat-rack.billd');
}

test('a long board is cut in tiles', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await openRack(page);
  await expect(cam(page).getByTestId('stock-summary')).toContainText('60.000" × 9.000"');

  await cam(page).getByRole('button', { name: 'Edit' }).click();
  await expect(setup(page).getByLabel('Machine travel')).toHaveCount(0);
  await setup(page).getByRole('button', { name: 'Along X' }).click();
  // Nothing is known about the machine until it is typed.
  await expect(setup(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await type(page, 'Machine travel', '0');
  await expect(setup(page).getByLabel('Machine travel')).toHaveAttribute('aria-invalid', 'true');
  await type(page, 'Machine travel', '32');
  await expect(setup(page).getByLabel('Machine travel')).not.toHaveAttribute('aria-invalid', 'true');
  await setup(page).getByRole('button', { name: 'Pins' }).click();
  await type(page, 'From end', '0.5');
  await shot(page, '1-stock-setup');
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(cam(page).getByTestId('stock-summary')).toContainText(/2 tiles · slide \d+\.\d+" left/);
  await expect(cam(page).getByTestId('stock-summary')).toContainText('Pins up to 1.000" long');
  await shot(page, '2-tiles');

  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  const sim = page.getByRole('region', { name: 'Simulator' });
  const bar = sim.getByRole('group', { name: 'Simulation' });
  await expect(bar).toContainText('Tile 1: Pin holes', { timeout: 60_000 });
  await bar.getByRole('button', { name: 'Pause' }).click();
  await bar.getByLabel('Time').evaluate((el: HTMLInputElement) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, String(Number(el.max) * 0.72));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(bar).toContainText('Tile 2: ');
  await expect(bar.getByRole('alert')).toHaveCount(0);
  await shot(page, '3-second-tile');
  await expect(sim.getByText('Cuts past the edge of the stock')).toHaveCount(0);
  await sim.getByRole('button', { name: 'Close' }).click();

  const names: string[] = [];
  page.on('download', (d) => names.push(d.suggestedFilename()));
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'One file per bit' }).click();
  await expect.poll(() => names.length).toBe(2);
  expect(names.sort()).toEqual([expect.stringContaining('tile-1-of-2'), expect.stringContaining('tile-2-of-2')]);

  // A pin that lands on the part stops the job, and says so.
  await cam(page).getByRole('button', { name: 'Edit' }).click();
  await type(page, 'From front', '4.5');
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(cam(page).getByRole('alert')).toContainText('pin');
  await expect(cam(page).getByRole('button', { name: 'Save G-code' })).toBeDisabled();

  // The machine's travel is remembered for the next job.
  expect(await page.evaluate(() => localStorage.getItem('billdcam.travel.v1'))).toContain('812.8');
  expect(errors).toEqual([]);
});

test('without the section there is no sign of tiling', async ({ browser }) => {
  const page = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
  await openRack(page, 'http://localhost:4173/');
  await cam(page).getByRole('button', { name: 'Edit' }).click();
  await expect(setup(page).getByText('Safe Z')).toBeVisible();
  await expect(setup(page).getByText('Tiling')).toHaveCount(0);
  await page.close();
});
