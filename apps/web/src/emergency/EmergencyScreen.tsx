import { PhoneCall, Warning } from "@phosphor-icons/react";
import { EMERGENCY_DIAL_TARGET } from "./ids";
import { Button } from "@/ui/button";
import { useStrings } from "@/i18n/useStrings";

export function EmergencyScreen({ reason, onBack }: { reason?: string; onBack: () => void }): React.JSX.Element {
  const { language, text } = useStrings();
  return (
    <main>
      <section
        role="alert"
        aria-labelledby="emergency-title"
        lang={language.bcp47}
        dir={language.dir}
        className="mx-auto grid min-h-dvh max-w-xl content-center bg-canvas p-4 sm:p-6"
      >
        <div className="grid gap-5 rounded-3xl border-2 border-danger bg-canvas p-6 shadow-soft sm:p-8">
          <div className="flex items-center gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-2xl border border-danger/30 bg-danger/10 text-danger" aria-hidden="true">
              <Warning size={24} weight="duotone" />
            </span>
            <div>
              <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-danger">
                Offline Emergency Safety
              </p>
              <h1 id="emergency-title" className="font-display text-3xl font-semibold text-ink">
                {text("emergency.title")}
              </h1>
            </div>
          </div>
          <p className="text-lg leading-relaxed text-ink">{text("intake.emergency")}</p>
          {reason ? (
            <p className="rounded-2xl border border-border/25 bg-surface px-4 py-3 text-sm text-ink-muted">
              <strong className="text-ink">{text("emergency.reason")}:</strong> {reason}
            </p>
          ) : null}
          <a
            href={EMERGENCY_DIAL_TARGET}
            className="press inline-flex min-h-16 items-center justify-center gap-3 rounded-2xl bg-danger px-6 text-2xl font-bold text-canvas shadow-soft transition-opacity hover:opacity-95 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-danger/50"
          >
            <PhoneCall size={26} weight="duotone" aria-hidden="true" />
            <span>{text("emergency.call")}</span>
          </a>
          <Button type="button" variant="outline" className="min-h-14 rounded-2xl" onClick={onBack}>
            {text("emergency.back")}
          </Button>
        </div>
      </section>
    </main>
  );
}