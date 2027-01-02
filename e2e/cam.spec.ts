import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { IN, centredStock, rectCommand, run } from '../src/cam/testJobs';
import { serializeDocument } from '../src/core/file';
import { createDocument } from '../src/core/model';
import { findLoops } from '../src/core/regions';

// Stage 5: the coaster (without text) from sketch to G-code. Draw, extrude,
// pocket, set up stock, OK the proposed toolpaths, simulate, save G-code.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await fit(page);
});

test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

const fit = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-6 * 25.4, -6 * 25.4, 6 * 25.4, 6 * 25.4));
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

const build = (page: Page) => page.getByRole('group', { name: 'Build' });
const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });

/** The coaster without text: a 4" disc, 0.5" thick, with a 3.25" pocket 0.2" deep. */
async function buildCoaster(page: Page) {
  await page.keyboard.press('c');
  await clickAt(page, 0, 0);
  await clickAt(page, 2, 0);
  await clickAt(page, 0, 0);
  await page.getByLabel('Diameter').fill('3.25');
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('Escape');
  await clickAt(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await build(page).getByRole('button', { name: 'OK' }).click();
  await clickAt(page, 0.5, 0.5);
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await build(page).getByLabel('Distance').fill('0.2');
  await build(page).getByRole('button', { name: 'OK' }).click();
}

test('cuts the coaster: stock setup, show and OK, simulate, Mach3 G-code', async ({ page }) => {
  test.setTimeout(90_000); // The simulator is slow without a graphics card.
  await buildCoaster(page);
  await expect(cam(page).getByText('Set up stock first')).toBeVisible();
  await expect(cam(page).getByRole('button', { name: 'Save G-code' })).toBeDisabled();

  // Stock setup starts from the outline plus 1/2"; nothing is saved until OK.
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await expect(setup.getByText('Circle 4.000" × 4.000"')).toBeVisible();
  await expect(setup.getByLabel('Width (X)')).toHaveValue('5.000');
  await expect(setup.getByLabel('Depth (Y)')).toHaveValue('5.000');
  await setup.getByRole('button', { name: 'Centre' }).click();
  await expect(setup.getByLabel('Material')).toHaveValue('hard-maple');
  await setup.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('stock-summary')).toContainText('5.000" × 5.000" × 0.500"');
  await expect(page.getByTestId('stock-summary')).toContainText('Z zero top · X/Y centre');

  // Bits live in the library. Materials ship no numbers; the user types their own over the bit's starting values.
  await cam(page).getByRole('button', { name: 'Bit library' }).click();
  const bits = page.getByRole('dialog', { name: 'Bit library' });
  const bit = '1/4" Flat End Mill';
  // Bits are grouped by type, smallest first.
  await expect(bits.locator('.lib-name')).toHaveText(['1/16" Flat End Mill', '1/8" Flat End Mill', '1/4" Flat End Mill', '1" Surfacing', '1/8" Ball Nose', '1/4" Ball Nose', '60° V-bit', '90° V-bit']);
  await bits.getByRole('button', { name: bit }).click();
  await expect(bits.getByLabel('Feed rate')).toHaveValue('');
  await expect(bits.getByLabel('Feed rate')).toHaveAttribute('placeholder', '80.0');
  for (const [box, v] of [['Spindle speed', '18000'], ['Feed rate', '60'], ['Plunge rate', '20'], ['Pass depth', '0.125'], ['Stepover', '40']]) {
    await bits.getByLabel(box!).fill(v!);
    await bits.getByLabel(box!).press('Enter');
  }
  await bits.getByRole('button', { name: 'OK' }).click();
  await expect(bits).toHaveCount(0);

  // Smart CAM suggests a pocket and the outline only when asked; OK accepts them.
  await expect(cam(page).getByText('No toolpaths')).toBeVisible();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await expect(cam(page).getByText('Pocket1')).toBeVisible();
  await expect(cam(page).getByText('Extrude1 outline')).toBeVisible();
  await expect(cam(page).getByLabel('Operation for Pocket1')).toHaveValue('pocket');
  await expect(cam(page).getByLabel('Operation for Extrude1 outline')).toHaveValue('profileOutside');
  await cam(page).getByRole('button', { name: 'OK' }).click();
  await expect(cam(page).locator('.tag')).toHaveCount(0);
  await expect(page.getByTestId('cam-total')).not.toHaveText('Total 0:00');

  // Settings: four tabs on the outline.
  await cam(page).getByRole('button', { name: 'Settings for Extrude1 outline' }).click();
  await expect(cam(page).getByLabel('Tabs', { exact: true })).toBeChecked();
  await expect(cam(page).getByLabel('Number of tabs')).toHaveValue('4');
  // The bit's numbers show as the toolpath's own until changed.
  await expect(cam(page).getByLabel('Feed rate')).toHaveValue('60.0');
  await expect(cam(page).getByLabel('Cut depth')).toHaveValue('0.500');

  // Ramping is on, with no angle filled in; one can be typed, and ramping turned off.
  await expect(cam(page).getByLabel('Ramp in')).toBeChecked();
  const angle = cam(page).getByLabel('Ramp angle');
  await expect(angle).toHaveValue('');
  await angle.fill('60');
  await angle.press('Enter');
  await expect(angle).toHaveAttribute('aria-invalid', 'true');
  await angle.fill('3');
  await angle.press('Enter');
  await expect(angle).toHaveValue('3');
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS });
  await angle.fill('');
  await angle.press('Enter');
  await cam(page).getByLabel('Ramp in').click();
  await expect(angle).toHaveCount(0);
  await cam(page).getByLabel('Ramp in').click();

  // Simulate opens the simulator with this job's G-code. It plays by itself; pause, scrub, step, play to the end.
  await cam(page).getByRole('button', { name: 'Simulate' }).click();
  const screen = page.getByRole('region', { name: 'Simulator' });
  const sim = screen.getByRole('group', { name: 'Simulation' });
  await expect(screen.getByTestId('sim-view')).toBeVisible();
  const time = sim.getByRole('slider', { name: 'Time' });
  const now = async () => Number(await time.inputValue());
  // The bar comes once the job has been worked out, which takes a slow computer a while.
  await expect(sim.getByText('Pocket1')).toBeVisible({ timeout: 60_000 });
  const length = Number(await time.getAttribute('max'));
  await expect.poll(now).toBeGreaterThan(0);
  await sim.getByRole('button', { name: 'Pause' }).click();
  const paused = await now();
  await page.waitForTimeout(200);
  expect(await now()).toBe(paused);
  await sim.getByRole('button', { name: 'Next toolpath' }).click();
  await expect(sim.getByText('Extrude1 outline')).toBeVisible();
  const outline = await now();
  expect(outline).toBeGreaterThan(paused);
  // Space plays and pauses.
  await page.keyboard.press(' ');
  await expect.poll(now).toBeGreaterThan(outline);
  await page.keyboard.press(' ');
  await expect(sim.getByRole('button', { name: 'Play' })).toBeVisible();
  await time.fill(String(Math.round(length * 0.25)));
  await expect(sim.getByText('Pocket1')).toBeVisible();
  await expect(sim.getByTestId('sim-position')).toContainText('Z -0.1');
  await expect(screen.getByRole('group', { name: 'G-code' }).locator('.on')).toHaveCount(1);
  await sim.getByLabel('Speed').selectOption('100');
  await time.fill(String(Math.round(length * 0.98)));
  await sim.getByRole('button', { name: 'Play' }).click();
  // The jump cuts most of the job in one go, drawn here without a graphics card.
  await expect.poll(now, { timeout: 60_000 }).toBeCloseTo(length, 3);
  await expect(screen.getByRole('alert')).toHaveCount(0);
  await expect(screen.getByRole('list', { name: 'Problems' })).toHaveCount(0);
  await expect(screen.locator('.form-error')).toHaveCount(0);
  // Its keys don't reach the drawing behind it.
  await page.keyboard.press('Control+z');
  await screen.getByRole('button', { name: 'Close' }).click();
  await expect(cam(page).getByLabel('Operation for Pocket1')).toBeVisible();

  // Save G-code: one bit, so one Mach3 file. It matches the golden file the unit tests check.
  const wait = page.waitForEvent('download');
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'One file per bit' }).click();
  const download = await wait;
  expect(download.suggestedFilename()).toBe('job-1-1-4in-flat-end-mill.tap');
  const text = readFileSync((await download.path())!, 'utf8');
  const golden = readFileSync('src/cam/golden/coaster-inch.tap', 'utf8');
  expect(text.replace(/^N10 \( Job: .*\)$/m, '')).toBe(golden.replace(/^N10 \( Job: .*\)$/m, ''));

  // Another machine: the file follows it, and the choice is still there next time.
  await expect(cam(page).getByLabel('Machine')).toHaveValue('mach3');
  await cam(page).getByLabel('Machine').selectOption('GRBL');
  const waitNc = page.waitForEvent('download');
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'One file per bit' }).click();
  const nc = await waitNc;
  expect(nc.suggestedFilename()).toBe('job-1-1-4in-flat-end-mill.nc');
  expect(readFileSync((await nc.path())!, 'utf8')).toMatch(/^\( Job: .*\)\nG90 G94 G17\nG91\.1\nG20\nG54\n/);
  await page.reload();
  // The unsaved coaster is offered back first.
  await page.getByRole('dialog').getByRole('button', { name: 'Not now' }).click();
  await expect(cam(page).getByLabel('Machine')).toHaveValue('grbl');
});

test('G-code always has the last edit, even when saved straight after it', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Settings for Extrude1 outline' }).click();
  await expect(cam(page).getByLabel('Feed rate')).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    // Type a feed, press Enter and click Save with no time in between.
    page.evaluate(() => {
      const box = document.querySelector<HTMLInputElement>('.tp-settings [aria-label="Feed rate"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, '33');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save G-code')!.click();
    }).then(() => page.getByRole('dialog').getByRole('button', { name: 'One file per bit' }).click()),
  ]);
  expect(readFileSync((await download.path())!, 'utf8')).toContain('F33.0000');
});

test('picks X/Y zero by clicking a point, and draws stock as a rectangle', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByRole('button', { name: 'Size' }).click();
  await setup.getByRole('button', { name: 'Draw' }).click();
  // Drawing is done in 2D, where the canvas is wider without the side panel. Let it take its size first.
  await page.waitForTimeout(100);
  await fit(page);
  const [x0, y0] = await at(page, -3, -3);
  const [x1, y1] = await at(page, 3, 2);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 5 });
  await page.mouse.up();
  await expect(setup.getByLabel('Width (X)')).toHaveValue('6.000');
  await expect(setup.getByLabel('Depth (Y)')).toHaveValue('5.000');
  // The circle's centre point.
  await setup.getByRole('button', { name: 'Pick point' }).click();
  // The canvas changes size when picking starts; let it settle.
  await page.waitForTimeout(100);
  await fit(page);
  await clickAt(page, 0, 0);
  await expect(setup.getByText('Sketch point')).toBeVisible();
  await setup.getByLabel('Thickness', { exact: true }).getByRole('button', { name: 'Custom' }).click();
  await setup.getByRole('textbox', { name: 'Thickness' }).fill('0.75');
  await setup.getByRole('textbox', { name: 'Thickness' }).press('Enter');
  await setup.getByRole('button', { name: 'Bottom' }).first().click();
  await setup.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('stock-summary')).toContainText('6.000" × 5.000" × 0.750"');
  // Model at the bottom of a thicker board: smart CAM suggests a surfacing pass.
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await expect(cam(page).getByText('Surface')).toBeVisible();
});

test('saves the job with its stock and toolpaths, and opens it again', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  // Nothing typed yet: it cuts with the bit's starting values, and says so.
  await expect(cam(page).getByRole('button', { name: 'Save G-code' })).toBeEnabled();
  await cam(page).getByRole('button', { name: 'Settings for Pocket1' }).click();
  await expect(cam(page).getByText('Starting values')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  expect(download.suggestedFilename()).toBe('job.billd');
  const path = (await download.path())!;

  await page.getByRole('menuitem', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: 'New', exact: true }).click();
  await expect(cam(page).getByText('Not set')).toBeVisible();

  // The round trip makes sure the browser is listening for the file chooser before it opens.
  const opening = page.waitForEvent('filechooser');
  await page.evaluate(() => 0);
  await page.keyboard.press('Control+o');
  const chooser = await opening;
  await chooser.setFiles(path);
  await expect(page.getByTestId('stock-summary')).toContainText('5.000" × 5.000" × 0.500"');
  await expect(cam(page).getByText('Extrude1 outline')).toBeVisible();
  await expect(cam(page).locator('.tag')).toHaveCount(0);
});

test('Size from a shape: picks a shape by clicking its outline or inside it', async ({ page }) => {
  await buildCoaster(page);
  await page.keyboard.press('r');
  await clickAt(page, -3, -3);
  await clickAt(page, 3, 3);
  await page.keyboard.press('Escape');
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByRole('button', { name: 'Size' }).click();
  await expect(setup.getByRole('button', { name: 'Draw' })).toBeVisible();
  // Shape switches straight away and waits for a click.
  await setup.getByRole('button', { name: 'Shape', exact: true }).click();
  await expect(setup.getByRole('button', { name: 'Shape', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(setup.getByRole('button', { name: 'Pick shape' })).toHaveAttribute('aria-pressed', 'true');
  // A click on the coaster's outline picks the coaster, not the rectangle around it.
  await clickAt(page, 2, 0);
  await expect(setup.getByText('Circle 4.000" × 4.000"')).toBeVisible();
  await expect(setup.getByLabel('Width (X)')).toHaveValue('5.000');
  // A click inside the rectangle, outside the coaster, picks the rectangle.
  await setup.getByRole('button', { name: 'Pick shape' }).click();
  await clickAt(page, 2.5, 2.5);
  await expect(setup.getByLabel('Width (X)')).toHaveValue('7.000');
});

test('a click as the 2D view comes back lands where it was made', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByRole('button', { name: 'Size' }).click();
  await expect(setup.getByRole('button', { name: 'Draw' })).toBeVisible();
  // Setup hid the 2D view. Shape shows it again; click it before the browser has drawn a frame.
  await page.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Shape')!.click();
    return Promise.resolve().then(() => {
      const el = document.querySelector('[data-testid=view-2d]')!;
      const b = el.getBoundingClientRect();
      // 2" right of the middle, with the 12" area fitted as `fit` does.
      const x = b.left + b.width / 2 + (2 / 12) * (Math.min(b.width, b.height) - 80);
      el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: b.top + b.height / 2, button: 0, pointerId: 1 }));
    });
  });
  await expect(setup.getByText('Circle 4.000" × 4.000"')).toBeVisible();
});

test('makes a toolpath by hand: pick shapes, depths, finishing, save to bit', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByRole('button', { name: 'Centre' }).click();
  await setup.getByRole('button', { name: 'OK' }).click();

  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  // No toolpath is made until a shape is clicked.
  await expect(cam(page).getByTestId('tp-pending')).toContainText('pick the shapes to cut');
  expect((await page.evaluate(() => (window as unknown as { billdcam: { getDocument(): { toolpaths: unknown[] } } }).billdcam.getDocument())).toolpaths).toHaveLength(0);
  await clickAt(page, 0.5, 0.5);
  await expect(cam(page).getByText('Pocket 1')).toBeVisible();
  await expect(cam(page).getByTestId('tp-pending')).toHaveCount(0);
  await expect(cam(page).getByText('1 shape', { exact: true })).toBeVisible();
  await expect(cam(page).getByRole('button', { name: 'Pick shapes' })).toHaveAttribute('aria-pressed', 'true');
  // The depth comes from the Cut that made the shape, as an equation that follows it.
  await expect(cam(page).getByLabel('Cut depth')).toHaveValue('Pocket1.depth');
  await expect(cam(page).getByLabel('Start depth')).toHaveValue('0.000');
  await cam(page).getByLabel('Cut depth').fill('Pocket1.depth - 0.05');
  await cam(page).getByLabel('Cut depth').press('Enter');
  await expect(cam(page).getByLabel('Cut depth')).toHaveValue('Pocket1.depth - 0.05');
  await expect(cam(page).getByText('1/4" Flat End Mill · 0.150"')).toBeVisible();
  await cam(page).getByLabel('Cut depth').fill('0.2');
  await cam(page).getByLabel('Cut depth').press('Enter');
  await expect(cam(page).getByLabel('Cut depth')).toHaveValue('0.200');
  await expect(cam(page).getByText('Starting values')).toBeVisible();
  for (const [box, v] of [['Spindle speed', '18000'], ['Feed rate', '60'], ['Plunge rate', '20'], ['Pass depth', '0.125'], ['Stepover', '40']]) {
    await cam(page).getByLabel(box, { exact: true }).fill(v);
    await cam(page).getByLabel(box, { exact: true }).press('Enter');
  }
  // Plunge and stepover match the starting values, so they still count as such until saved.
  await expect(cam(page).getByText('Starting values: plunge, stepover')).toBeVisible();
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save G-code' })).toBeEnabled();

  // Tabs are their own tick (profiles only).
  await expect(cam(page).getByLabel('Tabs', { exact: true })).toHaveCount(0);
  // Bill's pocket panel: no Advanced or chip load any more.
  await expect(cam(page).getByLabel('Advanced')).toHaveCount(0);
  await expect(cam(page).getByLabel('Chip load')).toHaveCount(0);
  // Multiple depths: on, with the pass depth from the bit.
  await expect(cam(page).getByLabel('Multiple depths')).toBeChecked();
  await expect(cam(page).getByLabel('Pass depth', { exact: true })).toHaveValue('0.125');
  // A finishing stepdown and side finishing passes.
  await cam(page).getByLabel('Finishing stepdown').click();
  await cam(page).getByLabel('Finishing stepdown depth').fill('0.01');
  await cam(page).getByLabel('Finishing stepdown depth').press('Enter');
  await cam(page).getByLabel('Side finishing passes').click();
  await cam(page).getByLabel('Side finish passes').fill('2');
  await cam(page).getByLabel('Side finish passes').press('Enter');
  await cam(page).getByLabel('Side finish stepover').fill('0.005');
  await cam(page).getByLabel('Side finish stepover').press('Enter');
  await cam(page).getByLabel('Side finish feed rate').fill('40');
  await cam(page).getByLabel('Side finish feed rate').press('Enter');
  await cam(page).getByLabel('Repeat last pass').click();
  await expect(cam(page).getByLabel('Repeat last pass')).toBeChecked();
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  {
    const d = await page.evaluate(() => (window as unknown as { billdcam: { getDocument(): { toolpaths: { bottomFinish?: { leave: number }; sideFinish?: { passes: number; feed?: number; repeat?: boolean } }[] } } }).billdcam.getDocument());
    expect(d.toolpaths[0]!.bottomFinish!.leave).toBeCloseTo(0.254, 6);
    expect(d.toolpaths[0]!.sideFinish).toMatchObject({ passes: 2, repeat: true });
    expect(d.toolpaths[0]!.sideFinish!.feed).toBeCloseTo(40 * 25.4, 6);
  }
  // The bit's parameters fold away under it.
  await cam(page).getByRole('button', { name: /Bit parameters/ }).click();
  await expect(cam(page).getByLabel('Spindle speed')).toHaveCount(0);
  await expect(cam(page).locator('.nums-sum')).toContainText('18000 rpm');
  await cam(page).getByRole('button', { name: /Bit parameters/ }).click();
  await expect(cam(page).getByLabel('Spindle speed')).toBeVisible();

  // Save to bit: the numbers become the bit's, and the toolpath follows the bit.
  await cam(page).getByRole('button', { name: 'Save to bit' }).click();
  await expect(cam(page).getByRole('button', { name: 'Save to bit' })).toHaveCount(0);
  await expect(cam(page).getByText('Starting values')).toHaveCount(0);
  await expect(cam(page).getByLabel('Feed rate', { exact: true })).toHaveValue('60.0');
  const doc = await page.evaluate(() => (window as unknown as { billdcam: { getDocument(): { stock: { material: { cuts: { toolId: string; feed: number }[] } } } } }).billdcam.getDocument());
  expect(doc.stock.material.cuts.find((c) => c.toolId === 'em250')!.feed).toBeCloseTo(60 * 25.4, 6);
});

test('finishing numbers from an older job still show', async ({ page }) => {
  let doc = run(createDocument('in'), rectCommand(0, 0, 4, 4), { type: 'setStock', stock: centredStock(5, { thickness: { kind: 'custom', t: 0.5 * IN } }) });
  const key = findLoops(doc, true)[0]!.key;
  doc = run(doc, {
    type: 'addToolpath',
    toolpath: { name: 'Old', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [key], cutDepth: 5, bottomFinish: { passes: 2, leave: 0.2, stepover: 0.15 }, sideFinish: { passes: 1, step: 0.1, depth: 2.54, reverse: false } },
  });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
  await chooser.setFiles({ name: 'old.billd', mimeType: 'application/json', buffer: Buffer.from(serializeDocument(doc)) });
  await cam(page).getByRole('button', { name: 'Settings for Old' }).click();
  await expect(cam(page).getByLabel('Side finish pass depth')).toHaveValue('0.100');
  await expect(cam(page).getByLabel('Finishing stepdown passes')).toHaveValue('2');
  await expect(cam(page).getByLabel('Finishing stepdown stepover')).toHaveValue('15');
});

test('a suggestion opens for editing like any toolpath', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await expect(cam(page).locator('.tag')).toHaveCount(2);
  await cam(page).getByRole('button', { name: 'Settings for Pocket1' }).click();
  // Taken into the list and opened; the other suggestion still waits for OK.
  await expect(cam(page).getByLabel('Toolpath name')).toHaveValue('Pocket1');
  await expect(cam(page).locator('.tag')).toHaveCount(1);
  await cam(page).getByLabel('Cut depth').fill('0.1');
  await cam(page).getByLabel('Cut depth').press('Enter');
  await expect(cam(page).getByText('1/4" Flat End Mill · 0.100"')).toBeVisible();
});

test('drags a toolpath to change the cutting order', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('toolpath-0')).toContainText('Pocket1');
  const row0 = (await page.getByTestId('toolpath-0').boundingBox())!;
  const handle = (await cam(page).getByLabel('Drag Extrude1 outline').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(row0.x + row0.width / 2, row0.y + 8, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByTestId('toolpath-0')).toContainText('Extrude1 outline');
  await expect(page.getByTestId('toolpath-1')).toContainText('Pocket1');
});

test('a job with its stock removed, or its zero shape deleted, saves and opens again', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByRole('button', { name: 'Pick point' }).click();
  // The canvas changes size when picking starts; let it settle.
  await page.waitForTimeout(100);
  await fit(page);
  await clickAt(page, 0, 0);
  await expect(setup.getByText('Sketch point')).toBeVisible();
  await setup.getByRole('button', { name: 'Size' }).click();
  await setup.getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('toolpath-1')).toBeVisible();

  const save = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    // Opening before the save has finished would ask about unsaved changes.
    await expect(page.getByText(/ •$/)).toHaveCount(0);
    return (await download.path())!;
  };
  const open = async (path: string) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
    await chooser.setFiles(path);
  };

  // Both circles share the zero point; deleting them leaves zero where it was.
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('status')).toHaveText('X/Y zero stays at 0.000", 0.000"');
  let path = await save();
  await open(path);
  await expect(page.getByTestId('stock-summary')).toContainText('X/Y 0.000", 0.000"');

  await cam(page).getByRole('button', { name: 'Edit', exact: true }).first().click();
  await setup.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByTestId('kept-toolpaths')).toHaveText('2 toolpaths kept');
  path = await save();
  await open(path);
  await expect(page.getByTestId('kept-toolpaths')).toHaveText('2 toolpaths kept');
});

test('a job with settings this version can’t read opens only as a copy', async ({ page }) => {
  const job = {
    format: 'billdcam',
    version: 1,
    units: 'in',
    layers: [{ id: 'L1', name: 'Parts' }],
    jigs: [{ id: 'A2', name: 'Jig 1' }],
  };
  const file = { name: 'cabinet.billd', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(job)) };
  const open = async () => {
    await page.getByRole('menuitem', { name: 'File' }).click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Open…' }).click()]);
    await chooser.setFiles(file);
  };
  const ask = page.getByRole('dialog', { name: 'cabinet.billd has settings this version can’t read' });
  await open();
  await expect(ask.getByText('Job: jigs')).toBeVisible();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  await expect(page.getByText('Untitled.billd')).toBeVisible();

  await open();
  await ask.getByRole('button', { name: 'Open a copy' }).click();
  await expect(page.getByText('cabinet (copy).billd')).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  expect(download.suggestedFilename()).toBe('cabinet (copy).billd');
});

test('Save and Cancel at the bottom of a toolpath’s settings (Bill, 12-30)', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  const toolpaths = () => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): { toolpaths: { name: string; feed?: number }[] } } }).billdcam.getDocument().toolpaths);
  const before = await toolpaths();

  // Cancel: the changes show while editing, then the toolpath is as it was.
  await cam(page).getByRole('button', { name: 'Settings for Pocket1' }).click();
  await cam(page).getByLabel('Toolpath name').fill('Changed');
  await cam(page).getByLabel('Toolpath name').press('Enter');
  await cam(page).getByLabel('Feed rate').fill('33');
  await cam(page).getByLabel('Feed rate').press('Enter');
  await expect(cam(page).getByText('Changed')).toBeVisible();
  await cam(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(cam(page).getByLabel('Toolpath name')).toHaveCount(0);
  expect(await toolpaths()).toEqual(before);

  // Save keeps them and closes.
  await cam(page).getByRole('button', { name: 'Settings for Pocket1' }).click();
  await cam(page).getByLabel('Feed rate').fill('33');
  await cam(page).getByLabel('Feed rate').press('Enter');
  await cam(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(cam(page).getByLabel('Toolpath name')).toHaveCount(0);
  expect((await toolpaths()).find((t) => t.name === 'Pocket1')!.feed).toBeCloseTo(33 * 25.4, 3);

  // A new toolpath is not kept on Cancel.
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await clickAt(page, 0.5, 0.5);
  await expect(cam(page).getByText('Pocket 2')).toBeVisible();
  await cam(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(cam(page).getByText('Pocket 2')).toHaveCount(0);
  expect(await toolpaths()).toHaveLength(2);
});

test('settings open for one job close when another is opened', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  const [saved] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  const path = await saved.path();
  await cam(page).getByRole('button', { name: 'Settings for Pocket1' }).click();
  await expect(cam(page).getByLabel('Toolpath name')).toBeVisible();
  await page.getByRole('menuitem', { name: 'File' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Open…' }).click()]);
  await chooser.setFiles(path);
  // Its Cancel would have put the first job's toolpath into the second.
  await expect(cam(page).getByLabel('Toolpath name')).toHaveCount(0);
  await expect(cam(page).getByRole('button', { name: 'Settings for Pocket1' })).toBeVisible();
});

test('saves G-code for the selected toolpaths only (Bill, 12-30)', async ({ page }) => {
  await buildCoaster(page);
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByRole('button', { name: 'Suggest' }).click();
  await cam(page).getByRole('button', { name: 'OK' }).click();
  const names = async () => {
    const wait = page.waitForEvent('download');
    await page.getByRole('dialog').getByRole('button', { name: 'One file per toolpath' }).click();
    return [(await wait).suggestedFilename()];
  };
  // Nothing picked: no box, every ticked toolpath.
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await expect(page.getByRole('dialog').getByLabel('Selected toolpaths only')).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

  // One picked, the box ticked: one file.
  await page.getByTestId('toolpath-1').locator('.tp-main').click({ position: { x: 40, y: 8 } });
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByLabel('Selected toolpaths only').check();
  expect(await names()).toEqual([expect.stringContaining('extrude1-outline')]);

  // Ctrl picks a second row as well: both are saved.
  await page.getByTestId('toolpath-0').locator('.tp-main').click({ position: { x: 40, y: 8 }, modifiers: ['Control'] });
  await expect(page.locator('.tp-row.picked')).toHaveCount(2);
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await page.getByRole('dialog').getByLabel('Selected toolpaths only').check();
  const downloads: string[] = [];
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  await page.getByRole('dialog').getByRole('button', { name: 'One file per toolpath' }).click();
  await expect.poll(() => downloads.length).toBe(2);
  // Without the box, every ticked toolpath again.
  await cam(page).getByRole('button', { name: 'Save G-code' }).click();
  await expect(page.getByRole('dialog').getByLabel('Selected toolpaths only')).not.toBeChecked();
});
