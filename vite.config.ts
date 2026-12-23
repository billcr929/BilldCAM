/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

// The same two headers the installed app sends (tauri.conf.json): they let the picture clean-up use more than one core.
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };

// Tauri expects a fixed port in dev and serves the built files from dist/.
export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  clearScreen: false,
  server: { port: 1420, strictPort: true, headers },
  preview: { headers },
  worker: { format: 'es' },
  // Imported only as addresses of files to load.
  assetsInclude: ['**/*.onnx', '**/*.onnx.z'],
  build: { target: 'es2022', outDir: 'dist', chunkSizeWarningLimit: 1500 },
  test: { include: ['src/**/*.test.ts'], testTimeout: 20000 },
});
