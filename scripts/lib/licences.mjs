/**
 * @typedef {{ name: string; version: string; licence: string; purpose: string }} LicenceRow
 * @typedef {{
 *   name: string;
 *   spec: string;
 *   workspace: string;
 *   installedVersion?: string;
 *   installedLicence?: string;
 * }} DirectDep
 */

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const BLOCKED_LICENCE = /GPL|SSPL|non-?commercial/i;
/** Licences the repository accepts in shipped code. Anything else needs a decision from the owner. */
const ALLOWED_LICENCES = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "BSD",
  "Unlicense",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "MPL-2.0",
  "Python-2.0",
  "Zlib",
  "BSL-1.0",
]);
/** Packages in this repository are not third-party and have no register row. */
const WORKSPACE_SCOPE = "@sancho/";

/**
 * Parses the Markdown table in docs/licences.md.
 *
 * @param {string} markdown
 * @returns {LicenceRow[]}
 */
export function parseRegister(markdown) {
  /** @type {LicenceRow[]} */
  const rows = [];
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) {
      continue;
    }
    const cells = trimmed.slice(1, trimmed.endsWith("|") ? -1 : undefined).split("|").map((cell) => cell.trim());
    if (cells.length < 4 || cells[0] === "Name" || cells.every((cell) => /^:?-+:?$/.test(cell))) {
      continue;
    }
    const [name, version, licence, purpose] = cells;
    rows.push({ name, version, licence, purpose });
  }
  return rows;
}

/**
 * Accepts a licence only when every alternative is on the allowlist and none is copyleft or non-commercial.
 *
 * @param {string | undefined} licence
 * @returns {{ allowed: boolean; reason?: string }}
 */
export function classifyLicence(licence) {
  const text = (licence ?? "").trim();
  if (text === "") {
    return { allowed: false, reason: "licence field is missing" };
  }
  if (BLOCKED_LICENCE.test(text)) {
    return { allowed: false, reason: `blocked licence "${text}"` };
  }
  const tokens = text.split(/[\s()]+/).filter((token) => token !== "" && !/^(OR|AND)$/i.test(token));
  const unknown = tokens.filter((token) => !ALLOWED_LICENCES.has(token));
  if (tokens.length === 0 || unknown.length > 0) {
    return { allowed: false, reason: `licence "${text}" is not on the allowlist` };
  }
  return { allowed: true };
}

/**
 * Compares direct dependencies with the register and the installed packages.
 * Returns one line per problem, each naming the package.
 *
 * @param {readonly DirectDep[]} deps
 * @param {readonly LicenceRow[]} rows
 * @returns {string[]}
 */
export function evaluateLicences(deps, rows) {
  /** @type {string[]} */
  const problems = [];
  for (const dep of deps) {
    if (dep.name.startsWith(WORKSPACE_SCOPE)) {
      continue;
    }
    if (!EXACT_VERSION.test(dep.spec)) {
      problems.push(`${dep.name}: pin "${dep.spec}" is not an exact version (${dep.workspace})`);
    }
    if (dep.installedVersion === undefined) {
      problems.push(`${dep.name}: not installed, run npm install`);
      continue;
    }
    const row = rows.find((candidate) => candidate.name === dep.name);
    if (row === undefined) {
      problems.push(`${dep.name}: no row in docs/licences.md`);
    } else if (row.version !== dep.installedVersion) {
      problems.push(
        `${dep.name}: docs/licences.md lists ${row.version} but ${dep.installedVersion} is installed`,
      );
    }
    const classified = classifyLicence(dep.installedLicence);
    if (!classified.allowed) {
      problems.push(`${dep.name}: ${classified.reason}`);
    }
  }
  return problems;
}
