import { bundledRegistry, type LanguageEntry } from "@sancho/core";
import { ChatText, Globe, Microphone, SpeakerHigh } from "@phosphor-icons/react";
import { useStrings } from "@/i18n/useStrings";
import { InfoTip } from "@/ui/InfoTip";

function humanCapability(tier: LanguageEntry["tier"], isHindi: boolean): { readonly label: string; readonly kind: "voice" | "text" } {
  switch (tier) {
    case "full_voice":
      return {
        label: isHindi ? "बोलें और सुनें (आवाज़ सहायता)" : "Speak & listen by voice",
        kind: "voice",
      };
    case "voice_no_tts":
      return {
        label: isHindi ? "बोलकर जवाब दें · लिखित सवाल" : "Speak answers · read questions",
        kind: "voice",
      };
    case "transcribe_only":
      return {
        label: isHindi ? "बोली से लिखकर सहेजें" : "Voice to text capture",
        kind: "voice",
      };
    case "record_only":
      return {
        label: isHindi ? "आवाज़ सुरक्षित सहेजें" : "Voice recorded for clinician",
        kind: "voice",
      };
    case "text_only":
      return {
        label: isHindi ? "लिखकर या बटन से" : "Text & tap buttons",
        kind: "text",
      };
    default:
      return {
        label: isHindi ? "ऑडियो रिकॉर्डिंग" : "Audio recording",
        kind: "voice",
      };
  }
}

export function LanguagePicker({ onChoose }: { onChoose: (language: LanguageEntry) => void }): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";

  const priority = new Map<string, number>([
    ["hi", 0],
    ["en", 1],
    ["hi-Latn", 2],
    ["ta", 3],
    ["ar", 4],
  ]);
  const entries = [...bundledRegistry].sort((a, b) => (priority.get(a.bcp47) ?? 99) - (priority.get(b.bcp47) ?? 99));

  const notListed: LanguageEntry = {
    bcp47: "und",
    iso6393: "und",
    script: "Zzzz",
    dir: "ltr",
    nativeName: isHindi ? "अन्य भाषा (सिर्फ़ आवाज़ रिकॉर्डिंग)" : "Other language (voice recording)",
    englishName: "Other language",
    tier: "record_only",
    review: { consent: "missing", redFlags: "missing", medicineInstructions: "missing", tts: "missing" },
  };

  return (
    <section className="mx-auto grid w-full max-w-3xl gap-6 px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))]" aria-labelledby="language-title">
      <div className="grid gap-2 text-center">
        <div className="flex items-center justify-center gap-2">
          <Globe size={18} weight="duotone" className="text-primary" aria-hidden="true" />
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-primary">
            {isHindi ? "कदम 1 · भाषा चुनें" : "Step 1 · Choose Language"}
          </p>
          <InfoTip
            label={isHindi ? "भाषा सहायता" : "Language help"}
            body={
              isHindi
                ? "हिन्दी या अंग्रेज़ी चुनें। अगर आपकी बोली सूची में नहीं है, तो आप नीचे 'मेरी भाषा सूची में नहीं है' चुनकर सीधे बोल सकते हैं।"
                : "Pick Hindi, English, or another listed language. If your dialect isn't listed, tap the button below to record voice safely."
            }
          />
        </div>
        <h1 id="language-title" className="text-balance text-3xl font-semibold sm:text-4xl">
          {isHindi ? "आप किस भाषा में बात करना चाहेंगे?" : "Choose your language"}
        </h1>
        <p className="text-pretty text-muted-foreground">
          {isHindi
            ? "साँचो आपसे इसी भाषा में आसान सवाल पूछेगा और आपकी बात डॉक्टर तक पहुँचाएगा।"
            : "Sancho asks questions in the language you choose and keeps your original words for your doctor."}
        </p>
      </div>
      <div role="group" className="grid gap-3 sm:grid-cols-2">
        {entries.map((entry) => {
          const cap = humanCapability(entry.tier, isHindi);
          const featured = entry.bcp47 === "hi" || entry.bcp47 === "en";
          return (
            <button
              key={entry.bcp47}
              type="button"
              onClick={() => onChoose(entry)}
              className={`card-lift press flex min-h-16 items-center justify-between gap-3 rounded-xl border bg-card px-5 py-4 text-start shadow-soft hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${
                featured ? "border-primary/40" : "border-border"
              }`}
            >
              <span className="grid min-w-0">
                <span lang={entry.bcp47} className="truncate font-display text-xl font-semibold">
                  {entry.nativeName}
                </span>
                <span className="truncate text-sm text-muted-foreground">{entry.englishName}</span>
                <span className="mt-1 flex items-center gap-1.5 text-sm text-primary">
                  {cap.kind === "voice" ? (
                    <SpeakerHigh size={14} weight="duotone" aria-hidden="true" />
                  ) : (
                    <ChatText size={14} weight="duotone" aria-hidden="true" />
                  )}
                  <span>{cap.label}</span>
                </span>
              </span>
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
                {cap.kind === "voice" ? <Microphone size={18} weight="duotone" /> : <ChatText size={18} weight="duotone" />}
              </span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        onClick={() => onChoose(notListed)}
        className="press mx-auto inline-flex min-h-14 w-full items-center justify-center rounded-lg border border-dashed border-border px-5 text-base font-medium text-muted-foreground hover:bg-muted sm:w-fit"
      >
        {isHindi ? "मेरी भाषा सूची में नहीं है (सीधे बोलें)" : "My language is not listed (voice recording)"}
      </button>
    </section>
  );
}