/**
 * Terminology licence gate.
 *
 * Fails when bundled terminology content:
 *  - lacks licence / allowed-redistribution / attribution metadata,
 *  - targets a code system missing from the licence register or one whose
 *    register entry forbids redistribution,
 *  - is not a clearly labelled clean-room fixture (only minimal local
 *    display-term fixtures may be committed),
 *  - exceeds the register's maxBundledCodes cap or carries unexpected fields,
 *  - or when the licence register itself is incomplete.
 *
 * Only the code-system register (`code-systems.json`) is metadata; every other
 * JSON file under the terminology data/fixture directories is treated as
 * bundled terminology content and validated.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const REGISTER_RELATIVE_PATH = "packages/core/src/terminology/data/code-systems.json";
export const CONTENT_DIRECTORIES = [
  "packages/core/src/terminology/data",
  "fixtures/terminology",
  "apps/web/public/terminology",
];
export const REGISTER_METADATA_KEYS = [
  "id",
  "name",
  "system",
  "licence",
  "licenceUrl",
  "sourceUrl",
  "requiredAttribution",
  "redistributionAllowed",
  "maxBundledCodes",
];
export const SUBSET_ALLOWED_KEYS = new Set([
  "format",
  "fixture",
  "cleanRoom",
  "label",
  "codeSystemId",
  "source",
  "licence",
  "attribution",
  "redistributionAllowed",
  "entries",
]);
export const ENTRY_ALLOWED_KEYS = new Set(["code", "display", "factKey", "mapsTo"]);

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function toPosix(value) {
  return value.replaceAll("\\", "/");
}

/**
 * Reads and parses the terminology licence register.
 *
 * @param {string} root
 * @returns {{ register: any[]; problems: string[] }}
 */
export function loadRegister(root) {
  const file = path.join(root, REGISTER_RELATIVE_PATH);
  if (!existsSync(file)) {
    return { register: [], problems: [`${REGISTER_RELATIVE_PATH}: licence register missing`] };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { register: [], problems: [`${REGISTER_RELATIVE_PATH}: invalid JSON`] };
  }
  if (!Array.isArray(parsed)) {
    return { register: [], problems: [`${REGISTER_RELATIVE_PATH}: register must be an array`] };
  }
  return { register: parsed, problems: [] };
}

/**
 * Validates register entries for required licence/attribution metadata.
 *
 * @param {readonly any[]} register
 * @returns {string[]}
 */
export function evaluateRegister(register) {
  const problems = [];
  const seenIds = new Set();
  const seenSystems = new Set();
  for (const [index, entry] of register.entries()) {
    const label = `${REGISTER_RELATIVE_PATH}[${index}]`;
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      problems.push(`${label}: entry must be an object`);
      continue;
    }
    for (const key of REGISTER_METADATA_KEYS) {
      if (!(key in entry)) {
        problems.push(`${label}: missing ${key}`);
      }
    }
    for (const key of ["id", "name", "system", "licence", "licenceUrl", "sourceUrl", "requiredAttribution"]) {
      if (key in entry && !nonEmptyString(entry[key])) {
        problems.push(`${label}: ${key} must be a non-empty string`);
      }
    }
    if (typeof entry.redistributionAllowed !== "boolean") {
      problems.push(`${label}: redistributionAllowed must be boolean`);
    }
    if (!Number.isInteger(entry.maxBundledCodes) || entry.maxBundledCodes < 0) {
      problems.push(`${label}: maxBundledCodes must be a non-negative integer`);
    }
    if (entry.redistributionAllowed === false && entry.maxBundledCodes !== 0) {
      problems.push(`${label}: redistribution not allowed but maxBundledCodes is non-zero`);
    }
    if (entry.redistributionAllowed === true && entry.maxBundledCodes === 0) {
      problems.push(`${label}: redistribution allowed but maxBundledCodes is zero`);
    }
    if (nonEmptyString(entry.id)) {
      if (seenIds.has(entry.id)) problems.push(`${label}: duplicate id ${entry.id}`);
      seenIds.add(entry.id);
    }
    if (nonEmptyString(entry.system)) {
      if (seenSystems.has(entry.system)) problems.push(`${label}: duplicate system ${entry.system}`);
      seenSystems.add(entry.system);
    }
  }
  return problems;
}

/**
 * Validates one bundled terminology content file against the register.
 *
 * @param {{ path: string; content: string }} file
 * @param {readonly any[]} register
 * @returns {string[]}
 */
export function evaluateTerminologyFile(file, register) {
  const problems = [];
  const label = toPosix(file.path);
  let document;
  try {
    document = JSON.parse(file.content);
  } catch {
    return [`${label}: invalid JSON`];
  }
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    return [`${label}: bundled terminology content must be a subset object with licence metadata`];
  }
  for (const key of Object.keys(document)) {
    if (!SUBSET_ALLOWED_KEYS.has(key)) {
      problems.push(`${label}: unexpected field "${key}"`);
    }
  }
  if (!nonEmptyString(document.codeSystemId)) {
    problems.push(`${label}: missing codeSystemId`);
  }
  if (!nonEmptyString(document.licence)) {
    problems.push(`${label}: missing licence metadata`);
  }
  if (!nonEmptyString(document.attribution)) {
    problems.push(`${label}: missing required attribution text`);
  }
  if (!nonEmptyString(document.source)) {
    problems.push(`${label}: missing source metadata`);
  }
  if (typeof document.redistributionAllowed !== "boolean") {
    problems.push(`${label}: missing redistributionAllowed metadata`);
  }
  if (document.fixture !== true || document.cleanRoom !== true) {
    problems.push(`${label}: bundled terminology content must be labelled fixture and cleanRoom`);
  }
  if (document.redistributionAllowed !== true) {
    problems.push(`${label}: bundled content must declare redistributionAllowed true`);
  }

  const entry = register.find(
    (candidate) => candidate !== null && typeof candidate === "object" && candidate.id === document.codeSystemId,
  );
  if (entry === undefined) {
    problems.push(`${label}: code system "${String(document.codeSystemId)}" is not in the licence register`);
    return problems;
  }
  if (entry.redistributionAllowed !== true) {
    problems.push(`${label}: redistribution not allowed by licence register for "${entry.id}"`);
  }
  if (nonEmptyString(entry.requiredAttribution) && document.attribution !== entry.requiredAttribution) {
    problems.push(`${label}: attribution must match the licence register required attribution text`);
  }

  if (!Array.isArray(document.entries) || document.entries.length === 0) {
    problems.push(`${label}: entries must be a non-empty array`);
    return problems;
  }
  if (Number.isInteger(entry.maxBundledCodes) && document.entries.length > entry.maxBundledCodes) {
    problems.push(
      `${label}: ${document.entries.length} entries exceed maxBundledCodes ${entry.maxBundledCodes} for "${entry.id}"`,
    );
  }
  const seenCodes = new Set();
  for (const [index, subsetEntry] of document.entries.entries()) {
    if (subsetEntry === null || typeof subsetEntry !== "object" || Array.isArray(subsetEntry)) {
      problems.push(`${label}: entries[${index}] must be an object`);
      continue;
    }
    for (const key of Object.keys(subsetEntry)) {
      if (!ENTRY_ALLOWED_KEYS.has(key)) {
        problems.push(`${label}: entries[${index}] has unexpected field "${key}"`);
      }
    }
    if (!nonEmptyString(subsetEntry.code)) {
      problems.push(`${label}: entries[${index}] missing code`);
    }
    if (!nonEmptyString(subsetEntry.display)) {
      problems.push(`${label}: entries[${index}] missing display`);
    }
    if (nonEmptyString(subsetEntry.code)) {
      if (seenCodes.has(subsetEntry.code)) {
        problems.push(`${label}: duplicate code "${subsetEntry.code}"`);
      }
      seenCodes.add(subsetEntry.code);
    }
  }
  return problems;
}

/**
 * Validates a list of content files against a register.
 *
 * @param {readonly { path: string; content: string }[]} files
 * @param {readonly any[]} register
 * @returns {string[]}
 */
export function evaluateTerminologyFiles(files, register) {
  const problems = [...evaluateRegister(register)];
  for (const file of files) {
    problems.push(...evaluateTerminologyFile(file, register));
  }
  return problems;
}

function walkJsonFiles(root, relativeDir) {
  const directory = path.join(root, relativeDir);
  if (!existsSync(directory)) return [];
  const results = [];
  const visit = (current) => {
    for (const name of readdirSync(current).sort()) {
      const full = path.join(current, name);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        visit(full);
      } else if (stat.isFile() && name.endsWith(".json")) {
        const relative = toPosix(path.relative(root, full));
        if (relative === REGISTER_RELATIVE_PATH) continue;
        results.push(relative);
      }
    }
  };
  visit(directory);
  return results;
}

/**
 * Collects bundled terminology content files under the known directories.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function collectTerminologyFiles(root) {
  const files = [];
  for (const dir of CONTENT_DIRECTORIES) {
    files.push(...walkJsonFiles(root, dir));
  }
  return [...new Set(files)].sort();
}

/**
 * Runs the full gate against a repository root.
 *
 * @param {string} root
 * @returns {{ problems: string[]; filesChecked: string[] }}
 */
export function runGate(root) {
  const { register, problems: registerProblems } = loadRegister(root);
  if (registerProblems.length > 0) {
    return { problems: registerProblems, filesChecked: [] };
  }
  const filesChecked = collectTerminologyFiles(root);
  const files = filesChecked.map((relative) => ({
    path: relative,
    content: readFileSync(path.join(root, relative), "utf8"),
  }));
  const problems = [...evaluateRegister(register)];
  for (const file of files) {
    problems.push(...evaluateTerminologyFile(file, register));
  }
  return { problems, filesChecked };
}
