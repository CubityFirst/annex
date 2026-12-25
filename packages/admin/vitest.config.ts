import { defineConfig } from "vitest/config";

// Worker tests only. The SPA under frontend/ has its own vitest setup
// (jsdom + the @ alias) and runs via `pnpm --filter @annex/admin-frontend
// test` - letting this config glob those files up would run them without
// either.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    // Only there to stop hangs. The 5s default trips on a busy machine.
    testTimeout: 20_000,
  },
});
