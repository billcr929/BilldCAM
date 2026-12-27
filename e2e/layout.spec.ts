import { expect, test, type Page } from '@playwright/test';
import { openSetup, pickTool, setup } from './ui';

// The grouped toolbar, and the stock setup screen.

let errors: string[] = [];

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

interface Stock {
  size: { minX: number; maxX: number };
  xyZero: unknown;
}
interface Doc {
  stock: Stock | null;
  boards?: { name: string; setup: { stock: Stock } | null }[];
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): unknown } }).billdcam.getDocument()) as Promise<Doc>;
const tools = (page: Page) => page.getByRole('toolbar', { name: 'Tools' });
const head = (page: Page, group: string) => tools(page).getByRole('button', { name: `${group} tools` });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const width = async (page: Page, name: string) => {
  const d = await getDoc(page);
  const s = d.boards!.find((b) => b.name === name)!.setup?.stock ?? d.stock!;
  return (s.size.maxX - s.size.minX) / 25.4;
};
async function type(page: Page, label: string, v: string) {
  const box = setup(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
async function size(page: Page, w: string, l: string, t: string) {
  await type(page, 'Width (X)', w);
  await type(page, 'Depth (Y)', l);
  await type(page, 'Thickness', t);
}

test('each group’s drop-down has all of its tools', async ({ page }) => {
  await expect(tools(page).locator('.tool-head')).toHaveText(['Draw ▾', 'Edit ▾', 'Size ▾', 'Build ▾', 'Insert ▾', 'Toolpath ▾']);
  await head(page, 'Edit').click();
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText(['NodesN', 'TrimX', 'FilletF', 'OffsetO', 'Pattern', 'Close shapes']);
  // With one open, pointing at another opens that one.
  await head(page, 'Toolpath').hover();
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText(['Pocket', 'Profile outside', 'V-carve', 'Profile inside', 'Inlay', '3D rough', '3D finish', 'Nest']);
  await page.mouse.click(700, 500);
  await expect(page.getByRole('menu')).toHaveCount(0);

  // The group is lit while a tool that only its drop-down has is in use, and Esc closes the drop-down first.
  await pickTool(page, 'Pattern');
  await expect(page.getByRole('group', { name: 'Pattern' })).toBeVisible();
  await expect(head(page, 'Edit')).toHaveClass(/ on/);
  await head(page, 'Draw').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Pattern' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Pattern' })).toHaveCount(0);
  await expect(head(page, 'Edit')).not.toHaveClass(/ on/);

  await pickTool(page, 'Parameters');
  await expect(page.getByRole('region', { name: 'Parameters' })).toBeVisible();
  // A toolpath from the toolbar asks for stock, like the panel's does.
  await pickTool(page, 'Pocket');
  await expect(setup(page)).toBeVisible();
});

test('stock setup has its own 3D screen, with zero set by clicking the board', async ({ page }) => {
  await openSetup(page);
  await expect(tools(page)).toHaveCount(0);
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await expect(page.getByTestId('view-3d')).toBeVisible();
  const spots = page.getByRole('button', { name: /^Zero at/ });
  await expect(spots).toHaveCount(0);
  await size(page, '12', '6', '0.75');
  await expect(spots).toHaveCount(9);
  // They lie where the board does: front left is left of front right, and nearer than back left.
  const at = async (name: string) => (await page.getByRole('button', { name: `Zero at ${name}`, exact: true }).boundingBox())!;
  const [fl, fr, bl] = [await at('front left'), await at('front right'), await at('back left')];
  expect(fl.x).toBeLessThan(fr.x);
  expect(bl.y).toBeLessThan(fl.y);
  const canvas = (await page.getByTestId('view-3d').boundingBox())!;
  for (const b of [fl, fr, bl]) expect(b.x > canvas.x && b.x < canvas.x + canvas.width && b.y > canvas.y && b.y < canvas.y + canvas.height).toBe(true);

  await page.getByRole('button', { name: 'Zero at back right' }).click();
  await expect(setup(page).getByText('Back right')).toBeVisible();
  await expect(setup(page).getByRole('button', { name: 'Back right' })).toHaveAttribute('aria-pressed', 'true');
  // The marks go with the board as it is turned.
  await page.mouse.move(canvas.x + 200, canvas.y + 500);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 320, canvas.y + 460, { steps: 4 });
  await page.mouse.up();
  expect((await at('front left')).x).not.toBeCloseTo(fl.x, 0);

  await setup(page).getByRole('button', { name: 'OK' }).click();
  expect((await getDoc(page)).stock!.xyZero).toEqual({ kind: 'anchor', fx: 1, fy: 1 });
  // Back to the view it was opened from.
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await expect(tools(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Zero at/ })).toHaveCount(0);
});

test('the tabs go between stocks and keep what was changed', async ({ page }) => {
  await openSetup(page);
  await size(page, '8', '6', '0.75');
  // The first is put in the job as the second is started.
  await page.getByRole('button', { name: 'Add stock' }).click();
  await expect(tab(page, 'Stock 2')).toHaveAttribute('aria-selected', 'true');
  // Nothing typed yet: going back leaves no second stock behind.
  await tab(page, 'Stock 1').click();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(setup(page).getByRole('textbox', { name: 'Width (X)' })).toHaveValue('8.000');
  expect((await getDoc(page)).boards).toBeUndefined();

  await page.getByRole('button', { name: 'Add stock' }).click();
  await type(page, 'Stock name', 'Lid');
  await expect(tab(page, 'Lid')).toHaveAttribute('aria-selected', 'true');
  // Half filled in, it stays open and says what is missing.
  await tab(page, 'Stock 1').click();
  await expect(page.getByRole('status')).toHaveText('Enter the stock size');
  await expect(tab(page, 'Lid')).toHaveAttribute('aria-selected', 'true');
  await size(page, '5', '4', '0.25');
  await tab(page, 'Stock 1').click();
  await expect(setup(page).getByRole('textbox', { name: 'Stock name' })).toHaveValue('Stock 1');
  await expect(setup(page).getByRole('textbox', { name: 'Thickness' })).toHaveValue('0.750');
  await type(page, 'Width (X)', '9');
  await tab(page, 'Lid').click();
  await expect(setup(page).getByRole('textbox', { name: 'Width (X)' })).toHaveValue('5.000');
  expect(await width(page, 'Stock 1')).toBeCloseTo(9, 6);
  // Cancel drops only what was typed since.
  await type(page, 'Width (X)', '7');
  await setup(page).getByRole('button', { name: 'Cancel' }).click();
  expect(await width(page, 'Lid')).toBeCloseTo(5, 6);
  expect((await getDoc(page)).boards!.map((b) => b.name)).toEqual(['Stock 1', 'Lid']);
  await expect(page.getByTestId('view-2d')).toBeVisible();
});
