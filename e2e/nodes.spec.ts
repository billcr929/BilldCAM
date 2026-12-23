import { expect, test, type Page } from '@playwright/test';

// Import artwork, close its shapes and edit it node by node.

let errors: string[] = [];
type App = { billdcam: { fitView(...b: number[]): void; getDocument(): Doc } };
interface Doc {
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, { kind: string }> };
}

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

const getDoc = (page: Page) => page.evaluate(() => (window as unknown as App).billdcam.getDocument());
const kinds = async (page: Page) => Object.values((await getDoc(page)).sketch.curves).map((c) => c.kind).sort();
const nodes = async (page: Page) =>
  Object.values((await getDoc(page)).sketch.points)
    .map((p) => [Number((p.x / 25.4).toFixed(3)), Number((p.y / 25.4).toFixed(3))])
    .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);

async function load(page: Page, body: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="12in" height="12in" viewBox="0 0 12 12" fill="none" stroke="black">${body}</svg>`;
  await page.getByTestId('import-file').setInputFiles({ name: 'art.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) });
  await expect(page.getByRole('status')).toContainText('Imported');
  await page.waitForTimeout(100); // the view fits the drawing just after it is in
  await page.evaluate(() => (window as unknown as App).billdcam.fitView(0, 0, 12 * 25.4, 12 * 25.4));
}
async function at(page: Page, xIn: number, yIn: number): Promise<[number, number]> {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((box.width - 80) / side, (box.height - 80) / side);
  return [box.x + box.width / 2 + (xIn * 25.4 - side / 2) * scale, box.y + box.height / 2 - (yIn * 25.4 - side / 2) * scale];
}
async function clickAt(page: Page, x: number, y: number, modifiers: 'Shift'[] = []) {
  for (const m of modifiers) await page.keyboard.down(m);
  await page.mouse.click(...(await at(page, x, y)));
  for (const m of modifiers) await page.keyboard.up(m);
}
async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...(await at(page, ...from)));
  await page.mouse.down();
  await page.mouse.move(...(await at(page, ...to)), { steps: 8 });
  await page.mouse.up();
}
const bar = (page: Page, name: string) => page.getByRole('group', { name, exact: true });

test('imported artwork comes in picked, and sizes in proportion', async ({ page }) => {
  await load(page, '<rect x="1" y="1" width="8" height="4"/>');
  const sel = bar(page, 'Selection');
  await expect(sel).toContainText('4 selected');
  await sel.getByLabel('W').fill('4');
  await sel.getByLabel('W').press('Enter');
  await expect(sel.getByLabel('H')).toHaveValue('2.000');
});

test('closes gaps in imported shapes', async ({ page }) => {
  // An outline that stops 0.05" short, and a wide-open U.
  await load(page, '<path d="M0 12L6 12L6 6L0 6L0 11.95"/><path d="M8 4L8 0L11 0L11 4"/>');
  await expect(page.getByRole('status')).toContainText('2 open');
  await bar(page, 'Selection').getByRole('button', { name: 'Close shapes…' }).click();
  const close = bar(page, 'Close shapes');
  await expect(close).toContainText('Next gap 0.05');
  await expect(close.getByRole('button', { name: 'Close gaps' })).toBeDisabled();
  await close.getByLabel('Largest gap').fill('0.1');
  await close.getByRole('button', { name: 'Close 1 gap' }).click();
  expect(await kinds(page)).toHaveLength(7);
  await expect(close).toContainText('1 open');
  await close.getByRole('button', { name: 'Done' }).click();
  // The U: right-click, close with a line.
  await page.mouse.click(...(await at(page, 8, 10)), { button: 'right' });
  await page.getByRole('menuitem', { name: 'Close with line' }).click();
  expect(await kinds(page)).toHaveLength(8);
  await expect(bar(page, 'Selection')).not.toContainText('open');
});

test('adds, moves and deletes nodes', async ({ page }) => {
  await load(page, '<path d="M0 12L6 12L6 6L0 6Z"/>');
  await page.keyboard.press('n');
  const box = await at(page, 6, 3);
  await page.mouse.dblclick(...box);
  expect(await kinds(page)).toHaveLength(5);
  await drag(page, [6, 3], [8, 3]);
  expect(await nodes(page)).toContainEqual([8, 3]);
  // Still the picked node: type its position, then delete it.
  await bar(page, 'Nodes').getByLabel('X').fill('9');
  await bar(page, 'Nodes').getByLabel('X').press('Enter');
  expect(await nodes(page)).toContainEqual([9, 3]);
  await bar(page, 'Nodes').getByRole('button', { name: 'Delete' }).click();
  expect(await nodes(page)).toEqual([[0, 0], [0, 6], [6, 0], [6, 6]]);
  await page.keyboard.press('Control+z');
  expect(await nodes(page)).toContainEqual([9, 3]);
});

test('moves several nodes together', async ({ page }) => {
  await load(page, '<path d="M0 12L6 12L6 6L0 6Z"/>');
  await page.keyboard.press('n');
  await drag(page, [5, -0.5], [7, 7]); // box around the right side
  await expect(bar(page, 'Nodes')).toContainText('2 nodes');
  await drag(page, [6, 6], [8, 7]);
  expect(await nodes(page)).toEqual([[0, 0], [0, 6], [8, 1], [8, 7]]);
});

test('smooths a corner and bends it with a handle', async ({ page }) => {
  await load(page, '<path d="M0 12L4 6L8 12Z"/>');
  await page.keyboard.press('n');
  await clickAt(page, 4, 6);
  await bar(page, 'Nodes').getByRole('button', { name: 'Smooth' }).click();
  expect(await kinds(page)).toEqual(['bezier', 'bezier', 'line']);
  // Handles lie level through the node, a third of each side long.
  const reach = Math.hypot(4, 6) / 3;
  await drag(page, [4 + reach, 6], [6, 8]);
  const pts = await nodes(page);
  expect(pts).toContainEqual([6, 8]);
  const other = pts.find((p) => Math.abs(p[0]! - (4 - reach * Math.SQRT1_2)) < 0.01);
  expect(other![1]).toBeCloseTo(6 - reach * Math.SQRT1_2, 1);
});

test('breaks a shape and drops the end back to join it', async ({ page }) => {
  await load(page, '<path d="M0 12L6 12L6 6L0 6Z"/>');
  await page.keyboard.press('n');
  await clickAt(page, 6, 6);
  await bar(page, 'Nodes').getByRole('button', { name: 'Break' }).click();
  await drag(page, [6, 6], [8, 8]);
  expect(await nodes(page)).toHaveLength(5);
  await drag(page, [8, 8], [6, 6]);
  expect(await nodes(page)).toHaveLength(4);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(bar(page, 'Nodes')).toHaveCount(0);
  await expect(bar(page, 'Selection')).toContainText('4 selected');
  await expect(bar(page, 'Selection')).not.toContainText('open');
});

test('artwork to G-code: size it, cut it out, and edit its nodes without losing the toolpath', async ({ page }) => {
  await load(page, '<g fill="black" stroke="none"><path d="M2 12C0 8 0 6 4 4C8 6 8 8 6 12Z"/></g>');
  await bar(page, 'Selection').getByLabel('W').fill('4');
  await bar(page, 'Selection').getByLabel('W').press('Enter');

  const cam = page.getByRole('complementary', { name: 'CAM panel' });
  // A new job opens on an empty stock setup; opened again, it starts from the artwork.
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'Cancel' }).click();
  await cam.getByRole('button', { name: 'Set up' }).click();
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByRole('textbox', { name: 'Thickness' }).fill('19/32');
  await setup.getByRole('textbox', { name: 'Thickness' }).press('Enter');
  await setup.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('stock-summary')).toContainText('0.594"');

  await cam.getByLabel('New toolpath').selectOption('profileOutside');
  await clickAt(page, 3, 4);
  await expect(cam.getByText('1 shape', { exact: true })).toBeVisible();
  for (const [box, v] of [['Cut depth', '19/32'], ['Spindle speed', '18000'], ['Feed rate', '60'], ['Plunge rate', '20'], ['Pass depth', '0.125']]) {
    await cam.getByLabel(box!, { exact: true }).fill(v!);
    await cam.getByLabel(box!, { exact: true }).press('Enter');
  }
  await expect(cam.locator('.tp-error')).toHaveCount(0);
  await cam.getByRole('button', { name: 'Pick shapes' }).click(); // done picking

  // Add a node on the bottom edge and pull it down.
  await page.keyboard.press('n');
  const low = (await nodes(page)).reduce((m, p) => Math.min(m, p[1]!), Infinity);
  await clickAt(page, 3, low);
  await page.mouse.dblclick(...(await at(page, 3, low)));
  await drag(page, [3, low], [3, low - 0.5]);
  expect(await kinds(page)).toHaveLength(4);
  await expect(cam.getByText('1 shape', { exact: true })).toBeVisible();
  await expect(cam.locator('.tp-error')).toHaveCount(0);

  const [download] = await Promise.all([page.waitForEvent('download'), cam.getByRole('button', { name: 'Save G-code' }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.tap$/);
});

test('carves imported artwork and cuts it out inside its outline', async ({ page }) => {
  // A 6" x 4" badge: a 1/4" wide black border with a black square in the middle.
  await load(page, '<path fill="black" stroke="none" fill-rule="evenodd" d="M2 4H8V8H2ZM2.25 4.25V7.75H7.75V4.25ZM4.5 5.5H5.5V6.5H4.5Z"/>');
  const cam = page.getByRole('complementary', { name: 'CAM panel' });
  // A new job opens on an empty stock setup; opened again, it starts from the artwork.
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'Cancel' }).click();
  await cam.getByRole('button', { name: 'Set up' }).click();
  // The size can be set before the thickness.
  const stock = page.getByRole('group', { name: 'Stock setup' });
  await stock.getByRole('button', { name: 'Rectangle' }).click();
  await stock.getByLabel('Width', { exact: true }).fill('7');
  await stock.getByLabel('Width', { exact: true }).press('Enter');
  await stock.getByRole('textbox', { name: 'Thickness' }).fill('19/32');
  await stock.getByRole('textbox', { name: 'Thickness' }).press('Enter');
  await stock.getByRole('button', { name: 'OK' }).click();
  await expect(cam.getByTestId('stock-summary')).toContainText('7.000" × 5.000" × 0.594"');

  // One click on the outline takes everything inside it too.
  await page.keyboard.press('Escape');
  await cam.getByLabel('New toolpath').selectOption('vcarve');
  const carve = cam.getByTestId('toolpath-0');
  if ((await getDoc(page)).toolpaths[0]!.shapes!.length === 0) await clickAt(page, 2, 6);
  await expect(carve).toContainText('3 shapes');
  await expect(carve).toContainText('60° V-bit');
  await expect(carve.getByLabel('Flat depth')).toHaveAttribute('placeholder', 'Full');
  await expect(carve.getByText('Ramp in')).toHaveCount(0);
  // Half of the 1" square: wider than the bit until a flat depth is set.
  await expect(carve).toContainText('The bit is too narrow for this shape');
  await carve.getByLabel('Flat depth').fill('0.2');
  await carve.getByLabel('Flat depth').press('Enter');
  await expect(carve).not.toContainText('too narrow');

  // The end mill that clears the square is a toolpath of its own, in front of the V-carve.
  await carve.getByLabel('Clear with end mill').click();
  const clearing = cam.getByTestId('toolpath-0');
  const vee = cam.getByTestId('toolpath-1');
  await expect(clearing).toContainText('V-carve 1 clearing');
  await expect(clearing).toContainText('1/4" Flat End Mill · 0.200"');
  await vee.getByLabel('Clearing bit').selectOption('em125');
  await expect(clearing).toContainText('1/8" Flat End Mill · 0.200"');
  await clearing.getByRole('button', { name: 'Settings for V-carve 1 clearing' }).click();
  await expect(clearing.getByLabel('Feed rate')).toBeVisible();
  await expect(clearing.getByLabel('Cut depth')).toHaveCount(0);
  await expect(cam.locator('.tp-error')).toHaveCount(0);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/clearing-row.png` });
  await vee.getByRole('button', { name: 'Settings for V-carve 1', exact: true }).click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/v-carve-row.png` });
  await vee.getByLabel('Clear with end mill').click();
  await expect(cam.getByTestId('toolpath-1')).toHaveCount(0);
  await carve.getByLabel('Clear with end mill').click();

  await page.keyboard.press('Control+a');
  await cam.getByLabel('New toolpath').selectOption('profileOutside');
  const cut = cam.getByTestId('toolpath-2');
  await expect(cut).toContainText('1 shape');
  await cut.getByLabel('Cut depth').fill('Stock.thickness');
  await cut.getByLabel('Cut depth').press('Enter');
  await cut.getByLabel('Material to leave on sides').fill('-0.06');
  await cut.getByLabel('Material to leave on sides').press('Enter');
  await cut.getByText('Tabs', { exact: true }).click();
  await expect(cut).toContainText('Through (0.594")');
  await expect(cam.getByRole('button', { name: 'Save G-code' })).toBeEnabled();
  await cam.getByRole('button', { name: 'Simulate' }).click();
  await expect(cam.getByRole('button', { name: 'Stop' })).toBeVisible();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/simulated.png` });
});
