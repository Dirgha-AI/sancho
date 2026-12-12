import type { ApproveMirrorEvent } from "./approveMirror";

/**
 * ASR intent interface prep (inbox PR3 — no real ASR engine in this PR).
 *
 * A future speech-to-text engine implements `VoiceIntentProvider`; the
 * clinician approve flow only ever consumes **final** transcripts.
 * Non-final partials are ignored by construction (`transcribeFinal`
 * returns null), so a half-heard intent can never open — let alone
 * confirm — the approval mirror. Tests drive this with a scripted fake.
 */

export interface VoiceIntentProvider {
  transcribeOnce(): Promise<{ readonly text: string; readonly final: boolean }>;
}

/** Returns the trimmed final transcript, or null for non-final/empty results. */
export async function transcribeFinal(provider: VoiceIntentProvider): Promise<string | null> {
  const result = await provider.transcribeOnce();
  if (!result.final) return null;
  const text = result.text.trim();
  return text === "" ? null : text;
}

/** Builds the machine's `intentSpoken` event from a final transcript, or null when empty. */
export function intentEventFromText(
  text: string,
  base: { readonly caseId: string; readonly caseVersion: string },
  nowMs: number,
): Extract<ApproveMirrorEvent, { readonly type: "intentSpoken" }> | null {
  const spoken = text.trim();
  if (spoken === "") return null;
  return {
    type: "intentSpoken",
    intent: { caseId: base.caseId, caseVersion: base.caseVersion, actionLabel: spoken },
    nowMs,
  };
}

const CONFIRM_PHRASES: ReadonlySet<string> = new Set(["confirm", "confirm approval", "approve"]);

/** Builds the machine's voice `confirm` event when the final transcript is a confirm phrase. */
export function confirmEventFromText(
  text: string,
  nowMs: number,
): Extract<ApproveMirrorEvent, { readonly type: "confirm" }> | null {
  if (!CONFIRM_PHRASES.has(text.trim().toLowerCase())) return null;
  return { type: "confirm", via: "voice", nowMs };
}
