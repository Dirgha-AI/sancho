import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The schedule property tests run many generated cases; on a loaded 8 GB machine
    // that can exceed vitest's 5 s default and time out before asserting. This raises
    // the time budget; it does not weaken a single assertion.
    testTimeout: 30_000,
    // Cap concurrency so a full run does not thrash a small machine. Raise it on CI.
    maxWorkers: process.env.CI ? undefined : 2,
    minWorkers: 1,
  },
});
