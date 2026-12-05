import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  CaseRecord,
  bundledRedFlagPack,
  bundledRegistry,
  compileBrief,
  createConsentId,
  createUuidV4,
  evaluateRedFlags,
  lookupLanguage,
} from "@sancho/core";
import { describe, expect, it } from "vitest";
import { toReportedFacts } from "../src/extract.js";
import { createDemoProviders, loadFixtures } from "../src/providers/demo.js";
import { DEFAULT_FIXTURE_ROOT } from "../src/providers/factory.js";

const SIGNAL = new AbortController().signal;
const AUDIO = new Uint8Array(
  readFileSync(fileURLToPath(new URL("../../../fixtures/synthetic/audio/case-01.wav", import.meta.url))),
);

/** One language the demo can actually speak, with the fixtures that carry it. */
const SPOKEN = [
  { tag: "en", asr: "asr-en-01", extract: "extract-en-01" },
  { tag: "hi", asr: "asr-hi-01", extract: "extract-hi-01" },
  { tag: "hi-Latn", asr: "asr-hi-latn-01", extract: "extract-hi-latn-01" },
  { tag: "ta", asr: "asr-ta-01", extract: "extract-ta-01" },
  { tag: "ar", asr: "asr-ar-01", extract: "extract-ar-01" },
] as const;

const fixtures = loadFixtures(DEFAULT_FIXTURE_ROOT);

describe("indic language proof: a brief keeps the patient's own words", () => {
  it("every demo ASR fixture has a language case in this test", () => {
    const fixtureTags = [...new Set(fixtures.asr.map((fixture) => fixture.languageTag))].sort();
    expect(fixtureTags).toEqual(SPOKEN.map((entry) => entry.tag).sort());
  });

  for (const entry of SPOKEN) {
    it(`${entry.tag}: speech to brief keeps a source quote on the transcript and on the fact`, async () => {
      const providers = createDemoProviders(fixtures);
      const consentId = createConsentId();
      const answerId = createUuidV4();
      const language = lookupLanguage(bundledRegistry, entry.tag);

      const asr = await providers.asr.transcribe({
        audio: AUDIO,
        languageTag: entry.tag,
        consentId,
        signal: SIGNAL,
        fixtureId: entry.asr,
      });
      expect(asr.transcript.trim().length).toBeGreaterThan(0);

      const extraction = await providers.extract.extract({
        transcript: asr.transcript,
        languageTag: entry.tag,
        consentId,
        signal: SIGNAL,
        fixtureId: entry.extract,
      });
      const extracted = toReportedFacts({
        transcript: asr.transcript,
        language: entry.tag,
        candidates: extraction.candidates,
        newId: createUuidV4,
        answerId,
      });
      expect(extracted.facts.length).toBeGreaterThan(0);

      // The screen is deterministic core code, not a model. An unreviewed pack
      // returns `unclear`, never a reassuring `negative`.
      const redFlags = evaluateRedFlags({
        language: entry.tag,
        languagesSpoken: [entry.tag],
        transcript: asr.transcript,
        answers: {},
        pack: bundledRedFlagPack,
      });

      const record = CaseRecord.parse({
        id: createUuidV4(),
        createdAtISO: "2026-12-05T08:00:00.000Z",
        languageDetected: entry.tag,
        languagesSpoken: [entry.tag],
        scriptsObserved: [language.script],
        capabilityAtCapture: language.tier,
        facts: [...extracted.facts],
        consents: [
          {
            id: consentId,
            kind: "cloud_processing",
            granted: true,
            recordedAtISO: "2026-12-05T08:00:00.000Z",
            language: entry.tag,
          },
        ],
        answers: [
          {
            questionId: "symptom",
            answer: "missing",
            transcriptOriginal: asr.transcript,
            transcriptStatus: "done",
          },
        ],
        transcriptOriginal: asr.transcript,
        translationStatus: "not_requested",
        ocrCandidates: [],
        redFlagState: redFlags.state,
        redFlagEvidence: [...redFlags.evidence],
        clinicianStatus: "needs_review",
        prescriptions: [],
        provenance: [
          { stage: "asr", provider: asr.provider, model: asr.model },
          { stage: "extract", provider: extraction.provider, model: extraction.model },
        ],
        auditEvents: [],
      });

      const brief = compileBrief(record, []);
      expect(brief.evidence.transcript?.original).toBe(asr.transcript);
      expect(brief.evidence.transcript?.draftLabel).toBe("AI-drafted");

      for (const fact of brief.reportedFacts) {
        expect(fact.originalText?.trim().length ?? 0).toBeGreaterThan(0);
        expect(asr.transcript).toContain(fact.originalText);
        expect(fact.draftLabel).toBe("AI-drafted");
      }
    });
  }

  it("the finale may claim only the languages it speaks", () => {
    expect(SPOKEN.map((entry) => entry.tag)).toEqual(expect.arrayContaining(["hi", "hi-Latn", "ta"]));
  });
});
