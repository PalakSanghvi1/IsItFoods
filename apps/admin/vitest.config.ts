import { defineConfig } from 'vitest/config';

// The plain TypeScript, in Node. Screens are checked by tsc and by building the page.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
