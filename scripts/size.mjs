import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateSizes,
  gzipBytes,
  initialRouteFiles,
} from "./lib/size.mjs";

const buildDir = fileURLToPath(new URL("../apps/web/dist/", import.meta.url));
const manifestPath = join(buildDir, ".vite", "manifest.json");

/** @param {number} bytes */
const kib = (bytes) => (bytes / 1024).toFixed(2);

/** @param {string} message */
function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

if (!existsSync(manifestPath)) {
  fail("apps/web/dist/.vite/manifest.json not found: run npm run build first");
} else {
  /** @type {Record<string, import("./lib/size.mjs").ViteManifestEntry>} */
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

  try {
    const initialFiles = initialRouteFiles(manifest);
    const initial = initialFiles.map((file) => ({
      file,
      gzip: gzipBytes(readFileSync(join(buildDir, file))),
    }));

    const avatarFiles = [
      ...new Set(
        Object.values(manifest)
          .filter((entry) => (entry.name ?? entry.file).includes("avatar"))
          .map((entry) => entry.file),
      ),
    ];
    const avatar = avatarFiles.map((file) => ({
      file,
      gzip: gzipBytes(readFileSync(join(buildDir, file))),
    }));

    const voiceFiles = [
      ...new Set(
        Object.values(manifest)
          .filter((entry) => (entry.name ?? entry.file).includes("voice"))
          .map((entry) => entry.file),
      ),
    ];
    const voice = voiceFiles.map((file) => ({
      file,
      gzip: gzipBytes(readFileSync(join(buildDir, file))),
    }));

    console.log("Initial route (gzip):");
    for (const file of initial) {
      console.log(`  ${file.file}  ${kib(file.gzip)} KiB`);
    }
    const total = initial.reduce((sum, file) => sum + file.gzip, 0);
    console.log(`  total  ${kib(total)} KiB`);

    for (const chunk of avatar) {
      console.log(`Avatar chunk (gzip): ${chunk.file}  ${kib(chunk.gzip)} KiB`);
    }

    for (const chunk of voice) {
      console.log(`Voice chunk (gzip, lazy): ${chunk.file}  ${kib(chunk.gzip)} KiB`);
    }

    const problems = evaluateSizes({ initial, avatar, lazy: voice });
    if (problems.length > 0) {
      for (const problem of problems) {
        fail(problem);
      }
    } else {
      console.log("size ok");
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
