import { defineConfig, devices } from "@playwright/test";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../", import.meta.url));
export default defineConfig({
  testDir: fileURLToPath(new URL("./", import.meta.url)),
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: fileURLToPath(new URL("../results/e2e.json", import.meta.url)) }]],
  use: { baseURL: "http://127.0.0.1:4173", trace: "off", viewport: { width: 360, height: 640 }, locale: "en-US" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 360, height: 640 }, hasTouch: true, launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } } }],
  webServer: [
    { command: "npm run preview -- --host 127.0.0.1 --port 4173 --strictPort", cwd: root + "apps/web", url: "http://127.0.0.1:4173/", reuseExistingServer: false, timeout: 120_000, env: { VITE_DEMO_MODE: "true", VITE_DESIGN_GALLERY: "true" } },
    // SANCHO_DEMO_AUTO_CONSENT: demo-mode-only flag (requires DEMO_MODE=true) that lets the
    // chat send without a stored-consent case; mirrors the deployed demo server env. Without
    // it every /v1/chat send 403s consent_required (ChatConsult creates a fresh unstaged id).
    { command: "node dist/server.js", cwd: root + "apps/api", url: "http://127.0.0.1:8787/v1/health", reuseExistingServer: false, timeout: 120_000, env: { DEMO_MODE: "true", SANCHO_DEMO_AUTO_CONSENT: "true", SARVAM_API_KEY: "", CASE_STORE: "memory", WEB_ORIGIN: "http://127.0.0.1:4173" } },
  ],
});
