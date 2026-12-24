// Starts the Windows program and uses the picture clean-up in it: the
// download, the file it is kept in, and both models running in WebView2.
// Usage (Windows): node e2e-app/clean.mjs [path to billdcam.exe]
// Without a path it takes the one `npx tauri build` made.
// As an administrator, WebView2 ignores the environment variable below: set the
// policy that .github/workflows/ci.yml sets.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const PORT = 9333;
const app = spawn(process.argv[2] ?? 'src-tauri/target/release/billdcam.exe', [], {
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: 'inherit',
});
let ended = false;
app.on('exit', (code) => {
  ended = true;
  if (code) console.log(`The program ended with ${code}`);
});

async function connect() {
  for (let i = 0; ; i++) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
    } catch (e) {
      if (ended || i > 60) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

let failed = false;
let page;
try {
  const browser = await connect();
  // It answers before its window has a page.
  const context = browser.contexts()[0];
  page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 60_000 }));
  page.on('console', (m) => m.type() === 'error' && console.log('page:', m.text()));
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.getByTestId('view-2d').waitFor({ timeout: 60_000 });
  // As the Developer menu does it.
  await page.evaluate(() => localStorage.setItem('billdcam.sections.v1', JSON.stringify(['trace', 'clean'])));
  await page.reload();
  await page.getByTestId('view-2d').waitFor({ timeout: 60_000 });
  console.log(await page.evaluate(() => `isolated: ${crossOriginIsolated}, cores: ${navigator.hardwareConcurrency}, ${navigator.userAgent}`));
  assert(await page.evaluate(() => crossOriginIsolated), 'the page is not isolated, so the models would run on one core');

  // A mug on a table.
  const url = await page.evaluate(() => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [480, 360];
    const g = c.getContext('2d');
    g.fillStyle = '#8fa7b5';
    g.fillRect(0, 0, 480, 360);
    g.fillStyle = '#8a5a34';
    g.fillRect(0, 250, 480, 110);
    g.fillStyle = '#d8432e';
    g.fillRect(170, 120, 130, 160);
    g.fillStyle = '#fbeee8';
    g.ellipse(235, 120, 65, 16, 0, 0, 7);
    g.fill();
    return c.toDataURL('image/png');
  });
  await page.getByTestId('picture-file').setInputFiles({ name: 'mug.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64') });
  await page.getByTestId('trace-count').filter({ hasText: 'shape' }).waitFor();

  let from = Date.now();
  const took = (what) => {
    console.log(`${what}: ${((Date.now() - from) / 1000).toFixed(1)} s`);
    from = Date.now();
  };
  await button('Upscale').click();
  await button('Undo upscale').waitFor({ timeout: 120_000 });
  took('upscale');
  assert.equal(await page.getByTestId('trace-pixels').textContent(), '1920 × 1440 px');

  await button('Remove').click();
  await button('Download').click();
  await page.getByText('Removing background').waitFor({ timeout: 240_000 });
  took('download');
  await button('Put back').waitFor({ timeout: 240_000 });
  took('background');
  await button('Silhouette').click();
  await page.getByTestId('trace-count').filter({ hasText: /^1 shape,/ }).waitFor();

  // The second time there is nothing to download.
  await button('Put back').click();
  await button('Remove').click();
  await button('Put back').waitFor({ timeout: 240_000 });
  took('background again');
} catch (e) {
  failed = true;
  console.error(e);
  if (page) console.log('On screen:', await page.evaluate(() => document.body.innerText).catch(String));
} finally {
  app.kill();
}
process.exit(failed ? 1 : 0);
