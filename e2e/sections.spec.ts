import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { SECTIONS } from '../src/ui/sectionList';
import { closeSettings, flip, openSettings, openSetup, pickTool, settings, setup } from './ui';

// The switches in Settings: what shows with everything off, switching sections on
// and off, and that no switch ever changes a job.

const FONTS = 'node_modules/@expo-google-fonts';
const SLAB = `${FONTS}/roboto-slab/700Bold/RobotoSlab_700Bold.ttf`;

test.use({ storageState: { cookies: [], origins: [] } });

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
});

test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

type Doc = { toolpaths: { op: string; plungeStraight?: boolean; clears?: string }[]; stock: unknown };
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const tools = (page: Page) => page.getByRole('toolbar', { name: 'Tools' });
const toast = (page: Page) => page.locator('.toast');

/** Turn switches over in Settings; `All on` and `All off` are its buttons. */
async function switches(page: Page, ...names: string[]) {
  await openSettings(page);
  for (const n of names) await (n.startsWith('All ') ? settings(page).getByRole('button', { name: n }).click() : flip(page, n));
  await closeSettings(page);
}
const switchedOn = (page: Page) => settings(page).getByTestId('settings-page').locator('.seg-group').filter({ has: page.locator('button[aria-pressed="true"]', { hasText: 'On' }) }).evaluateAll((all) => all.map((g) => g.getAttribute('aria-label')));
async function toolMenu(page: Page, group: string) {
  await tools(page).getByRole('button', { name: `${group} tools` }).click();
  const out = await page.getByRole('menu').locator('.label').allTextContents();
  await page.keyboard.press('Escape');
  return out;
}
async function items(page: Page, menu: string) {
  await page.getByRole('menuitem', { name: menu, exact: true }).click();
  const out = await page.getByRole('menu').locator('.label').allTextContents();
  await page.keyboard.press('Escape');
  return out;
}

test('starts as round 1, with the simulator on', async ({ page }) => {
  await expect(tools(page).locator('.tb')).toHaveText(['Select', 'Line', 'Arc', 'Circle', 'Rectangle', 'Polygon', 'Offset', 'Extrude', 'Cut', 'Carve', 'SVG, DXF']);
  expect(await tools(page).locator('.tool-head').allTextContents()).toEqual(['Draw ▾', 'Edit ▾', 'Build ▾', 'Insert ▾']);
  expect(await toolMenu(page, 'Draw')).toEqual(['Line', 'Arc', 'Circle', 'Rectangle', 'Polygon', 'Curve']);
  expect(await items(page, 'File')).toEqual(['New', 'Open…', 'Save', 'Save as…', 'Import SVG or DXF…']);
  expect(await items(page, 'CAM')).toEqual(['Stock setup…', 'Bit library…', 'Simulate', 'Simulate G-code file…', 'Save G-code…']);
  await expect(setup(page)).toHaveCount(0);
  await expect(page.getByLabel('Machine')).toHaveCount(0);
  await expect(page.getByText('Variables', { exact: true })).toHaveCount(0);
  await expect(page.getByText('3D models', { exact: true })).toHaveCount(0);
  await openSettings(page);
  expect(await switchedOn(page)).toEqual(['Simulator']);
  await page.keyboard.press('Escape');
  await expect(settings(page)).toHaveCount(0);
  // Keys of tools that are off do nothing.
  for (const k of ['n', 't', 'd', 'k', 'f', 'x']) await page.keyboard.press(k);
  await expect(tools(page).getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('complementary', { name: 'Text' })).toHaveCount(0);
});

test('switches bring what they need, take what needs them, and are kept', async ({ page }) => {
  const says = settings(page).getByRole('status');
  await openSettings(page);
  await flip(page, 'Inlays');
  expect((await switchedOn(page)).sort()).toEqual(['Inlays', 'Ramps', 'Several stocks', 'Simulator', 'V-carve', 'V-carve clearing']);
  await expect(says).toHaveText('Also on: Ramps, V-carve, V-carve clearing, Several stocks');
  await flip(page, 'V-carve');
  await expect(says).toHaveText('Also off: V-carve clearing, Inlays');
  await closeSettings(page);
  await page.reload();
  await openSettings(page);
  expect((await switchedOn(page)).sort()).toEqual(['Ramps', 'Several stocks', 'Simulator']);
});

test('every section can be switched on and off by itself', async ({ page }) => {
  const before = await getDoc(page);
  for (const s of SECTIONS) {
    await switches(page, 'All off', s.label);
    await expect(tools(page)).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'CAM panel' })).toBeVisible();
  }
  await switches(page, 'All on');
  await expect(tools(page).locator('.tb')).toHaveCount(20);
  await switches(page, 'All off');
  await expect(tools(page).locator('.tb')).toHaveCount(11);
  expect(await getDoc(page)).toEqual(before);
});

test('a saved job with V-carving and text opens, cuts and saves the same with everything off', async ({ page }) => {
  // Make the job with everything on.
  await switches(page, 'All on');
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New' }).click();
  const cam = page.getByRole('complementary', { name: 'CAM panel' });
  const type = async (label: string, v: string) => {
    const box = setup(page).getByRole('textbox', { name: label, exact: true });
    await box.fill(v);
    await box.press('Enter');
  };
  await openSetup(page);
  for (const [l, v] of [['Width (X)', '8'], ['Depth (Y)', '4'], ['Thickness', '0.75']] as const) await type(l, v);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await pickTool(page, 'Text');
  const text = page.getByRole('complementary', { name: 'Text' });
  await page.getByTestId('font-file').setInputFiles(SLAB);
  await expect(text.getByRole('button', { name: 'Font', exact: true })).not.toHaveText('No font');
  await text.getByRole('textbox', { name: 'Text', exact: true }).fill('SHOP');
  await text.getByRole('button', { name: 'OK' }).click();
  await page.getByRole('menuitem', { name: 'CAM', exact: true }).click();
  await page.getByRole('menuitem', { name: 'V-carve…' }).click();
  expect((await getDoc(page)).toolpaths.map((t) => t.op)).toEqual(['vcarve']);
  const save = async (menu: string, name: string) => {
    const wait = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: menu, exact: true }).click();
    await page.getByRole('menuitem', { name }).click();
    return readFileSync(await (await wait).path(), 'utf8');
  };
  const job = await save('File', 'Save as…');
  // Arcs belong to the machine, not the job, and follow their own switch.
  await openSettings(page);
  await flip(page, 'Arc moves (G2, G3)');
  await expect(settings(page).getByRole('status')).toHaveText('Arcs go out as short lines');
  await closeSettings(page);
  const gcode = await save('CAM', 'Save G-code…');
  expect(gcode.split('\n').length).toBeGreaterThan(50);

  await openSettings(page);
  await settings(page).getByRole('button', { name: 'All off' }).click();
  await expect(settings(page).getByRole('status')).toContainText('Still used by this job: V-carve');
  await closeSettings(page);
  const same = async () => {
    // What the job uses is still there to edit.
    expect(await toolMenu(page, 'Draw')).toContain('Text');
    await expect(page.getByLabel(/^Operation for/)).toHaveValue('vcarve');
    expect(JSON.parse(await save('File', 'Save as…'))).toEqual(JSON.parse(job));
    expect(await save('CAM', 'Save G-code…')).toBe(gcode);
  };
  await same();

  // Opened fresh, on a computer with everything off.
  await page.reload();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Open…' }).click();
  await (await chooser).setFiles({ name: 'job.billd', mimeType: 'application/json', buffer: Buffer.from(job) });
  await expect(toast(page)).toContainText('This job uses V-carve');
  await same();
  await openSettings(page);
  await expect(settings(page).getByRole('listitem').filter({ has: page.getByRole('group', { name: 'Text', exact: true }) })).toContainText('In this job');
});

test('with everything off, the coaster made on screen gives the round 1 G-code', async ({ page }) => {
  await switches(page, 'All off');
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-152.4, -152.4, 152.4, 152.4));
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min(box.width - 80, box.height - 80) / 12;
  const click = (x: number, y: number) => page.mouse.click(box.x + box.width / 2 + x * scale, box.y + box.height / 2 - y * scale);
  const build = page.getByRole('group', { name: 'Build' });
  const cam = page.getByRole('complementary', { name: 'CAM panel' });

  for (const d of ['4', '3.25']) {
    await page.keyboard.press('c');
    await click(0, 0);
    await page.getByLabel('Diameter').fill(d);
    await page.getByLabel('Diameter').press('Enter');
    await page.keyboard.press('Escape');
  }
  await click(2, 0);
  await tools(page).getByRole('button', { name: 'Extrude' }).click();
  await build.getByRole('button', { name: 'OK' }).click();
  await click(0.5, 0.5);
  await tools(page).getByRole('button', { name: 'Cut' }).click();
  await expect(build.getByRole('button', { name: 'From bottom' })).toHaveCount(0);
  await build.getByLabel('Distance').fill('0.2');
  await build.getByRole('button', { name: 'OK' }).click();

  await cam.getByRole('button', { name: 'Set up' }).click();
  await expect(setup(page).getByText('Sides', { exact: true })).toHaveCount(0);
  await setup(page).getByRole('button', { name: 'Centre' }).click();
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await cam.getByRole('button', { name: 'Suggest' }).click();
  await cam.getByRole('button', { name: 'OK' }).click();
  for (const name of ['Pocket1', 'Extrude1 outline']) {
    await cam.getByRole('button', { name: `Settings for ${name}` }).click();
    for (const l of ['Ramp in', 'Material to leave on sides', 'Material to leave on bottom']) await expect(cam.getByLabel(l)).toHaveCount(0);
    for (const [l, v] of [['Spindle speed', '18000'], ['Feed rate', '60'], ['Plunge rate', '20'], ['Pass depth', '0.125'], ['Stepover', '40']] as const) {
      const field = cam.getByRole('textbox', { name: l, exact: true });
      if ((await field.count()) === 0) continue; // An outline has no stepover.
      await field.fill(v);
      await field.press('Enter');
    }
  }
  const wait = page.waitForEvent('download');
  await cam.getByRole('button', { name: 'Save G-code' }).click();
  const text = readFileSync(await (await wait).path(), 'utf8');
  expect(text.replace('( Job: job ', '( Job: coaster ')).toBe(readFileSync('src/cam/golden/coaster-inch-round1.tap', 'utf8'));
});

test('typed sizes become dimensions only with that section on', async ({ page }) => {
  const draw = async (x: number) => {
    const b = (await page.getByTestId('view-2d').boundingBox())!;
    await page.keyboard.press('r');
    await page.mouse.click(b.x + x, b.y + 400);
    await page.mouse.move(b.x + x + 60, b.y + 300, { steps: 2 });
    await page.keyboard.type('1');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    const d = (await getDoc(page)) as unknown as { constraints: object; sketch: { curves: object } };
    return [Object.keys(d.sketch.curves).length, Object.keys(d.constraints).length > 0];
  };
  expect(await draw(200)).toEqual([4, false]);
  await switches(page, 'Dimensions, constraints, fillets');
  await page.waitForFunction(() => (window as unknown as { billdcam: { solverReady(): boolean } }).billdcam.solverReady());
  expect(await draw(500)).toEqual([8, true]);
});
