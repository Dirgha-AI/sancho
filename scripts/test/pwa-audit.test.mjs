import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { auditPwaDist } from "../lib/pwa-audit.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sancho-pwa-"));
  mkdirSync(join(root, "icons"));
  for (const file of ["icon-192.svg", "icon-512.svg", "icon-maskable.svg"]) writeFileSync(join(root, "icons", file), "<svg/>");
  writeFileSync(join(root, "sw.js"), "self.addEventListener('fetch', () => {});");
  writeFileSync(join(root, "manifest.webmanifest"), JSON.stringify({ name: "Sancho", short_name: "Sancho", start_url: "/", display: "standalone", theme_color: "#0f172a", background_color: "#ffffff", icons: [{ src: "/icons/icon-192.svg", sizes: "192x192", purpose: "any" }, { src: "/icons/icon-512.svg", sizes: "512x512", purpose: "any" }, { src: "/icons/icon-maskable.svg", sizes: "512x512", purpose: "maskable" }] }));
  return root;
}

describe("PWA installability audit", () => {
  it("accepts the required manifest and service worker", () => expect(auditPwaDist(fixture()).icons).toBe(3));
  it("accepts the /app home alias the built manifest uses", () => {
    const root = fixture();
    const manifest = JSON.parse(readFileSync(join(root, "manifest.webmanifest"), "utf8"));
    writeFileSync(join(root, "manifest.webmanifest"), JSON.stringify({ ...manifest, start_url: "/app" }));
    expect(auditPwaDist(root).icons).toBe(3);
  });
  it("fails when the service worker is absent", () => { const root = fixture(); rmSync(join(root, "sw.js")); expect(() => auditPwaDist(root)).toThrow(/service-worker/); });
});
