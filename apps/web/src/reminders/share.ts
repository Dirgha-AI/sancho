export interface ShareInput { readonly medicineName: string; readonly strength: string; readonly instructionText: string; readonly reviewed: boolean; readonly nextDueLocal: string | null; }
export function buildShareText(input: ShareInput): string { return [`Medicine: ${input.medicineName}`, `Strength: ${input.strength}`, `Instruction: ${input.instructionText}`, ...(input.reviewed ? [] : ["Machine draft, not reviewed by a clinician"]), ...(input.nextDueLocal ? [`Next dose: ${input.nextDueLocal}`] : [])].join("\n"); }
export async function shareOrCopy(text: string, deps?: { share?: (data: { text: string }) => Promise<void>; copy?: (text: string) => Promise<void> }): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  const share = deps?.share ?? (typeof navigator !== "undefined" && navigator.share ? (data: { text: string }) => navigator.share(data) : undefined);
  const copy = deps?.copy ?? (typeof navigator !== "undefined" && navigator.clipboard ? (value: string) => navigator.clipboard.writeText(value) : undefined);
  if (share) { try { await share({ text }); return "shared"; } catch (error) { if (error instanceof DOMException && error.name === "AbortError") return "cancelled"; return "failed"; } }
  if (!copy) return "failed";
  try { await copy(text); return "copied"; } catch { return "failed"; }
}
