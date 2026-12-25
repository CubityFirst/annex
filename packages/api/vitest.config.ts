import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Only there to stop hangs. The 5s default trips on a busy machine, where
    // the real-SQLite suites all build their databases at once.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
