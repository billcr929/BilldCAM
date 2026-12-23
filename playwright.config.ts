import { defineConfig } from '@playwright/test';
import { SECTIONS } from './src/ui/sectionList';

// Smoke tests of the app shell in a browser (the same web page Tauri shows).

/** Every section of the Developer menu switched on; e2e/sections.spec.ts tests the switches. */
export const allSections = (origin: string) => ({ cookies: [], origins: [{ origin, localStorage: [{ name: 'billdcam.sections.v1', value: JSON.stringify(SECTIONS.map((s) => s.id)) }] }] });

export default defineConfig({
  testDir: 'e2e',
  use: { baseURL: 'http://localhost:4173', storageState: allSections('http://localhost:4173'), viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: true },
});
