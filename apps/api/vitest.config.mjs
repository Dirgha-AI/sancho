import { defineConfig } from "vitest/config";

// Tests read @sancho/core from its source export, the same condition tsconfig.json uses.
export default defineConfig({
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
  },
});
