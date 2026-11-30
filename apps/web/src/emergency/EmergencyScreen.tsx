import { EMERGENCY_DIAL_TARGET } from "./ids";
import { Button } from "@/ui/button";
import { useStrings } from "@/i18n/useStrings";

export function EmergencyScreen({ reason, onBack }: { reason?: string; onBack: () => void }): React.JSX.Element {
  const { language, text } = useStrings();
  return (
    <section
      role="alert"
      aria-labelledby="emergency-title"
      lang={language.bcp47}
      dir={language.dir}
      className="mx-auto grid min-h-dvh max-w-xl content-center gap-6 p-6"
    >
      <h1 id="emergency-title" className="font-display text-3xl font-semibold">
        {text("emergency.title")}
      </h1>
      <p className="text-lg">{text("intake.emergency")}</p>
      {reason ? (
        <p className="text-sm text-muted-foreground">
          <strong>{text("emergency.reason")}:</strong> {reason}
        </p>
      ) : null}
      <a
        href={EMERGENCY_DIAL_TARGET}
        className="inline-flex min-h-16 items-center justify-center rounded-xl bg-red-700 px-6 text-2xl font-bold text-white"
      >
        {text("emergency.call")}
      </a>
      <Button type="button" variant="outline" className="min-h-14" onClick={onBack}>
        {text("emergency.back")}
      </Button>
    </section>
  );
}