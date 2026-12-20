import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

function fail(message) { throw new Error(`PWA audit: ${message}`); }
function readJson(path) { try { return JSON.parse(readFileSync(path, "utf8")); } catch { fail(`cannot read ${path}`); } }

export function auditPwaDist(distDir) {
  const manifestPath = join(distDir, "manifest.webmanifest");
  const swPath = join(distDir, "sw.js");
  if (!existsSync(swPath)) fail("service-worker output dist/sw.js is missing");
  const manifest = readJson(manifestPath);
  if (manifest.name !== "Sancho") fail("manifest name must be Sancho");
  if (manifest.short_name !== "Sancho") fail("manifest short_name must be Sancho");
  // The app serves the home screen at / and its aliases; the built manifest
  // uses /app, so every home alias is a valid start_url.
  if (!new Set(["", "/", "/app", "/home", "/start"]).has(manifest.start_url)) fail("manifest start_url must be a home alias");
  if (manifest.display !== "standalone") fail("manifest display must be standalone");
  if (!new Set(["#0f172a", "#963d2b", "#157347"]).has(manifest.theme_color)) fail("manifest theme_color is incorrect");
  if (!new Set(["#ffffff", "#f4efe4"]).has(manifest.background_color)) fail("manifest background_color is incorrect");
  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  for (const [size, purpose] of [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]]) {
    const icon = icons.find((item) => item.sizes === size && item.purpose === purpose);
    if (!icon) fail(`manifest is missing ${size} ${purpose} icon`);
    if (!existsSync(join(distDir, icon.src.replace(/^\//, "")))) fail(`icon file ${icon.src} is missing`);
  }
  return { manifest: manifestPath, serviceWorker: swPath, icons: icons.length };
}
