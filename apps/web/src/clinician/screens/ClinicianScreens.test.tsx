import { CaseRecord } from "@sancho/core";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BriefPanel } from "./ClinicianScreens";

const FACT_ID = "20000000-0000-4000-8000-000000000001";
const UNLINKED_FACT_ID = "20000000-0000-4000-8000-000000000002";

function recordWithFacts(facts: unknown[], transcriptOriginal: string): CaseRecord {
  return CaseRecord.parse({
    id: "10000000-0000-4000-8000-000000000001",
    createdAtISO: "2026-11-18T12:00:00.000Z",
    languageDetected: "en",
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "text_only",
    facts,
    consents: [],
    answers: [],
    transcriptOriginal,
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "unclear",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  });
}

describe("X6 linked evidence in the clinician brief", () => {
  it("marks the source segment in the transcript and names its source message + segment window", () => {
    const record = recordWithFacts(
      [
        {
          id: FACT_ID,
          key: "symptom",
          value: "chest pain",
          source: "patient_text",
          confirmed: false,
          language: "en",
          originalText: "chest pain",
          reviewStatus: "drafted",
          evidenceRef: {
            answerId: "30000000-0000-4000-8000-000000000001",
            sourceMessageId: "msg-synthetic-1",
            audioStartMs: 1200,
            audioEndMs: 3400,
            span: { start: 7, end: 17, text: "chest pain" },
          },
        },
      ],
      "I have chest pain today",
    );

    const markup = renderToStaticMarkup(<BriefPanel record={record} />);
    expect(markup).toContain(`data-source-segment-for="${FACT_ID}"`);
    expect(markup).toContain('data-source-message-id="msg-synthetic-1"');
    expect(markup).toContain(">chest pain</mark>");
    expect(markup).toContain("Highlight source segment");
    expect(markup).toContain("msg-synthetic-1");
    expect(markup).toContain("1200–3400 ms");
    // Full transcript text is preserved around the mark.
    expect(markup).toContain("I have ");
    expect(markup).toContain(" today");
  });

  it("X23: a fact with a linked audio segment gets an inline seek-and-play button for that segment", () => {
    const record = recordWithFacts(
      [
        {
          id: FACT_ID,
          key: "symptom",
          value: "chest pain",
          source: "patient_text",
          confirmed: false,
          language: "en",
          originalText: "chest pain",
          reviewStatus: "drafted",
          evidenceRef: {
            answerId: "30000000-0000-4000-8000-000000000001",
            sourceMessageId: "msg-synthetic-1",
            audioStartMs: 1200,
            audioEndMs: 3400,
            span: { start: 7, end: 17, text: "chest pain" },
          },
        },
      ],
      "I have chest pain today",
    );

    const markup = renderToStaticMarkup(<BriefPanel record={record} />);
    // Catalog text (en) with the segment window formatted in seconds.
    expect(markup).toContain("Play linked audio segment (1.2–3.4s)");
    // Static render has not loaded the on-device audio, so the button is
    // present but disabled (seek-and-play enables once the audio is ready).
    expect(markup).toContain("disabled");
  });

  it("X23: a fact without a linked audio segment gets no inline playback button", () => {
    const record = recordWithFacts(
      [
        {
          id: UNLINKED_FACT_ID,
          key: "caregiver_note",
          value: "mother reports fever",
          source: "caregiver",
          confirmed: false,
          language: "en",
          originalText: "fever",
          reviewStatus: "drafted",
        },
      ],
      "mother reports fever today",
    );

    const markup = renderToStaticMarkup(<BriefPanel record={record} />);
    expect(markup).not.toContain("Play linked audio segment");
    expect(markup).not.toContain("Stop linked audio segment");
  });

  it("shows no linked source (and no mark) for a fact without an evidence link", () => {
    const record = recordWithFacts(
      [
        {
          id: UNLINKED_FACT_ID,
          key: "caregiver_note",
          value: "mother reports fever",
          source: "caregiver",
          confirmed: false,
          language: "en",
          originalText: "fever",
          reviewStatus: "drafted",
        },
      ],
      "mother reports fever today",
    );

    const markup = renderToStaticMarkup(<BriefPanel record={record} />);
    expect(markup).toContain("No linked source segment.");
    expect(markup).not.toContain("data-source-segment-for");
    expect(markup).not.toContain("Highlight source segment");
  });
});
