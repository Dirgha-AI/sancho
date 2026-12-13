import { CheckCircle, FileText, WarningCircle } from "@phosphor-icons/react";
import type { VisitSummary } from "./data/kamlaScript";

/**
 * VisitSummary-style recap of the scripted demo. Medicines are shown exactly
 * as "taken by the patient, as stated" — never as advice or a dose.
 */
export function VisitSummarySection({
  summary,
  isHindi,
}: {
  readonly summary: VisitSummary;
  readonly isHindi: boolean;
}): React.JSX.Element {
  const rows = [
    {
      id: "problem",
      label: isHindi ? "मुख्य समस्या" : "Presenting problem",
      value: summary.presentingProblem,
    },
    { id: "onset", label: isHindi ? "कब से" : "Onset", value: summary.onset },
    {
      id: "medicines",
      label: isHindi ? "मरीज़ ने जो दवा ली (उनके कहे अनुसार)" : "Medicines taken by the patient (as stated)",
      value: summary.medicinesTaken.join(" · "),
    },
    {
      id: "allergies",
      label: isHindi ? "एलर्जी (कही गई)" : "Allergies (as stated)",
      value: summary.allergies,
    },
    {
      id: "redflags",
      label: isHindi ? "चेतावनी संकेत जाँच" : "Red-flag check",
      value: summary.redFlags,
    },
  ].filter((row) => row.value !== "");

  return (
    <section
      data-testid="demo-v5-summary"
      aria-labelledby="demo-v5-summary-title"
      className="grid gap-4 rounded-2xl border border-border/30 bg-[var(--color-pastel-mint)] p-4 shadow-soft sm:p-5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-card px-3 py-1 font-mono text-[11px] font-semibold tracking-wider text-primary uppercase">
          <FileText size={14} weight="bold" aria-hidden="true" />
          {isHindi ? "डेमो सारांश" : "Synthetic summary"}
        </span>
        <span className="rounded-full border border-border/40 bg-card px-3 py-1 font-mono text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
          {isHindi ? "स्क्रिप्ट · रीप्ले" : "Scripted · replay"}
        </span>
      </div>

      <div className="grid gap-1">
        <h2 id="demo-v5-summary-title" className="font-display text-xl font-semibold">
          {isHindi ? "विज़िट सारांश" : "Visit summary"}
        </h2>
        <p className="text-sm leading-relaxed text-ink-muted">
          {isHindi
            ? "यह एक नकली डेमो है, असली मरीज़ नहीं। यह सारांश स्क्रिप्ट की बातों से बना है।"
            : "This is a synthetic demo, not a real patient. The summary is derived from the scripted turns."}
        </p>
      </div>

      <dl className="grid gap-3">
        {rows.map((row) => (
          <div key={row.id} className="grid gap-0.5">
            <dt className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
              {row.label}
            </dt>
            <dd className="break-words text-ink leading-relaxed">{row.value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-1 rounded-xl border border-border/30 bg-card p-3">
        <p className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-ink-muted uppercase">
          <WarningCircle size={14} weight="duotone" aria-hidden="true" />
          {isHindi ? "डॉक्टर के लिए नोट" : "Note for doctor"}
        </p>
        <p className="break-words text-sm leading-relaxed text-ink">{summary.noteForDoctor}</p>
      </div>

      <p className="flex items-start gap-2 text-xs leading-relaxed text-ink-muted">
        <CheckCircle size={14} weight="duotone" className="mt-0.5 shrink-0" aria-hidden="true" />
        <span>
          {isHindi
            ? "साँचो निदान या दवा नहीं बताता। यह डेमो केवल दिखाता है कि बातचीत से सारांश कैसे बनता है।"
            : "Sancho never diagnoses or prescribes. This demo only shows how a conversation becomes a summary."}
        </span>
      </p>
    </section>
  );
}
