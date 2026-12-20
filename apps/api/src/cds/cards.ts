import type { RuleTrace } from "@sancho/core";

/** CDS Hooks card (v2 contract fields only). No patient data, transcript or medication text. */
export interface CdsCard {
  readonly uuid: string;
  readonly summary: string;
  readonly detail: string;
  readonly indicator: "info" | "warning" | "critical";
  readonly source: { readonly label: string };
}

/** Deterministic UUID derived from a trace fingerprint, so the same rule outcome has a stable card id. */
export function cardUuidFor(fingerprint: string): string {
  const hex = (fingerprint.startsWith("sha256:") ? fingerprint.slice(7) : fingerprint)
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "")
    .padEnd(32, "0")
    .slice(0, 32);
  const chars = hex.split("");
  chars[12] = "4";
  const variant = Number.parseInt(chars[16] ?? "0", 16);
  chars[16] = ((variant & 0x3) | 0x8).toString(16);
  const value = chars.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20, 32)}`;
}

/** Maps fired, card-emitting rule traces to CDS Hooks cards. Static rule copy and citation refs only. */
export function cardsForFiredTraces(traces: readonly RuleTrace[]): CdsCard[] {
  return traces
    .filter((trace) => trace.fired && trace.emitCard)
    .map((trace) => {
      const citations = trace.citations.map((citation) => `${citation.label} [${citation.ref}]`).join("; ");
      return {
        uuid: cardUuidFor(trace.traceFingerprint),
        summary: trace.title,
        detail: `${trace.description} Rule ${trace.ruleId}@${trace.ruleVersion}. Citations: ${citations}.`,
        indicator: trace.severity,
        source: { label: "Sancho" },
      };
    });
}
