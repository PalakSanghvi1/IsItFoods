import { defineConfig } from 'vitest/config';

// Tests outside the workspaces: the Edge Functions' code, run in Node. The engine runs its own.
export default defineConfig({
  test: {
    include: ['supabase/functions/**/*.test.ts'],
  },
});
