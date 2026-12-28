// Checks the picture a bug report takes of the real Windows program's window.
// Usage (Windows): node e2e-app/report.mjs [path to billdcam.exe]

import assert from 'node:assert/strict';
import { inTheApp } from './app.mjs';

await inTheApp([], async (page) => {
  await page.keyboard.press('Control+Shift+B');
  const report = page.getByRole('dialog', { name: 'Bugs and feedback' });
  await report.waitFor({ timeout: 30_000 });
  const shot = await report.getByLabel('Picture: BilldCAM').evaluate((c) => {
    const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const colours = new Set();
    for (let i = 0; i < data.length; i += 4) colours.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    // The dialog dims everything behind it, so white here means it wasn't up yet.
    const menuBar = [...data.subarray(4 * (c.width * 5 + 5), 4 * (c.width * 5 + 5) + 3)];
    return { width: c.width, height: c.height, colours: colours.size, menuBar, window: innerWidth / innerHeight };
  });
  console.log('Picture:', shot);
  assert.ok(Math.abs(shot.width / shot.height - shot.window) < 0.02);
  assert.ok(shot.colours > 20);
  assert.deepEqual(shot.menuBar, [255, 255, 255]);

  // A file nobody picked can't be written, and only GitHub's page opens.
  const refused = await page.evaluate(async () => {
    const { invoke } = window.__TAURI_INTERNALS__;
    const why = (p) => p.then(() => 'done', String);
    return [
      await why(invoke('write_binary_file', new Uint8Array([1]), { headers: { path: encodeURIComponent('C:\\Windows\\Temp\\é.zip') } })),
      await why(invoke('open_issue', { url: 'https://example.com/' })),
    ];
  });
  assert.match(refused[0], /pick where/);
  assert.match(refused[1], /Could not open that page/);
});
