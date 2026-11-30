import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkDependencyLicenceDrift, evaluateSecurityPackage, REQUIRED_SECURITY_DOCS } from "./lib/security.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" })
  .split("\0").filter(Boolean).map((file) => file.replaceAll("\\", "/"));
const textFiles = [];
for (const file of tracked) {
  try {
    const text = readFileSync(path.join(repoRoot, file));
    if (!text.includes(0)) textFiles.push({ path: file, text: text.toString("utf8") });
  } catch {
    // Binary files and unavailable paths cannot contain a textual secret.
  }
}
const sourceFiles = textFiles.filter(({ path: file }) => /\.(?:ts|tsx|js|jsx|mjs)$/.test(file));
const trackedForPackage = [...new Set([
  ...tracked,
  ...REQUIRED_SECURITY_DOCS.filter((file) => existsSync(path.join(repoRoot, file))),
])];
const problems = [
  ...evaluateSecurityPackage({ trackedPaths: trackedForPackage, textFiles, sourceFiles }),
  ...checkDependencyLicenceDrift(repoRoot),
];
if (problems.length > 0) {
  console.error("Security audit failed:");
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`security audit passed: ${tracked.length} tracked files, ${textFiles.length} text files`);
}
