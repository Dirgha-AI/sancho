import { Clock, NotePencil, User } from "@phosphor-icons/react";
import {
  deriveVisitSummary,
  KAMLA_PATIENT,
  KAMLA_SCRIPT,
  lineText,
} from "./data/kamlaScript";

/** Right-hand (desktop) companion column: patient card, played timeline, shared facts. */
export function CompanionPanel({
  isHindi,
  completed,
}: {
  readonly isHindi: boolean;
  readonly completed: number;
}): React.JSX.Element {
  const played = KAMLA_SCRIPT.slice(0, completed);
  const summary = deriveVisitSummary(played);
  const shared = [
    { id: "problem", label: isHindi ? "मुख्य समस्या" : "Presenting problem", value: summary.presentingProblem },
    { id: "onset", label: isHindi ? "कब से" : "Onset", value: summary.onset },
    { id: "medicines", label: isHindi ? "ली गई दवा" : "Medicine taken", value: summary.medicinesTaken.join(" · ") },
    { id: "allergies", label: isHindi ? "एलर्जी" : "Allergies", value: summary.allergies },
    { id: "redflags", label: isHindi ? "चेतावनी संकेत" : "Red flags", value: summary.redFlags },
  ].filter((item) => item.value !== "");

  return (
    <aside aria-label={isHindi ? "डेमो साथी" : "Demo companion"} className="grid content-start gap-4">
      <section className="grid gap-3 rounded-2xl border border-border/30 bg-card p-4 shadow-soft">
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="grid size-12 shrink-0 place-items-center rounded-full bg-[var(--color-pastel-mint)] font-display text-lg font-semibold text-primary"
          >
            KD
          </span>
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-semibold">{KAMLA_PATIENT.name}</p>
            <p className="text-sm text-ink-muted">
              {KAMLA_PATIENT.age} · {isHindi ? "बुखार, खाँसी, चक्कर" : "Fever, cough, dizziness"}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-border/40 bg-surface px-2.5 py-1 text-xs font-medium text-ink-muted">
            <User size={12} weight="duotone" aria-hidden="true" />
            {isHindi ? "नकली मरीज़" : "Synthetic patient"}
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-border/40 bg-surface px-2.5 py-1 text-xs font-medium text-ink-muted">
            <Clock size={12} weight="duotone" aria-hidden="true" />
            {isHindi ? "स्क्रिप्टेड डेमो" : "Scripted demo"}
          </span>
        </div>
      </section>

      <section className="grid gap-2 rounded-2xl border border-border/30 bg-card p-4 shadow-soft">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-display text-base font-semibold">
            {isHindi ? "विज़िट टाइमलाइन" : "Visit timeline"}
          </h2>
          <span className="font-mono text-xs text-ink-muted tabular-nums">
            {completed}/{KAMLA_SCRIPT.length}
          </span>
        </div>
        {played.length === 0 ? (
          <p className="text-sm leading-relaxed text-ink-muted">
            {isHindi
              ? "शुरू करने के लिए प्ले दबाएँ।"
              : "Press play to start the walkthrough."}
          </p>
        ) : (
          <ol className="grid gap-2">
            {played.map((line, index) => (
              <li key={line.id} className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${
                    line.role === "agent" ? "bg-primary" : "bg-ink-muted"
                  }`}
                />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-ink-muted">
                    {line.role === "agent" ? "Sancho" : "Kamla Devi"}
                    <span className="font-normal"> · {isHindi ? `पंक्ति ${index + 1}` : `line ${index + 1}`}</span>
                  </p>
                  <p className="line-clamp-2 text-sm leading-snug text-ink">
                    {lineText(line, isHindi)}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="grid gap-2 rounded-2xl border border-border/30 bg-card p-4 shadow-soft">
        <h2 className="flex items-center gap-1.5 font-display text-base font-semibold">
          <NotePencil size={16} weight="duotone" className="text-primary" aria-hidden="true" />
          {isHindi ? "आपने क्या बताया" : "What you shared"}
        </h2>
        {shared.length === 0 ? (
          <p className="text-sm leading-relaxed text-ink-muted">
            {isHindi ? "अभी कुछ दर्ज नहीं हुआ।" : "Nothing recorded yet."}
          </p>
        ) : (
          <dl className="grid gap-2">
            {shared.map((item) => (
              <div key={item.id} className="grid gap-0.5">
                <dt className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
                  {item.label}
                </dt>
                <dd className="break-words text-sm leading-snug">{item.value}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <p className="px-1 text-xs leading-relaxed text-ink-muted">
        {isHindi
          ? "नकली डेमो · कोई असली मरीज़ डेटा नहीं। साँचो निदान या दवा नहीं बताता।"
          : "Synthetic demo · no real patient data. Sancho never diagnoses or prescribes."}
      </p>
    </aside>
  );
}
