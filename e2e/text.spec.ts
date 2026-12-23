import { expect, test, type Page } from '@playwright/test';

// Type text, place it, change it, and keep the toolpath that cuts it.

let errors: string[] = [];
type App = { billdcam: { fitView(...b: number[]): void; getDocument(): Doc } };
interface Doc {
  texts: { id: string; text: string; height: number; font: { family: string; style: string }; at: { x: number; y: number }; curves: string[] }[];
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, object> };
  toolpaths: { shapes: string[] }[];
}
const FONTS = 'node_modules/@expo-google-fonts';
const SLAB = `${FONTS}/roboto-slab/700Bold/RobotoSlab_700Bold.ttf`;
const PACIFICO = `${FONTS}/pacifico/400Regular/Pacifico_400Regular.ttf`;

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
const panel = (page: Page) => page.getByRole('complementary', { name: 'Text' });
const IN = 25.4;

async function at(page: Page, xIn: number, yIn: number): Promise<[number, number]> {
  await page.evaluate(() => (window as unknown as App).billdcam.fitView(-152.4, -152.4, 152.4, 152.4));
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min((box.width - 80) / (12 * IN), (box.height - 80) / (12 * IN));
  return [box.x + box.width / 2 + xIn * IN * scale, box.y + box.height / 2 - yIn * IN * scale];
}

async function write(page: Page, text: string, font = SLAB) {
  await page.keyboard.press('t');
  await expect(panel(page).getByRole('textbox', { name: 'Text', exact: true })).toBeFocused();
  await expect(panel(page).getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('');
  await page.getByTestId('font-file').setInputFiles(font);
  await expect(panel(page).getByRole('button', { name: 'Font', exact: true })).not.toHaveText('No font');
  await panel(page).getByRole('textbox', { name: 'Text', exact: true }).fill(text);
  await expect(panel(page).getByRole('button', { name: 'OK' })).toBeEnabled();
}
const ok = (page: Page) => panel(page).getByRole('button', { name: 'OK' }).click();

test('type, place, and change text', async ({ page }) => {
  await write(page, 'SHOP');
  await expect(panel(page).getByRole('button', { name: 'Font', exact: true })).toHaveText('Roboto Slab');
  await panel(page).getByLabel('Letter height').fill('2');
  await page.mouse.click(...(await at(page, 1, 2)));
  await expect(panel(page).getByLabel('Text X')).toHaveValue('1.000');
  await ok(page);

  let doc = await getDoc(page);
  expect(doc.texts).toHaveLength(1);
  expect(doc.texts[0]).toMatchObject({ text: 'SHOP', height: 50.8, font: { family: 'Roboto Slab', style: 'Bold' } });
  const ys = Object.values(doc.sketch.points).map((p) => p.y / IN);
  expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(2, 1);

  // One click on a letter picks the whole text, and moving it keeps it editable.
  await page.mouse.click(...(await at(page, -5, -5)));
  const stem = Object.values(doc.sketch.points).reduce((a, b) => (b.x < a.x ? b : a));
  await page.mouse.click(...(await at(page, stem.x / IN, stem.y / IN)));
  await expect(page.getByRole('button', { name: 'Edit text' })).toBeVisible();
  await page.getByLabel('Move Y').fill('-2');
  await page.keyboard.press('Enter');
  doc = await getDoc(page);
  expect(doc.texts[0]!.at.y).toBeCloseTo(0, 6);

  await page.getByRole('button', { name: 'Edit text' }).click();
  await panel(page).getByRole('textbox', { name: 'Text', exact: true }).fill('OPEN\nSHOP');
  await ok(page);
  doc = await getDoc(page);
  expect(doc.texts).toHaveLength(1);
  expect(Object.keys(doc.sketch.curves)).toHaveLength(doc.texts[0]!.curves.length);
  await page.keyboard.press('Control+z');
  expect((await getDoc(page)).texts[0]!.text).toBe('SHOP');
});

test('a V-carve follows new wording', async ({ page }) => {
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await setup.getByRole('button', { name: 'Cancel' }).click();
  await write(page, 'Bill', PACIFICO);
  await ok(page);
  await page.getByRole('button', { name: 'Set up' }).click();
  await setup.getByRole('textbox', { name: 'Thickness' }).fill('0.75');
  await setup.getByRole('textbox', { name: 'Thickness' }).press('Enter');
  await setup.getByRole('button', { name: 'OK' }).click();
  await page.keyboard.press('Control+a');
  await page.getByLabel('New toolpath').selectOption('vcarve');
  const before = (await getDoc(page)).toolpaths[0]!.shapes;
  expect(before.length).toBeGreaterThan(2);

  await page.getByRole('button', { name: 'Edit text' }).click();
  await panel(page).getByRole('textbox', { name: 'Text', exact: true }).fill('Billd');
  await ok(page);
  const doc = await getDoc(page);
  const after = doc.toolpaths[0]!.shapes;
  expect(after).not.toEqual(before);
  expect(after.flatMap((k) => k.split(',')).every((id) => id in doc.sketch.curves)).toBe(true);
});

test('opened fonts are there next time, and a font can be found by name', async ({ page }) => {
  await write(page, 'A', PACIFICO);
  await page.getByTestId('font-file').setInputFiles(SLAB);
  await expect(panel(page).getByRole('button', { name: 'Font', exact: true })).toHaveText('Roboto Slab');
  await page.reload();
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.keyboard.press('t');
  await panel(page).getByRole('button', { name: 'Font', exact: true }).click();
  await panel(page).getByLabel('Find font').fill('paci');
  await expect(page.getByRole('listbox', { name: 'Fonts' }).getByRole('option')).toHaveText(['Pacifico']);
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('button', { name: 'Font', exact: true })).toHaveText('Pacifico');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);

  // Not a font.
  await page.keyboard.press('t');
  await page.getByTestId('font-file').setInputFiles({ name: 'x.ttf', mimeType: 'font/ttf', buffer: Buffer.from('not a font at all') });
  await expect(panel(page).getByRole('alert')).toHaveText('Not a font file');
});
