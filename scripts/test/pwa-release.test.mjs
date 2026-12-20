import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  auditPwaRelease,
  indexHtmlProblems,
  manifestProblems,
  md5Hex,
  offlineShellProblems,
  parsePrecacheManifest,
  precacheProblems,
  updatePromptProblems,
} from "../lib/pwa-release.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const appDir = join(repoRoot, "apps/web");

const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#157347" />
    <meta name="build" content="0.2.2" />
    <link rel="manifest" href="/manifest.webmanifest" />
  </head>
  <body><div id="root"></div></body>
</html>`;

const manifest = {
  name: "Sancho",
  short_name: "Sancho",
  start_url: "/app",
  scope: "/",
  display: "standalone",
  theme_color: "#157347",
  background_color: "#ffffff",
  icons: [
    { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

function files() {
  return new Map([
    ["index.html", indexHtml],
    ["manifest.webmanifest", JSON.stringify(manifest)],
    ["icons/icon-192.png", "png-192"],
    ["icons/icon-512.png", "png-512"],
    ["icons/icon-maskable-512.png", "png-maskable"],
    ["assets/index-abcdefgh.js", "console.log(1)"],
  ]);
}

function swText(entries) {
  const list = entries
    .map((entry) => `{url:"${entry.url}",revision:${entry.revision === null ? "null" : `"${entry.revision}"`}}`)
    .join(",");
  // The denylist is written with escaped slashes exactly as the generator emits it.
  return `self.skipWaiting(),s.clientsClaim(),s.precacheAndRoute([${list}],{}),s.cleanupOutdatedCaches(),s.registerRoute(new s.NavigationRoute(s.createHandlerBoundToURL("index.html"),{denylist:[/^\\/v1\\//]}))`;
}

function entriesFor(map) {
  return [
    { url: "index.html", revision: md5Hex(map.get("index.html")) },
    { url: "manifest.webmanifest", revision: md5Hex(map.get("manifest.webmanifest")) },
    { url: "assets/index-abcdefgh.js", revision: null },
  ];
}

function sources() {
  return {
    main: readFileSync(join(appDir, "src/main.tsx"), "utf8"),
    update: readFileSync(join(appDir, "src/pwa/update.ts"), "utf8"),
    prompt: readFileSync(join(appDir, "src/pwa/UpdatePrompt.tsx"), "utf8"),
    app: readFileSync(join(appDir, "src/App.tsx"), "utf8"),
  };
}

function audit(overrides = {}) {
  const map = files();
  return auditPwaRelease({
    manifest,
    files: map,
    indexHtml,
    swText: swText(entriesFor(map)),
    sources: sources(),
    version: "0.2.2",
    ...overrides,
  });
}

describe("PWA release audit", () => {
  it("passes the complete shell", () => {
    expect(audit()).toEqual([]);
  });

  it("fails when dist is missing the offline shell", () => {
    const problems = audit({ files: new Map([["manifest.webmanifest", "{}"]]), swText: swText([]) });
    expect(problems.some((problem) => problem.includes("precache manifest"))).toBe(true);
  });
});

describe("manifest installability", () => {
  it("requires 192, 512 and a maskable 512 icon on disk", () => {
    const icons = manifest.icons.filter((icon) => icon.purpose !== "maskable");
    expect(manifestProblems({ ...manifest, icons }, files()).some((problem) => problem.includes("512x512 maskable"))).toBe(true);
    const missingFile = files();
    missingFile.delete("icons/icon-192.png");
    expect(manifestProblems(manifest, missingFile).some((problem) => problem.includes("missing from dist"))).toBe(true);
  });

  it("rejects a browser-tab display and a start_url outside scope", () => {
    const problems = manifestProblems({ ...manifest, display: "browser", scope: "/app/", start_url: "/outside" }, files());
    expect(problems.some((problem) => problem.includes("not installable"))).toBe(true);
    expect(problems.some((problem) => problem.includes("outside scope"))).toBe(true);
  });
});

describe("index.html version", () => {
  it("fails on an unstamped build meta", () => {
    expect(indexHtmlProblems(indexHtml.replace("0.2.2", "__BUILD_ID__"), { version: "0.2.2" })).toContain(
      "index.html build meta was never stamped",
    );
  });

  it("fails when the build meta is from another version", () => {
    expect(indexHtmlProblems(indexHtml, { version: "0.3.0" }).some((problem) => problem.includes("does not match version"))).toBe(true);
  });

  it("requires lang, viewport, theme-color and the manifest link", () => {
    expect(indexHtmlProblems("<html><head></head></html>", { version: "0.2.2" })).toHaveLength(5);
  });
});

describe("service-worker version and cache-bust", () => {
  it("parses the generated precache entries", () => {
    const map = files();
    const entries = parsePrecacheManifest(swText(entriesFor(map)));
    expect(entries).toHaveLength(3);
    expect(entries?.[0]).toEqual({ url: "index.html", revision: md5Hex(indexHtml) });
    expect(entries?.[2].revision).toBeNull();
  });

  it("returns undefined without a precache manifest", () => {
    expect(parsePrecacheManifest("self.addEventListener('fetch', () => {})")).toBeUndefined();
  });

  it("fails when a revision is stale", () => {
    const map = files();
    const entries = entriesFor(map);
    entries[0] = { url: "index.html", revision: md5Hex("old shell") };
    expect(precacheProblems(entries, map).some((problem) => problem.includes("stale-cache risk"))).toBe(true);
  });

  it("fails an unrevisioned, unhashed URL", () => {
    const map = files();
    map.set("manifest.webmanifest", "{}");
    const problems = precacheProblems([{ url: "manifest.webmanifest", revision: null }], map);
    expect(problems.some((problem) => problem.includes("no content hash"))).toBe(true);
  });

  it("fails a precache entry that is not in dist", () => {
    expect(precacheProblems([{ url: "index.html", revision: md5Hex(indexHtml) }, { url: "gone.js", revision: null }], files()).some((problem) => problem.includes("missing from dist"))).toBe(true);
  });

  it("refuses a worker that precaches itself", () => {
    expect(precacheProblems([{ url: "sw.js", revision: null }], files()).some((problem) => problem.includes("must not precache itself"))).toBe(true);
  });
});

describe("offline shell", () => {
  it("requires the navigation fallback and the /v1 denylist", () => {
    const problems = offlineShellProblems("self.skipWaiting(),clientsClaim()");
    for (const fragment of ["navigation fallback", "NavigationRoute", "exclude /v1", "cleanupOutdatedCaches"]) {
      expect(problems.some((problem) => problem.includes(fragment))).toBe(true);
    }
  });
});

describe("update prompt wiring", () => {
  it("accepts the repository sources", () => {
    expect(updatePromptProblems(sources())).toEqual([]);
  });

  it("fails when updates ignore an active recording", () => {
    const files = sources();
    const problems = updatePromptProblems({ ...files, main: files.main.replaceAll("isRecordingActive", "alwaysEnabled") });
    expect(problems.some((problem) => problem.includes("defer updates while recording"))).toBe(true);
  });

  it("fails when App stops rendering the prompt", () => {
    const files = sources();
    expect(updatePromptProblems({ ...files, app: "export function App() { return null; }" }).some((problem) => problem.includes("does not render"))).toBe(true);
  });

  it("fails on an unconditional reload", () => {
    const files = sources();
    expect(updatePromptProblems({ ...files, main: `${files.main}\nwindow.location.reload();` }).some((problem) => problem.includes("reloads unconditionally"))).toBe(true);
  });
});
