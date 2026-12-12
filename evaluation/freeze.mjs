// Immutable case-set freeze (E6 T5).
//
// A freeze copies a case set into an output directory and writes
// `freeze-manifest.json` with a SHA-256 per file, the pack version, the
// caller-supplied commit SHA, a timestamp, and the reason-coded exclusions
// list. Freezing is one-way: an existing non-empty output directory is
// refused (never overwritten), so labels frozen before a harness run cannot
// be quietly edited afterwards. `verifyFreeze` recomputes every hash and
// checks the manifest digest, catching any later mutation.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const FREEZE_SCHEMA_VERSION = "E11-FREEZE-1";
export const FREEZE_MANIFEST_NAME = "freeze-manifest.json";

const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

function normalizeRelativePath(rawPath) {
  if (typeof rawPath !== "string" || rawPath.trim() === "") {
    throw new Error("freeze: every frozen file needs a non-empty relative path");
  }
  const relative = rawPath.trim().replace(/\\/g, "/");
  if (path.posix.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) {
    throw new Error(`freeze: frozen file path must be relative, got "${rawPath}"`);
  }
  const segments = relative.split("/");
  if (segments.some((segment) => segment === ".." || segment === "")) {
    throw new Error(`freeze: frozen file path escapes the freeze directory: "${rawPath}"`);
  }
  return segments.filter((segment) => segment !== ".").join("/");
}

export function normalizeExclusions(exclusions) {
  if (exclusions === undefined || exclusions === null) return [];
  if (!Array.isArray(exclusions)) {
    throw new Error("freeze: exclusions must be an array");
  }
  return exclusions.map((entry, index) => {
    if (typeof entry === "string") {
      if (entry.trim() === "") throw new Error(`freeze: exclusions[${index}] must be a non-empty case id`);
      return { caseId: entry.trim(), reasonCode: "unspecified" };
    }
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`freeze: exclusions[${index}] must be an object or a case-id string`);
    }
    const caseId = entry.caseId ?? entry.id;
    const reasonCode = entry.reasonCode ?? entry.code ?? entry.reason;
    if (typeof caseId !== "string" || caseId.trim() === "") {
      throw new Error(`freeze: exclusions[${index}] needs a caseId`);
    }
    if (typeof reasonCode !== "string" || reasonCode.trim() === "") {
      throw new Error(`freeze: exclusions[${index}] (case ${caseId}) needs a reasonCode`);
    }
    const normalized = { caseId: caseId.trim(), reasonCode: reasonCode.trim() };
    for (const optional of ["languageTag", "stratum", "outcomeClass", "detail"]) {
      if (entry[optional] !== undefined) {
        if (typeof entry[optional] !== "string") {
          throw new Error(`freeze: exclusions[${index}].${optional} must be a string`);
        }
        normalized[optional] = entry[optional];
      }
    }
    return normalized;
  });
}

function readFreezeInputs(options) {
  if (!Array.isArray(options.files) || options.files.length === 0) {
    throw new Error("freeze: files must be a non-empty array");
  }
  const seen = new Set();
  return options.files.map((entry, index) => {
    let relativePath;
    let bytes;
    if (typeof entry === "string") {
      relativePath = normalizeRelativePath(entry);
      if (typeof options.inputDir !== "string" || options.inputDir.trim() === "") {
        throw new Error(`freeze: inputDir is required to resolve files[${index}] "${entry}"`);
      }
      bytes = readFileSync(path.join(options.inputDir, relativePath));
    } else if (entry !== null && typeof entry === "object") {
      relativePath = normalizeRelativePath(entry.path ?? entry.relativePath);
      if (entry.content !== undefined) {
        bytes = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content), "utf8");
      } else if (typeof entry.sourcePath === "string") {
        bytes = readFileSync(entry.sourcePath);
      } else if (typeof options.inputDir === "string" && options.inputDir.trim() !== "") {
        bytes = readFileSync(path.join(options.inputDir, relativePath));
      } else {
        throw new Error(`freeze: files[${index}] needs content, sourcePath, or an inputDir`);
      }
    } else {
      throw new Error(`freeze: files[${index}] must be a path string or an object`);
    }
    if (relativePath === FREEZE_MANIFEST_NAME) {
      throw new Error(`freeze: "${FREEZE_MANIFEST_NAME}" is written by the freezer itself and cannot be an input`);
    }
    if (seen.has(relativePath)) {
      throw new Error(`freeze: duplicate frozen file path "${relativePath}"`);
    }
    seen.add(relativePath);
    return { path: relativePath, bytes };
  });
}

/**
 * Freeze a case set. Options:
 *   { inputDir?, files, outputDir, caseSetVersion, packVersion (string|null,
 *     required - pass null when the pack carries no version), commitSha,
 *     timestamp? (ISO, defaults to now), exclusions? }
 * Refuses to overwrite any existing non-empty output directory.
 * Returns the manifest object that was written.
 */
export function freezeCaseSet(options = {}) {
  if (typeof options.outputDir !== "string" || options.outputDir.trim() === "") {
    throw new Error("freeze: outputDir is required");
  }
  if (typeof options.caseSetVersion !== "string" || options.caseSetVersion.trim() === "" || /[/\\]/.test(options.caseSetVersion)) {
    throw new Error("freeze: caseSetVersion must be a non-empty version label without path separators");
  }
  if (!Object.prototype.hasOwnProperty.call(options, "packVersion")) {
    throw new Error('freeze: packVersion is required (pass null when the pack carries no version, never invent one)');
  }
  const packVersion = options.packVersion;
  if (packVersion !== null && (typeof packVersion !== "string" || packVersion.trim() === "")) {
    throw new Error("freeze: packVersion must be a non-empty string or null");
  }
  if (typeof options.commitSha !== "string" || !/^[0-9a-f]{7,64}$/i.test(options.commitSha.trim())) {
    throw new Error("freeze: commitSha is required and must look like a git commit sha (7-64 hex chars); it is never invented");
  }
  const timestamp = options.timestamp ?? new Date().toISOString();
  if (typeof timestamp !== "string" || Number.isNaN(Date.parse(timestamp))) {
    throw new Error(`freeze: timestamp must be an ISO date-time string, got ${options.timestamp}`);
  }
  const exclusions = normalizeExclusions(options.exclusions);

  const outputDir = path.resolve(options.outputDir);
  if (existsSync(outputDir)) {
    const existing = readdirSync(outputDir);
    if (existing.length > 0) {
      throw new Error(
        `freeze: refusing to overwrite existing freeze at ${outputDir} (contains: ${existing.join(", ")}); ` +
          `choose a new output directory / case-set version`,
      );
    }
  }

  // Read and hash everything before touching the output directory, so a bad
  // input cannot leave a half-written freeze behind.
  const inputs = readFreezeInputs(options);
  const files = inputs.map(({ path: filePath, bytes }) => ({
    path: filePath,
    bytes: bytes.length,
    sha256: sha256Hex(bytes),
  }));
  const digestPayload = {
    caseSetVersion: options.caseSetVersion.trim(),
    packVersion,
    commitSha: options.commitSha.trim(),
    timestamp,
    exclusions,
    files,
  };
  const manifestDigest = sha256Hex(Buffer.from(stableStringify(digestPayload), "utf8"));
  const manifest = {
    schemaVersion: FREEZE_SCHEMA_VERSION,
    caseSetVersion: options.caseSetVersion.trim(),
    packVersion,
    packVersionStatus: packVersion === null ? "not_present_in_pack" : "present",
    commitSha: options.commitSha.trim(),
    timestamp,
    frozenAt: timestamp,
    exclusions,
    exclusionsCount: exclusions.length,
    files,
    totalFiles: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    caseSetSha256: manifestDigest,
    manifestDigest,
  };

  mkdirSync(outputDir, { recursive: true });
  for (const { path: filePath, bytes } of inputs) {
    const target = path.join(outputDir, filePath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: "wx" });
  }
  writeFileSync(path.join(outputDir, FREEZE_MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  return manifest;
}

function walkFreezeFiles(dir, prefix = "") {
  const found = [];
  for (const name of readdirSync(dir).sort()) {
    const relative = prefix === "" ? name : `${prefix}/${name}`;
    const absolute = path.join(dir, name);
    if (statSync(absolute).isDirectory()) {
      found.push(...walkFreezeFiles(absolute, relative));
    } else {
      found.push(relative);
    }
  }
  return found;
}

/**
 * Re-verify a freeze: manifest digest, per-file SHA-256, and no missing,
 * changed, or added files. Returns {valid, errors, manifest, files}.
 */
export function verifyFreeze(outputDir) {
  const resolved = path.resolve(outputDir);
  const manifestPath = path.join(resolved, FREEZE_MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    return { valid: false, errors: [`missing ${FREEZE_MANIFEST_NAME} in ${resolved}`], manifest: null, files: [] };
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return { valid: false, errors: [`unparseable freeze manifest: ${error.message}`], manifest: null, files: [] };
  }
  const errors = [];
  const expectedDigest = sha256Hex(Buffer.from(stableStringify({
    caseSetVersion: manifest.caseSetVersion,
    packVersion: manifest.packVersion,
    commitSha: manifest.commitSha,
    timestamp: manifest.timestamp,
    exclusions: manifest.exclusions ?? [],
    files: manifest.files ?? [],
  }), "utf8"));
  if (manifest.manifestDigest !== expectedDigest || manifest.caseSetSha256 !== expectedDigest) {
    errors.push("freeze manifest digest mismatch: manifest fields do not hash to manifestDigest/caseSetSha256");
  }
  const listed = new Map((manifest.files ?? []).map((file) => [file.path, file]));
  const onDisk = walkFreezeFiles(resolved).filter((relative) => relative !== FREEZE_MANIFEST_NAME);
  for (const relative of onDisk) {
    if (!listed.has(relative)) errors.push(`added file not in freeze manifest: ${relative}`);
  }
  for (const [relative, record] of listed) {
    const absolute = path.join(resolved, relative);
    if (!existsSync(absolute)) {
      errors.push(`missing frozen file: ${relative}`);
      continue;
    }
    const bytes = readFileSync(absolute);
    if (bytes.length !== record.bytes) errors.push(`changed frozen file (byte length): ${relative}`);
    if (sha256Hex(bytes) !== record.sha256) errors.push(`changed frozen file (sha256): ${relative}`);
  }
  return { valid: errors.length === 0, errors, manifest, files: manifest.files ?? [] };
}

// CLI:
//   node evaluation/freeze.mjs --input-dir <dir> --files a.json,b.json --out <dir>
//     --case-set-version v1 --pack-version <v|null> --commit-sha <sha>
//     [--timestamp ISO] [--exclusions <ledger.json>]
//   node evaluation/freeze.mjs --verify <freeze-dir>
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const argv = process.argv.slice(2);
    const flagValue = (name) => {
      const index = argv.indexOf(name);
      return index !== -1 ? argv[index + 1] : undefined;
    };
    const verifyDir = flagValue("--verify");
    if (verifyDir !== undefined) {
      const result = verifyFreeze(verifyDir);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (!result.valid) process.exitCode = 1;
    } else {
      const filesRaw = flagValue("--files");
      const packRaw = flagValue("--pack-version");
      const exclusionsPath = flagValue("--exclusions");
      let exclusions;
      if (exclusionsPath !== undefined) {
        const parsed = JSON.parse(readFileSync(path.resolve(exclusionsPath), "utf8"));
        exclusions = Array.isArray(parsed) ? parsed : parsed.exclusions;
      }
      const manifest = freezeCaseSet({
        inputDir: flagValue("--input-dir"),
        files: filesRaw === undefined ? undefined : filesRaw.split(",").map((entry) => entry.trim()).filter(Boolean),
        outputDir: flagValue("--out") ?? flagValue("--output-dir"),
        caseSetVersion: flagValue("--case-set-version"),
        packVersion: packRaw === undefined ? undefined : (packRaw === "null" ? null : packRaw),
        commitSha: flagValue("--commit-sha"),
        timestamp: flagValue("--timestamp"),
        exclusions,
      });
      process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
