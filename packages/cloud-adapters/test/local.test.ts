import { describe, expect, it } from "vitest";
import { createLocalAdapters } from "../src/local.js";

const adapters = createLocalAdapters({
  transcripts: { en: "two days of fever", "hi-Latn": "do din se bukhar" },
  medicineStrip: ["SYNTH-A", "SYNTH-B"],
});

describe("local adapters", () => {
  it("names itself local so a response can be attributed honestly", () => {
    expect(adapters.provider).toBe("local");
    expect(adapters.asr.provider).toBe("local");
    expect(adapters.vision.provider).toBe("local");
    expect(adapters.storage.provider).toBe("local");
    expect(adapters.voice.provider).toBe("local");
  });

  it("transcribes from a fixture with offsets that span the text", async () => {
    const span = await adapters.asr.transcribe({ pcmBase64: "AAAA", languageTag: "en" });
    expect(span).toEqual({ text: "two days of fever", startOffset: 0, endOffset: 17 });
  });

  it("returns an empty span for a language with no fixture, never a guess", async () => {
    expect(await adapters.asr.transcribe({ pcmBase64: "AAAA", languageTag: "ta" })).toEqual({
      text: "",
      startOffset: 0,
      endOffset: 0,
    });
  });

  it("opens a local voice session without a transport or key", async () => {
    expect(await adapters.voice.open({ caseId: "case-1", languageTag: "hi" })).toEqual({
      provider: "local",
      transport: "local",
      model: "local-scripted",
    });
  });

  it("returns OCR candidates that are always unconfirmed", async () => {
    const candidates = await adapters.vision.readStrip("ZmFrZQ==");
    expect(candidates).toHaveLength(2);
    for (const candidate of candidates) {
      expect(candidate.confirmed).toBe(false);
      expect(candidate.source).toBe("ocr_candidate");
    }
  });

  it("round-trips storage and does not leak the caller's buffer", async () => {
    const input = Uint8Array.from([1, 2, 3]);
    await adapters.storage.put("k", input);
    input[0] = 99;
    expect(await adapters.storage.get("k")).toEqual(Uint8Array.from([1, 2, 3]));

    const stored = await adapters.storage.get("k");
    if (stored !== undefined) stored[0] = 7;
    expect(await adapters.storage.get("k")).toEqual(Uint8Array.from([1, 2, 3]));
  });

  it("returns undefined for a missing key", async () => {
    expect(await adapters.storage.get("absent")).toBeUndefined();
  });
});
