import { defineConfig } from '@playwright/test';

// Smoke tests of the app shell in a browser (the same web page Tauri shows).
export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: 'http://localhost:4173', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: true },
});
