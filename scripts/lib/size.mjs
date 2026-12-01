import { gzipSync } from "node:zlib";

/** 200 KiB for the initial route (JS and CSS together), per tech-stack.md. "KB" means KiB (design D9). */
export const INITIAL_ROUTE_LIMIT_BYTES = 200 * 1024;
/** 30 KiB for each chunk whose name contains "avatar". */
export const AVATAR_CHUNK_LIMIT_BYTES = 30 * 1024;
/** The voice route chunk is reported but not capped: it is lazy and never part of the initial route. */
export const VOICE_CHUNK_HINT = "voice";

/**
 * @typedef {{
 *   readonly file: string;
 *   readonly name?: string;
 *   readonly isEntry?: boolean;
 *   readonly css?: readonly string[];
 *   readonly imports?: readonly string[];
 * }} ViteManifestEntry
 */

/**
 * Returns the files that load on the first route: the index.html entry, its static imports and their CSS.
 * Dynamic imports are not included.
 *
 * @param {Readonly<Record<string, ViteManifestEntry>>} manifest
 * @returns {string[]} output paths relative to the build directory
 */
export function initialRouteFiles(manifest) {
  const files = new Set();
  const visited = new Set();

  /** @param {string} key */
  const visit = (key) => {
    if (visited.has(key)) {
      return;
    }
    visited.add(key);
    const item = manifest[key];
    if (item === undefined) {
      throw new Error(`manifest entry "${key}" is missing: run npm run build first`);
    }
    files.add(item.file);
    for (const css of item.css ?? []) {
      files.add(css);
    }
    for (const imported of item.imports ?? []) {
      visit(imported);
    }
  };

  if (manifest["index.html"] === undefined) {
    throw new Error("index.html entry is missing from the manifest: run npm run build first");
  }
  visit("index.html");
  return [...files];
}

/**
 * @param {Uint8Array} data
 * @returns {number} gzip size in bytes, at compression level 9
 */
export function gzipBytes(data) {
  return gzipSync(data, { level: 9 }).length;
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function kib(bytes) {
  return (bytes / 1024).toFixed(2);
}

/**
 * @param {{
 *   initial: readonly { file: string; gzip: number }[];
 *   avatar: readonly { file: string; gzip: number }[];
 *   lazy?: readonly { file: string; gzip: number }[];
 * }} input
 * @returns {string[]} problem lines; an empty list means the sizes pass
 */
export function evaluateSizes(input) {
  /** @type {string[]} */
  const problems = [];

  const total = input.initial.reduce((sum, file) => sum + file.gzip, 0);
  if (total > INITIAL_ROUTE_LIMIT_BYTES) {
    problems.push(
      `initial route is ${kib(total)} KiB gzip; the limit is ${kib(INITIAL_ROUTE_LIMIT_BYTES)} KiB`,
    );
  }

  for (const chunk of input.avatar) {
    if (chunk.gzip > AVATAR_CHUNK_LIMIT_BYTES) {
      problems.push(
        `avatar chunk ${chunk.file} is ${kib(chunk.gzip)} KiB gzip; the limit is ${kib(AVATAR_CHUNK_LIMIT_BYTES)} KiB`,
      );
    }
  }

  const initialFiles = new Set(input.initial.map((file) => file.file));
  for (const chunk of input.lazy ?? []) {
    if (initialFiles.has(chunk.file)) {
      problems.push(
        `lazy chunk ${chunk.file} is loaded by the initial route; it must stay behind its own route`,
      );
    }
  }

  return problems;
}
