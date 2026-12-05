import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as core from "../src/index.js";
import type { Brief } from "../src/brief/brief.js";
import { evaluateRedFlags, type RedFlagInput } from "../src/redflags/evaluate.js";
import { loadRedFlagPack, bundledRedFlagPack } from "../src/redflags/pack.js";
import { routeRedFlags } from "../src/redflags/route.js";
import { CaseRecord } from "../src/case/schemas.js";
import { createCaseId, createConsentId, createUuidV4 } from "../src/case/ids.js";
import { createApprovedInstruction, buildReminder } from "../src/approval/instructions.js";
import { compileBrief } from "../src/brief/brief.js";
import { redact } from "../src/privacy/redact.js";
import { apiPath } from "../src/privacy/api-path.js";
import { bundledRegistry, lookupLanguage } from "../src/language/registry.js";

const srcDir = fileURLToPath(new URL("../src", import.meta.url));

/** The reviewed-status copy of the bundled pack. Test fixtures only, never shipped. */
function reviewedPack() {
  return loadRedFlagPack({
    questions: bundledRedFlagPack.questions.map((question) => ({ ...question, review: "reviewed" })),
    phrases: bundledRedFlagPack.phrases.map((list) => ({ ...list, review: "reviewed" })),
  });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }
    return name.endsWith(".ts") ? [path] : [];
  });
}

describe("core integration", () => {
  it("routes a triggered transcript to tel:112 synchronously", () => {
    const input: RedFlagInput = {
      language: "hi",
      transcript: "मुझे सीने में दर्द है",
      answers: {},
      pack: reviewedPack(),
    };
    const result = evaluateRedFlags(input);
    const decision = routeRedFlags(result);
    expect(result).not.toBeInstanceOf(Promise);
    expect(decision.action).toBe("emergency");
    expect(decision).toMatchObject({ dialTarget: "tel:112" });
  });

  it("sends an explicit all-no screen under a reviewed pack to clinician review, never to routine", () => {
    const decision = routeRedFlags(
      evaluateRedFlags({
        language: "en",
        answers: { q_breathing: "no", q_chest_pain: "no" },
        pack: reviewedPack(),
      }),
    );
    expect(decision.action).toBe("clinician_review");
  });

  it("sends an unreviewed bundled pack to clinician review unclear", () => {
    const decision = routeRedFlags(
      evaluateRedFlags({ language: "en", answers: { q_breathing: "no", q_chest_pain: "no" }, pack: bundledRedFlagPack }),
    );
    expect(decision.action).toBe("clinician_review_unclear");
  });

  it("compiles a brief, approves an instruction and builds a reminder from one synthetic case", () => {
    const caseId = createCaseId();
    const patientFact = {
      id: createUuidV4(),
      key: "symptom",
      value: "chest pain",
      source: "patient_audio" as const,
      confirmed: false,
      language: "hi",
      originalText: "सीने में दर्द",
      packId: "hi-Deva",
      packReviewState: "machine_draft" as const,
      evidenceRef: { answerId: createUuidV4() },
    };
    const record = CaseRecord.parse({
      id: caseId,
      createdAtISO: "2026-11-18T10:00:00.000Z",
      languageDetected: "hi",
      languagesSpoken: ["hi"],
      scriptsObserved: ["Deva"],
      capabilityAtCapture: "full_voice",
      facts: [patientFact],
      consents: [
        {
          id: createConsentId(),
          kind: "microphone",
          granted: true,
          recordedAtISO: "2026-11-18T10:00:00.000Z",
          language: "hi",
        },
      ],
      answers: [],
      originalAudioBlobId: createUuidV4(),
      transcriptOriginal: "सीने में दर्द है",
      transcriptEnglish: "There is chest pain",
      translationStatus: "complete",
      ocrCandidates: [],
      redFlagState: "triggered",
      redFlagEvidence: [{ kind: "question", questionId: "q_chest_pain" }],
      clinicianStatus: "needs_review",
      prescriptions: [],
      provenance: [{ stage: "asr", provider: "synthetic-provider", model: "synthetic-model" }],
      auditEvents: [],
    });

    const brief: Brief = compileBrief(record, ["symptom", "duration"]);
    expect(brief.unknowns).toEqual(["duration"]);
    expect(brief.evidence.transcript?.original).toBe("सीने में दर्द है");

    const approval = createApprovedInstruction({
      id: createUuidV4(),
      clinicianId: "clinician-synthetic-1",
      approvedAtISO: "2026-11-18T10:05:00.000Z",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "twice a day",
      duration: "7 days",
      schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 },
      patientLanguage: "en",
      instructionText: "Take one tablet twice a day after food.",
      instructionReview: "machine_draft",
      acknowledgedUnreviewed: false,
    });
    expect(approval).toEqual({ ok: false, missing: ["instructionReview"] });

    const reviewed = createApprovedInstruction({
      id: createUuidV4(),
      clinicianId: "clinician-synthetic-1",
      approvedAtISO: "2026-11-18T10:05:00.000Z",
      medicineName: "Synthetic Medicine A",
      strength: "500 mg",
      dose: "1 tablet",
      frequency: "twice a day",
      duration: "7 days",
      schedule: { timesOfDay: ["08:00", "20:00"], startDate: "2026-11-18", durationDays: 7 },
      patientLanguage: "en",
      instructionText: "Take one tablet twice a day after food.",
      instructionReview: "reviewed",
      acknowledgedUnreviewed: false,
    });
    expect(reviewed.ok).toBe(true);
    if (reviewed.ok) {
      expect(buildReminder(reviewed.value).text).toBe(
        "Synthetic Medicine A\n500 mg\nTake one tablet twice a day after food.",
      );
    }
  });

  it("redacts a case for logs and builds a UUID-only API path for it", () => {
    const caseId = createCaseId();
    const output = redact({ id: caseId, transcriptOriginal: "SYNTH-T-1", clinicianStatus: "draft" });
    expect(JSON.stringify(output)).not.toContain("SYNTH-T-1");
    expect(apiPath("/v1/cases/:id", { id: caseId })).toBe(`/v1/cases/${caseId}`);
  });

  it("looks up the demo languages through the registry, with record-only for an unknown tag", () => {
    for (const tag of ["hi", "hi-Latn", "ta", "en", "ar", "fr", "es"]) {
      expect(bundledRegistry.map((entry) => entry.bcp47)).toContain(tag);
    }
    expect(lookupLanguage(bundledRegistry, "xx-QQ").tier).toBe("record_only");
  });

  it("F4: exports each cross-spec zod schema as <Name>Schema, the same object as the existing name", () => {
    const pairs: [string, string][] = [
      ["CaseRecordSchema", "CaseRecord"],
      ["ReportedFactSchema", "ReportedFact"],
      ["ConsentRecordSchema", "ConsentRecord"],
      ["OcrCandidateSchema", "OcrCandidate"],
      ["PrescriptionSchema", "Prescription"],
      ["ApprovedInstructionSchema", "ApprovedInstruction"],
      ["ReminderSchema", "Reminder"],
      ["AuditEventSchema", "AuditEvent"],
    ];
    for (const [alias, name] of pairs) {
      expect(core).toHaveProperty(alias);
      expect(core[alias as keyof typeof core]).toBe(core[name as keyof typeof core]);
    }
    expect(core).toHaveProperty("BriefSchema");
  });

  it("exposes the public API names from the package index", () => {
    for (const name of [
      "loadRegistry",
      "lookupLanguage",
      "normaliseLanguageTag",
      "CaseRecord",
      "createUuidV4",
      "loadRedFlagPack",
      "evaluateRedFlags",
      "routeRedFlags",
      "compileBrief",
      "createApprovedInstruction",
      "buildReminder",
      "redact",
      "apiPath",
    ]) {
      expect(core).toHaveProperty(name);
    }
  });

  it("declares no TypeScript union of language codes in source", () => {
    const codes = "(hi|hi-Latn|ta|en|ar|fr|es)";
    const pattern = new RegExp(`["']${codes}["']\\s*\\|`);
    const violations = sourceFiles(srcDir).filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(violations).toEqual([]);
  });
});
