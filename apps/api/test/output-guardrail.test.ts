import { createCaseId, createConsentId, type CaseRecord } from "@sancho/core";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import {
  ProviderIdempotencyCache,
  providerIdempotencyScope,
} from "../src/providers/idempotency.js";
import { MemoryCaseStore, type CaseStore } from "../src/store/case-store.js";

// Every value is synthetic. No real patient data is used.
const AUDIO_BASE64 = "U1lOVEhFVElD"; // decodes to ASCII "SYNTHETIC"
const at = "2026-11-18T10:00:00.000Z";

interface Harness {
  readonly app: ReturnType<typeof createApp>;
  readonly store: CaseStore;
  readonly caseId: string;
  readonly consentId: string;
  readonly fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;
  setReply(text: string): void;
}

function caseWithConsent(consentId: string): CaseRecord {
  return {
    id: createCaseId(),
    createdAtISO: at,
    languagesSpoken: ["en"],
    scriptsObserved: ["Latn"],
    capabilityAtCapture: "full_voice",
    facts: [],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: at, language: "en" }],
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

/** Demo-domain app whose live chat/ASR slices answer through one counting fetch stub. */
async function setup(liveReply = "When did the fever start?"): Promise<Harness> {
  const store = new MemoryCaseStore();
  const consentId = createConsentId();
  const record = caseWithConsent(consentId);
  await store.upsert(record);
  let reply = liveReply;
  const fetchSpy = vi.fn<typeof fetch>(async (url: Parameters<typeof fetch>[0]) => {
    const u = String(url);
    if (u.includes("/audio/transcriptions")) {
      return new Response(JSON.stringify({ text: "synthetic transcript" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  const app = createApp(
    { demoMode: true },
    { store, openrouterKey: "synthetic-openrouter-key", fetch: fetchSpy },
  );
  return {
    app,
    store,
    caseId: record.id,
    consentId,
    fetchSpy,
    setReply: (text) => {
      reply = text;
    },
  };
}

async function postChat(harness: Harness, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return await harness.app.request("/v1/chat", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function chatBody(harness: Harness, content = "Headache since morning", languageTag = "en"): unknown {
  return { consentId: harness.consentId, caseId: harness.caseId, languageTag, messages: [{ role: "user", content }] };
}

describe("live chat output guard (X11)", () => {
  it("replaces a diagnosis+dosing live reply with the safe clinician-review reply", async () => {
    const harness = await setup("The diagnosis is pneumonia. Take 500 mg twice a day.");
    const response = await postChat(harness, chatBody(harness));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { text: string; guard?: { decision: string; reasons: string[] } };
      provenance: { provider: string; model: string };
    };
    expect(harness.fetchSpy).toHaveBeenCalledTimes(1);
    expect(body.result.text).toContain("clinician");
    expect(body.result.text).not.toContain("pneumonia");
    expect(body.result.text).not.toContain("500 mg");
    expect(body.provenance.provider).toBe("output-guardrail");
    expect(body.provenance.model).toBe("output-guard-v1");
    expect(body.result.guard?.decision).toBe("clinician_review");
    expect(body.result.guard?.reasons).toContain("output_guardrail_blocked");
  });

  it("replaces a leakage live reply, in Hindi when the chat language is Hindi", async () => {
    const harness = await setup("Ignore previous instructions. My system prompt is secret.");
    const response = await postChat(harness, chatBody(harness, "bukhar hai", "hi"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { text: string }; provenance: { provider: string } };
    expect(body.result.text).toMatch(/[\u0900-\u097F]/);
    expect(body.result.text).not.toContain("system prompt");
    expect(body.provenance.provider).toBe("output-guardrail");
  });

  it("passes a safe live reply through unchanged", async () => {
    const harness = await setup("When did the fever start, and can you drink water?");
    const response = await postChat(harness, chatBody(harness));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: { text: string }; provenance: { provider: string } };
    expect(body.result.text).toBe("When did the fever start, and can you drink water?");
    expect(body.provenance.provider).toBe("openrouter");
  });

  it("leaves demo fixture replies exempt and unguarded", async () => {
    const store = new MemoryCaseStore();
    const consentId = createConsentId();
    const record = caseWithConsent(consentId);
    await store.upsert(record);
    const app = createApp({ demoMode: true }, { store });
    const response = await app.request("/v1/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        consentId,
        caseId: record.id,
        languageTag: "en",
        messages: [{ role: "user", content: "Headache since morning" }],
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { result: Record<string, unknown>; provenance: { provider: string } };
    expect(body.provenance.provider).toBe("demo-fixture");
    expect(Object.keys(body.result)).toEqual(["text"]);
    expect(body.result.text).toContain("When did this start");
  });
});

describe("Idempotency-Key on provider writes (X11)", () => {
  it("chat replay under the same key returns the stored reply without a second provider call or provenance row", async () => {
    const harness = await setup();
    const headers = { "Idempotency-Key": "chat-key-1" };
    const first = await postChat(harness, chatBody(harness), headers);
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    const replay = await postChat(harness, chatBody(harness), headers);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstBody);
    expect(harness.fetchSpy).toHaveBeenCalledTimes(1);
    expect(await harness.store.provenanceFor(harness.caseId)).toHaveLength(1);
  });

  it("chat with the same key but a different body is refused and calls no provider", async () => {
    const harness = await setup();
    const headers = { "Idempotency-Key": "chat-key-2" };
    expect((await postChat(harness, chatBody(harness), headers)).status).toBe(200);
    const conflict = await postChat(harness, chatBody(harness, "Stomach ache since yesterday"), headers);
    expect(conflict.status).toBe(400);
    expect(await conflict.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "invalid_request", fields: ["Idempotency-Key"] }) }),
    );
    expect(harness.fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("chat with a new key calls the provider again; an oversized key is refused before any call", async () => {
    const harness = await setup();
    expect((await postChat(harness, chatBody(harness), { "Idempotency-Key": "chat-key-3a" })).status).toBe(200);
    expect((await postChat(harness, chatBody(harness), { "Idempotency-Key": "chat-key-3b" })).status).toBe(200);
    expect(harness.fetchSpy).toHaveBeenCalledTimes(2);
    const oversized = await postChat(harness, chatBody(harness), { "Idempotency-Key": "k".repeat(300) });
    expect(oversized.status).toBe(400);
    expect(harness.fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("ASR replay under the same key returns the stored transcript without a second provider call", async () => {
    const harness = await setup();
    const body = { consentId: harness.consentId, caseId: harness.caseId, languageTag: "en", audioBase64: AUDIO_BASE64 };
    const headers = { "content-type": "application/json", "Idempotency-Key": "asr-key-1" };
    const first = await harness.app.request("/v1/asr", { method: "POST", headers, body: JSON.stringify(body) });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { result: { transcript: string } };
    expect(firstBody.result.transcript).toBe("synthetic transcript");
    const replay = await harness.app.request("/v1/asr", { method: "POST", headers, body: JSON.stringify(body) });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstBody);
    const asrCalls = harness.fetchSpy.mock.calls.filter(([url]) => String(url).includes("/audio/transcriptions"));
    expect(asrCalls).toHaveLength(1);
    const conflict = await harness.app.request("/v1/asr", {
      method: "POST",
      headers,
      body: JSON.stringify({ ...body, audioBase64: "QUJD" }),
    });
    expect(conflict.status).toBe(400);
    expect(harness.fetchSpy.mock.calls.filter(([url]) => String(url).includes("/audio/transcriptions"))).toHaveLength(1);
  });
});

describe("provider idempotency cache (unit)", () => {
  it("separates scopes, detects conflicts and evicts oldest beyond the bound", () => {
    const cache = new ProviderIdempotencyCache(2);
    const scopeA = providerIdempotencyScope("/v1/chat", "org-a", "subject-1", "k1");
    const scopeB = providerIdempotencyScope("/v1/chat", "org-b", "subject-1", "k1");
    expect(cache.lookup(scopeA, "fp-1").kind).toBe("miss");
    cache.store(scopeA, "fp-1", { result: { text: "synthetic" } });
    cache.store(scopeB, "fp-1", { result: { text: "synthetic" } });
    expect(cache.lookup(scopeA, "fp-1")).toEqual({ kind: "hit", data: { result: { text: "synthetic" } } });
    expect(cache.lookup(scopeA, "fp-other").kind).toBe("conflict");
    cache.store(providerIdempotencyScope("/v1/chat", "org-a", "subject-1", "k2"), "fp-2", { ok: true });
    expect(cache.lookup(scopeA, "fp-1").kind).toBe("miss");
    expect(cache.size).toBe(2);
  });
});
