import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Linter } from 'eslint';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** Laid over eslint.config.ts: its typed rules need each file in tsconfig.json, a fixture is in none. */
export const WITHOUT_TYPES = {
  files: ['**/*.{ts,tsx}'],
  languageOptions: { parserOptions: { project: false } },
  rules: {
    '@typescript-eslint/no-floating-promises': 'off',
    '@typescript-eslint/no-misused-promises': 'off',
    '@typescript-eslint/await-thenable': 'off',
  },
} satisfies Linter.Config;
