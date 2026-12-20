import { describe, expect, it } from "vitest";
import {
  createGuardedOfflineSttProvider,
  offlineSttLanguageCoverage,
  type OfflineSttAdapter,
} from "./offline-stt";
import {
  createMemorySpeechPackStore,
  downloadSpeechPack,
  installedLanguageCoverage,
  type SpeechPack,
  type SpeechPackFetcher,
  type SpeechPackStore,
} from "./speech-packs";

const FIXTURE = new TextEncoder().encode("sancho-offline-pack-fixture-v1");
const FIXTURE_SHA256 = "13b9be1af67bd7fb9349fd09c0e0e4c4e3dfd16baf1931adc603173ae0207cb9";
const CONSENT_ID = "00000000-0000-4000-8000-000000000001";

function fixturePack(overrides: Partial<SpeechPack> = {}): SpeechPack {
  return {
    id: "fixture-en",
    modelId: "fixture-model-en",
    name: "Fixture English pack",
    languages: ["en"],
    sizeBytes: FIXTURE.byteLength,
    sha256: FIXTURE_SHA256,
    licence: "Apache-2.0",
    licenceUrl: "https://example.invalid/licence",
    provenance: "offline test fixture",
    sourceUrl: "https://example.invalid/fixture-en.bin",
    runtime: "fake local adapter",
    review: "unverified",
    weightsVerified: true,
    ...overrides,
  };
}

const offlineFetcher: SpeechPackFetcher = async () => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  arrayBuffer: async () => {
    const copy = new Uint8Array(FIXTURE.byteLength);
    copy.set(FIXTURE);
    return copy.buffer;
  },
});

async function install(pack: SpeechPack, store: SpeechPackStore): Promise<void> {
  const result = await downloadSpeechPack(pack, { store, fetcher: offlineFetcher });
  expect(result.ok).toBe(true);
}

function fakeAdapter(output: { text: string; confidence: number; language: string }): OfflineSttAdapter & { calls: number } {
  const adapter = {
    id: "fake-local-adapter",
    calls: 0,
    async transcribe() {
      adapter.calls += 1;
      return output;
    },
  };
  return adapter;
}

describe("guarded offline STT provider", () => {
  it("transcribes offline through an injectable adapter with confidence and language", async () => {
    const store = createMemorySpeechPackStore();
    const pack = fixturePack();
    await install(pack, store);
    const adapter = fakeAdapter({ text: "  I have had fever for two days  ", confidence: 0.91, language: "en" });
    const provider = await createGuardedOfflineSttProvider({ pack, store, adapter });
    expect(provider.available).toBe(true);
    expect(provider.languages).toEqual(["en"]);
    const result = await provider.transcribe({ audio: FIXTURE, languageTag: "en-IN", consentId: CONSENT_ID });
    expect(adapter.calls).toBe(1);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toMatchObject({ text: "I have had fever for two days", confidence: 0.91, language: "en", provider: "fake-local-adapter", model: "fixture-model-en" });
      expect(result.value.provenance).toMatchObject({ provider: "fake-local-adapter", model: "fixture-model-en", language: "en", consentId: CONSENT_ID });
      expect(result.value.provenance.retentionNote).toContain("on this device");
    }
  });

  it("is honestly unavailable when the model is not installed or stored bytes are tampered", async () => {
    const store = createMemorySpeechPackStore();
    const pack = fixturePack();
    const adapter = fakeAdapter({ text: "hello", confidence: 0.9, language: "en" });
    const missing = await createGuardedOfflineSttProvider({ pack, store, adapter });
    expect(missing.available).toBe(false);
    expect(missing.languages).toEqual([]);
    expect(await missing.transcribe({ audio: FIXTURE, languageTag: "en", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "model_unavailable" });
    expect(adapter.calls).toBe(0);

    await install(pack, store);
    const stored = store.storedBytes(pack.id)!;
    stored[0] = (stored[0] ?? 0) ^ 0xff;
    const tampered = await createGuardedOfflineSttProvider({ pack, store, adapter });
    expect(tampered.available).toBe(false);
    expect(await tampered.transcribe({ audio: FIXTURE, languageTag: "en", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "model_unavailable" });
    expect(adapter.calls).toBe(0);
  });

  it("is honestly unavailable when the local runtime adapter is not installed", async () => {
    const store = createMemorySpeechPackStore();
    const pack = fixturePack();
    await install(pack, store);
    const provider = await createGuardedOfflineSttProvider({ pack, store });
    expect(provider.available).toBe(false);
    expect(provider.languages).toEqual([]);
    expect(await provider.transcribe({ audio: FIXTURE, languageTag: "en", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "runtime_unavailable" });
  });

  it("handles low-confidence and empty transcripts by failing closed", async () => {
    const store = createMemorySpeechPackStore();
    const pack = fixturePack();
    await install(pack, store);
    const low = await createGuardedOfflineSttProvider({ pack, store, adapter: fakeAdapter({ text: "maybe fever", confidence: 0.2, language: "en" }) });
    expect(await low.transcribe({ audio: FIXTURE, languageTag: "en", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "low_confidence" });
    const empty = await createGuardedOfflineSttProvider({ pack, store, adapter: fakeAdapter({ text: "   ", confidence: 0.95, language: "en" }) });
    expect(await empty.transcribe({ audio: FIXTURE, languageTag: "en", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "empty_transcript" });
    const threshold = await createGuardedOfflineSttProvider({ pack, store, adapter: fakeAdapter({ text: "fever", confidence: 0.7, language: "en" }), minConfidence: 0.8 });
    expect(await threshold.transcribe({ audio: FIXTURE, languageTag: "en", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "low_confidence" });
  });

  it("rejects unsupported languages, empty audio and aborts without falling back to English", async () => {
    const store = createMemorySpeechPackStore();
    const pack = fixturePack();
    await install(pack, store);
    const adapter = fakeAdapter({ text: "hello", confidence: 0.9, language: "en" });
    const provider = await createGuardedOfflineSttProvider({ pack, store, adapter });
    expect(await provider.transcribe({ audio: FIXTURE, languageTag: "hi", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "unsupported_language" });
    expect(await provider.transcribe({ audio: new Uint8Array(), languageTag: "en", consentId: CONSENT_ID })).toEqual({ ok: false, reason: "empty_audio" });
    const controller = new AbortController();
    controller.abort();
    expect(await provider.transcribe({ audio: FIXTURE, languageTag: "en", consentId: CONSENT_ID, signal: controller.signal })).toEqual({ ok: false, reason: "aborted" });
    expect(adapter.calls).toBe(0);
  });

  it("reports language coverage only for installed packs", async () => {
    const store = createMemorySpeechPackStore();
    const en = fixturePack();
    const hi = fixturePack({ id: "fixture-hi", modelId: "fixture-model-hi", name: "Fixture Hindi pack", languages: ["hi"] });
    expect(await offlineSttLanguageCoverage([en, hi], store)).toEqual([]);
    await install(en, store);
    expect(await offlineSttLanguageCoverage([en, hi], store)).toEqual(["en"]);
    expect(await installedLanguageCoverage([en, hi], store)).toEqual(["en"]);
  });
});
