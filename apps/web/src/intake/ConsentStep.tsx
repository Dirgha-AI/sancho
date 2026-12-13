import { Camera, CloudArrowUp, Microphone, ShieldCheck } from "@phosphor-icons/react";
import { useStrings } from "@/i18n/useStrings";
import { Button } from "@/ui/button";
import { InfoTip } from "@/ui/InfoTip";

export type ConsentKind = "microphone" | "camera" | "cloud";

const rows: ReadonlyArray<{
  kind: ConsentKind;
  icon: typeof Microphone;
  labelEn: string;
  labelHi: string;
  detailEn: string;
  detailHi: string;
}> = [
  {
    kind: "microphone",
    icon: Microphone,
    labelEn: "Microphone (speak answers)",
    labelHi: "माइक्रोफ़ोन (बोलकर जवाब दें)",
    detailEn: "Answer by voice instead of typing. Recordings stay on this phone unless you allow sending.",
    detailHi: "लिखने की जगह अपनी आवाज़ में बोलें। जब तक आप भेजने की अनुमति न दें, आवाज़ इसी फ़ोन पर रहती है।",
  },
  {
    kind: "camera",
    icon: Camera,
    labelEn: "Camera (medicine strip photo)",
    labelHi: "कैमरा (दवाई के पत्ते की फ़ोटो)",
    detailEn: "Snap a photo of your medicine strip or old slip so the doctor can verify exact names.",
    detailHi: "दवाई के पत्ते या पुरानी पर्ची की फ़ोटो लें ताकि डॉक्टर सही नाम देख सकें।",
  },
  {
    kind: "cloud",
    icon: CloudArrowUp,
    labelEn: "Send to doctor review",
    labelHi: "डॉक्टर की समीक्षा के लिए भेजें",
    detailEn: "Sends your brief to the clinic doctor queue. Keep off to save everything privately on this phone only.",
    detailHi: "आपका संक्षिप्त विवरण डॉक्टर के पास भेजता है। बंद रखने पर सब कुछ सिर्फ़ इसी फ़ोन पर सहेजा जाता है।",
  },
];

export function ConsentStep({
  consents,
  onToggle,
  onStart,
  onBack,
}: {
  consents: Record<ConsentKind, boolean>;
  onToggle: (kind: ConsentKind) => void;
  onStart: () => void;
  onBack: () => void;
}): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";

  return (
    <section className="mx-auto grid w-full max-w-2xl gap-6 px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))]" aria-labelledby="consent-title">
      <div className="grid gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck size={18} weight="duotone" className="text-primary" aria-hidden="true" />
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-primary">
            {isHindi ? "कदम 2 · आपकी अनुमति" : "Step 2 · Your Privacy Choices"}
          </p>
          <InfoTip
            label={isHindi ? "अनुमति की जानकारी" : "Why we ask"}
            body={
              isHindi
                ? "बिना आपकी 'हाँ' के कोई भी आवाज़ या फ़ोटो रिकॉर्ड नहीं होती। आप नीचे बिना माइक्रोफ़ोन के भी बड़े बटन से जवाब दे सकते हैं।"
                : "Nothing is recorded without your permission. You can also continue without the microphone using large tap buttons."
            }
          />
        </div>
        <h1 id="consent-title" className="text-balance font-display text-3xl font-semibold sm:text-4xl">
          {isHindi ? "शुरू करने से पहले आपकी अनुमति" : "Before we begin"}
        </h1>
        <p className="text-pretty text-muted-foreground">
          {isHindi
            ? "हर अनुमति आपकी अपनी पसंद है। आपके जवाब तब तक इसी फ़ोन पर रहते हैं जब तक आप भेजने की अनुमति न दें।"
            : "Each permission is your choice. Your answers stay on this phone unless you allow sending."}
        </p>
      </div>
      <ul className="grid gap-3">
        {rows.map((row) => {
          const Icon = row.icon;
          const allowed = consents[row.kind];
          const label = isHindi ? row.labelHi : row.labelEn;
          const detail = isHindi ? row.detailHi : row.detailEn;
          return (
            <li
              key={row.kind}
              className="grid grid-cols-[1fr_auto] items-center gap-4 rounded-xl border border-border bg-card px-5 py-4 shadow-soft"
            >
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
                  <Icon size={18} weight="duotone" />
                </span>
                <div className="grid min-w-0 gap-1">
                  <p className="font-display text-lg font-semibold">{label}</p>
                  <p className="text-pretty text-base leading-relaxed text-muted-foreground">{detail}</p>
                </div>
              </div>
              <Button
                type="button"
                variant={allowed ? "default" : "outline"}
                aria-pressed={allowed}
                aria-label={`${label} — ${allowed ? (isHindi ? "हाँ, अनुमति है" : "Allowed") : isHindi ? "अनुमति नहीं दी गई" : "Not allowed"}`}
                className="min-h-14 shrink-0 px-4"
                onClick={() => onToggle(row.kind)}
              >
                {allowed ? (isHindi ? "हाँ, अनुमति है" : "Allowed") : isHindi ? "अनुमति दें" : "Allow"}
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="grid gap-3">
        <Button type="button" className="min-h-14 w-full text-base" onClick={onStart}>
          {isHindi ? "सवाल शुरू करें" : "Start questions"}
        </Button>
        <p className="text-center text-sm text-muted-foreground">
          {isHindi ? "आप इन्हें कभी भी सेटिंग्स से बदल सकते हैं।" : "You can change these anytime in Settings."}
        </p>
        <Button type="button" variant="ghost" className="min-h-14 w-full text-base" onClick={onBack}>
          {isHindi ? "वापस" : "Back"}
        </Button>
      </div>
    </section>
  );
}
