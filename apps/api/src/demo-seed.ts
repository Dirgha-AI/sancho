import { CaseRecord, DEMO_ORGANIZATION_ID } from "@sancho/core";
import type { CaseStore } from "./store/case-store.js";

/** Synthetic demo case ID aligned with the clinician workspace route. */
export const DEMO_CASE_ID = "10000000-0000-4000-8000-000000000001";

const DEMO_TRANSCRIPT_ORIGINAL = "मुझे तीन दिन से सूखी खाँसी और mild fever है।";
const DEMO_TRANSCRIPT_ENGLISH =
  "Synthetic consultation: dry cough and mild fever for three days.";

function spanFor(
  transcript: string,
  text: string,
): { readonly start: number; readonly end: number; readonly text: string } {
  const start = transcript.indexOf(text);
  if (start < 0) {
    throw new Error(`Demo seed span missing from transcript: ${text}`);
  }
  return { start, end: start + text.length, text };
}

/**
 * Builds the synthetic Hindi/English consultation record seeded on startup in
 * demo mode so GET /v1/cases and GET /v1/cases/:id serve an actionable review case.
 */
export function createDemoSeedCase(): CaseRecord {
  return CaseRecord.parse({
    id: DEMO_CASE_ID,
    createdAtISO: "2026-11-18T12:00:00.000Z",
    languageDetected: "hi",
    languagesSpoken: ["hi", "en"],
    scriptsObserved: ["Deva", "Latn"],
    capabilityAtCapture: "text_only",
    facts: [
      {
        id: "20000000-0000-4000-8000-000000000001",
        key: "symptom",
        value: "Dry cough",
        source: "patient_text",
        confirmed: false,
        language: "hi",
        originalText: "सूखी खाँसी",
        draftLabel: "AI-drafted",
        reviewStatus: "drafted",
        evidenceRef: {
          answerId: "30000000-0000-4000-8000-000000000001",
          span: spanFor(DEMO_TRANSCRIPT_ORIGINAL, "सूखी खाँसी"),
        },
      },
      {
        id: "20000000-0000-4000-8000-000000000002",
        key: "associated_symptom",
        value: "Mild fever",
        source: "patient_text",
        confirmed: false,
        language: "en",
        originalText: "mild fever",
        draftLabel: "AI-drafted",
        reviewStatus: "drafted",
        evidenceRef: {
          answerId: "30000000-0000-4000-8000-000000000001",
          span: spanFor(DEMO_TRANSCRIPT_ORIGINAL, "mild fever"),
        },
      },
    ],
    consents: [],
    answers: [],
    transcriptOriginal: DEMO_TRANSCRIPT_ORIGINAL,
    transcriptEnglish: DEMO_TRANSCRIPT_ENGLISH,
    translationStatus: "complete",
    ocrCandidates: [
      {
        id: "40000000-0000-4000-8000-000000000001",
        sourcePhotoBlobId: "50000000-0000-4000-8000-000000000001",
        text: "Paracetamol 500 mg",
        originalLanguage: "en",
        confirmed: false,
      },
    ],
    redFlagState: "unclear",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  });
}

export type DemoSeedSkipReason = "live_mode" | "durable_store";

export interface DemoSeedConfig {
  readonly demoMode: boolean;
  /** CASE_STORE kind ("memory" | "json" | "file" | "sqlite" | "postgres"). */
  readonly caseStore: string;
}

/**
 * R1 isolation gate: the synthetic fixture may only be seeded into the
 * ephemeral memory store. Demo mode on a durable store (json/file/sqlite/
 * postgres — the real store paths) skips the seed, and live mode never
 * seeds. This is the sole production boot path (server.ts); `seedDemoCases`
 * below stays the explicit, deliberate seeding primitive for tests/embedders.
 */
export function shouldSeedDemoCases(config: DemoSeedConfig): boolean {
  return config.demoMode && config.caseStore === "memory";
}

export interface DemoSeedResult {
  readonly seeded: boolean;
  readonly caseId: string;
  readonly skippedReason?: DemoSeedSkipReason;
}

/** Gated seeding used at boot: seeds only when `shouldSeedDemoCases` allows it. */
export async function seedDemoCasesForConfig(
  store: CaseStore,
  config: DemoSeedConfig,
  organizationId: string = DEMO_ORGANIZATION_ID,
): Promise<DemoSeedResult> {
  if (!shouldSeedDemoCases(config)) {
    return {
      seeded: false,
      caseId: DEMO_CASE_ID,
      skippedReason: config.demoMode ? "durable_store" : "live_mode",
    };
  }
  const result = await seedDemoCases(store, organizationId);
  return { seeded: result.seeded, caseId: result.caseId };
}

/**
 * Seeds the synthetic demo case once when absent, preserving any clinician edits,
 * approvals, or tombstones persisted across restarts.
 */
export async function seedDemoCases(
  store: CaseStore,
  organizationId: string = DEMO_ORGANIZATION_ID,
): Promise<{ seeded: boolean; caseId: string }> {
  if ((await store.get(DEMO_CASE_ID)) !== undefined) {
    return { seeded: false, caseId: DEMO_CASE_ID };
  }
  if (store.tombstoneFor !== undefined && (await store.tombstoneFor(DEMO_CASE_ID)) !== undefined) {
    return { seeded: false, caseId: DEMO_CASE_ID };
  }
  await store.upsert(createDemoSeedCase(), organizationId, undefined);
  return { seeded: true, caseId: DEMO_CASE_ID };
}
