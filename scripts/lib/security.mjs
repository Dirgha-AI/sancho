import { execSync } from "node:child_process";

export const REQUIRED_SECURITY_DOCS = Object.freeze([
  "README.md",
  "AGENTS.md",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  ".env.example",
]);

const SECRET_RULES = Object.freeze([
  { rule: "private-key-block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { rule: "aws-access-key-id", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { rule: "github-token", pattern: /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  // Horizontal whitespace only around `=`/`:` — `\s*` would eat newlines and
  // match the NEXT blank assignment's key name (false positive on blank
  // example values, e.g. `SARVAM_API_KEY=\nSMALLEST_API_KEY=`).
  { rule: "provider-key-assignment", pattern: /\b(?:SARVAM_API_KEY|API_KEY)[ \t]*[:=][ \t]*["']?([A-Za-z0-9_/-]{16,})/i },
  { rule: "bearer-token-assignment", pattern: /\bAuthorization[ \t]*[:=][ \t]*["']?Bearer\s+[A-Za-z0-9._~-]{20,}/i },
]);

const FORBIDDEN_TELEMETRY_KEYS = [
  "audio",
  "audioBase64",
  "imageBase64",
  "transcript",
  "translation",
  "medication",
  "prescription",
  "answer",
  "redFlagEvidence",
  "patientName",
];

/** Values explicitly named synthetic test fixtures are placeholders, not credentials. */
function isSyntheticFixtureValue(value) {
  return /^synthetic/i.test(value ?? "");
}

/** Returns only file/rule identifiers. Matched secret text is never returned. */
export function findTrackedSecretHits(files) {
  const hits = [];
  for (const file of files) {
    for (const { rule, pattern } of SECRET_RULES) {
      if (rule === "provider-key-assignment") {
        const flagged = [...file.text.matchAll(new RegExp(pattern.source, "gi"))].some(
          (match) => !isSyntheticFixtureValue(match[1]),
        );
        if (flagged) hits.push({ path: file.path, rule });
      } else if (pattern.test(file.text)) {
        hits.push({ path: file.path, rule });
      }
    }
  }
  return hits;
}

/** Checks source snippets for health fields passed into a telemetry call. */
export function findForbiddenTelemetryKeys(source) {
  return FORBIDDEN_TELEMETRY_KEYS.filter((key) => new RegExp(`\\b${key}\\s*(?::|[,}])`).test(source));
}

/** Detects health fields being put into common URL/query construction APIs. */
export function findHealthDataInUrlSource(source) {
  const health = "audio|transcript|translation|medication|prescription|patientName|redFlag";
  const urlApi = "URLSearchParams|location\\.(?:href|search)|new URL\\(";
  return new RegExp(`(?:${urlApi})[\\s\\S]{0,160}(?:${health})|(?:${health})[\\s\\S]{0,160}(?:${urlApi})`, "i").test(source);
}

export function evaluateSecurityPackage({ trackedPaths, textFiles, sourceFiles }) {
  const problems = [];
  for (const required of REQUIRED_SECURITY_DOCS) {
    if (!trackedPaths.includes(required)) problems.push(`missing security document: ${required}`);
  }
  for (const path of trackedPaths) {
    const basename = path.replaceAll("\\\\", "/").split("/").at(-1) ?? "";
    if (/^\.env(?:\..+)?$/.test(basename) && !basename.endsWith(".example")) problems.push(`tracked env file: ${path}`);
  }
  for (const hit of findTrackedSecretHits(textFiles)) problems.push(`secret rule ${hit.rule} in ${hit.path}`);
  const logger = sourceFiles.find((file) => file.path.endsWith("apps/api/src/logger.ts"));
  if (logger === undefined) problems.push("missing API logger source");
  else if (findForbiddenTelemetryKeys(logger.text).length > 0) problems.push("API logger contains a forbidden health-data key");
  const app = sourceFiles.find((file) => file.path.endsWith("apps/api/src/app.ts"));
  if (app !== undefined && findHealthDataInUrlSource(app.text)) problems.push("API app constructs a health-data URL");
  return problems;
}

/** Runs the existing exact-pin/licence register as part of the security audit. */
export function checkDependencyLicenceDrift(repoRoot) {
  try {
    execSync("npm run licences", {
      cwd: repoRoot,
      stdio: "ignore",
    });
    return [];
  } catch {
    return ["dependency or licence register drift (npm run licences failed)"];
  }
}
