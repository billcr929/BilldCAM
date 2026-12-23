import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Parts sent by the Fusion add-in: the import screen, and what lands in the job.

const FILE = 'src/fusion/samples/parts.billdparts';
let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
});
test.afterEach(() => expect(errors, 'errors in the page').toEqual([]));

interface Doc {
  steps: { name: string }[];
  boards?: { name: string }[];
  stock: unknown;
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Cabinet' });
async function open(page: Page) {
  await page.goto('/');
  await page.getByRole('menuitem', { name: 'File' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import from Fusion…' }).click();
  await (await chooser).setFiles(FILE);
  await expect(dialog(page)).toBeVisible();
}
async function size(page: Page, group: string, w: string, l: string) {
  for (const [side, v] of [['width', w], ['length', l]] as const) {
    const box = dialog(page).getByRole('textbox', { name: `${group} stock ${side}` });
    await box.fill(v);
    await box.press('Enter');
  }
}

test('pick parts, size the stock, import, suggest toolpaths, undo', async ({ page }) => {
  await open(page);
  const d = dialog(page);
  await expect(d.getByRole('region', { name: 'Not imported' })).toContainText('Ball');
  await expect(d.getByText('Cuts in the bottom left out')).toBeVisible();
  await size(page, '0.750" Plywood', '12', '12');
  await expect(d.getByText(/doesn’t fit/)).toBeVisible();
  await expect(d.getByRole('button', { name: 'Import' })).toBeDisabled();
  await size(page, '0.750" Plywood', '48', '96');
  await expect(d.getByText('1 sheet')).toBeVisible();
  await size(page, '0.500" MDF', '24', '24');
  await d.getByRole('checkbox', { name: 'Shelf 2' }).uncheck();
  await d.getByRole('checkbox', { name: '1.000" Maple' }).uncheck();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/1-import.png` });
  await d.getByRole('button', { name: 'Import' }).click();
  await expect(d).toBeHidden();
  const doc = await getDoc(page);
  const names = doc.steps.map((s) => s.name);
  expect(names).toContain('Side Pocket1');
  expect(names).toContain('Shelf 1');
  expect(names).not.toContain('Shelf 2');
  expect(names).not.toContain('Body blank');
  expect(doc.boards!.map((b) => b.name)).toEqual(['0.750" Plywood', '0.500" MDF']);
  await page.waitForTimeout(200);
  if (process.env.SHOTS) {
    await page.screenshot({ path: `${process.env.SHOTS}/2-in-the-job.png` });
    await page.getByRole('button', { name: '3D', exact: true }).click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${process.env.SHOTS}/3-in-3d.png` });
  }
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await page.getByRole('menuitem', { name: /Undo/ }).click();
  expect((await getDoc(page)).steps).toEqual([]);
});

test('with no stock size, the parts arrive without stock', async ({ page }) => {
  await open(page);
  await dialog(page).getByRole('button', { name: 'Import' }).click();
  const doc = await getDoc(page);
  expect(doc.stock).toBeNull();
  expect(doc.steps.length).toBeGreaterThan(9);
});

test('opened by the add-in, the import screen shows at once', async ({ page }) => {
  // Stands in for the installed app's native side.
  await page.addInitScript((text) => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        if (cmd === 'sent_file') return 'C:\\Temp\\BilldCAM\\Cabinet.billdparts';
        if (cmd === 'read_text_file') return text;
        if (cmd === 'install_fusion_addin') return 'C:\\AddIns\\BilldCAM';
        if (cmd === 'autosave_left') return [];
        return null;
      },
      transformCallback: () => 0,
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    };
  }, readFileSync(FILE, 'utf8'));
  await page.goto('/');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await page.getByRole('menuitem', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: 'Install Fusion add-in…' }).click();
  await expect(page.getByRole('dialog', { name: 'Fusion add-in installed' })).toContainText('C:\\AddIns\\BilldCAM');
});
