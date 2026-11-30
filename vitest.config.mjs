import { defineConfig } from "vitest/config";

// Root tests cover the repository scripts only. Workspace tests run through each workspace's own config.
export default defineConfig({
  test: {
    include: ["scripts/test/**/*.test.mjs"],
  },
});
