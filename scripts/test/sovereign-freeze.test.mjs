/**
 * SA14 sovereign deployment, evidence and freeze checks.
 *
 * All fixtures are synthetic and live in throwaway temp dirs; the compose
 * checks are static text validation (no container is started) and the
 * drill runs the repository's own offline backup/restore/deletion scripts.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AIRGAP_COMPOSE,
  SOVEREIGN_COMPOSE,
  SOVEREIGN_ENV,
  checkAirgap,
  checkRepository,
  evaluateSovereignEnv,
} from "../ops/airgap-check.mjs";
import { analyzeClaims, checkDocument, NEGATION } from "../ops/claims-check.mjs";
import {
  EVIDENCE_SCHEMA,
  buildEvidenceManifest,
  verifyEvidenceManifest,
} from "../ops/evidence-pack.mjs";
import { DRILL_SCHEMA, runDrill } from "../ops/sovereign-drill.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const currentVersion = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")).version;

function readRepo(relative) {
  return readFileSync(path.join(repoRoot, relative), "utf8");
}

function airgapInputs() {
  return {
    composeText: readRepo(SOVEREIGN_COMPOSE),
    airgapComposeText: readRepo(AIRGAP_COMPOSE),
    envText: readRepo(SOVEREIGN_ENV),
    dockerfileTexts: [readRepo("Dockerfile")],
    sourceFiles: [{ path: "apps/api/src/clean.ts", text: "export const answer = 42;\n" }],
    htmlText: readRepo("apps/web/index.html"),
  };
}

function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("air-gapped deployment validation", () => {
  it("sovereign compose is local-only, image-pinned and free of telemetry", () => {
    const report = checkRepository(repoRoot);
    expect(report.findings).toEqual([]);
    expect(report.summary.services).toEqual(["sancho", "sancho-inference-mock", "sancho-postgres"]);
    expect(report.summary.networks).toEqual(["sancho-internal"]);
    expect(report.summary.images).toEqual(
      expect.arrayContaining(["node:24-bookworm-slim", "postgres:16-alpine", "python:3.11-slim"]),
    );
  });

  it("plants an external port binding, an unpinned image and an analytics SDK", () => {
    const inputs = airgapInputs();
    const planted = {
      ...inputs,
      composeText: inputs.composeText
        .replace('"127.0.0.1:4000:4000"', '"0.0.0.0:4000:4000"')
        .replace("postgres:16-alpine", "postgres:latest"),
      sourceFiles: [
        { path: "apps/api/src/analytics.ts", text: 'fetch("https://api.posthog.com/capture");\n' },
      ],
    };
    const rules = checkAirgap(planted).findings.map((finding) => finding.rule);
    expect(rules).toContain("port-not-loopback");
    expect(rules).toContain("image-unpinned");
    expect(rules).toContain("telemetry-marker");
  });

  it("planted analytics in the web entry HTML and a missing air-gap override are flagged", () => {
    const inputs = airgapInputs();
    const planted = {
      ...inputs,
      airgapComposeText: "services:\n  sancho:\n    pull_policy: never\n",
      htmlText: `${inputs.htmlText}\n<script src="https://cdn.example.com/tracker.js"></script>\n`,
    };
    const rules = checkAirgap(planted).findings.map((finding) => finding.rule);
    expect(rules).toContain("airgap-pull-policy");
    expect(rules).toContain("html-external-resource");
  });

  it("sovereign env keeps every provider credential blank and flags a planted one", () => {
    expect(evaluateSovereignEnv(readRepo(SOVEREIGN_ENV))).toEqual([]);
    const planted = `${readRepo(SOVEREIGN_ENV)}\nOPENROUTER_API_KEY=sk-live-value\nSENTRY_DSN=https://sentry.example/1\n`;
    const rules = evaluateSovereignEnv(planted).map((finding) => finding.rule);
    expect(rules).toContain("sovereign-env-secret-default");
    expect(rules).toContain("sovereign-env-telemetry");
  });
});

describe("documentation claims check", () => {
  it("flags planted medical, regulatory, GxP and certification claims", () => {
    const cases = [
      ["Sancho is HIPAA compliant.", "compliance-certification"],
      ["This build is FDA approved.", "regulatory-approval"],
      ["The platform is GxP validated.", "gxp-validation"],
      ["Sancho is clinically validated.", "clinical-validation"],
      ["The model reaches 99% accuracy.", "unsupported-metric"],
      ["The output is 100% accurate.", "absolute-guarantee"],
    ];
    for (const [text, rule] of cases) {
      const findings = checkDocument({ file: "docs/planted.md", text, currentVersion });
      expect(findings.map((finding) => finding.rule), text).toContain(rule);
    }
  });

  it("accepts explicit negation, scoped honesty and fenced code", () => {
    const honest = [
      "Sancho is not a medical device and makes no clinical validation claim.",
      "No HIPAA certification is claimed; the compliance checklist is operator work.",
      "This is not GxP validated.",
      "",
      "```",
      "HIPAA compliant: example of what must not ship",
      "```",
    ].join("\n");
    expect(checkDocument({ file: "docs/honest.md", text: honest, currentVersion })).toEqual([]);
    expect(NEGATION.test("no compliance claim")).toBe(true);
  });

  it("flags a stale release token", () => {
    const findings = checkDocument({ file: "docs/stale.md", text: "Released as v0.0.1 today.", currentVersion });
    expect(findings.map((finding) => finding.rule)).toContain("stale-version");
  });

  it("the repository's public docs pass", () => {
    const report = analyzeClaims(repoRoot);
    expect(report.findings).toEqual([]);
    expect(report.scannedFiles).toBeGreaterThan(5);
  });
});

function makeEvidenceTree(root) {
  mkdirSync(path.join(root, "docs"), { recursive: true });
  mkdirSync(path.join(root, "tests"), { recursive: true });
  mkdirSync(path.join(root, "scripts", "test"), { recursive: true });
  mkdirSync(path.join(root, "scripts", "ops"), { recursive: true });
  mkdirSync(path.join(root, "deploy", "systemd"), { recursive: true });
  writeFileSync(path.join(root, "README.md"), "# fixture\n");
  writeFileSync(path.join(root, "docs", "guide.md"), "# guide\n");
  writeFileSync(path.join(root, "tests", "unit.test.ts"), "export {};\n");
  writeFileSync(path.join(root, "scripts", "test", "unit.test.mjs"), "export {};\n");
  writeFileSync(path.join(root, "scripts", "ops", "claims-check.mjs"), "export {};\n");
  writeFileSync(path.join(root, "deploy", "systemd", "sancho.service"), "[Unit]\n");
  writeFileSync(path.join(root, "docker-compose.sovereign.yml"), "services: {}\n");
  writeFileSync(path.join(root, "not-evidence.txt"), "ignored\n");
}

describe("evidence pack manifest", () => {
  it("is deterministic, categorised and detects tampering, additions and removals", () => {
    const { dir, cleanup } = tempDir("sancho-evidence-");
    try {
      makeEvidenceTree(dir);
      const manifest = buildEvidenceManifest(dir);
      expect(manifest.schema).toBe(EVIDENCE_SCHEMA);
      expect(manifest.entries.map((entry) => entry.path)).toEqual([
        "README.md",
        "deploy/systemd/sancho.service",
        "docker-compose.sovereign.yml",
        "docs/guide.md",
        "scripts/ops/claims-check.mjs",
        "scripts/test/unit.test.mjs",
        "tests/unit.test.ts",
      ]);
      expect(manifest.entries.find((entry) => entry.path === "docs/guide.md")?.category).toBe("docs");
      expect(manifest.entries.find((entry) => entry.path === "tests/unit.test.ts")?.category).toBe("tests");
      expect(manifest.entries.some((entry) => entry.path === "not-evidence.txt")).toBe(false);
      expect(buildEvidenceManifest(dir)).toEqual(manifest);
      expect(verifyEvidenceManifest(dir, manifest).ok).toBe(true);

      writeFileSync(path.join(dir, "docs", "guide.md"), "# guide changed\n");
      let result = verifyEvidenceManifest(dir, manifest);
      expect(result.ok).toBe(false);
      expect(result.changed).toEqual(["docs/guide.md"]);

      writeFileSync(path.join(dir, "docs", "new.md"), "# new\n");
      result = verifyEvidenceManifest(dir, manifest);
      expect(result.extra).toEqual(["docs/new.md"]);

      rmSync(path.join(dir, "tests", "unit.test.ts"));
      result = verifyEvidenceManifest(dir, manifest);
      expect(result.missing).toEqual(["tests/unit.test.ts"]);
      expect(result.digestMatches).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("the committed evidence manifest matches the tree", () => {
    const manifestPath = path.join(repoRoot, "evidence", "manifest.json");
    if (!existsSync(manifestPath)) return; // generated at freeze time
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(verifyEvidenceManifest(repoRoot, manifest)).toMatchObject({
      ok: true,
      missing: [],
      changed: [],
      extra: [],
      digestMatches: true,
    });
  });
});

describe("sovereign backup / restore / deletion drill", () => {
  it("round-trips data, proves deletion and refuses a tampered backup", () => {
    const { dir, cleanup } = tempDir("sancho-drill-test-");
    try {
      const { receipt } = runDrill({ workDir: dir, outPath: path.join(dir, "drill-receipt.json") });
      expect(receipt.schema).toBe(DRILL_SCHEMA);
      expect(receipt.stages.map((stage) => stage.id)).toEqual([
        "fixture",
        "backup",
        "verify",
        "restore",
        "integrity",
        "deletion",
        "tamper",
      ]);
      for (const stage of receipt.stages) {
        expect(stage.status, `${stage.id}: ${stage.detail}`).toBe("PASS");
      }
      expect(receipt.summary).toEqual({ passed: 7, failed: 0, total: 7 });
      expect(receipt.ok).toBe(true);
      expect(existsSync(path.join(dir, "drill-receipt.json"))).toBe(true);
      const tamper = receipt.stages.find((stage) => stage.id === "tamper");
      expect(tamper.detail).toContain("verify-exit=1");
      expect(tamper.detail).toContain("restore-exit=1");
      expect(tamper.detail).toContain("target-created=false");
      const deletion = receipt.stages.find((stage) => stage.id === "deletion");
      expect(deletion.detail).toContain("negative-control=FAIL as expected");
      expect(deletion.detail).toContain("post-delete=PASS");
    } finally {
      cleanup();
    }
  }, 60_000);
});
