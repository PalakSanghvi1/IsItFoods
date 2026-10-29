import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/node_modules/', '**/dist/', '**/.expo/', '**/coverage/', 'data/']),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['scripts/**/*.{mjs,ts}', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
  // Last, so formatting is left to Prettier.
  prettier,
);
