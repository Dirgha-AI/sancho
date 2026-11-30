import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createUuidV4 } from "../src/case/ids.js";
import { ApiPathError } from "../src/errors.js";
import { apiPath, ROUTE_TEMPLATES, type ApiRoute } from "../src/privacy/api-path.js";
import { isStructuralKey, redact } from "../src/privacy/redact.js";

const SEED = 20241118;
const RUNS = 200;

const marker = fc.integer({ min: 0, max: 999_999 });

/** A route string that the type system would reject. Used only to check that unknown routes throw. */
const unknownRoute = (value: string): ApiRoute => value as ApiRoute;

/** A case-shaped object whose sensitive fields carry unique SYNTH markers. */
function caseWithMarkers(n: number, m: number, id: string, phone: number) {
  return {
    id,
    clinicianStatus: "needs_review",
    redFlagState: "unclear",
    languageDetected: "hi",
    translationStatus: "complete",
    originalAudioBlobId: createUuidV4(),
    transcriptOriginal: `SYNTH-T-${n}`,
    transcriptEnglish: `SYNTH-E-${n}`,
    facts: [
      {
        id: createUuidV4(),
        key: "symptom",
        value: `SYNTH-V-${m}`,
        source: "patient_text",
        confirmed: false,
        language: "en",
        originalText: `SYNTH-O-${m}`,
        draftLabel: "AI-drafted",
      },
    ],
    prescriptions: [
      {
        id: createUuidV4(),
        clinicianId: "clinician-synthetic-1",
        medicineName: `SYNTH-M-${n}`,
        strength: `SYNTH-S-${m}`,
        dose: "SYNTH-D",
        instructionText: `SYNTH-I-${n}`,
        patientName: `SYNTH-N-${m}`,
        phoneNumber: `SYNTH-P-${phone}`,
      },
    ],
  };
}

describe("redaction", () => {
  it("replaces transcripts, medicine fields, names, phone numbers and free text", () => {
    const input = caseWithMarkers(1, 2, createUuidV4(), 3);
    const output = redact(input);
    const text = JSON.stringify(output);
    expect(text).not.toContain("SYNTH-");
    expect(output.transcriptOriginal).toBe("[redacted]");
    expect(output.prescriptions[0]?.medicineName).toBe("[redacted]");
    expect(output.prescriptions[0]?.phoneNumber).toBe("[redacted]");
    expect(output.facts[0]?.value).toBe("[redacted]");
  });

  it("keeps structural IDs, statuses, sources and languages", () => {
    const input = caseWithMarkers(1, 2, createUuidV4(), 3);
    const output = redact(input);
    expect(output.id).toBe(input.id);
    expect(output.clinicianStatus).toBe("needs_review");
    expect(output.redFlagState).toBe("unclear");
    expect(output.languageDetected).toBe("hi");
    expect(output.translationStatus).toBe("complete");
    expect(output.facts[0]?.source).toBe("patient_text");
    expect(output.facts[0]?.draftLabel).toBe("AI-drafted");
    expect(output.prescriptions[0]?.clinicianId).toBe("clinician-synthetic-1");
  });

  it("P9: never mutates its input", () => {
    fc.assert(
      fc.property(marker, marker, marker, (n, m, phone) => {
        const input = caseWithMarkers(n, m, createUuidV4(), phone);
        const before = JSON.stringify(input);
        redact(input);
        expect(JSON.stringify(input)).toBe(before);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P9: no synthetic marker survives redaction", () => {
    fc.assert(
      fc.property(marker, marker, marker, (n, m, phone) => {
        const output = redact(caseWithMarkers(n, m, createUuidV4(), phone));
        expect(JSON.stringify(output)).not.toContain("SYNTH-");
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("F2: redacts a top-level string instead of returning it", () => {
    expect(redact("SYNTH-top-level-transcript")).toBe("[redacted]");
  });

  it("F2: redacts strings inside arrays under a field that is not structural", () => {
    expect(redact({ items: ["SYNTH-array-item"] })).toEqual({ items: ["[redacted]"] });
  });

  it("F2: redacts free-text keys the deny-list used to miss", () => {
    const output = redact({
      message: "SYNTH-message",
      content: "SYNTH-content",
      description: "SYNTH-description",
      reason: "SYNTH-reason",
      comment: "SYNTH-comment",
      summary: "SYNTH-summary",
      query: "SYNTH-query",
      translated_text: "SYNTH-translated",
      mobile: "SYNTH-mobile",
      contact: "SYNTH-contact",
    });
    expect(JSON.stringify(output)).not.toContain("SYNTH-");
    expect(Object.values(output).every((value) => value === "[redacted]")).toBe(true);
  });

  it("F2: redacts the brief's original transcript, which the deny-list missed", () => {
    const output = redact({ evidence: { transcript: { original: "SYNTH-original", english: { draftLabel: "AI-drafted" } } } });
    expect(JSON.stringify(output)).not.toContain("SYNTH-original");
    expect(output.evidence.transcript.original).toBe("[redacted]");
    expect(output.evidence.transcript.english.draftLabel).toBe("AI-drafted");
  });

  it("F2: keeps UUID-valued IDs and rejects a non-UUID value under an ID key", () => {
    const answerId = createUuidV4();
    expect(redact({ answerId })).toEqual({ answerId });
    expect(redact({ questionId: "q_chest_pain" })).toEqual({ questionId: "[redacted]" });
  });

  it("F2: a property over random keys redacts every string except under a structural key", () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.stringMatching(/^[a-z]{1,12}$/), fc.string({ maxLength: 40 })),
        (record) => {
          const output = redact(record);
          for (const [key, value] of Object.entries(record)) {
            if (isStructuralKey(key)) {
              continue;
            }
            expect(output[key]).toBe("[redacted]");
            expect(value).not.toBe(output[key]);
          }
        },
      ),
      { numRuns: RUNS, seed: SEED },
    );
  });
});

const routes = Object.keys(ROUTE_TEMPLATES) as ApiRoute[];

describe("apiPath", () => {
  it("builds fixed paths from UUID parameters, keyed by path template", () => {
    const id = createUuidV4();
    expect(apiPath("/v1/cases/:id", { id })).toBe(`/v1/cases/${id}`);
    expect(apiPath("/v1/cases/:id/approve", { id })).toBe(`/v1/cases/${id}/approve`);
    expect(apiPath("/v1/navigator/query", {})).toBe("/v1/navigator/query");
    expect(apiPath("/v1/health", {})).toBe("/v1/health");
  });

  it("F3: accepts the template keys that specs 04, 05, 07 and 08 call", () => {
    const cursor = createUuidV4();
    expect(apiPath("/v1/cases", {})).toBe("/v1/cases");
    expect(apiPath("/v1/asr", {})).toBe("/v1/asr");
    expect(apiPath("/v1/tts", {})).toBe("/v1/tts");
    expect(apiPath("/v1/cases", { status: "needs_review", cursor })).toBe(
      `/v1/cases?status=needs_review&cursor=${cursor}`,
    );
  });

  it("F3: rejects method-qualified keys, which are not part of the contract", () => {
    const id = createUuidV4();
    expect(() => apiPath(unknownRoute("GET /v1/cases/:id"), { id })).toThrow(ApiPathError);
    expect(() => apiPath(unknownRoute("GET /v1/cases"), {})).toThrow(ApiPathError);
  });

  it("allows a query string only on the case list, with a case status and a UUID cursor", () => {
    const cursor = createUuidV4();
    expect(apiPath("/v1/cases", { status: "needs_review", cursor })).toBe(
      `/v1/cases?status=needs_review&cursor=${cursor}`,
    );
    expect(apiPath("/v1/cases", {})).toBe("/v1/cases");
    expect(() => apiPath("/v1/cases", { status: "routine" })).toThrow(ApiPathError);
    expect(() => apiPath("/v1/cases", { cursor: "not-a-uuid" })).toThrow(ApiPathError);
  });

  it("throws for an unknown route, a missing path parameter, or any extra parameter", () => {
    expect(() => apiPath(unknownRoute("/v1/unknown"), {})).toThrow(ApiPathError);
    expect(() => apiPath("/v1/cases/:id", {})).toThrow(ApiPathError);
    expect(() => apiPath("/v1/asr", { status: "draft" })).toThrow(ApiPathError);
    expect(() => apiPath("/v1/cases", { id: createUuidV4() })).toThrow(ApiPathError);
  });

  it("P9: invalid path values throw and the error never contains the supplied value", () => {
    fc.assert(
      fc.property(marker, fc.constantFrom("", "?x=1", "/../", " ", "%2e%2e"), (n, suffix) => {
        const value = `SYNTH-${n}${suffix}`;
        for (const route of ["/v1/cases/:id", "/v1/cases/:id/approve"] as const) {
          let caught: unknown;
          try {
            apiPath(route, { id: value });
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(ApiPathError);
          expect((caught as Error).message).not.toContain("SYNTH");
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P9: a UUID with a query suffix, or a health value in any extra parameter, never produces a URL", () => {
    fc.assert(
      fc.property(marker, (n) => {
        const id = createUuidV4();
        expect(() => apiPath("/v1/cases/:id", { id: `${id}?status=draft` })).toThrow(ApiPathError);
        expect(() => apiPath("/v1/cases", { status: `draft&x=SYNTH-${n}` })).toThrow(ApiPathError);
        expect(() => apiPath("/v1/cases", { cursor: `SYNTH-${n}` })).toThrow(ApiPathError);
        expect(() => apiPath("/v1/extract", { medicineName: `SYNTH-${n}` })).toThrow(ApiPathError);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("P9: every route with valid parameters produces a path that starts with /v1/", () => {
    fc.assert(
      fc.property(fc.constantFrom(...routes), (route) => {
        const template = ROUTE_TEMPLATES[route];
        const params = Object.fromEntries(template.pathParams.map((name) => [name, createUuidV4()]));
        const path = apiPath(route, params);
        expect(path.startsWith("/v1/")).toBe(true);
        expect(path.includes("?")).toBe(false);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
