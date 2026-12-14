import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ApiError } from "../errors.js";
import type { ChatProvider, ProviderSet, RawCandidate } from "./types.js";

export interface Fixture<Output> {
  readonly id: string;
  readonly languageTag: string;
  readonly output: Output;
}

export interface DemoAsrOutput {
  readonly transcript: string;
  /** Fixture-declared score when a fixture chooses to carry one; shipped fixtures omit it (unknown, `null`). */
  readonly confidence?: number;
  readonly languageTag?: string;
  readonly segments?: readonly {
    readonly text: string;
    readonly startMs?: number;
    readonly endMs?: number;
    readonly confidence: number | null;
    readonly languageTag?: string;
  }[];
}

export interface DemoFixtures {
  readonly asr: readonly Fixture<DemoAsrOutput>[];
  readonly lid: readonly Fixture<{ readonly languageTag: string }>[];
  readonly translate: readonly Fixture<{ readonly text: string }>[];
  readonly tts: readonly Fixture<{ readonly audioBase64: string }>[];
  readonly ocr: readonly Fixture<{ readonly candidates: readonly string[] }>[];
  readonly extract: readonly Fixture<{ readonly candidates: readonly RawCandidate[] }>[];
}

export type FixtureRoute = keyof DemoFixtures;
const ROUTES: readonly FixtureRoute[] = ["asr", "lid", "translate", "tts", "ocr", "extract"];
const FIXTURE_ID = /^[a-z0-9-]{1,64}$/;
const MODEL_SOURCES: readonly string[] = ["patient_audio", "patient_text", "caregiver", "ocr_candidate"];

const INVALID = "demo fixtures are invalid";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCandidate(value: unknown): value is RawCandidate {
  return (
    isRecord(value) &&
    typeof value.key === "string" &&
    typeof value.value === "string" &&
    typeof value.span === "string" &&
    typeof value.source === "string" &&
    MODEL_SOURCES.includes(value.source)
  );
}

/** Checks one fixture's output against its route. Throws a fixed message, never the fixture content. */
function checkOutput(route: FixtureRoute, output: unknown): void {
  if (!isRecord(output)) {
    throw new Error(INVALID);
  }
  const valid: Record<FixtureRoute, boolean> = {
    asr:
      typeof output.transcript === "string" &&
      (output.confidence === undefined ||
        (typeof output.confidence === "number" && Number.isFinite(output.confidence) && output.confidence >= 0 && output.confidence <= 1)) &&
      (output.languageTag === undefined || (typeof output.languageTag === "string" && output.languageTag.length > 0)) &&
      (output.segments === undefined ||
        (Array.isArray(output.segments) &&
          output.segments.every(
            (segment) =>
              isRecord(segment) &&
              typeof segment.text === "string" &&
              (segment.confidence === null ||
                (typeof segment.confidence === "number" && Number.isFinite(segment.confidence) && segment.confidence >= 0 && segment.confidence <= 1)),
          ))),
    lid: typeof output.languageTag === "string",
    translate: typeof output.text === "string",
    tts: typeof output.audioBase64 === "string",
    ocr: Array.isArray(output.candidates) && output.candidates.every((item) => typeof item === "string"),
    extract: Array.isArray(output.candidates) && output.candidates.every((item) => isCandidate(item)),
  };
  if (!valid[route]) {
    throw new Error(INVALID);
  }
}

/**
 * Reads every fixture file under `root/<route>/`. Each file holds an array of fixtures. The load fails at startup when
 * a fixture is malformed, and the error names no content.
 */
export function loadFixtures(root: URL): DemoFixtures {
  const loaded: Partial<Record<FixtureRoute, Fixture<unknown>[]>> = {};
  for (const route of ROUTES) {
    const directory = fileURLToPath(new URL(`${route}/`, root));
    const entries: Fixture<unknown>[] = [];
    for (const name of readdirSync(directory).filter((file) => file.endsWith(".json")).sort()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(`${directory}${name}`, "utf8")) as unknown;
      } catch {
        throw new Error(INVALID);
      }
      if (!Array.isArray(parsed)) {
        throw new Error(INVALID);
      }
      for (const item of parsed) {
        if (!isRecord(item) || typeof item.id !== "string" || !FIXTURE_ID.test(item.id)) {
          throw new Error(INVALID);
        }
        if (typeof item.languageTag !== "string" || item.languageTag.length === 0) {
          throw new Error(INVALID);
        }
        checkOutput(route, item.output);
        entries.push({ id: item.id, languageTag: item.languageTag, output: item.output });
      }
    }
    const ids = new Set(entries.map((entry) => entry.id));
    if (entries.length === 0 || ids.size !== entries.length) {
      throw new Error(INVALID);
    }
    loaded[route] = entries;
  }
  return loaded as DemoFixtures;
}

interface PickInput {
  readonly fixtureId?: string;
  readonly bytes?: Uint8Array;
  readonly text?: string;
}

/**
 * Picks one fixture. A matching `fixtureId` wins. Otherwise the SHA-256 of the input bytes or text picks an index in
 * the list sorted by ID, so the same input always gives the same fixture.
 */
export function pickFixture<T extends { readonly id: string }>(fixtures: readonly T[], input: PickInput): T {
  if (fixtures.length === 0) {
    throw new ApiError("unsupported_language");
  }
  const sorted = [...fixtures].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (input.fixtureId !== undefined) {
    const found = sorted.find((fixture) => fixture.id === input.fixtureId);
    if (found === undefined) {
      throw new ApiError("invalid_request", ["fixtureId"]);
    }
    return found;
  }
  const digest = createHash("sha256")
    .update(input.bytes ?? input.text ?? "")
    .digest("hex");
  const index = Number.parseInt(digest.slice(0, 8), 16) % sorted.length;
  const chosen = sorted[index];
  if (chosen === undefined) {
    throw new ApiError("unsupported_language");
  }
  return chosen;
}

/** Only fixtures for the requested language are eligible. A language with no fixture is refused, not translated. */
function forLanguage<T extends { readonly languageTag: string }>(list: readonly T[], languageTag: string): T[] {
  return list.filter((fixture) => fixture.languageTag === languageTag);
}

/**
 * Provider implementations that answer from fixtures. They make no network call, so demo mode works with no key.
 */
export function createDemoProviders(fixtures: DemoFixtures): ProviderSet {
  const provider = "demo-fixture";
  const model = "fixture-v1";

  return {
    asr: {
      async transcribe(call) {
        const fixture = pickFixture(forLanguage(fixtures.asr, call.languageTag), {
          fixtureId: call.fixtureId,
          bytes: call.audio,
        });
        return {
          provider,
          model,
          transcript: fixture.output.transcript,
          ...(fixture.output.confidence === undefined ? {} : { confidence: fixture.output.confidence }),
          ...(fixture.output.languageTag === undefined ? {} : { languageTag: fixture.output.languageTag }),
          ...(fixture.output.segments === undefined ? {} : { segments: fixture.output.segments }),
        };
      },
      // X10 fixture streaming: word-prefix interims, then the fixture final. Confidence stays `null` unless
      // the fixture itself declares a score — a demo fixture must never invent a measurement.
      async *transcribeStream(call) {
        const fixture = pickFixture(forLanguage(fixtures.asr, call.languageTag), {
          fixtureId: call.fixtureId,
          bytes: call.audio,
        });
        const languageTag = fixture.output.languageTag ?? fixture.languageTag;
        const words = fixture.output.transcript.trim().split(/\s+/).filter(Boolean);
        for (let count = 1; count < words.length; count += 1) {
          if (call.signal.aborted) return;
          yield {
            provider,
            model,
            kind: "interim" as const,
            text: words.slice(0, count).join(" "),
            confidence: null,
            languageTag,
          };
        }
        yield {
          provider,
          model,
          kind: "final" as const,
          text: fixture.output.transcript,
          confidence: fixture.output.confidence ?? null,
          languageTag,
          ...(fixture.output.segments === undefined ? {} : { segments: fixture.output.segments }),
        };
      },
    },
    translate: {
      async translate(call) {
        const fixture = pickFixture(forLanguage(fixtures.translate, call.languageTag), {
          fixtureId: call.fixtureId,
          text: call.text,
        });
        return { provider, model, text: fixture.output.text };
      },
    },
    tts: {
      async speak(call) {
        const fixture = pickFixture(forLanguage(fixtures.tts, call.languageTag), {
          fixtureId: call.fixtureId,
          text: call.text,
        });
        return { provider, model, audioBase64: fixture.output.audioBase64 };
      },
    },
    ocr: {
      async read(call) {
        const fixture = pickFixture(forLanguage(fixtures.ocr, call.languageTag), {
          fixtureId: call.fixtureId,
          bytes: call.image,
        });
        return { provider, model, candidates: fixture.output.candidates };
      },
    },
    extract: {
      async extract(call) {
        const fixture = pickFixture(forLanguage(fixtures.extract, call.languageTag), {
          fixtureId: call.fixtureId,
          text: call.transcript,
        });
        return { provider, model, candidates: fixture.output.candidates };
      },
    },
    lid: {
      async identify(call) {
        const fixture = pickFixture(forLanguage(fixtures.lid, call.languageTag), {
          fixtureId: call.fixtureId,
          bytes: call.audio,
        });
        return { provider, model, languageTag: fixture.output.languageTag };
      },
    },
    chat: undefined,
  };
}

/**
 * A scripted chat provider for demo mode with no OpenRouter key. It never diagnoses and never calls the network.
 */
export function createDemoChatProvider(): ChatProvider {
  return {
    async chat(call) {
      const lastUser = [...call.messages].reverse().find((m) => m.role === "user");
      const said = lastUser?.content ?? "";
      const isHindi =
        call.languageTag === "hi" ||
        call.languageTag === "hi-Latn" ||
        /[\u0900-\u097F]/.test(said);

      const emergency = /chest pain|trouble breathing|shortness of breath|breathless|साँस|सांस|सीने|seene mein dard|ألم في الصدر/i.test(said);
      if (emergency) {
        return {
          provider: "demo-fixture",
          model: "fixture-v1",
          text: isHindi
            ? "यह गंभीर लक्षण हो सकता है। कृपया तुरंत 112 पर कॉल करें या नज़दीकी अस्पताल जाएँ।"
            : "This could be serious. Please call 112 or go to the nearest hospital now.",
        };
      }

      if (isHindi) {
        if (/चक्कर|बुखार|chakkar|bukhar|fever|dizz/i.test(said)) {
          return {
            provider: "demo-fixture",
            model: "fixture-v1",
            text: "मैंने आपकी बात समझ ली है। कृपया बैठकर आराम करें — यह बुखार या चक्कर कब से है, और क्या आप थोड़ा पानी पी पा रहे हैं? मैं इसे डॉक्टर के लिए सहेज रहा हूँ।",
          };
        }
        if (/पेट|दस्त|उल्टी|कमजोरी|कमज़ोरी|loose|stomach|ors/i.test(said)) {
          return {
            provider: "demo-fixture",
            model: "fixture-v1",
            text: "जी, पेट खराब और कमज़ोरी के बारे में बताएं — दिन में कितनी बार दस्त हुए हैं और क्या आप थोड़ा-थोड़ा ORS या साफ़ पानी पी पा रहे हैं?",
          };
        }
        if (/बीपी|गोली|दवाई|bp|sugar|tablet|खत्म/i.test(said)) {
          return {
            provider: "demo-fixture",
            model: "fixture-v1",
            text: "आपकी दवाई की जानकारी ज़रूरी है। कौन-सी गोली खत्म हो रही है और आपने आखिरी खुराक कब ली थी? आप क्लिनिक के लिए अपॉइंटमेंट भी चुन सकते हैं।",
          };
        }
        return {
          provider: "demo-fixture",
          model: "fixture-v1",
          text: "धन्यवाद, मैंने आपकी बात सुन ली है। यह परेशानी कब से शुरू हुई, और क्या किसी चीज़ से आराम मिलता है?",
        };
      }

      if (/dizz|fever|last night/i.test(said)) {
        return {
          provider: "demo-fixture",
          model: "fixture-v1",
          text: "Thank you for sharing that. When did the fever or dizziness start, and have you been able to drink fluids today? I am preparing this note for the doctor.",
        };
      }
      if (/loose|motion|stomach|weakness/i.test(said)) {
        return {
          provider: "demo-fixture",
          model: "fixture-v1",
          text: "Thank you for telling me. When did this start, and are you able to sip small amounts of ORS or clean water without vomiting?",
        };
      }
      if (/bp|tablet|medicine|follow-up/i.test(said)) {
        return {
          provider: "demo-fixture",
          model: "fixture-v1",
          text: "Got it. Which tablet is running low and when was your last dose? You can also pick a visit slot in the calendar for a quick prescription renewal.",
        };
      }

      return {
        provider: "demo-fixture",
        model: "fixture-v1",
        text: "Thank you for telling me. When did this start, and has anything made it better or worse?",
      };
    },
  };
}
