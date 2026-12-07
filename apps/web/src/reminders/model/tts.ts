import { type ApprovedInstruction, type CapabilityTier } from "@sancho/core";
import { apiUrl } from "../../net/api-url";
import type { ReminderStore } from "../store";
export function ttsKey(instructionId: string, languageTag: string): string { return `${instructionId}:${languageTag.toLowerCase()}`; }
export function shouldRequestTts(input: { tier: CapabilityTier; cloudConsentId: string | null; cached: boolean }): boolean { return input.tier === "full_voice" && input.cloudConsentId !== null && !input.cached; }
export async function fetchTtsOnce(deps: { store: ReminderStore; post: (path: string, body: unknown, signal: AbortSignal) => Promise<Response>; instruction: ApprovedInstruction; tier: CapabilityTier; cloudConsentId: string | null }): Promise<"cached" | "skipped" | "failed"> {
 const key = ttsKey(deps.instruction.prescriptionId, deps.instruction.patientLanguage); if (await deps.store.getTts(key)) return "cached"; if (!shouldRequestTts({ tier: deps.tier, cloudConsentId: deps.cloudConsentId, cached: false })) return "skipped";
 const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 15_000); try { const response = await deps.post(apiUrl("/v1/tts", {}), { consentId: deps.cloudConsentId, languageTag: deps.instruction.patientLanguage }, controller.signal); if (!response.ok) return "failed"; const bytes = new Uint8Array(await response.arrayBuffer()); await deps.store.putTts(key, bytes, response.headers.get("content-type") ?? "audio/mpeg"); return "cached"; } catch { return "failed"; } finally { clearTimeout(timer); }
}
