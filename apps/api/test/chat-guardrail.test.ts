import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { guardAction, type GuardActionInput } from "@sancho/governance";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { CHAT_ASR_CONFIDENCE_REASON, CHAT_GUARD_ACTION, applyAsrConfidenceTightening, buildChatGuardInput, decideChatGuard } from "../src/routes/providers.js";
import { MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real patient data is used.
const JWT_SECRET = "synthetic-jwt-secret-0123456789abcdef";
const AUTHORIZATION = `Bearer ${signJwtForTests({ secret: JWT_SECRET })}`;
const at = "2026-11-18T10:00:00.000Z";
const MARKER = "SYNTHETIC-MARKER";

function caseRecord(
  consentId: string,
  options: {
    readonly redFlagState?: CaseRecord["redFlagState"];
    readonly extraConsents?: readonly CaseRecord["consents"][number][];
  } = {},
): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: at,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [
      { id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: at, language: "en" },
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

interface LiveHarness {
  readonly app: ReturnType<typeof createApp>;
  readonly store: CaseStore;
  readonly fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  readonly record: CaseRecord;
  readonly consentId: string;
}

async function liveSetup(record: CaseRecord, consentId: string): Promise<LiveHarness> {
  const store = new MemoryCaseStore();
  await store.upsert(record, "org-a");
  const fetchSpy = vi.fn<typeof fetch>(async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: "SYNTHETIC-LIVE-REPLY" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );
  const app = createApp(
    { demoMode: false, jwtSecret: JWT_SECRET },
    { store, openrouterKey: "synthetic-openrouter-key", fetch: fetchSpy },
  );
  return { app, store, fetchSpy, record, consentId };
}

async function postChat(
  app: LiveHarness["app"] | ReturnType<typeof createApp>,
  body: unknown,
  authorization?: string,
): Promise<Response> {
  return await app.request("/v1/chat", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify(body),
  });
}

describe("chat guard input: built from verified server-side sources only", () => {
  it("defaults to not_screened + machine_draft pack with no case (defaults only tighten)", () => {
    const input = buildChatGuardInput({ cloudGranted: true, languageTag: "en" });
    expect(input).toEqual({
      action: CHAT_GUARD_ACTION,
      source: "model_draft",
      consent: { mic: false, camera: false, cloud: true, research: false },
      redFlagState: "not_screened",
      packReview: "machine_draft",
      asrConfidence: null,
    });
  });

  it("passes a voice-origin ASR confidence through instead of hardcoding null when supplied (X10)", () => {
    expect(buildChatGuardInput({ cloudGranted: true, languageTag: "en", asrConfidence: 0.42 }).asrConfidence).toBe(0.42);
    expect(buildChatGuardInput({ cloudGranted: true, languageTag: "en", asrConfidence: null }).asrConfidence).toBeNull();
    expect(buildChatGuardInput({ cloudGranted: true, languageTag: "en" }).asrConfidence).toBeNull();
  });

  it("reads red-flag state and mic/camera consent from the stored case record, never from assertions", () => {
    const record = caseRecord(createConsentId(), {
      redFlagState: "triggered",
      extraConsents: [
        { id: createConsentId(), kind: "microphone", granted: true, recordedAtISO: at, language: "en" },
        { id: createConsentId(), kind: "camera", granted: false, recordedAtISO: at, language: "en" },
      ],
    });
    const input = buildChatGuardInput({ cloudGranted: true, caseRecord: record, languageTag: "en" });
    expect(input.redFlagState).toBe("triggered");
    expect(input.consent).toEqual({ mic: true, camera: false, cloud: true, research: false });
    // Today every bundled pack is a machine draft, so a case record can never claim a reviewed pack.
    expect(input.packReview).toBe("machine_draft");
  });
});

describe("chat guard decision mapping (unit)", () => {
  const base: GuardActionInput = {
    action: CHAT_GUARD_ACTION,
    source: "model_draft",
    consent: { mic: true, camera: true, cloud: true },
    redFlagState: "negative_by_explicit_answer",
    packReview: "reviewed",
    asrConfidence: null,
  };

  it("allow -> proceed (reachable at guard level with a clinician source; the model_draft builder floors at clamp)", () => {
    const input: GuardActionInput = { ...base, source: "clinician" };
    expect(guardAction(input).decision).toBe("allow");
    expect(decideChatGuard(input).outcome).toBe("proceed");
  });

  it("clamp -> proceed labelled for a model draft on a reviewed pack with an explicit negative", () => {
    const decided = decideChatGuard(base);
    expect(decided.decision.decision).toBe("clamp");
    expect(decided.decision.reasons).toContain("model_draft_clamped");
    expect(decided.outcome).toBe("proceed_labelled");
  });

  it("clinician_review -> degrade to scripted (machine-draft pack cannot clear, and unclear abstains)", () => {
    expect(decideChatGuard({ ...base, packReview: "machine_draft" }).outcome).toBe("degrade_scripted");
    expect(decideChatGuard({ ...base, redFlagState: "unclear" }).outcome).toBe("degrade_scripted");
    expect(decideChatGuard({ ...base, redFlagState: "not_screened" }).outcome).toBe("degrade_scripted");
  });

  it("consent-caused refuse -> consent_required outcome", () => {
    const decided = decideChatGuard({ ...base, consent: { mic: true, camera: true, cloud: false } });
    expect(decided.decision.decision).toBe("refuse");
    expect(decided.decision.reasons).toContain("cloud_consent_missing_or_declined");
    expect(decided.outcome).toBe("consent_required");
  });

  it("non-consent refuse -> guardrail_refused outcome with closed reason codes only", () => {
    const decided = decideChatGuard({ ...base, redFlagState: "triggered" });
    expect(decided.decision.decision).toBe("refuse");
    expect(decided.decision.reasons).toContain("red_flag_triggered_non_emergency_refused");
    expect(decided.outcome).toBe("guardrail_refused");
  });
});

describe("voice ASR confidence tightening on chat (X10)", () => {
  const clampBase: GuardActionInput = {
    action: CHAT_GUARD_ACTION,
    source: "model_draft",
    consent: { mic: true, camera: true, cloud: true },
    redFlagState: "negative_by_explicit_answer",
    packReview: "reviewed",
    asrConfidence: null,
  };

  it("typed input (undefined) leaves the decision untouched", () => {
    const decided = decideChatGuard(clampBase, undefined);
    expect(decided.decision.decision).toBe("clamp");
    expect(decided.outcome).toBe("proceed_labelled");
    expect(decided.decision.reasons).not.toContain(CHAT_ASR_CONFIDENCE_REASON);
  });

  it("missing voice confidence (null) abstains to clinician review with the confidence reason", () => {
    const decided = decideChatGuard(clampBase, null);
    expect(decided.decision.decision).toBe("clinician_review");
    expect(decided.outcome).toBe("degrade_scripted");
    expect(decided.decision.reasons).toContain(CHAT_ASR_CONFIDENCE_REASON);
  });

  it("low voice confidence abstains; a high reported score can never loosen clamp", () => {
    const low = decideChatGuard(clampBase, 0.5);
    expect(low.decision.decision).toBe("clinician_review");
    expect(low.decision.reasons).toContain(CHAT_ASR_CONFIDENCE_REASON);
    const high = decideChatGuard(clampBase, 0.99);
    expect(high.decision.decision).toBe("clamp");
    expect(high.decision.reasons).not.toContain(CHAT_ASR_CONFIDENCE_REASON);
    // The builder-passing path: confidence also rides the guard input itself.
    expect(decideChatGuard({ ...clampBase, asrConfidence: 0.5 }, 0.5).decision.decision).toBe("clinician_review");
  });

  it("applyAsrConfidenceTightening is monotone: refuse stays refuse, allow stays allow only without a low signal", () => {
    expect(applyAsrConfidenceTightening({ decision: "refuse", reasons: ["x"] }, 0.1)).toEqual({ decision: "refuse", reasons: ["x"] });
    expect(applyAsrConfidenceTightening({ decision: "allow", reasons: [] }, 0.95)).toEqual({ decision: "allow", reasons: [] });
    expect(applyAsrConfidenceTightening({ decision: "allow", reasons: [] }, null).decision).toBe("clinician_review");
  });

  it("HTTP: voice-origin sends record the confidence reason; typed and high-confidence sends do not", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId), consentId);
    const send = async (extra: Record<string, unknown>) => {
      const response = await postChat(
        harness.app,
        {
          consentId,
          caseId: harness.record.id,
          languageTag: "en",
          messages: [{ role: "user", content: "Headache since morning" }],
          ...extra,
        },
        AUTHORIZATION,
      );
      expect(response.status).toBe(200);
      return (await response.json()) as { result: { guard?: { decision: string; reasons: string[] } } };
    };
    const lowVoice = await send({ asrConfidence: 0.4 });
    expect(lowVoice.result.guard?.decision).toBe("clinician_review");
    expect(lowVoice.result.guard?.reasons).toContain(CHAT_ASR_CONFIDENCE_REASON);
    const missingVoice = await send({ asrConfidence: null });
    expect(missingVoice.result.guard?.reasons).toContain(CHAT_ASR_CONFIDENCE_REASON);
    const highVoice = await send({ asrConfidence: 0.95 });
    expect(highVoice.result.guard?.reasons).not.toContain(CHAT_ASR_CONFIDENCE_REASON);
    const typed = await send({});
    expect(typed.result.guard?.reasons).not.toContain(CHAT_ASR_CONFIDENCE_REASON);
  });
});

describe("chat guardrail over HTTP (live mode)", () => {
  it("consent missing -> 403 consent_required and no provider call", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId), consentId);

    const response = await postChat(
      harness.app,
      {
        consentId: createConsentId(),
        caseId: harness.record.id,
        languageTag: "en",
        messages: [{ role: "user", content: `${MARKER} headache since morning` }],
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(403);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code: "consent_required" } });
    expect(JSON.stringify(body)).not.toContain(MARKER);
    expect(harness.fetchSpy).not.toHaveBeenCalled();
  });

  it("clinician_review (not_screened case) -> scripted demo reply, labelled, live provider not called", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId), consentId);

    const response = await postChat(
      harness.app,
      {
        consentId,
        caseId: harness.record.id,
        languageTag: "en",
        messages: [{ role: "user", content: "Headache since morning" }],
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { text: string; guard?: { decision: string; reasons: string[] } };
      provenance: { provider: string };
    };
    expect(harness.fetchSpy).not.toHaveBeenCalled();
    expect(body.provenance.provider).toBe("demo-fixture");
    expect(body.result.text).not.toContain("SYNTHETIC-LIVE-REPLY");
    expect(body.result.guard?.decision).toBe("clinician_review");
    expect(body.result.guard?.reasons).toContain("red_flag_unclear_requires_clinician_review");
  });

  it("triggered case -> 403 guardrail_refused with reason codes, no provider call, no message content echoed", async () => {
    const consentId = createConsentId();
    const harness = await liveSetup(caseRecord(consentId, { redFlagState: "triggered" }), consentId);

    const response = await postChat(
      harness.app,
      {
        consentId,
        caseId: harness.record.id,
        languageTag: "en",
        messages: [{ role: "user", content: `${MARKER} headache since morning` }],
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

  it("R2: live mode with no chat provider configured -> 503 provider_unconfigured, no scripted reply served as live", async () => {
    const consentId = createConsentId();
    const record = caseRecord(consentId);
    const store = new MemoryCaseStore();
    await store.upsert(record, "org-a");
    const fetchSpy = vi.fn<typeof fetch>();
    // No openrouter/nebius/subq/gemini/sarvam chat key of any kind.
    const app = createApp(
      { demoMode: false, jwtSecret: JWT_SECRET },
      { store, fetch: fetchSpy },
    );

    const response = await postChat(
      app,
      {
        consentId,
        caseId: record.id,
        languageTag: "en",
        messages: [{ role: "user", content: "Headache since morning" }],
      },
      AUTHORIZATION,
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "provider_unconfigured" } });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await store.provenanceFor(record.id)).toHaveLength(0);
  });
});

describe("chat guardrail in demo mode: behaviour unchanged", () => {
  it("demo provider path is unchanged and carries no guard field (allow-equivalent)", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    const record = caseRecord(consentId);
    await store.upsert(record);
    const app = createApp({ demoMode: true }, { store });

    const response = await postChat(app, {
      consentId,
      caseId: record.id,
      languageTag: "en",
      messages: [{ role: "user", content: "Headache since morning" }],
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: Record<string, unknown>; provenance: { provider: string } };
    expect(body.provenance.provider).toBe("demo-fixture");
    expect(Object.keys(body.result)).toEqual(["text"]);
    expect(body.result.text).toContain("When did this start");
  });

  it("demo emergency wording still answers a triggered phrase (demo path keeps current behaviour)", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    const record = caseRecord(consentId);
    await store.upsert(record);
    const app = createApp({ demoMode: true }, { store });

    const response = await postChat(app, {
      consentId,
      caseId: record.id,
      languageTag: "en",
      messages: [{ role: "user", content: "I have chest pain" }],
    });

    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { text: string } };
    expect(body.result.text).toContain("112");
  });
});
