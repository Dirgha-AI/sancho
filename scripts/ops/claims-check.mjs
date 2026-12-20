#!/usr/bin/env node
/**
 * Documentation truth / claims check (SA14).
 *
 * Scans the public markdown (README.md, SECURITY.md, SUPPORT.md and
 * docs/**\/*.md) for claims that must never ship unsupported:
 *  - medical/clinical validation or "medical grade" language;
 *  - regulatory approval (FDA, CE marking, ...);
 *  - compliance certification (HIPAA, GDPR, DPDP, SOC 2, ISO ...);
 *  - GxP / Part 11 validation language;
 *  - diagnostic accuracy numbers and absolute guarantees;
 *  - stale `v0.Y.Z` release tokens that disagree with package.json.
 *
 * A line is excused only when it explicitly negates or scopes the claim
 * in place ("not a medical device", "no compliance claim", "never
 * certified", ...). Fenced code blocks are ignored. Offline: reads this
 * repository's files only.
 *
 * Usage: node scripts/ops/claims-check.mjs [--json] [--write <file>]
 *        [--allowlist <claims-allowlist.json>]
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CLAIM_SCAN_FILES = Object.freeze(["README.md", "SECURITY.md", "SUPPORT.md"]);
export const CLAIM_SCAN_DIRS = Object.freeze(["docs"]);

/** Claim families that require explicit in-place negation to be honest. */
export const CLAIM_RULES = Object.freeze([
  {
    id: "regulatory-approval",
    pattern: /\b(?:FDA|CE|MHRA|CDSCO|EMA)\b[^.\n]{0,40}\b(?:approved|cleared|certified|marked|registered|listed)\b/gi,
  },
  {
    id: "compliance-certification",
    pattern:
      /\b(?:HIPAA|GDPR|DPDP|SOC ?2|ISO[ -]?27001|ISO[ -]?13485|HITRUST|ONC|NABH|ABDM)\b[^.\n]{0,40}\b(?:compliant|compliance|certified|certification|validated|accredited)\b/gi,
  },
  {
    id: "gxp-validation",
    pattern: /\b(?:GxP|GMP|GLP|GCP|(?:21 CFR )?Part 11)\b[^.\n]{0,40}\b(?:ready|compliant|validated|certified|qualified)\b/gi,
  },
  {
    id: "clinical-validation",
    pattern: /\b(?:clinically validated|clinically proven|clinical-grade|medical-grade|diagnostic-grade|hospital-grade)\b/gi,
  },
  {
    id: "diagnostic-accuracy",
    pattern: /\b(?:diagnos\w*|detect\w*)\b[^.\n]{0,40}\b(?:accur\w*|sensitivity|specificity)\b/gi,
  },
  {
    id: "unsupported-metric",
    pattern: /\b\d+(?:\.\d+)?%\s*(?:accuracy|sensitivity|specificity|reduction|improvement)\b/gi,
  },
  {
    id: "absolute-guarantee",
    pattern: /\b(?:100%|guaranteed)[^.\n]{0,30}\b(?:accurate|secure|safe|private|compliant|reliable)\b/gi,
  },
]);

/** A line carrying one of these is explicitly not claiming the thing. */
export const NEGATION =
  /\b(?:not|no|never|none|without|cannot|can't|isn't|aren't|doesn't|don't|nor)\b/i;

/** Stale `v0.Y.Z` release-tag tokens (same rule as the docs lint). */
export function findStaleVersionTokens(text, currentVersion) {
  const found = [];
  const expected = `v${currentVersion}`;
  text.split(/\r?\n/).forEach((line, index) => {
    for (const match of line.matchAll(/\bv0\.\d+\.\d+\b/g)) {
      if (match[0] !== expected) found.push({ line: index + 1, token: match[0], expected });
    }
  });
  return found;
}

/** Lines outside fenced code blocks, with 1-based line numbers. */
export function proseLines(markdown) {
  const lines = [];
  let fence = null;
  markdown.split(/\r?\n/).forEach((text, index) => {
    const trimmed = text.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      const marker = trimmed[0];
      if (fence === null) fence = marker;
      else if (fence === marker) fence = null;
      return;
    }
    if (fence === null) lines.push({ line: index + 1, text });
  });
  return lines;
}

/**
 * All claim findings for one markdown document.
 * @param {{file: string, text: string, currentVersion: string, allowlist?: Array<{file: string, rule: string, reason: string}>}} input
 */
export function checkDocument(input) {
  const findings = [];
  const allowed = new Set(
    (input.allowlist ?? [])
      .filter((entry) => entry.file === input.file)
      .map((entry) => entry.rule),
  );
  for (const { line, text } of proseLines(input.text)) {
    for (const rule of CLAIM_RULES) {
      if (allowed.has(rule.id)) continue;
      rule.pattern.lastIndex = 0;
      const match = rule.pattern.exec(text);
      if (match === null) continue;
      if (NEGATION.test(text)) continue;
      findings.push({ file: input.file, line, rule: rule.id, excerpt: match[0].trim().slice(0, 120) });
    }
    for (const stale of findStaleVersionTokens(text, input.currentVersion)) {
      if (allowed.has("stale-version")) continue;
      findings.push({
        file: input.file,
        line,
        rule: "stale-version",
        excerpt: `${stale.token} (expected ${stale.expected})`,
      });
    }
  }
  return findings;
}

function collectMarkdown(root, relativeDir) {
  const files = [];
  let entries;
  try {
    entries = readdirSync(path.join(root, relativeDir), { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    const rel = path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) files.push(...collectMarkdown(root, rel));
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(rel);
  }
  return files;
}

/** Scans the public markdown of a repository root. */
export function analyzeClaims(root, options = {}) {
  const currentVersion = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  const allowlist = options.allowlist ?? [];
  const files = [...CLAIM_SCAN_FILES, ...CLAIM_SCAN_DIRS.flatMap((dir) => collectMarkdown(root, dir))].sort();
  const findings = [];
  for (const file of files) {
    findings.push(...checkDocument({ file, text: readFileSync(path.join(root, file), "utf8"), currentVersion, allowlist }));
  }
  return { ok: findings.length === 0, currentVersion, scannedFiles: files.length, findings };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const usage =
    "usage: node scripts/ops/claims-check.mjs [--json] [--write <file>] [--allowlist <claims-allowlist.json>]";
  const args = process.argv.slice(2);
  let json = false;
  let writePath = null;
  let allowlistPath = null;
  let usageError = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--json") json = true;
    else if (args[index] === "--write") {
      writePath = args[index + 1];
      index += 1;
      if (writePath === undefined) usageError = true;
    } else if (args[index] === "--allowlist") {
      allowlistPath = args[index + 1];
      index += 1;
      if (allowlistPath === undefined) usageError = true;
    } else if (args[index] !== "--help" && args[index] !== "-h") {
      usageError = true;
    }
  }
  if (usageError) {
    console.error(usage);
    process.exitCode = 2;
  } else if (!args.includes("--help") && !args.includes("-h")) {
    const root = path.resolve(import.meta.dirname, "..", "..");
    let allowlist = [];
    if (allowlistPath !== null) {
      allowlist = JSON.parse(readFileSync(allowlistPath, "utf8"));
    }
    const report = analyzeClaims(root, { allowlist });
    const rendered = JSON.stringify(report, null, 2);
    if (writePath !== null) {
      writeFileSync(writePath, `${rendered}\n`);
      console.log(`claims-check: wrote ${writePath}`);
    }
    if (json) {
      console.log(rendered);
    } else if (!report.ok) {
      for (const finding of report.findings) {
        console.error(`${finding.file}:${finding.line} [${finding.rule}] ${finding.excerpt}`);
      }
      console.error(`claims-check: ${report.findings.length} finding(s)`);
    } else {
      console.log(`claims-check: ${report.scannedFiles} markdown files, no unsupported claims — ok`);
    }
    if (!report.ok) process.exitCode = 1;
  }
}
