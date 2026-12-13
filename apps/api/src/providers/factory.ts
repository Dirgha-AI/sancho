import type { ProviderMode } from "../config.js";
import { createDemoProviders, createDemoChatProvider, loadFixtures, type DemoFixtures } from "./demo.js";
import type { Route } from "./router.js";
import { createGeminiProviderSet } from "./gemini.js";
import { createSarvamProviders } from "./sarvam.js";
import { createSmallestProviderSet } from "./smallest.js";
import { createHeyGenProviderSet } from "./heygen.js";
import { createOpenRouterProviderSet } from "./openrouter.js";
import { createSanchoSpeechProviderSet } from "./sancho-speech.js";
import type { ProviderSetOptions } from "./types.js";
import { createWhisperAsrProvider } from "./whisper-http.js";
import { createWisprFlowAsrProvider } from "./wisprflow.js";

/** The fixture folder at the repository root. This file sits at the same depth in src and dist. */
export const DEFAULT_FIXTURE_ROOT = new URL("../../../../fixtures/api/", import.meta.url);

const ALL_ROUTES: readonly Route[] = ["asr", "translate", "tts", "ocr", "extract", "lid"];
const GEMINI_ROUTES: readonly Route[] = ["ocr", "extract"];
const WHISPER_ROUTES: readonly Route[] = ["asr"];
const WISPRFLOW_ROUTES: readonly Route[] = ["asr"];

export interface ProviderFactoryInput {
  readonly demoMode: boolean;
  readonly providerMode?: ProviderMode;
  readonly sarvamKey?: string;
  readonly smallestKey?: string;
  readonly whisperApiKey?: string;
  readonly whisperApiUrl?: string;
  readonly wisprflowKey?: string;
  readonly wisprflowApiUrl?: string;
  readonly sanchoSpeechUrl?: string;
  readonly heyGenKey?: string;
  readonly openrouterKey?: string;
  readonly geminiKey?: string;
  readonly geminiModel?: string;
  readonly fetch?: typeof fetch;
  readonly fixtures?: DemoFixtures;
}

export interface ProviderFactoryResult {
  readonly providers: ProviderSetOptions | undefined;
  readonly configured: boolean;
  readonly mode: ProviderMode;
  readonly supportedRoutes: readonly Route[];
}

/** Merges optional provider slices into a single ProviderSetOptions. Undefined slices are skipped. */
function mergeProviders(...slices: Array<ProviderSetOptions | undefined>): ProviderSetOptions | undefined {
  const result: Record<string, unknown> = {};
  let any = false;
  for (const slice of slices) {
    if (slice === undefined) continue;
    any = true;
    if (slice.asr !== undefined) result.asr = slice.asr;
    if (slice.translate !== undefined) result.translate = slice.translate;
    if (slice.tts !== undefined) result.tts = slice.tts;
    if (slice.ocr !== undefined) result.ocr = slice.ocr;
    if (slice.extract !== undefined) result.extract = slice.extract;
    if (slice.lid !== undefined) result.lid = slice.lid;
    if (slice.chat !== undefined) result.chat = slice.chat;
  }
  return any ? (result as ProviderSetOptions) : undefined;
}

/** Demo mode always wins over live configuration so the default path never touches the network. */
export function createProviders(input: ProviderFactoryInput): ProviderFactoryResult {
  const mode: ProviderMode = input.demoMode ? "demo" : (input.providerMode ?? "sarvam");
  const fetch = input.fetch ?? globalThis.fetch;
  const geminiProviders = createGeminiProviderSet({
    apiKey: input.geminiKey ?? "",
    model: input.geminiModel,
    fetch,
  });
  const sanchoSpeechUrl = (input.sanchoSpeechUrl ?? process.env.SANCHO_SPEECH_URL ?? "").trim();
  const sanchoSpeechProviders =
    sanchoSpeechUrl.length > 0
      ? createSanchoSpeechProviderSet({ baseUrl: sanchoSpeechUrl, fetch })
      : undefined;

  // Demo mode stays purely fixture-first: Gemini is not merged here, so demo
  // extract/ocr/chat keep returning the synthetic fixtures. When SANCHO_SPEECH_URL
  // is set, self-hosted CPU ASR/TTS overrides the demo speech fixtures.
  if (mode === "demo") {
    const fixtures = input.fixtures ?? loadFixtures(DEFAULT_FIXTURE_ROOT);
    const providers = mergeProviders(
      createDemoProviders(fixtures),
      { chat: createDemoChatProvider() },
      createHeyGenProviderSet({ apiKey: input.heyGenKey ?? "", fetch }),
      createOpenRouterProviderSet({ apiKey: input.openrouterKey ?? "", fetch }),
      sanchoSpeechProviders,
    );
    return { providers, configured: true, mode, supportedRoutes: ALL_ROUTES };
  }
  if (mode === "gemini") {
    if ((input.geminiKey ?? "").trim().length === 0) {
      return { providers: undefined, configured: false, mode, supportedRoutes: GEMINI_ROUTES };
    }
    const providers = mergeProviders(
      createSmallestProviderSet({ apiKey: input.smallestKey, fetch }),
      createHeyGenProviderSet({ apiKey: input.heyGenKey ?? "", fetch }),
      createOpenRouterProviderSet({ apiKey: input.openrouterKey ?? "", fetch }),
      geminiProviders,
      sanchoSpeechProviders,
    );
    return { providers, configured: providers !== undefined, mode, supportedRoutes: GEMINI_ROUTES };
  }
  if (mode === "wisprflow") {
    const key = (input.wisprflowKey ?? "").trim();
    if (key.length === 0) {
      return { providers: undefined, configured: false, mode, supportedRoutes: WISPRFLOW_ROUTES };
    }
    const providers = mergeProviders(
      { asr: createWisprFlowAsrProvider({ apiKey: key, apiUrl: input.wisprflowApiUrl, fetch }) },
      createSmallestProviderSet({ apiKey: input.smallestKey, fetch }),
      createHeyGenProviderSet({ apiKey: input.heyGenKey ?? "", fetch }),
      createOpenRouterProviderSet({ apiKey: input.openrouterKey ?? "", fetch }),
      geminiProviders,
      sanchoSpeechProviders,
    );
    return { providers, configured: providers !== undefined, mode, supportedRoutes: WISPRFLOW_ROUTES };
  }
  if (mode === "whisper") {
    const key = (input.whisperApiKey ?? "").trim();
    const url = (input.whisperApiUrl ?? "").trim();
    if (key.length === 0 || url.length === 0) {
      return { providers: undefined, configured: false, mode, supportedRoutes: WHISPER_ROUTES };
    }
    const providers = mergeProviders(
      { asr: createWhisperAsrProvider({ apiKey: key, apiUrl: url, fetch }) },
      createSmallestProviderSet({ apiKey: input.smallestKey, fetch }),
      createHeyGenProviderSet({ apiKey: input.heyGenKey ?? "", fetch }),
      createOpenRouterProviderSet({ apiKey: input.openrouterKey ?? "", fetch }),
      geminiProviders,
      sanchoSpeechProviders,
    );
    return { providers, configured: providers !== undefined, mode, supportedRoutes: WHISPER_ROUTES };
  }
  const key = (input.sarvamKey ?? "").trim();
  if (key.length === 0) {
    const providers = mergeProviders(
      createSmallestProviderSet({ apiKey: input.smallestKey, fetch }),
      createHeyGenProviderSet({ apiKey: input.heyGenKey ?? "", fetch }),
      createOpenRouterProviderSet({ apiKey: input.openrouterKey ?? "", fetch }),
      geminiProviders,
      sanchoSpeechProviders,
    );
    return { providers, configured: providers !== undefined, mode, supportedRoutes: ALL_ROUTES };
  }
  // Gemini comes first so Sarvam stays primary for the routes it serves
  // (mergeProviders lets later slices win); Gemini only fills gaps such as
  // `chat`, which the Sarvam set leaves undefined.
  const providers = mergeProviders(
    geminiProviders,
    createSarvamProviders({ apiKey: key, fetch }),
    createSmallestProviderSet({ apiKey: input.smallestKey, fetch }),
    createHeyGenProviderSet({ apiKey: input.heyGenKey ?? "", fetch }),
    sanchoSpeechProviders,
  );
  return { providers, configured: true, mode, supportedRoutes: ALL_ROUTES };
}
