import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({
  resolve: { conditions: ["source"] },
  test: { environment: "node", setupFiles: [fileURLToPath(new URL("./setup.ts", import.meta.url))], include: ["tests/**/*.test.ts", "scripts/test/**/*.test.mjs"], reporters: ["default", ["json", { outputFile: "tests/results/unit.json" }]] },
});
