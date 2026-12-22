import { expect, test, type Page } from '@playwright/test';

// The bit library: its own screen, kept between jobs, and picking a bit for a toolpath.

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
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
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;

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
  await cam(page).getByRole('button', { name: 'Set up' }).click();
  await page.getByRole('group', { name: 'Stock setup' }).getByLabel('Thickness', { exact: true }).getByRole('button', { name: 'Custom' }).click();
  await page.getByRole('textbox', { name: 'Thickness' }).fill('0.75');
  await page.getByRole('textbox', { name: 'Thickness' }).press('Enter');
  await page.getByRole('group', { name: 'Stock setup' }).getByRole('button', { name: 'OK' }).click();
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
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
