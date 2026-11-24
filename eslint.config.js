import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/.expo/',
    '**/coverage/',
    'data/',
    'apps/mobile/expo-env.d.ts',
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['scripts/**/*.{mjs,ts}', 'eslint.config.js'],
    languageOptions: { globals: globals.node },
  },
  // The rules of hooks, plus the React Compiler's checks (the phone app turns the compiler on).
  {
    files: ['apps/mobile/**/*.{ts,tsx}', 'apps/admin/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
  },
  // Last, so formatting is left to Prettier.
  prettier,
);
