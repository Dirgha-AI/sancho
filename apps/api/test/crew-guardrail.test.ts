import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { guardAction, type GuardActionInput } from "@sancho/governance";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { CREW_GUARD_ACTION, buildCrewGuardInput, decideCrewGuard } from "../src/routes/crew.js";
import { MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real patient data is used.
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const AUTHORIZATION = `Bearer ${signJwtForTests({ secret: JWT_SECRET })}`;
const AT = "2026-12-06T15:00:00.000Z";
const MARKER = "SYNTHETIC-MARKER";
const TRANSCRIPT = `${MARKER}: mild fever since yesterday evening.`;

function caseRecord(
  consentId: string,
  options: {
    readonly redFlagState?: CaseRecord["redFlagState"];
    readonly extraConsents?: readonly CaseRecord["consents"][number][];
  } = {},
): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: AT,
    languagesSpoken: ["hi-Latn"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [
      { id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: AT, language: "hi-Latn" },
      ...(options.extraConsents ?? []),
    ],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: options.redFlagState ?? "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  };
}

const CREW_ENVELOPE = {
  transcript: "sidecar-echo",
  redacted: { redactionCount: 0 },
  brief: { entries: [] },
  allowed: [],
  refused: [],
  screen: { state: "unclear", evidence: [] },
  routing: { action: "clinician_review_unclear", evidence: [] },
  short_circuited: false,
};

interface LiveHarness {
  readonly app: ReturnType<typeof createApp>;
  readonly store: CaseStore;
  readonly logs: string[];
  readonly fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  readonly record: CaseRecord;
  readonly consentId: string;
}

async function liveSetup(
  record: CaseRecord,
  consentId: string,
  options: { readonly configured?: boolean } = {},
): Promise<LiveHarness> {
  const store = new MemoryCaseStore();
  await store.upsert(record, "org-a");
  const logs: string[] = [];
  const fetchSpy = vi.fn<typeof fetch>(async () =>
    new Response(JSON.stringify(CREW_ENVELOPE), { status: 200, headers: { "content-type": "application/json" } }),
  );
  const dirghaCrewUrl = options.configured === false ? undefined : "http://127.0.0.1:8100";
  const app = createApp(
    { demoMode: false, jwtSecret: JWT_SECRET, dirghaCrewUrl },
    { store, dirghaCrewUrl, fetch: fetchSpy, logSink: (line) => logs.push(line) },
  );
  return { app, store, logs, fetchSpy, record, consentId };
}

async function postCrew(
  app: ReturnType<typeof createApp>,
  body: unknown,
  authorization?: string,
): Promise<Response> {
  return await app.request("/v1/crew/run", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify(body),
  });
}

describe("crew guard input: built from verified server-side sources only", () => {
  it("defaults to not_screened + machine_draft pack with no case (defaults only tighten)", () => {
    const input = buildCrewGuardInput({ cloudGranted: true, languageTag: "hi-Latn" });
    expect(input).toEqual({
      action: CREW_GUARD_ACTION,
      source: "model_draft",
      consent: { mic: false, camera: false, cloud: true, research: false },
      redFlagState: "not_screened",
      packReview: "machine_draft",
      asrConfidence: null,
    });
  });

  it("reads red-flag state and mic/camera consent from the stored case record, never from assertions", () => {
    const record = caseRecord(createConsentId(), {
      redFlagState: "triggered",
      extraConsents: [
        { id: createConsentId(), kind: "microphone", granted: true, recordedAtISO: AT, language: "hi-Latn" },
        { id: createConsentId(), kind: "camera", granted: false, recordedAtISO: AT, language: "hi-Latn" },
      ],
    });
    const input = buildCrewGuardInput({ cloudGranted: true, caseRecord: record, languageTag: "hi-Latn" });
    expect(input.redFlagState).toBe("triggered");
    expect(input.consent).toEqual({ mic: true, camera: false, cloud: true, research: false });
    // Today every bundled pack is a machine draft, so a case record can never claim a reviewed pack.
    expect(input.packReview).toBe("machine_draft");
  });
});

describe("crew guard decision mapping (unit)", () => {
  const base: GuardActionInput = {
    action: CREW_GUARD_ACTION,
    source: "model_draft",
    consent: { mic: true, camera: true, cloud: true },
    redFlagState: "negative_by_explicit_answer",
    packReview: "reviewed",
    asrConfidence: null,
  };

  it("allow -> proceed (reachable at guard level with a clinician source; the model_draft builder floors at clamp)", () => {
    const input: GuardActionInput = { ...base, source: "clinician" };
    expect(guardAction(input).decision).toBe("allow");
    expect(decideCrewGuard(input).outcome).toBe("proceed");
  });

  it("clamp -> proceed labelled for a model draft on a reviewed pack with an explicit negative", () => {
    const decided = decideCrewGuard(base);
    expect(decided.decision.decision).toBe("clamp");
    expect(decided.decision.reasons).toContain("model_draft_clamped");
    expect(decided.outcome).toBe("proceed_labelled");
  });

  it("clinician_review -> degrade without forwarding (machine-draft pack cannot clear, and unclear abstains)", () => {
    expect(decideCrewGuard({ ...base, packReview: "machine_draft" }).outcome).toBe("degrade_clinician_review");
    expect(decideCrewGuard({ ...base, redFlagState: "unclear" }).outcome).toBe("degrade_clinician_review");
    expect(decideCrewGuard({ ...base, redFlagState: "not_screened" }).outcome).toBe("degrade_clinician_review");
  });

  it("consent-caused refuse -> consent_required outcome", () => {
    const decided = decideCrewGuard({ ...base, consent: { mic: true, camera: true, cloud: false } });
    expect(decided.decision.decision).toBe("refuse");
    expect(decided.decision.reasons).toContain("cloud_consent_missing_or_declined");
    expect(decided.outcome).toBe("consent_required");
  });

  it("non-consent refuse -> guardrail_refused outcome with closed reason codes only", () => {
    const decided = decideCrewGuard({ ...base, redFlagState: "triggered" });
    expect(decided.decision.decision).toBe("refuse");
    expect(decided.decision.reasons).toContain("red_flag_triggered_non_emergency_refused");
    expect(decided.outcome).toBe("guardrail_refused");
  });
});

describe("crew guardrail over HTTP (live mode)", () => {
  it("consent missing -> 403 consent_required, sidecar fetch never called, no transcript echoed", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId), consentId);

    const response = await postCrew(
      harness.app,
      {
        consentId: createConsentId(),
        caseId: harness.record.id,
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "consent_required" } });
    expect(JSON.stringify(body)).not.toContain(MARKER);
    expect(harness.fetchSpy).not.toHaveBeenCalled();
    expect(await harness.store.provenanceFor(harness.record.id)).toHaveLength(0);
  });

  it("consent refuse fires before provider_unconfigured (no crew URL configured)", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId), consentId, { configured: false });

    const response = await postCrew(
      harness.app,
      {
        consentId: createConsentId(),
        caseId: harness.record.id,
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "consent_required" } });
    expect(harness.fetchSpy).not.toHaveBeenCalled();
  });

  it("triggered case -> 403 guardrail_refused with reason codes, sidecar fetch never called", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId, { redFlagState: "triggered" }), consentId);

    const response = await postCrew(
      harness.app,
      {
        consentId,
        caseId: harness.record.id,
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string; fields?: string[] } };
    expect(body.error.code).toBe("guardrail_refused");
    expect(body.error.fields).toContain("red_flag_triggered_non_emergency_refused");
    expect(JSON.stringify(body)).not.toContain(MARKER);
    expect(harness.fetchSpy).not.toHaveBeenCalled();
    expect(await harness.store.provenanceFor(harness.record.id)).toHaveLength(0);
  });

  it("clinician_review (not_screened case) -> labelled degraded 200, sidecar fetch never called, transcript not echoed", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId), consentId);

    const response = await postCrew(
      harness.app,
      {
        consentId,
        caseId: harness.record.id,
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
        answers: { chest_pain: "no" },
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: {
        transcript: string;
        brief: Record<string, unknown>;
        short_circuited: boolean;
        guard?: { decision: string; reasons: string[] };
      };
      guard?: { decision: string; reasons: string[] };
      provenance: { provider: string; retentionNote: string };
    };
    expect(harness.fetchSpy).not.toHaveBeenCalled();
    expect(body.result.short_circuited).toBe(true);
    expect(body.result.brief).toEqual({});
    expect(body.result.transcript).toBe("");
    expect(body.result.guard?.decision).toBe("clinician_review");
    expect(body.result.guard?.reasons).toContain("red_flag_unclear_requires_clinician_review");
    expect(body.guard?.decision).toBe("clinician_review");
    expect(body.provenance.retentionNote).toContain("Not sent to the crew provider");
    expect(JSON.stringify(body)).not.toContain(MARKER);
    expect(harness.logs.join("\n")).not.toContain(MARKER);
    const stored = await harness.store.provenanceFor(harness.record.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.retentionNote).toContain("Not sent to the crew provider");
  });

  it("clinician_review with no crew URL configured keeps provider_unconfigured (degrade needs the configured route, refuse does not)", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId), consentId, { configured: false });

    const response = await postCrew(
      harness.app,
      {
        consentId,
        caseId: harness.record.id,
        languageTag: "hi-Latn",
        transcript: TRANSCRIPT,
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "provider_unconfigured" } });
    expect(harness.fetchSpy).not.toHaveBeenCalled();
  });
});

describe("crew guardrail in demo mode: guard skipped, forward unchanged", () => {
  it("forwards the payload unchanged to the sidecar with no guard field, even for a triggered case", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    const record = caseRecord(consentId, { redFlagState: "triggered" });
    await store.upsert(record);
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const mockFetch: typeof fetch = async (url, init) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify(CREW_ENVELOPE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const app = createApp(
      { demoMode: true, dirghaCrewUrl: "http://127.0.0.1:8100" },
      { store, dirghaCrewUrl: "http://127.0.0.1:8100", fetch: mockFetch },
    );

    const response = await postCrew(app, {
      consentId,
      caseId: record.id,
      languageTag: "hi-Latn",
      transcript: TRANSCRIPT,
      answers: { chest_pain: "no" },
      spans: [{ start: 0, end: 9 }],
    });

    expect(response.status).toBe(200);
    expect(seenUrl).toBe("http://127.0.0.1:8100/v1/crew/run");
    expect(seenBody).toEqual({
      transcript: TRANSCRIPT,
      language: "hi-Latn",
      answers: { chest_pain: "no" },
      spans: [{ start: 0, end: 9 }],
    });
    const body = (await response.json()) as { result: Record<string, unknown> };
    expect(body.result).not.toHaveProperty("guard");
    expect(body.result.short_circuited).toBe(false);
  });
});
