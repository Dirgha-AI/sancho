import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The SQLite persistence tests open, close and reopen a real database file, which
    // takes ~3.5 s in isolation. On this 8 GB machine, twenty parallel workers push
    // that past vitest's 5 s default and the test times out before it asserts anything.
    // This raises the time budget; it does not weaken a single assertion.
    testTimeout: 30_000,
  },
});
