import { expect, test, type Page } from '@playwright/test';
import { openSetup, setup } from './ui';

// The bit library: its own screen, kept between jobs, and picking a bit for a toolpath.

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
});
test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
const lib = (page: Page) => page.getByRole('dialog', { name: 'Bit library' });
const openLibrary = async (page: Page) => {
  await page.getByRole('menuitem', { name: 'CAM' }).click();
  await page.getByRole('menuitem', { name: 'Bit library…' }).click();
};
const type = async (page: Page, label: string, v: string) => {
  await lib(page).getByLabel(label, { exact: true }).fill(v);
  await lib(page).getByLabel(label, { exact: true }).press('Enter');
};
interface Doc {
  toolpaths: { toolId: string }[];
  stock: { material: { tools: { id: string; name: string }[] } };
}
async function clickAt(page: Page, xIn: number, yIn: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min(box.width - 80, box.height - 80) / (12 * 25.4);
  const [x, y] = [box.x + box.width / 2 + xIn * 25.4 * scale, box.y + box.height / 2 - yIn * 25.4 * scale];
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;

/** Stock set up, then a 2" circle to cut. */
async function setUpStock(page: Page) {
  await openSetup(page);
  for (const [label, v] of [['Width (X)', '6'], ['Depth (Y)', '6'], ['Thickness', '0.75']] as const) {
    const box = setup(page).getByRole('textbox', { name: label, exact: true });
    await box.fill(v);
    await box.press('Enter');
  }
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-6 * 25.4, -6 * 25.4, 6 * 25.4, 6 * 25.4));
  await page.keyboard.press('c');
  await clickAt(page, 0, 0);
  await clickAt(page, 1, 0);
  await page.keyboard.press('Escape');
}

test('makes, copies, finds and deletes bits, and keeps them after a restart', async ({ page }) => {
  // No job or stock needed.
  await openLibrary(page);
  await lib(page).getByLabel('New bit').selectOption('vbit');
  // The cursor is in the name, ready to type over.
  await page.keyboard.type('30° V-bit');
  await page.keyboard.press('Enter');
  await type(page, 'Diameter', '1/2');
  await expect(lib(page).getByLabel('Angle')).toHaveValue('60');
  await expect(lib(page).getByLabel('Tool number')).toHaveValue('9');
  await expect(lib(page).getByLabel('Feed rate')).toHaveValue('');
  await lib(page).getByLabel('Notes').fill('Sign lettering');

  // The user's own bit starts empty; numbers are per material.
  await expect(lib(page).getByText('No numbers')).toHaveCount(1);
  await lib(page).getByLabel('Material').selectOption('pine');
  await type(page, 'Feed rate', '80');
  await lib(page).getByLabel('Material').selectOption('mdf');
  await expect(lib(page).getByLabel('Feed rate')).toHaveValue('');

  // A tool number in use is pointed out, not refused.
  await type(page, 'Tool number', '1');
  await expect(lib(page).getByText('Also 1/4" Flat End Mill')).toBeVisible();

  await lib(page).getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(lib(page).getByRole('button', { name: '30° V-bit copy' })).toBeVisible();
  await lib(page).getByLabel('Search bits').fill('30° v-bit');
  await expect(lib(page).locator('.lib-name')).toHaveText(['30° V-bit', '30° V-bit copy']);
  await lib(page).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(lib(page).locator('.lib-name')).toHaveText(['30° V-bit']);
  await lib(page).getByRole('button', { name: 'OK' }).click();

  await page.reload();
  await openLibrary(page);
  await expect(lib(page).locator('.lib-name')).toHaveCount(9);
  await lib(page).getByRole('button', { name: '30° V-bit' }).click();
  await expect(lib(page).getByLabel('Notes')).toHaveValue('Sign lettering');
  await lib(page).getByLabel('Material').selectOption('pine');
  await expect(lib(page).getByLabel('Feed rate')).toHaveValue('80.0');
});

test('Cancel drops the edits, Escape does not', async ({ page }) => {
  await openLibrary(page);
  // The first bit is picked, showing its starting values.
  await expect(lib(page).getByLabel('Material').locator('option:checked')).toHaveText('Starting values');
  await expect(lib(page).getByLabel('Feed rate')).toHaveValue('20.0');
  for (let i = 0; i < 3; i++) await lib(page).getByRole('button', { name: 'Delete', exact: true }).click();
  await lib(page).getByRole('button', { name: '1" Surfacing' }).click();
  // One end mill has to stay.
  await expect(lib(page).getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(lib(page)).toBeVisible();
  await lib(page).getByRole('button', { name: 'Cancel' }).click();
  await openLibrary(page);
  await expect(lib(page).locator('.lib-name')).toHaveCount(8);
  await page.keyboard.press('Escape');
  await expect(lib(page)).toHaveCount(0);
});

test('picks a new library bit for a toolpath; deleting it keeps the job’s copy', async ({ page }) => {
  await setUpStock(page);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await clickAt(page, 0, 0);
  await cam(page).getByRole('button', { name: 'Pick bit from library' }).click();
  await expect(lib(page).getByText('Bit for Pocket 1')).toBeVisible();
  await expect(lib(page).getByRole('button', { name: '1/4" Flat End Mill' })).toHaveAttribute('aria-pressed', 'true');
  await lib(page).getByLabel('New bit').selectOption('flat');
  await type(page, 'Bit name', 'Compression 3/8');
  await type(page, 'Feed rate', '150');
  await lib(page).getByRole('button', { name: 'Use this bit' }).click();
  await expect(cam(page).getByLabel('Bit', { exact: true }).locator('option:checked')).toContainText('Compression 3/8');
  await expect(cam(page).getByLabel('Feed rate')).toHaveValue('150.0');

  await cam(page).getByRole('button', { name: 'Bit library' }).click();
  await lib(page).getByRole('button', { name: 'Compression 3/8' }).click();
  await lib(page).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(lib(page).getByRole('group', { name: 'This job only' }).getByRole('button')).toHaveCount(1);
  await lib(page).getByRole('button', { name: 'OK' }).click();
  const doc = await getDoc(page);
  expect(doc.stock.material.tools.find((t) => t.id === doc.toolpaths[0]!.toolId)!.name).toBe('Compression 3/8');

  // And it can go back into the library.
  await cam(page).getByRole('button', { name: 'Bit library' }).click();
  await lib(page).getByRole('button', { name: 'Compression 3/8' }).click();
  await lib(page).getByRole('button', { name: 'Add to library' }).click();
  await expect(lib(page).getByLabel('Feed rate')).toHaveValue('150.0');
  await expect(lib(page).getByRole('group', { name: 'This job only' })).toHaveCount(0);
});

test('new bit types: their own sizes, wrong sizes stopped, and refused for a pocket', async ({ page }) => {
  await setUpStock(page);
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await clickAt(page, 0, 0);
  await cam(page).getByRole('button', { name: 'Pick bit from library' }).click();
  await lib(page).getByLabel('New bit').selectOption('taperball');
  await type(page, 'Bit name', 'Relief 1/16');
  await type(page, 'Tip diameter', '1/16');
  await type(page, 'Taper', '5.4');
  await expect(lib(page).getByRole('img')).toBeVisible();
  // A tip wider than the bit can't be kept.
  await type(page, 'Tip diameter', '1/2');
  await expect(lib(page).getByRole('status')).toHaveText('Relief 1/16: Tip diameter must be less than the diameter');
  await expect(lib(page).getByRole('button', { name: 'OK' })).toBeDisabled();
  await type(page, 'Tip diameter', '1/16');

  await lib(page).getByLabel('New bit').selectOption('roundover');
  await type(page, 'Radius', '1/4');
  await type(page, 'Tip diameter', '1/4');
  await expect(lib(page).locator('.lib-row.on .lib-dia')).toContainText('0.750');

  await lib(page).getByLabel('New bit').selectOption('custom');
  await type(page, 'Bit name', 'Ogee');
  await lib(page).getByRole('button', { name: 'Add point' }).click();
  await type(page, 'Diameter 3', '3/4');
  await expect(lib(page).locator('.lib-row.on .lib-dia')).toContainText('0.750');
  await lib(page).getByRole('button', { name: 'Remove point 2' }).click();
  await expect(lib(page).getByRole('group', { name: 'Shape' }).getByRole('textbox')).toHaveCount(4);

  await lib(page).getByRole('button', { name: 'Use this bit' }).click();
  await expect(cam(page).getByLabel('Bit', { exact: true }).locator('option:checked')).toContainText('Ogee');
  await expect(cam(page).getByRole('button', { name: 'Save G-code' })).toBeDisabled();
});

test('exports the library and imports it back, and imports from Fusion', async ({ page }) => {
  await openLibrary(page);
  await lib(page).getByLabel('New bit').selectOption('drill');
  await type(page, 'Bit name', 'Pilot drill');
  const saved = page.waitForEvent('download');
  await lib(page).getByRole('button', { name: 'Export…' }).click();
  const file = await saved;
  expect(file.suggestedFilename()).toBe('bits.billdbits');
  const path = await file.path();
  await lib(page).getByRole('button', { name: 'Cancel' }).click();

  const pick = async (f: Parameters<import('@playwright/test').FileChooser['setFiles']>[0]) => {
    const chooser = page.waitForEvent('filechooser');
    await lib(page).getByRole('button', { name: 'Import…' }).click();
    await (await chooser).setFiles(f);
  };
  await openLibrary(page);
  await pick(path);
  // The eight shipped bits are here already; only the drill is new.
  await expect(lib(page).getByText('Already in library')).toHaveCount(8);
  await lib(page).getByRole('button', { name: 'Import 1 bit' }).click();
  await expect(lib(page).getByRole('button', { name: 'Pilot drill' })).toBeVisible();

  const tool = (type: string, geometry: object) => ({ type, unit: 'inches', description: `Shop ${type}`, guid: type, geometry: { NOF: 2, ...geometry }, 'post-process': { number: 30 } });
  const data = [tool('flat end mill', { DC: 0.375 }), tool('dovetail mill', { DC: 0.5 }), tool('ball end mill', { DC: 0.5 })];
  await pick({ name: 'shop.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 24, data })) });
  await expect(lib(page).getByRole('group', { name: 'Not imported' })).toContainText('No such bit type here: dovetail mill');
  await lib(page).getByRole('checkbox', { name: 'Shop ball end mill' }).uncheck();
  await lib(page).getByRole('button', { name: 'Import 1 bit' }).click();
  await expect(lib(page).locator('.lib-name')).toHaveCount(10);

  await pick({ name: 'notes.json', mimeType: 'application/json', buffer: Buffer.from('[]') });
  await expect(lib(page).getByRole('status')).toHaveText('notes.json: Not a bit library file');
  await lib(page).getByRole('button', { name: 'OK' }).click();
  await page.reload();
  await openLibrary(page);
  await expect(lib(page).getByRole('button', { name: 'Shop flat end mill' })).toBeVisible();
  await expect(lib(page).locator('.lib-name')).toHaveCount(10);
});
