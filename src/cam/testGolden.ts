/// <reference types="node" />
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

const GOLDEN = join(dirname(fileURLToPath(import.meta.url)), 'golden');

/**
 * Golden G-code: the exact files saved for known jobs. A change that alters a
 * toolpath, even by accident, fails here. When a change is meant to alter
 * them, run `UPDATE_GOLDEN=1 npx vitest run src/cam`, look at the
 * diff of src/cam/golden, and commit it with the change.
 */
export function golden(name: string, text: string) {
  const file = join(GOLDEN, name);
  if (process.env.UPDATE_GOLDEN || !existsSync(file)) {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(file, text);
    if (!process.env.UPDATE_GOLDEN) throw new Error(`Wrote new golden file ${name}; run again`);
  }
  expect(text).toBe(readFileSync(file, 'utf8'));
}
