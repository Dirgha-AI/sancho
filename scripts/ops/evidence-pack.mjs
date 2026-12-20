#!/usr/bin/env node
/**
 * Evidence pack manifest (SA14).
 *
 * Builds a deterministic, hash-sealed manifest of the evidence that backs
 * the sovereign/freeze claims: test suites, public docs, deployment
 * manifests, and the sovereign verification scripts themselves. The
 * manifest contains paths, categories, sizes and SHA-256 digests only.
 *
 *   node scripts/ops/evidence-pack.mjs            # dry-run summary
 *   node scripts/ops/evidence-pack.mjs --write    # write evidence/manifest.json
 *   node scripts/ops/evidence-pack.mjs --check    # fail if the tree drifted
 *
 * Offline: walks this repository only. `--check` fails on a missing,
 * changed or newly added evidence file.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const EVIDENCE_SCHEMA = "sancho.evidence.manifest.v1";
export const EVIDENCE_MANIFEST_PATH = "evidence/manifest.json";

/** Category -> file patterns. Directories are walked recursively. */
export const EVIDENCE_SOURCES = Object.freeze([
  {
    category: "tests",
    patterns: [/^tests\/.*\.test\.ts$/, /^scripts\/test\/.*\.test\.mjs$/, /^scripts\/ops\/ops\.test\.mjs$/],
  },
  {
    category: "docs",
    patterns: [/^docs\/.*\.md$/, /^README\.md$/, /^SECURITY\.md$/, /^SUPPORT\.md$/],
  },
  {
    category: "deployment",
    patterns: [
      /^docker-compose\.yml$/,
      /^docker-compose\.sovereign\.yml$/,
      /^\.env\.sovereign\.example$/,
      /^Dockerfile$/,
      /^deploy\/.*$/,
      /^docker\/.*$/,
    ],
  },
  {
    category: "claims",
    patterns: [
      /^scripts\/ops\/airgap-check\.mjs$/,
      /^scripts\/ops\/claims-check\.mjs$/,
      /^scripts\/ops\/evidence-pack\.mjs$/,
      /^scripts\/ops\/sovereign-drill\.mjs$/,
    ],
  },
]);

/** Canonical JSON: object keys sorted recursively, arrays kept in order. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256Bytes(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function categoryFor(relativePath) {
  for (const source of EVIDENCE_SOURCES) {
    if (source.patterns.some((pattern) => pattern.test(relativePath))) return source.category;
  }
  return null;
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", "test-results", "backups", "evidence"]);

function walk(root, relativeDir, files) {
  let entries;
  try {
    entries = readdirSync(path.join(root, relativeDir), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const rel = relativeDir === "" ? entry.name : path.posix.join(relativeDir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, rel, files);
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
}

/** Every evidence file in the tree, sorted, with its category. */
export function collectEvidence(root) {
  const files = [];
  walk(root, "", files);
  return files
    .map((file) => ({ path: file, category: categoryFor(file) }))
    .filter((entry) => entry.category !== null)
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

/** Deterministic manifest of the current tree. */
export function buildEvidenceManifest(root) {
  const entries = collectEvidence(root).map((entry) => {
    const bytes = readFileSync(path.join(root, entry.path));
    return { path: entry.path, category: entry.category, bytes: bytes.length, sha256: sha256Bytes(bytes) };
  });
  const totals = {
    files: entries.length,
    bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
  };
  return {
    schema: EVIDENCE_SCHEMA,
    entries,
    totals,
    digest: sha256Bytes(Buffer.from(canonicalJson(entries))),
  };
}

/**
 * Compares a recorded manifest against the current tree.
 * @returns {{ok: boolean, missing: string[], changed: string[], extra: string[], digestMatches: boolean}}
 */
export function verifyEvidenceManifest(root, manifest) {
  const current = buildEvidenceManifest(root);
  const recorded = new Map((manifest.entries ?? []).map((entry) => [entry.path, entry]));
  const present = new Map(current.entries.map((entry) => [entry.path, entry]));
  const missing = [...recorded.keys()].filter((file) => !present.has(file)).sort();
  const extra = [...present.keys()].filter((file) => !recorded.has(file)).sort();
  const changed = [...recorded.keys()]
    .filter((file) => {
      const now = present.get(file);
      const before = recorded.get(file);
      return now !== undefined && (now.sha256 !== before.sha256 || now.bytes !== before.bytes);
    })
    .sort();
  return {
    ok: missing.length === 0 && changed.length === 0 && extra.length === 0 && manifest.digest === current.digest,
    missing,
    changed,
    extra,
    digestMatches: manifest.digest === current.digest,
  };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const usage = "usage: node scripts/ops/evidence-pack.mjs [--write [file]] [--check [file]] [--json]";
  const args = process.argv.slice(2);
  let mode = "summary";
  let target = EVIDENCE_MANIFEST_PATH;
  let json = false;
  let usageError = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--write" || args[index] === "--check") {
      mode = args[index].slice(2);
      const next = args[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        target = next;
        index += 1;
      }
    } else if (args[index] === "--json") {
      json = true;
    } else if (args[index] !== "--help" && args[index] !== "-h") {
      usageError = true;
    }
  }
  if (usageError) {
    console.error(usage);
    process.exitCode = 2;
  } else if (!args.includes("--help") && !args.includes("-h")) {
    const root = path.resolve(import.meta.dirname, "..", "..");
    if (mode === "write") {
      const manifest = buildEvidenceManifest(root);
      mkdirSync(path.dirname(path.join(root, target)), { recursive: true });
      writeFileSync(path.join(root, target), `${JSON.stringify(manifest, null, 2)}\n`);
      console.log(
        `evidence-pack: wrote ${target} (${manifest.totals.files} files, ${manifest.totals.bytes} bytes, digest ${manifest.digest.slice(0, 16)}…)`,
      );
    } else if (mode === "check") {
      const manifest = JSON.parse(readFileSync(path.join(root, target), "utf8"));
      const result = verifyEvidenceManifest(root, manifest);
      if (json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.ok) {
        console.log(`evidence-pack: ${target} matches the tree (${manifest.totals.files} files) — ok`);
      } else {
        console.error(`evidence-pack: ${target} is stale`);
        for (const file of result.missing) console.error(`  missing: ${file}`);
        for (const file of result.changed) console.error(`  changed: ${file}`);
        for (const file of result.extra) console.error(`  extra:   ${file}`);
        if (!result.digestMatches) console.error("  digest:  entries digest mismatch");
      }
      if (!result.ok) process.exitCode = 1;
    } else if (statSync(path.join(root, "package.json")).isFile()) {
      const manifest = buildEvidenceManifest(root);
      const byCategory = {};
      for (const entry of manifest.entries) byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
      console.log(
        `evidence-pack: ${manifest.totals.files} files (${Object.entries(byCategory)
          .map(([category, count]) => `${category}=${count}`)
          .join(", ")}), digest ${manifest.digest.slice(0, 16)}…`,
      );
    }
  }
}
