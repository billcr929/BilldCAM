import { expect, test, type Page } from '@playwright/test';

// The simulator with files from other programs: ask for what they don't say, show what can't be followed.

let errors: string[] = [];
// Drawing the wood without a graphics card is slow.
test.setTimeout(90_000);
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
});
test.afterEach(() => expect(errors, 'errors in the page').toEqual([]));

type Files = string | string[] | { name: string; mimeType: string; buffer: Buffer };
const text = (name: string, ...lines: string[]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(lines.join('\n')) });

async function open(page: Page, files: Files) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    (async () => {
      const again = page.getByRole('button', { name: 'Open G-code…' });
      if (await again.isVisible()) return again.click();
      await page.getByRole('menuitem', { name: 'CAM' }).click();
      await page.getByRole('menuitem', { name: 'Simulate G-code file…' }).click();
    })(),
  ]);
  await chooser.setFiles(files);
  return page.getByRole('region', { name: 'Simulator' });
}

test('plays a VCarve-style file, taking bits from its comments and estimating the stock', async ({ page }) => {
  const screen = await open(page, 'src/cam/samples/vcarve-style.tap');
  const sim = screen.getByRole('group', { name: 'Simulation' });
  await expect(sim.getByText('V-Carve 1')).toBeVisible();
  const t1 = screen.getByRole('group', { name: 'T1' });
  await expect(t1.getByLabel('Bit type')).toHaveValue('vbit');
  await expect(t1.getByLabel('Diameter')).toHaveValue('0.500');
  await expect(t1.getByLabel('Angle')).toHaveValue('60');
  await expect(screen.getByText('Estimated')).toBeVisible();
  await expect(screen.getByLabel('Thickness')).toHaveValue('0.250');
  await expect(screen.getByRole('list', { name: 'Problems' })).toHaveCount(0);

  // Entering the real board: no longer an estimate. A board too thin is pointed out.
  await screen.getByLabel('Thickness').fill('0.2');
  await screen.getByLabel('Thickness').press('Enter');
  await expect(screen.getByText('Estimated')).toHaveCount(0);
  await expect(screen.getByText('Cuts 0.050" below the stock')).toBeVisible();
  await screen.getByLabel('Thickness').fill('3/4');
  await screen.getByLabel('Thickness').press('Enter');
  await expect(screen.getByText(/below the stock/)).toHaveCount(0);
  await expect(sim).toBeVisible();
});

test('asks for the bit and shows the line it can’t follow', async ({ page }) => {
  const screen = await open(page, text('odd.nc', 'G20', 'G0 Z0.2', 'X1 Y1', 'G1 Z-0.1 F20', 'X3 F60', 'G41 X4', 'X5'));
  await expect(screen.getByText('Enter the bits')).toBeVisible();
  await expect(screen.getByRole('list', { name: 'Problems' })).toContainText('Stops here: G41: cutter compensation');
  await expect(screen.getByRole('list', { name: 'Problems' })).toContainText('line 6');
  await screen.getByLabel('Bit type').selectOption('ball');
  await screen.getByLabel('Diameter').fill('1/4');
  await screen.getByLabel('Diameter').press('Enter');
  await expect(screen.getByRole('group', { name: 'Simulation' }).getByText('0.250" Ball nose')).toBeVisible();
  // A second file is added to the first; removing them empties the screen.
  await open(page, text('two.nc', 'G20', '(Tool 2: 1/8" End Mill)', 'G0 Z0.2', 'X1 Y1', 'G1 Z-0.1 F20'));
  await expect(screen.locator('.sim-file')).toHaveCount(2);
  await screen.getByRole('button', { name: 'Remove odd.nc' }).click();
  await screen.getByRole('button', { name: 'Remove two.nc' }).click();
  await expect(screen.getByText('No G-code open')).toBeVisible();
  await screen.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('view-2d')).toBeVisible();
});

test('flags a rapid move through wood', async ({ page }) => {
  const screen = await open(page, text('bad.tap', 'G20', '(Tool 1: 1/4" End Mill)', 'G0 Z0.2', 'X1 Y1', 'G1 Z-0.1 F20', 'X3 F60', 'G0 Y3', 'Z0.2'));
  const alert = screen.getByRole('alert');
  await expect(alert).toContainText('Rapid move through wood: line 7');
  await alert.getByRole('button', { name: 'Show' }).click();
  await expect(screen.getByRole('group', { name: 'G-code' }).locator('.on')).toContainText('G0 Y3');
});
