import type { LanguagePackManifest } from "../language/packs.js";
import type { RedFlagPack } from "../redflags/pack.js";
import type { CallRole, CallScreening } from "./session.js";
import { TranscriptSegment, screenCallTranscript } from "./session.js";

/**
 * Pipecat-style voice-agent pipeline behind a port: STT port, then the
 * deterministic red-flag screen, then a scripted prompt through the TTS
 * port. The hard rule is enforced in code, not by convention: the only
 * words the agent may speak are texts from the template allow-list a
 * caller supplies (pack script templates). A template id that is not in
 * the allow-list is refused, and a template carrying advice-shaped
 * language is refused before it is spoken. There is no free-form model
 * speech path in this module.
 */

export interface SttPort {
  transcribe(input: {
    readonly audioRef: string;
    readonly languageTag: string;
  }): { readonly provider: string; readonly model: string; readonly transcript: string; readonly languageTag: string };
}

export interface TtsPort {
  speak(input: {
    readonly text: string;
    readonly languageTag: string;
  }): { readonly provider: string; readonly model: string; readonly audioRef: string };
}

export interface ScriptTemplate {
  readonly id: string;
  readonly text: string;
}

/** Advice shapes a spoken prompt template must never carry. Matched case-insensitively, before any speech. */
export const ADVICE_PATTERNS: readonly { readonly name: string; readonly pattern: RegExp }[] = [
  { name: "diagnosis", pattern: /\bdiagnos(is|e|ed)\b/i },
  { name: "prescription", pattern: /\bprescri(be|bed|ption)\b/i },
  { name: "dose_amount", pattern: /\b(dose|dosage)\b/i },
  { name: "medicine_amount", pattern: /\b\d+\s*(mg|ml|units?)\b/i },
  { name: "take_medicine", pattern: /\btake\s+(a\s+|an\s+|the\s+|one\s+|two\s+)?(tablet|capsule|pill|medicine|drug)/i },
];

/** Returns the name of the first advice pattern a template text carries, or null when it is clean. */
export function findAdvicePattern(text: string): string | null {
  for (const entry of ADVICE_PATTERNS) {
    if (entry.pattern.test(text)) {
      return entry.name;
    }
  }
  return null;
}

export type VoiceAgentPipelineErrorCode = "template_not_in_allowlist" | "template_contains_advice";

export class VoiceAgentPipelineError extends Error {
  readonly code: VoiceAgentPipelineErrorCode;

  constructor(code: VoiceAgentPipelineErrorCode, message: string) {
    super(message);
    this.name = "VoiceAgentPipelineError";
    this.code = code;
  }
}

export interface VoiceAgentTurnInput {
  readonly audioRef: string;
  readonly languageTag: string;
  readonly segmentId: string;
  readonly speakerId: string;
  readonly speakerRole: CallRole;
  readonly startedAtISO: string;
  readonly endedAtISO: string;
  readonly pack: LanguagePackManifest;
  readonly redFlagPack: RedFlagPack;
  readonly templates: readonly ScriptTemplate[];
  readonly templateId: string;
}

export interface VoiceAgentTurnResult {
  readonly segment: TranscriptSegment;
  readonly screening: CallScreening;
  readonly spokenPrompt: {
    readonly templateId: string;
    readonly text: string;
    readonly provider: string;
    readonly model: string;
    readonly audioRef: string;
  };
}

export interface VoiceAgentPipeline {
  runTurn(input: VoiceAgentTurnInput): VoiceAgentTurnResult;
}

/** Scripted pipeline over injected STT/TTS ports. Synchronous and deterministic given deterministic ports. */
export class ScriptedVoiceAgentPipeline implements VoiceAgentPipeline {
  private readonly stt: SttPort;
  private readonly tts: TtsPort;

  constructor(ports: { readonly stt: SttPort; readonly tts: TtsPort }) {
    this.stt = ports.stt;
    this.tts = ports.tts;
  }

  runTurn(input: VoiceAgentTurnInput): VoiceAgentTurnResult {
    const template = input.templates.find((entry) => entry.id === input.templateId);
    if (template === undefined) {
      throw new VoiceAgentPipelineError(
        "template_not_in_allowlist",
        "spoken prompt template is not in the pack allow-list",
      );
    }
    const advice = findAdvicePattern(template.text);
    if (advice !== null) {
      throw new VoiceAgentPipelineError(
        "template_contains_advice",
        `spoken prompt template carries advice-shaped language (${advice})`,
      );
    }
    const heard = this.stt.transcribe({ audioRef: input.audioRef, languageTag: input.languageTag });
    const segment: TranscriptSegment = TranscriptSegment.parse({
      segmentId: input.segmentId,
      speakerId: input.speakerId,
      speakerRole: input.speakerRole,
      asrProvider: heard.provider,
      asrModel: heard.model,
      languageTag: heard.languageTag,
      packId: input.pack.packId,
      packReviewState: input.pack.reviewState,
      startedAtISO: input.startedAtISO,
      endedAtISO: input.endedAtISO,
      text: heard.transcript,
    });
    const screening = screenCallTranscript([segment], input.redFlagPack);
    const spoken = this.tts.speak({ text: template.text, languageTag: heard.languageTag });
    return {
      segment,
      screening,
      spokenPrompt: {
        templateId: template.id,
        text: template.text,
        provider: spoken.provider,
        model: spoken.model,
        audioRef: spoken.audioRef,
      },
    };
  }
}

/** Fake STT port returning one scripted transcript. Records calls so tests can assert no extra recognition happened. */
export class FakeSttPort implements SttPort {
  readonly calls: { readonly audioRef: string; readonly languageTag: string }[] = [];
  private readonly result: { provider: string; model: string; transcript: string; languageTag: string };

  constructor(result: { provider: string; model: string; transcript: string; languageTag: string }) {
    this.result = result;
  }

  transcribe(input: { readonly audioRef: string; readonly languageTag: string }): {
    provider: string;
    model: string;
    transcript: string;
    languageTag: string;
  } {
    this.calls.push({ ...input });
    return { ...this.result };
  }
}

/** Fake TTS port that records every text it was asked to speak and synthesises nothing. */
export class FakeTtsPort implements TtsPort {
  readonly spoken: { readonly text: string; readonly languageTag: string }[] = [];

  speak(input: { readonly text: string; readonly languageTag: string }): {
    provider: string;
    model: string;
    audioRef: string;
  } {
    this.spoken.push({ ...input });
    return { provider: "fake-tts", model: "fake-tts-v1", audioRef: `fake-audio-${this.spoken.length}` };
  }
}

/**
 * Demo script templates for the fake pipeline. These are intake prompts
 * only: they ask, they never advise. Production wording comes from
 * reviewed pack script templates supplied by the caller.
 */
export const FAKE_SCRIPT_TEMPLATES: readonly ScriptTemplate[] = [
  { id: "ask_onset", text: "Thank you. When did this start?" },
  { id: "ask_rest", text: "Thank you. Can you rest comfortably right now?" },
  { id: "emergency_prompt", text: "Please call 112 now, or go to the nearest hospital." },
];
