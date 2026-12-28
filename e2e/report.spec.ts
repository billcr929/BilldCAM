import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const report = (page: Page) => page.getByRole('dialog', { name: 'Bugs and feedback' });

const SUPPORT = readFileSync('support-link.txt', 'utf8').trim();

/** A plain white picture, as a file. */
async function whitePng(page: Page) {
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 400;
    c.height = 200;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 400, 200);
    return c.toDataURL();
  });
  return { name: 'screen.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1]!, 'base64') };
}

async function addPicture(page: Page) {
  const file = await whitePng(page);
  const chooser = page.waitForEvent('filechooser');
  await report(page).getByRole('button', { name: 'Add picture…' }).click();
  await (await chooser).setFiles(file);
}

const inZip = (path: string, ...args: string[]) => execFileSync('unzip', [...args, path], { encoding: 'utf8' });

test('a marked picture and the job go in one file, and GitHub opens with the text', async ({ page, context }) => {
  await context.route('https://github.com/**', (r) => r.fulfill({ body: 'GitHub' }));
  await page.goto('/');
  await page.getByRole('menuitem', { name: 'Help' }).click();
  await page.getByRole('menuitem', { name: /Bugs and feedback/ }).click();
  const dialog = report(page);
  await expect(dialog.getByRole('button', { name: 'Save and open GitHub…' })).toBeDisabled();
  await dialog.getByLabel('What went wrong').fill('Pocket is upside down');

  await addPicture(page);
  const canvas = dialog.getByLabel('Picture: screen.png');
  const b = (await canvas.boundingBox())!;
  const drag = async () => {
    await page.mouse.move(b.x + b.width * 0.25, b.y + b.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.75, b.y + b.height * 0.75);
    await page.mouse.up();
  };
  const middle = () => canvas.evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(200, 100, 1, 1).data.slice(0, 3)]);
  await drag();
  expect(await middle()).toEqual([229, 35, 46]);
  await dialog.getByRole('button', { name: 'Undo' }).click();
  expect(await middle()).toEqual([255, 255, 255]);
  await dialog.getByRole('button', { name: 'Cover up' }).click();
  await drag();
  expect(await middle()).toEqual([0, 0, 0]);

  const save = async (name: string) => {
    const wait = page.waitForEvent('download');
    await dialog.getByRole('button', { name }).click();
    return (await wait).path();
  };
  const list = async (path: string) => inZip(path, '-Z1').trim().split('\n');
  // The job stays out until it is ticked.
  expect(await list(await save('Save file…'))).toEqual(['report.txt', 'picture 1.png']);
  await dialog.getByRole('checkbox', { name: /Include this job/ }).check();
  const popup = context.waitForEvent('page');
  const zip = await save('Save and open GitHub…');
  expect(await list(zip)).toEqual(['report.txt', 'picture 1.png', 'Untitled.billd']);
  inZip(zip, '-tq');
  expect(readFileSync(zip).length).toBeGreaterThan(500);
  const url = new URL((await popup).url());
  expect(url.pathname).toBe('/billcr929/BilldCAM/issues/new');
  expect(url.searchParams.get('title')).toBe('Bug: Pocket is upside down');
});

test('typing in it does nothing to the job, and it opens over the simulator and a crash', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.getByRole('menuitem', { name: 'CAM', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Simulate G-code file…' }).click();
  await expect(page.getByRole('region', { name: 'Simulator' })).toBeVisible();
  await page.keyboard.press('Control+Shift+B');
  await expect(report(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(report(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Simulator' })).toBeVisible();
  await page.getByRole('region', { name: 'Simulator' }).getByRole('button', { name: 'Close' }).click();

  await page.keyboard.press('Control+Shift+B');
  await expect(report(page)).toBeVisible();
  // Beside the box, so nothing in it has the keys.
  await page.mouse.click(5, 5);
  await page.keyboard.press('r');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Rectangle', exact: true })).not.toHaveClass(/\bon\b/);

  await page.evaluate(() => {
    Number.prototype.toFixed = () => {
      throw new Error('Broken on purpose');
    };
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'mm')!.click();
  });
  await page.getByRole('alertdialog').getByRole('button', { name: 'Report a bug…' }).click();
  await report(page).getByText('Details in the report').click();
  await expect(report(page).locator('pre')).toContainText('Broken on purpose');
});

test('Send says what went wrong, keeps what was typed, and says when it is sent', async ({ page }) => {
  let answer: { ok: true } | { message: string } = { message: 'Too many reports today.' };
  let got: { email: string | undefined; start: string } | undefined;
  await page.route('**/test-reports', (r) => {
    got = { email: r.request().headers()['x-billdcam-email'], start: r.request().postDataBuffer()!.subarray(0, 2).toString() };
    return r.fulfill({ json: answer });
  });
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.keyboard.press('Control+Shift+B');
  const send = report(page).getByRole('button', { name: 'Send' });
  await expect(send).toBeDisabled();
  // The choices about money wait for a support page to lead to.
  await expect(report(page).getByLabel('About').getByRole('option')).toHaveText(['Bug', 'Problem or question', 'Feature request', ...(SUPPORT ? ['I want to give you money', 'How can I support this?'] : [])]);
  await report(page).getByLabel('About').selectOption('Feature request');
  await report(page).getByLabel('What you would like').fill('Tabs are missing');
  await report(page).getByText('Details in the report').click();
  await expect(report(page).locator('pre')).toContainText('About: Feature request');
  await report(page).getByLabel('About').selectOption('Bug');
  await report(page).getByLabel('Email for a reply (optional)').fill('pat@example.com');
  expect(got).toBeUndefined();
  await send.click();
  await expect(report(page).getByRole('alert')).toHaveText('Not sent: Too many reports today.');
  await expect(report(page).getByLabel('What went wrong')).toHaveValue('Tabs are missing');
  answer = { ok: true };
  await send.click();
  expect(got).toEqual({ email: 'pat%40example.com', start: 'PK' });
  await page.getByRole('dialog', { name: 'Sent' }).getByRole('button', { name: 'OK' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
