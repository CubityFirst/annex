import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { resolve } from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
      // Made by the PWA plugin, which tests don't load.
      "virtual:pwa-register": resolve(__dirname, "./src/test/pwaRegister.ts"),
    },
  },
  test: {
    globals: true,
    // Only there to stop hangs. The 5s default trips on a busy machine.
    testTimeout: 20_000,
    setupFiles: ["./src/test/setup.ts"],
    // Starting jsdom costs more than most of these tests, so only component
    // tests (.test.tsx) get one. A .test.ts that needs a DOM opts in with a
    // `// @vitest-environment jsdom` comment on its first line.
    projects: [
      { extends: true, test: { name: "node", environment: "node", include: ["*.test.ts", "{src,worker}/**/*.test.ts"] } },
      { extends: true, test: { name: "dom", environment: "jsdom", include: ["src/**/*.test.tsx"] } },
    ],
  },
});
