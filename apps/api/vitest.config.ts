import { defineConfig } from "vitest/config";

export default defineConfig({
  // Tests read @sancho/core from its source export, the same condition tsconfig.json uses.
  // Keep this in the active .ts config: vitest prefers it over vitest.config.mjs,
  // so source resolution must not live only in the shadowed file.
  resolve: {
    conditions: ["source"],
  },
  ssr: {
    resolve: {
      conditions: ["source"],
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // The SQLite persistence tests open, close and reopen a real database file, which
    // takes ~3.5 s in isolation. On this 8 GB machine, many parallel workers push that
    // past vitest's 5 s default and the test times out before it asserts anything.
    // This raises the time budget; it does not weaken a single assertion.
    testTimeout: 30_000,
    // SQLite setup/teardown opens real files and can exceed vitest's 10s hook
    // default on this 8 GB host. Match the test budget; assertions are unchanged.
    hookTimeout: 30_000,
    // Cap concurrency so a full run does not thrash a small machine. Raise it on CI.
    maxWorkers: process.env.CI ? undefined : 2,
    minWorkers: 1,
  },
});
