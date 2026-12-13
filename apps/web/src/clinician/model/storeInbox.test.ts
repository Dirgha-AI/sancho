import type { CaseRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { DEMO_INBOX_CASES } from "./demoCases";
import type { CaseSource } from "./source";
import {
  caseRecordToInboxCase,
  clinicianInboxUsesStore,
  resolveClinicianInboxCases,
} from "./storeInbox";

// Synthetic stored cases only — shaped like real CaseRecord rows from the case store.
function makeRecord(overrides: Partial<CaseRecord> = {}): CaseRecord {
  return {
    id: "10000000-0000-4000-8000-0000000000aa",
    createdAtISO: "2026-12-13T08:00:00.000Z",
    languageDetected: "hi",
    languagesSpoken: ["hi"],
    scriptsObserved: ["Deva"],
    capabilityAtCapture: "full_voice",
    facts: [
      {
        id: "20000000-0000-4000-8000-0000000000aa",
        key: "symptom",
        value: "synthetic cough",
        source: "patient_text",
        confirmed: true,
        language: "hi",
        originalText: "synthetic cough",
        reviewStatus: "confirmed",
      },
      {
        id: "20000000-0000-4000-8000-0000000000bb",
        key: "duration",
        value: "two days",
        source: "patient_text",
        confirmed: false,
        language: "hi",
        originalText: "two days",
        reviewStatus: "drafted",
      },
    ],
    consents: [],
    answers: [],
    transcriptOriginal: "synthetic stored words",
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "triggered",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [
      {
        id: "30000000-0000-4000-8000-0000000000aa",
        atISO: "2026-12-13T08:00:00.000Z",
        actorType: "system",
        actorId: "synthetic",
        action: "case_created",
        caseId: "10000000-0000-4000-8000-0000000000aa",
      },
      {
        id: "30000000-0000-4000-8000-0000000000bb",
        atISO: "2026-12-13T08:01:00.000Z",
        actorType: "patient",
        actorId: "synthetic",
        action: "consent_granted",
        caseId: "10000000-0000-4000-8000-0000000000aa",
        metadata: { cloud_processing: true },
      },
    ],
    ...overrides,
  };
}

describe("caseRecordToInboxCase (store record -> inbox case)", () => {
  it("maps stored fields only: no invented name, unknowns or contradictions", () => {
    const inboxCase = caseRecordToInboxCase(makeRecord());
    expect(inboxCase.id).toBe("10000000-0000-4000-8000-0000000000aa");
    expect(inboxCase.name).toBeUndefined();
    expect(inboxCase.languageTag).toBe("hi");
    expect(inboxCase.redFlagState).toBe("triggered");
    expect(inboxCase.clinicianStatus).toBe("needs_review");
    expect(inboxCase.createdAtISO).toBe("2026-12-13T08:00:00.000Z");
    expect(inboxCase.transcriptOriginal).toBe("synthetic stored words");
    expect(inboxCase.version).toBe("v2");
    expect(inboxCase.facts).toEqual([
      { id: "20000000-0000-4000-8000-0000000000aa", reviewStatus: "confirmed", confirmed: true },
      { id: "20000000-0000-4000-8000-0000000000bb", reviewStatus: "drafted", confirmed: false },
    ]);
    expect(inboxCase.unknowns).toEqual([]);
    expect(inboxCase.contradictions).toEqual([]);
  });

  it("falls back to languagesSpoken and an empty transcript when absent", () => {
    const inboxCase = caseRecordToInboxCase(
      makeRecord({ languageDetected: undefined, transcriptOriginal: undefined, redFlagState: "unclear" }),
    );
    expect(inboxCase.languageTag).toBe("hi");
    expect(inboxCase.transcriptOriginal).toBe("");
    expect(inboxCase.redFlagState).toBe("unclear");
  });
});

describe("resolveClinicianInboxCases (R3 modes)", () => {
  it("explicit cases win as-is (embedder/test injection)", async () => {
    const explicit = [DEMO_INBOX_CASES[0]!];
    await expect(resolveClinicianInboxCases({ cases: explicit, demoMode: false })).resolves.toEqual(explicit);
  });

  it("demo mode with no source keeps the labelled static demo cases", async () => {
    const resolved = await resolveClinicianInboxCases({ demoMode: true });
    expect(resolved.map((c) => c.id)).toEqual(DEMO_INBOX_CASES.map((c) => c.id));
  });

  it("an injected case source is always read, even in demo mode, and maps stored records", async () => {
    const record = makeRecord();
    const caseSource: CaseSource = {
      listNeedsReview: async () => [record],
      get: async () => record,
      save: async () => {},
    };
    const resolved = await resolveClinicianInboxCases({ caseSource, demoMode: true });
    expect(resolved.map((c) => c.id)).toEqual([record.id]);
    expect(resolved[0]).toMatchObject({ redFlagState: "triggered", languageTag: "hi" });
    expect(resolved.map((c) => c.id)).not.toContain("demo-emergency-1");
  });

  it("live mode reads needs_review pages through the gateway and follows the cursor", async () => {
    const first = makeRecord();
    const second = makeRecord({ id: "10000000-0000-4000-8000-0000000000bb", redFlagState: "unclear" });
    const urls: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = String(input);
      urls.push(url);
      const page = url.includes("cursor=")
        ? { items: [second] }
        : { items: [first], nextCursor: first.id };
      return new Response(JSON.stringify(page), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const resolved = await resolveClinicianInboxCases({ demoMode: false, fetchFn });
    expect(resolved.map((c) => c.id)).toEqual([first.id, second.id]);
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("/v1/cases?");
    expect(urls[0]).toContain("status=needs_review");
    expect(urls[1]).toContain(`cursor=${first.id}`);
    expect(resolved.map((c) => c.id)).not.toContain("demo-emergency-1");
  });

  it("live read sends the bearer token when an access token is supplied, and none otherwise", async () => {
    const seen: (string | null)[] = [];
    const fetchFn = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      seen.push(new Headers(init?.headers).get("authorization"));
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    await resolveClinicianInboxCases({ demoMode: false, fetchFn, accessToken: "synthetic-token" });
    await resolveClinicianInboxCases({ demoMode: false, fetchFn });
    expect(seen).toEqual(["Bearer synthetic-token", null]);
  });

  it("live fetch failure rejects — demo fixtures are never a live fallback", async () => {
    const fetchFn = (async (): Promise<Response> =>
      new Response(JSON.stringify({ error: { code: "internal_error" } }), { status: 500 })) as typeof fetch;
    await expect(resolveClinicianInboxCases({ demoMode: false, fetchFn })).rejects.toThrow(
      "case list unavailable",
    );
  });
});

describe("clinicianInboxUsesStore", () => {
  const source: CaseSource = {
    listNeedsReview: async () => [],
    get: async () => undefined,
    save: async () => {},
  };

  it("explicit cases render synchronously; demo builds render demo cases; live/injected read the store", () => {
    expect(clinicianInboxUsesStore({ cases: DEMO_INBOX_CASES })).toBe(false);
    expect(clinicianInboxUsesStore({ demoMode: true })).toBe(false);
    expect(clinicianInboxUsesStore({ demoMode: false })).toBe(true);
    expect(clinicianInboxUsesStore({ demoMode: true, caseSource: source })).toBe(true);
    expect(clinicianInboxUsesStore({ cases: DEMO_INBOX_CASES, caseSource: source })).toBe(false);
  });
});
