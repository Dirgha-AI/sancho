import path from "node:path";

/** Each app may import only from its own directory through relative paths (R1.3). */
const APP_ROOTS = ["apps/web", "apps/api"];

const IMPORT_PATTERNS = [
  /\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s+["']([^"']+)["']/g,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
];

/**
 * @param {string} source
 * @returns {string[]} module specifiers used by static and dynamic imports
 */
function importSpecifiers(source) {
  const specifiers = [];
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      specifiers.push(match[1]);
    }
  }
  return specifiers;
}

/**
 * Reports relative imports that resolve outside the app directory of the importing file.
 * Files outside apps/web and apps/api are not checked here.
 *
 * @param {readonly { path: string; source: string }[]} files repository-relative paths
 * @returns {string[]} one message per violating import
 */
export function findBoundaryViolations(files) {
  const violations = [];
  for (const file of files) {
    const filePath = file.path.replaceAll("\\", "/");
    const appRoot = APP_ROOTS.find((root) => filePath.startsWith(`${root}/`));
    if (appRoot === undefined) {
      continue;
    }
    const directory = path.posix.dirname(filePath);
    for (const specifier of importSpecifiers(file.source)) {
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        continue;
      }
      const resolved = path.posix.normalize(path.posix.join(directory, specifier));
      if (resolved !== appRoot && !resolved.startsWith(`${appRoot}/`)) {
        violations.push(`${filePath}: "${specifier}" leaves ${appRoot}`);
      }
    }
  }
  return violations;
}
