/**
 * FHIR bundle check over a fixed synthetic case set (no real data).
 *
 * Always runs the offline structural check (`validateFhirR4Bundle` in
 * packages/core). When `FHIR_VALIDATOR_JAR` points at the official HL7
 * validator jar, it also runs that validator against the NRCeS ABDM IG
 * (`ndhm.in#6.5.0` by default; override with `FHIR_IG`, e.g. a local
 * package.tgz path for a fully offline run) and fails unless every bundle
 * reports 0 errors. Warnings are printed but do not fail the check.
 *
 *   node scripts/check-fhir.mjs                       # structural only
 *   FHIR_VALIDATOR_JAR=/path/validator_cli.jar \
 *     node scripts/check-fhir.mjs                     # + HL7 validator
 *
 * Bundles are written to `FHIR_CHECK_OUT_DIR` or a fresh temp directory.
 * The jar is ~197 MB and needs Java plus package downloads on first run, so
 * it is deliberately not a CI gate: CI runs this script in structural mode
 * (see .github/workflows/gates.yml) and the fixture shape tests in
 * packages/core/test/fhir.test.ts are the offline gate.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  adaptR5BundleToR4,
  toFhirR4Bundle,
  validateFhirR4Bundle,
} from "../packages/core/dist/index.js";

const NOW = "2026-12-02T10:00:00.000Z";
const TRANSCRIPT = "सीने में दर्द";

function baseRecord(idSuffix) {
  return {
    id: `10000000-0000-4000-8000-00000000000${idSuffix}`,
    createdAtISO: NOW,
    languageDetected: "hi",
    languagesSpoken: ["hi", "en"],
    scriptsObserved: ["Deva", "Latn"],
    capabilityAtCapture: "full_voice",
    transcriptOriginal: TRANSCRIPT,
    transcriptEnglish: "chest pain",
    facts: [
      {
        id: `10000000-0000-4000-8000-0000000000f${idSuffix}`,
        key: "symptom",
        value: "chest pain",
        source: "patient_audio",
        confirmed: false,
        language: "hi",
        originalText: TRANSCRIPT,
        reviewStatus: "drafted",
        evidenceRef: {
          answerId: `10000000-0000-4000-8000-0000000000a${idSuffix}`,
          span: { start: 0, end: TRANSCRIPT.length, text: TRANSCRIPT },
        },
      },
    ],
    consents: [
      {
        id: `10000000-0000-4000-8000-0000000000c${idSuffix}`,
        kind: "cloud_processing",
        granted: true,
        recordedAtISO: NOW,
        language: "hi",
      },
    ],
    answers: [{ questionId: "q_breathing", answer: "no", transcriptStatus: "done" }],
    translationStatus: "complete",
    ocrCandidates: [],
    redFlagState: "unclear",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [{ stage: "asr", provider: "synthetic-provider", model: "synthetic-model" }],
    auditEvents: [],
  };
}

/** The synthetic case set: base evidence, an approved medication, English-only. */
export function syntheticCases() {
  const base = baseRecord("1");

  const approved = baseRecord("2");
  const prescription = {
    id: "20000000-0000-4000-8000-000000000002",
    clinicianId: "synthetic-clinician",
    approvedAtISO: "2026-12-02T10:05:00.000Z",
    medicineName: "Synthetic Medicine",
    strength: "10 mg",
    dose: "1 tablet",
    frequency: "once a day",
    duration: "7 days",
    schedule: { timesOfDay: ["08:00"], startDate: "2026-12-02", durationDays: 7 },
    patientLanguage: "en",
    instructionText: "Take one tablet each morning.",
    instructionReview: "reviewed",
    acknowledgedUnreviewed: false,
  };
  approved.prescriptions = [prescription];
  approved.auditEvents = [
    {
      id: "20000000-0000-4000-8000-000000000003",
      atISO: prescription.approvedAtISO,
      actorType: "clinician",
      actorId: prescription.clinicianId,
      action: "approve_instruction",
      caseId: approved.id,
    },
  ];

  const englishOnly = baseRecord("3");
  delete englishOnly.transcriptOriginal;
  englishOnly.languageDetected = "en";
  englishOnly.languagesSpoken = ["en"];
  // Fact evidence spans must quote transcriptOriginal, which this case lacks.
  englishOnly.facts = [];

  return [
    { name: "base", record: base },
    { name: "approved-medication", record: approved },
    { name: "english-only", record: englishOnly },
  ];
}

/** Build one FHIR document bundle per synthetic case. */
export function buildSyntheticBundles() {
  return syntheticCases().map(({ name, record }) => ({ name, bundle: toFhirR4Bundle(record) }));
}

/** Every "N errors, M warnings" summary the HL7 validator printed. */
export function parseValidatorSummaries(output) {
  const summaries = [];
  for (const match of output.matchAll(/(?:Success|\*FAILURE\*):\s*(\d+) errors?,\s*(\d+) warnings?/g)) {
    summaries.push({ errors: Number(match[1]), warnings: Number(match[2]) });
  }
  return summaries;
}

function main() {
  let failed = false;

  const outDir = (process.env.FHIR_CHECK_OUT_DIR ?? "").trim() || mkdtempSync(join(tmpdir(), "sancho-fhir-"));
  mkdirSync(outDir, { recursive: true });

  const bundles = buildSyntheticBundles();
  const paths = [];
  for (const { name, bundle } of bundles) {
    const path = join(outDir, `${name}.json`);
    writeFileSync(path, `${JSON.stringify(bundle, null, 2)}\n`);
    paths.push(path);
    const problems = validateFhirR4Bundle(bundle);
    if (problems.length === 0) {
      console.log(`${name}: structural ok (${path})`);
    } else {
      failed = true;
      console.error(`${name}: structural ${problems.length} problem(s)`);
      for (const problem of problems) console.error(`  ${problem.path}: ${problem.message}`);
    }
  }

  // Committed synthetic PHI-free fixtures: 8 NRCeS profile-shaped bundles, an IPS
  // summary and an R5-shaped input (adapted to R4 before checking). These are
  // structural checks only; the HL7 jar pass below stays limited to the base
  // synthetic case bundles because profile-shaped output is not claimed conformant.
  const fixtureDir = "fixtures/fhir";
  if (existsSync(fixtureDir)) {
    for (const name of readdirSync(fixtureDir).filter((file) => file.endsWith(".json")).sort()) {
      const raw = JSON.parse(readFileSync(join(fixtureDir, name), "utf8"));
      const bundle = name === "r5-input.json" ? adaptR5BundleToR4(raw) : raw;
      const problems = validateFhirR4Bundle(bundle);
      if (problems.length === 0) {
        console.log(`fixture ${name}: structural ok`);
      } else {
        failed = true;
        console.error(`fixture ${name}: structural ${problems.length} problem(s)`);
        for (const problem of problems) console.error(`  ${problem.path}: ${problem.message}`);
      }
    }
  }

  const ig = (process.env.FHIR_IG ?? "").trim() || "ndhm.in#6.5.0";
  const jarPath = (process.env.FHIR_VALIDATOR_JAR ?? "").trim();
  if (jarPath === "") {
    console.log(`HL7 validator: skipped (set FHIR_VALIDATOR_JAR to validate against ${ig})`);
  } else if (!existsSync(jarPath)) {
    console.error(`HL7 validator: jar not found at ${jarPath}`);
    failed = true;
  } else {
    const result = spawnSync("java", ["-jar", jarPath, ...paths, "-version", "4.0.1", "-ig", ig], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    for (const line of output.split("\n")) {
      if (/Success:|\*FAILURE\*|Error @|Warning @/.test(line)) console.log(line.trim());
    }
    const summaries = parseValidatorSummaries(output);
    const errors = summaries.reduce((total, summary) => total + summary.errors, 0);
    const warnings = summaries.reduce((total, summary) => total + summary.warnings, 0);
    if (result.error !== undefined) {
      console.error(`HL7 validator: could not run java (${result.error.message})`);
      failed = true;
    } else if (summaries.length === 0) {
      console.error("HL7 validator: no result summary in validator output");
      failed = true;
    } else if (result.status !== 0 || errors > 0) {
      console.error(`HL7 validator: ${errors} error(s), ${warnings} warning(s)`);
      failed = true;
    } else {
      console.log(`HL7 validator: 0 errors, ${warnings} warning(s) across ${summaries.length} summary(ies)`);
    }
  }

  process.exitCode = failed ? 1 : 0;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
