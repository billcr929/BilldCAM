// Makes a pocket in the real Windows program and plays it in the simulator.
// Toolpaths and the simulator each run in a worker, which WebView2 has to start.
// Usage (Windows): node e2e-app/cut.mjs [path to billdcam.exe]

import assert from 'node:assert/strict';
import { inTheApp } from './app.mjs';

await inTheApp(['simulator', 'vectors'], async (page) => {
  const right = page.locator('.panel-right');
  const button = (name) => right.getByRole('button', { name, exact: true });
  const type = async (label, v) => {
    const box = right.getByRole('textbox', { name: label, exact: true });
    await box.fill(v);
    await box.press('Enter');
  };

  await button('Set up').click();
  for (const [label, v] of [['Width (X)', '5'], ['Depth (Y)', '5'], ['Thickness', '0.5'], ['Left X', '-2.5'], ['Front Y', '-2.5']]) await type(label, v);
  await button('Centre').click();
  await button('OK').click();
  await page.waitForTimeout(500);
  await page.evaluate(() => window.billdcam.fitView(-76, -76, 76, 76));

  const b = await page.getByTestId('view-2d').boundingBox();
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.keyboard.press('r');
  await page.mouse.click(x - 80, y - 80);
  await page.mouse.move(x, y);
  await page.mouse.click(x + 80, y + 80);
  await page.keyboard.press('Escape');
  await page.mouse.click(x, y - 80);
  await right.getByLabel('New toolpath').selectOption('pocket');
  for (const [label, v] of [['Cut depth', '0.2'], ['Spindle speed', '18000'], ['Feed rate', '60'], ['Plunge rate', '20'], ['Pass depth', '0.125'], ['Stepover', '40']]) await type(label, v);
  await button('Simulate').click();
  const screen = page.getByRole('region', { name: 'Simulator' });
  await screen.getByTestId('sim-view').waitFor({ timeout: 60_000 });
  await screen.getByText('Working…').waitFor({ state: 'detached', timeout: 60_000 });
  await screen.getByRole('button', { name: 'Play' }).waitFor({ timeout: 60_000 });
  assert.equal(await screen.getByRole('list', { name: 'Problems' }).count(), 0);
  assert.equal(await screen.locator('.form-error').count(), 0);
  console.log((await screen.innerText()).replaceAll('\n', ' | '));
});
