import { defineConfig } from "vitest/config";

// Targeted config for this lane only: `npx vitest run --config scripts/clef-eval/vitest.config.mjs`
// from the repo root. Root configs are owned by other lanes and unchanged.
export default defineConfig({
  test: {
    environment: "node",
    include: ["scripts/clef-eval/**/*.test.mjs"],
  },
});
