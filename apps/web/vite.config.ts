import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { VitePWA } from "vite-plugin-pwa";
import { securityHeadersFor, type CspMode, type SecurityHeadersOptions } from "@sancho/core";
import { HOME_ALIASES, ROUTES } from "./src/ui/routes";

if (process.argv.includes("build")) {
  process.env.NODE_ENV = "production";
}

const appRoot = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const appVersion = String(JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version);
const requestedBuildId = (process.env.SANCHO_BUILD_ID ?? "").trim();
if (requestedBuildId !== "" && !/^[A-Za-z0-9._+-]{1,64}$/.test(requestedBuildId)) {
  throw new Error("SANCHO_BUILD_ID must match [A-Za-z0-9._+-]{1,64}");
}
const buildId = requestedBuildId === "" ? appVersion : `${appVersion}+${requestedBuildId}`;

const DEFAULT_API_PORT = 8787;

/** The dev proxy target. The API listens on loopback only (design D6). */
export function proxyTarget(apiPort: number): string {
  return `http://127.0.0.1:${apiPort}`;
}

/** App-shell headers for Vite dev/preview, from the same builder the API uses. */
export function viteSecurityHeaders(
  apiPort: number,
  opts: { readonly mode?: CspMode; readonly idpOrigin?: string } = {},
): Record<string, string> {
  const apiOrigins =
    Number.isInteger(apiPort) && apiPort >= 1 && apiPort <= 65535
      ? [`http://127.0.0.1:${apiPort}`, `http://localhost:${apiPort}`]
      : [];
  const builderOpts: SecurityHeadersOptions = {
    mode: opts.mode ?? "report-only",
    idpOrigin: opts.idpOrigin,
    apiOrigins,
    deployedHttps: false,
  };
  return securityHeadersFor("app", builderOpts);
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
      // Home aliases (`/app`, `/home`, `/start`) render the home screen, so a
      // plain static host deep-linking them gets the shell too.
      for (const alias of HOME_ALIASES) {
        if (alias === "" || alias === "/") continue;
        const dir = join(outDir, alias.slice(1));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "index.html"), shell);
      }
    },
  };
}

/** Stamps the version record into index.html; the PWA release check reads it back. */
function buildStamp(): Plugin {
  return {
    name: "sancho-build-stamp",
    transformIndexHtml(html) {
      return html.replaceAll("__BUILD_ID__", buildId);
    },
  };
}

export default defineConfig(({ mode }) => {
  // Only API_- and SANCHO_CSP_-prefixed variables are read here; no secret reaches the client bundle.
  const env = loadEnv(mode, repoRoot, ["API_", "SANCHO_CSP_"]);
  const apiPort = Number(env.API_PORT || DEFAULT_API_PORT);
  const rawCspMode = (process.env.SANCHO_CSP_MODE ?? env.SANCHO_CSP_MODE ?? "").trim().toLowerCase();
  if (rawCspMode !== "" && rawCspMode !== "enforce" && rawCspMode !== "report-only") {
    throw new Error("SANCHO_CSP_MODE must be enforce or report-only");
  }
  const cspIdpOrigin = (process.env.SANCHO_CSP_IDP_ORIGIN ?? env.SANCHO_CSP_IDP_ORIGIN ?? "").trim() || undefined;
  const securityHeaders = viteSecurityHeaders(apiPort, {
    mode: rawCspMode === "enforce" ? "enforce" : "report-only",
    idpOrigin: cspIdpOrigin,
  });

  return {
    root: appRoot,
    envDir: repoRoot,
    plugins: [react(), tailwindcss(), routeEntries(), buildStamp(), VitePWA({ registerType: "autoUpdate", strategies: "generateSW", workbox: { navigateFallbackDenylist: [/^\/v1\//], globPatterns: ["**/*.{js,css,html,woff2,svg,webm}"] }, manifest: { name: "Sancho", short_name: "Sancho", start_url: "/app", display: "standalone", theme_color: "#157347", background_color: "#ffffff", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }, { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" }, { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }] } })],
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
      headers: securityHeaders,
      proxy: {
        "/v1": { target: proxyTarget(apiPort) },
      },
    },
    preview: {
      headers: securityHeaders,
      proxy: {
        "/v1": { target: proxyTarget(apiPort) },
      },
    },
    build: {
      // chrome83 floor: Android WebView 83 (API 30 devices, Firebase Robo
      // Pixel 5) crashes on logical assignment (||=, ES2021/chrome85+) that
      // chrome111 leaves untransformed — app rendered as splash + blank
      // screen (proven by Test Lab logcat 2026-12-13). esbuild lowers
      // syntax above this target down to chrome83.
      target: "chrome83",
      manifest: true,
      rollupOptions: {
        output: {
          // Rolldown's automatic chunking puts all of @sancho/core in one
          // chunk, so importing the language registry from the initial route
          // dragged the case/FHIR/approval schemas (and their zod graph) in
          // with it. Splitting the registry out lets the rest stay in a shared
          // chunk that only lazy routes import.
          codeSplitting: {
            groups: [{ name: "sancho-core-language", test: /packages[\\/]core[\\/]src[\\/]language[\\/]/, priority: 20 }],
          },
        },
      },
    },
    test: {
      // Every test reads the shared locale catalogs synchronously; this
      // preloads all of them once the catalogs became lazy per locale.
      setupFiles: ["./src/i18n/test-setup.ts"],
      // The route-link test reads every source file, which exceeds vitest's 5 s
      // default on a loaded 8 GB machine. This raises the budget; no assertion changes.
      testTimeout: 30_000,
      // Cap concurrency so a full run does not thrash a small machine. Raise it on CI.
      maxWorkers: process.env.CI ? undefined : 2,
      minWorkers: 1,
    },
  };
});
