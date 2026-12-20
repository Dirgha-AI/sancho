/**
 * Release checks for the installable PWA: installability criteria, the
 * service-worker precache contract (versioning and cache-busting), the
 * offline shell, and the update prompt wiring.
 *
 * Every function is pure so the checks can run against a fixture in tests and
 * against `apps/web/dist` in the release script.
 */
import { createHash } from "node:crypto";

/** Icons a browser needs before it offers installation. */
export const REQUIRED_ICONS = [
  ["192x192", "any"],
  ["512x512", "any"],
  ["512x512", "maskable"],
];

/** Vite's content-hashed asset name: at least 8 hash characters before the extension. */
const HASHED_ASSET = /-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/;

/**
 * @param {string | Uint8Array} content
 * @returns {string}
 */
export function md5Hex(content) {
  return createHash("md5").update(content).digest("hex");
}

/**
 * Reads the `precacheAndRoute([...])` entries emitted by the service-worker
 * generator.
 *
 * @param {string} swText
 * @returns {{ url: string; revision: string | null }[] | undefined}
 */
export function parsePrecacheManifest(swText) {
  const start = swText.indexOf("precacheAndRoute([");
  if (start === -1) return undefined;
  const slice = swText.slice(start + "precacheAndRoute(".length);
  const end = slice.indexOf("]");
  if (end === -1) return undefined;
  const entries = [];
  for (const match of slice.slice(0, end).matchAll(/\{url:"((?:[^"\\]|\\.)*)",revision:(null|"([0-9a-f]{32})")\}/g)) {
    entries.push({ url: match[1], revision: match[2] === "null" ? null : match[2].replaceAll('"', "") });
  }
  return entries;
}

/**
 * The precache is the version record: revisioned entries must match their
 * file content (a stale revision serves an old shell) and unrevisioned
 * entries must carry a content hash in their name.
 *
 * @param {readonly { url: string; revision: string | null }[] | undefined} entries
 * @param {ReadonlyMap<string, string | Uint8Array>} files
 * @returns {string[]}
 */
export function precacheProblems(entries, files) {
  if (entries === undefined || entries.length === 0) return ["service worker has no precache manifest"];
  const problems = [];
  if (!entries.some((entry) => entry.url === "index.html")) {
    problems.push("service worker does not precache index.html (the offline shell would miss)");
  }
  for (const entry of entries) {
    if (entry.url === "sw.js" || entry.url.startsWith("workbox-")) {
      problems.push(`service worker must not precache itself or its runtime: ${entry.url}`);
      continue;
    }
    const content = files.get(entry.url);
    if (content === undefined) {
      problems.push(`precache entry ${entry.url} is missing from dist`);
      continue;
    }
    if (entry.revision === null) {
      if (!HASHED_ASSET.test(entry.url)) {
        problems.push(`precache entry ${entry.url} has no revision and no content hash in its name (stale-cache risk)`);
      }
    } else if (entry.revision !== md5Hex(content)) {
      problems.push(`precache revision for ${entry.url} does not match its content (stale-cache risk)`);
    }
  }
  return problems;
}

/**
 * @param {Record<string, any>} manifest
 * @param {ReadonlyMap<string, unknown>} files
 * @returns {string[]}
 */
export function manifestProblems(manifest, files) {
  const problems = [];
  if (!manifest.name) problems.push("manifest is missing name");
  if (!manifest.short_name) problems.push("manifest is missing short_name");
  if (typeof manifest.start_url !== "string" || !manifest.start_url.startsWith("/")) {
    problems.push("manifest start_url must be an absolute path");
  } else {
    const scope = typeof manifest.scope === "string" ? manifest.scope : "/";
    if (!manifest.start_url.startsWith(scope)) problems.push("manifest start_url is outside scope");
  }
  if (!["standalone", "fullscreen", "minimal-ui"].includes(manifest.display)) {
    problems.push(`manifest display "${manifest.display}" is not installable (standalone/fullscreen/minimal-ui)`);
  }
  if (!manifest.theme_color) problems.push("manifest is missing theme_color");
  if (!manifest.background_color) problems.push("manifest is missing background_color");
  if (manifest.prefer_related_applications === true) problems.push("manifest prefers a related native app");
  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  for (const [size, purpose] of REQUIRED_ICONS) {
    const icon = icons.find((item) => item.sizes === size && (item.purpose ?? "any") === purpose);
    if (!icon) {
      problems.push(`manifest is missing a ${size} ${purpose} icon`);
    } else if (!files.has(String(icon.src).replace(/^\//, ""))) {
      problems.push(`manifest icon ${icon.src} is missing from dist`);
    }
  }
  return problems;
}

/**
 * @param {string} html
 * @param {{ version: string }} input
 * @returns {string[]}
 */
export function indexHtmlProblems(html, input) {
  const problems = [];
  if (!/<html[^>]*\slang="[^"]+"/i.test(html)) problems.push("index.html has no lang attribute");
  if (!/<meta[^>]+name="viewport"/i.test(html)) problems.push("index.html has no viewport meta");
  if (!/<meta[^>]+name="theme-color"/i.test(html)) problems.push("index.html has no theme-color meta");
  if (!/<link[^>]+rel="manifest"/i.test(html)) problems.push("index.html does not link the web manifest");
  const build = html.match(/<meta[^>]+name="build"[^>]+content="([^"]*)"/i)?.[1];
  if (build === undefined) problems.push("index.html has no build meta");
  else if (build === "__BUILD_ID__") problems.push("index.html build meta was never stamped");
  else if (!build.startsWith(input.version)) {
    problems.push(`index.html build meta "${build}" does not match version ${input.version}`);
  }
  return problems;
}

/**
 * @param {string} swText
 * @returns {string[]}
 */
export function offlineShellProblems(swText) {
  const problems = [];
  if (!swText.includes('createHandlerBoundToURL("index.html")')) {
    problems.push("service worker has no navigation fallback to index.html");
  }
  if (!/NavigationRoute/.test(swText)) problems.push("service worker has no NavigationRoute");
  if (!/denylist:\s*\[\s*\/\^\\\/v1\\\/\//.test(swText)) {
    problems.push("service worker navigation fallback does not exclude /v1 (API responses must never get the shell)");
  }
  if (!swText.includes("cleanupOutdatedCaches")) problems.push("service worker does not call cleanupOutdatedCaches");
  if (!swText.includes("skipWaiting")) problems.push("service worker does not skipWaiting (updates would stall)");
  if (!swText.includes("clientsClaim")) problems.push("service worker does not clientsClaim");
  return problems;
}

/**
 * The update prompt must exist, be event-driven, and defer while a recording
 * is active (a reload mid-recording loses audio).
 *
 * @param {{ main: string; update: string; prompt: string; app: string }} sources
 * @returns {string[]}
 */
export function updatePromptProblems(sources) {
  const problems = [];
  const check = (file, text, pattern, message) => {
    if (!pattern.test(text)) problems.push(`${file}: ${message}`);
  };
  check("main.tsx", sources.main, /registerSW\(/, "does not register the service worker");
  check("main.tsx", sources.main, /onNeedRefresh/, "does not handle onNeedRefresh");
  check("main.tsx", sources.main, /pwa-update-available/, "does not announce an available update");
  check("main.tsx", sources.main, /isRecordingActive/, "does not defer updates while recording");
  check("main.tsx", sources.main, /recordingstatechange/, "does not re-check the update after recording");
  check("update.ts", sources.update, /onNeedRefresh/, "has no refresh handler");
  check("update.ts", sources.update, /onRecordingStopped/, "has no recording-stop handler");
  check("update.ts", sources.update, /applyUpdate/, "has no apply action");
  check("UpdatePrompt.tsx", sources.prompt, /pwa-update-available/, "does not listen for the update event");
  check("UpdatePrompt.tsx", sources.prompt, /applyUpdate/, "has no apply action");
  check("UpdatePrompt.tsx", sources.prompt, /role="status"/, "is not announced politely");
  check("App.tsx", sources.app, /<UpdatePrompt\s*\/>/, "does not render the update prompt");
  if (/location\.reload\(\)/.test(sources.main)) problems.push("main.tsx: reloads unconditionally instead of through the update gate");
  return problems;
}

/**
 * @param {{
 *   manifest: Record<string, any>;
 *   files: ReadonlyMap<string, string | Uint8Array>;
 *   indexHtml: string;
 *   swText: string;
 *   sources: { main: string; update: string; prompt: string; app: string };
 *   version: string;
 * }} input
 * @returns {string[]}
 */
export function auditPwaRelease(input) {
  return [
    ...manifestProblems(input.manifest, input.files),
    ...indexHtmlProblems(input.indexHtml, { version: input.version }),
    ...precacheProblems(parsePrecacheManifest(input.swText), input.files),
    ...offlineShellProblems(input.swText),
    ...updatePromptProblems(input.sources),
  ];
}
