import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;

/**
 * Browser tests for the design system. Playwright builds the app with the /design gallery enabled, starts
 * `vite preview` on that output, and stops it after the run. The specs live in tests/e2e (repository root).
 */
export default defineConfig({
  testDir: "../../tests/e2e",
  fullyParallel: true,
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/design/`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: { VITE_DESIGN_GALLERY: "true" },
  },
});
