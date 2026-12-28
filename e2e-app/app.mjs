// Starts the Windows program with a way in for Playwright, runs a check in it and ends it.
// As an administrator, WebView2 ignores the environment variable below: set the
// policy that .github/workflows/ci.yml sets.

import { execFileSync, spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const PORT = 9333;

/** Run `check(page)` in the program at the path given on the command line, or the one `npx tauri build` made. `sections` are the parts switched on. */
export async function inTheApp(sections, check) {
  const program = process.argv[2] ?? 'src-tauri/target/release/billdcam.exe';
  // The Store's package has no path to start: Windows starts it by name, and Explorer ends at once.
  const packaged = program.startsWith('shell:');
  const app = spawn(packaged ? 'explorer.exe' : program, packaged ? [program] : [], {
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
    stdio: 'inherit',
  });
  let ended = false;
  app.on('exit', (code) => {
    if (packaged) return;
    ended = true;
    if (code) console.log(`The program ended with ${code}`);
  });
  const connect = async () => {
    for (let i = 0; ; i++) {
      try {
        return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
      } catch (e) {
        if (ended || i > 60) throw e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  };

  let failed = false;
  let page;
  try {
    const browser = await connect();
    // It answers before its window has a page.
    const context = browser.contexts()[0];
    page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 60_000 }));
    page.on('console', (m) => m.type() === 'error' && console.log('page:', m.text()));
    await page.getByTestId('view-2d').waitFor({ timeout: 60_000 });
    // As Settings does it.
    await page.evaluate((on) => localStorage.setItem('billdcam.sections.v1', JSON.stringify(on)), sections);
    await page.reload();
    await page.getByTestId('view-2d').waitFor({ timeout: 60_000 });
    await check(page);
  } catch (e) {
    failed = true;
    console.error(e);
    if (page) console.log('On screen:', await page.evaluate(() => document.body.innerText).catch(String));
  } finally {
    if (packaged) execFileSync('taskkill', ['/F', '/IM', 'billdcam.exe']);
    else app.kill();
  }
  process.exit(failed ? 1 : 0);
}
