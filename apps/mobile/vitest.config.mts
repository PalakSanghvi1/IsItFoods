import { defineConfig } from 'vitest/config';

// Only plain TypeScript runs in Node: files that import React Native are checked by `tsc` and by
// bundling with `expo export`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
