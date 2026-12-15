import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real patient data is used.
const TRANSCRIPT = "Synthetic patient: mild fever since yesterday evening.";
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const AUTHORIZATION = `Bearer ${signJwtForTests({ secret: JWT_SECRET })}`;
const AT = "2026-12-06T15:00:00.000Z";

function caseWithConsent(consentId: string, id: string = createCaseId()): CaseRecord {
  return {
    id,
    createdAtISO: AT,
    languagesSpoken: ["hi-Latn"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: AT, language: "hi-Latn" }],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}

interface CrewHarness {
  readonly app: ReturnType<typeof createApp>;
  readonly store: CaseStore;
  readonly logs: string[];
  readonly caseId: string;
  readonly consentId: string;
}

async function setup(options: {
  demoMode?: boolean;
  dirghaCrewUrl?: string;
  crewAuthToken?: string;
  fetch?: typeof fetch;
  ownerOrg?: string;
} = {}): Promise<CrewHarness> {
  const store = new MemoryCaseStore();
  const consentId = createConsentId();
  const record = caseWithConsent(consentId);
  await store.upsert(record, options.demoMode === false ? (options.ownerOrg ?? "org-a") : undefined);
  const logs: string[] = [];
  const app = createApp(
    {
      demoMode: options.demoMode ?? true,
      jwtSecret: options.demoMode === false ? JWT_SECRET : undefined,
      dirghaCrewUrl: options.dirghaCrewUrl,
      crewAuthToken: options.crewAuthToken,
    },
    {
      store,
      dirghaCrewUrl: options.dirghaCrewUrl,
      fetch: options.fetch,
      logSink: (line) => logs.push(line),
    },
  );
  return { app, store, logs, caseId: record.id, consentId };
}

async function postCrew(app: CrewHarness["app"], body: unknown, authorization?: string): Promise<Response> {
  return await app.request("/v1/crew/run", {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify(body),
  });
}

describe("POST /v1/crew/run", () => {
  it("fails closed with 503 provider_unconfigured and calls no fetch when DIRGHA_CREW_URL is unset or invalid", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    for (const dirghaCrewUrl of [undefined, "   ", "ftp://crew.example.test"]) {
      const harness = await setup({ demoMode: true, dirghaCrewUrl, fetch: fetchSpy });
      const res = await postCrew(harness.app, {
        consentId: harness.consentId,
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ error: { code: "provider_unconfigured" } });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("forwards the configured crew bearer token and omits it by default (F2)", async () => {
    const seenAuthorizations: Array<string | undefined> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      seenAuthorizations.push((init?.headers as Record<string, string> | undefined)?.authorization);
      return new Response(
        JSON.stringify({
          transcript: TRANSCRIPT,
          redacted: { redactionCount: 0 },
          brief: { entries: [] },
          allowed: [],
          refused: [],
          screen: { route: "standard", shortCircuited: false },
          routing: { route: "standard" },
          short_circuited: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const withToken = await setup({
      demoMode: true,
      dirghaCrewUrl: "http://127.0.0.1:8100",
      crewAuthToken: "test-crew-secret",
      fetch: mockFetch,
    });
    const resWithToken = await postCrew(withToken.app, {
      consentId: withToken.consentId,
      languageTag: "hi-Latn",
      transcript: TRANSCRIPT,
    });
    expect(resWithToken.status).toBe(200);
    expect(seenAuthorizations).toEqual(["Bearer test-crew-secret"]);

    const withoutToken = await setup({
      demoMode: true,
      dirghaCrewUrl: "http://127.0.0.1:8100",
      fetch: mockFetch,
    });
    const resWithoutToken = await postCrew(withoutToken.app, {
      consentId: withoutToken.consentId,
      languageTag: "hi-Latn",
      transcript: TRANSCRIPT,
    });
    expect(resWithoutToken.status).toBe(200);
    expect(seenAuthorizations).toEqual(["Bearer test-crew-secret", undefined]);
  });

  it("refuses requests without stored cloud_processing consent before calling the sidecar", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = await setup({
      demoMode: false,
      dirghaCrewUrl: "http://127.0.0.1:8100",
      fetch: fetchSpy,
    });
    const res = await postCrew(
      harness.app,
      {
        consentId: createConsentId(),
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
      },
      AUTHORIZATION,
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "consent_required" } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("enforces tenant authorization on caseId in live mode before revealing case or calling sidecar", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const harness = await setup({
      demoMode: false,
      ownerOrg: "org-other",
      dirghaCrewUrl: "http://127.0.0.1:8100",
      fetch: fetchSpy,
    });
    const res = await postCrew(
      harness.app,
      {
        consentId: harness.consentId,
        caseId: harness.caseId,
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
      },
      AUTHORIZATION,
    );
    expect(res.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("forwards sanitized crew fields, records provenance cleanly, and logs privacy-safe telemetry", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (url, init) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          transcript: TRANSCRIPT,
          redacted: { redactionCount: 0 },
          brief: { entries: [] },
          allowed: [],
          refused: [],
          screen: { route: "standard", shortCircuited: false },
          routing: { route: "standard" },
          short_circuited: false,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    // E4-T1 PR2: this case (`not_screened`, machine-draft pack) is `clinician_review` on the
    // guarded live path and no longer forwards — see crew-guardrail.test.ts. The forwarding
    // plumbing is exercised on the demo path, where the guard is skipped exactly as in PR1.
    const harness = await setup({
      demoMode: true,
      dirghaCrewUrl: "http://127.0.0.1:8100/",
      fetch: mockFetch,
    });

    const res = await postCrew(harness.app, {
      consentId: harness.consentId,
      caseId: harness.caseId,
      languageTag: "hi-Latn",
      transcript: TRANSCRIPT,
      answers: { chest_pain: "no" },
      spans: [{ start: 0, end: 9 }],
    });

    expect(res.status).toBe(200);
    expect(seenUrl).toBe("http://127.0.0.1:8100/v1/crew/run");
    expect(seenBody).toEqual({
      transcript: TRANSCRIPT,
      language: "hi-Latn",
      answers: { chest_pain: "no" },
      spans: [{ start: 0, end: 9 }],
    });
    expect(seenBody).not.toHaveProperty("consentId");
    expect(seenBody).not.toHaveProperty("caseId");

    const json = (await res.json()) as { result: { short_circuited: boolean }; provenance: { provider: string; model: string; consentId: string } };
    expect(json.result.short_circuited).toBe(false);
    expect(json.provenance.provider).toBe("dirgha-crew");
    expect(json.provenance.model).toBe("dirgha-crew-offline");
    expect(json.provenance.consentId).toBe(harness.consentId);

    const storedProvenance = await harness.store.provenanceFor(harness.caseId);
    expect(storedProvenance).toHaveLength(1);
    expect(storedProvenance[0]?.provider).toBe("dirgha-crew");

    expect(harness.logs).toHaveLength(1);
    const logLine = JSON.parse(harness.logs[0]!) as Record<string, unknown>;
    expect(logLine.route).toBe("/v1/crew/run");
    expect(logLine.status).toBe(200);
    expect(logLine.provider).toBe("dirgha-crew");
    expect(harness.logs[0]).not.toContain(TRANSCRIPT);
  });

  it("names the live model in provenance only when the sidecar positively reports a live run (X12)", async () => {
    const liveFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          transcript: TRANSCRIPT,
          redacted: {},
          brief: { label: "AI-drafted" },
          allowed: [],
          refused: [],
          screen: { state: "unclear" },
          routing: { action: "clinician_review_unclear" },
          short_circuited: false,
          live: { mode: "live", invoked: true, model: "fixture-live-model", agents: ["frontline_voice"] },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    const harness = await setup({ demoMode: true, dirghaCrewUrl: "http://127.0.0.1:8100", fetch: liveFetch });
    const res = await postCrew(harness.app, {
      consentId: harness.consentId,
      caseId: harness.caseId,
      languageTag: "en",
      transcript: TRANSCRIPT,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { provenance: { provider: string; model: string } };
    expect(json.provenance.provider).toBe("dirgha-crew");
    expect(json.provenance.model).toBe("fixture-live-model");
    const stored = await harness.store.provenanceFor(harness.caseId);
    expect(stored[0]?.model).toBe("fixture-live-model");
  });

  it("keeps the offline provenance model when live diagnostics are absent or malformed (X12)", async () => {
    for (const live of [undefined, { mode: "live", invoked: false, model: "x" }, { mode: "live", invoked: true, model: "has spaces" }, { mode: "live", invoked: true, model: 42 }]) {
      const mockFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            transcript: TRANSCRIPT,
            redacted: {},
            brief: {},
            allowed: [],
            refused: [],
            screen: {},
            routing: {},
            short_circuited: false,
            ...(live === undefined ? {} : { live }),
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      const harness = await setup({ demoMode: true, dirghaCrewUrl: "http://127.0.0.1:8100", fetch: mockFetch });
      const res = await postCrew(harness.app, {
        consentId: harness.consentId,
        languageTag: "en",
        transcript: TRANSCRIPT,
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as { provenance: { model: string } };
      expect(json.provenance.model).toBe("dirgha-crew-offline");
    }
  });

  it("maps upstream error statuses cleanly without leaking upstream body details", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response("secret upstream internal stack trace", { status: 503 });

    const harness = await setup({
      demoMode: true,
      dirghaCrewUrl: "http://127.0.0.1:8100/v1/crew/run",
      fetch: mockFetch,
    });
    const res = await postCrew(harness.app, {
      consentId: harness.consentId,
      languageTag: "en",
      transcript: TRANSCRIPT,
    });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("secret upstream");
  });
});
