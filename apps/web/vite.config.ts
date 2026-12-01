import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { VitePWA } from "vite-plugin-pwa";
import { ROUTES } from "./src/ui/routes";

if (process.argv.includes("build")) {
  process.env.NODE_ENV = "production";
}

const appRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const DEFAULT_API_PORT = 8787;

/** The dev proxy target. The API listens on loopback only (design D6). */
export function proxyTarget(apiPort: number): string {
  return `http://127.0.0.1:${apiPort}`;
}

/** Writes one HTML entry per static route, so every link resolves on a plain static host. */
function routeEntries(): Plugin {
  return {
    name: "sancho-route-entries",
    apply: "build",
    closeBundle() {
      const outDir = join(appRoot, "dist");
      const shell = readFileSync(join(outDir, "index.html"));
      for (const route of ROUTES) {
        if (route.path === "/") continue;
        const dir = join(outDir, route.path.slice(1));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "index.html"), shell);
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  // Only API_-prefixed variables are read here, so no secret reaches the client bundle.
  const env = loadEnv(mode, repoRoot, "API_");
  const apiPort = Number(env.API_PORT || DEFAULT_API_PORT);

  return {
    root: appRoot,
    envDir: repoRoot,
    plugins: [react(), tailwindcss(), routeEntries(), VitePWA({ registerType: "autoUpdate", strategies: "generateSW", workbox: { navigateFallbackDenylist: [/^\/v1\//], globPatterns: ["**/*.{js,css,html,woff2,svg,webm}"] }, manifest: { name: "Sancho", short_name: "Sancho", start_url: "/", display: "standalone", theme_color: "#157347", background_color: "#ffffff", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }, { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }] } })],
    resolve: {
      conditions: ["source"],
      alias: [{ find: /^@\//, replacement: `${appRoot}src/` }],
    },
    optimizeDeps: {
      // Dexie arrives with the lazily loaded saved-cases page; pre-bundling it
      // stops the dev server re-optimising (and holding) that chunk mid-session.
      include: ["dexie"],
    },
    server: {
      port: 3000,
      host: "0.0.0.0",
      strictPort: true,
      allowedHosts: true,
      proxy: {
        "/v1": { target: proxyTarget(apiPort) },
      },
    },
    preview: {
      proxy: {
        "/v1": { target: proxyTarget(apiPort) },
      },
    },
    build: {
      target: "chrome111",
      manifest: true,
    },
    test: {
      // The route-link test reads every source file, which exceeds vitest's 5 s
      // default on a loaded 8 GB machine. This raises the budget; no assertion changes.
      testTimeout: 30_000,
      // Cap concurrency so a full run does not thrash a small machine. Raise it on CI.
      maxWorkers: process.env.CI ? undefined : 2,
      minWorkers: 1,
    },
  };
});
