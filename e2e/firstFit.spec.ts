import { expect, test } from '@playwright/test';

// A box asked for just after the 2D view gets its first size must not be replaced by the home view.
// The timing depends on the browser, so ask at several moments.
for (const wait of [0, 1, 2]) {
  test(`keeps a box fitted ${wait} ticks after the view opens`, async ({ page }) => {
    await page.addInitScript((ticks) => {
      const Real = window.ResizeObserver;
      let started = false;
      window.ResizeObserver = class extends Real {
        constructor(cb: ResizeObserverCallback) {
          super((entries, ro) => {
            cb(entries, ro);
            if (started || !entries.some((e) => e.target instanceof HTMLCanvasElement)) return;
            started = true;
            const { port1, port2 } = new MessageChannel();
            let n = 0;
            port1.onmessage = () => {
              if (n++ < ticks) return port2.postMessage(0);
              const w = window as unknown as { billdcam: { fitView(...b: number[]): void }; fitted: boolean };
              w.billdcam.fitView(0, 0, 12 * 25.4, 12 * 25.4);
              w.fitted = true;
            };
            port2.postMessage(0);
          });
        }
      };
    }, wait);
    await page.goto('/');
    await page.waitForFunction(() => (window as unknown as { fitted?: boolean }).fitted);
    await page.waitForTimeout(100);
    // The middle of the view is now 6", 6". The home view has 0, 0 there.
    const box = (await page.getByTestId('view-2d').boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.keyboard.press('r');
    await page.mouse.click(x, y);
    await page.mouse.move(x + 100, y - 100);
    await page.mouse.click(x + 100, y - 100);
    const left = await page.evaluate(() => {
      const w = window as unknown as { billdcam: { getDocument(): { sketch: { points: Record<string, { x: number }> } } } };
      return Math.min(...Object.values(w.billdcam.getDocument().sketch.points).map((p) => p.x / 25.4));
    });
    expect(left).toBeCloseTo(6, 1);
  });
}
