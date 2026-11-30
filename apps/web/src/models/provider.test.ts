import { describe, expect, it } from "vitest";
import { demoLocalProvider, createGuardedLocalProvider, providerForLanguage } from "./provider";
import { MODEL_PACKS } from "./registry";

describe("local transcription provider boundary", () => {
  it("returns deterministic demo provenance", async () => { const result = await demoLocalProvider.transcribe({ audio: new Uint8Array([1]), languageTag: "hi", consentId: "00000000-0000-4000-8000-000000000001" }); expect(result.ok).toBe(true); if (result.ok) expect(result.value.provenance).toMatchObject({ provider: "sancho-demo-local", model: "deterministic-fixture", language: "hi" }); });
  it("does not silently fall back to English", async () => { expect(providerForLanguage("xx")).toBeUndefined(); const provider = await createGuardedLocalProvider(MODEL_PACKS[0]!, { getItem: () => null, setItem: () => undefined }); const result = await provider.transcribe({ audio: new Uint8Array(), languageTag: "xx", consentId: "00000000-0000-4000-8000-000000000001" }); expect(result).toEqual({ ok: false, reason: "model_unavailable" }); });
  it("keeps the production adapter lazy and guarded", async () => { const provider = await createGuardedLocalProvider(MODEL_PACKS[0]!); const result = await provider.transcribe({ audio: new Uint8Array(), languageTag: "en", consentId: "00000000-0000-4000-8000-000000000001" }); expect(result.ok).toBe(false); });
});
