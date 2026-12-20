import { useState } from "react";
import { bundledRegistry, lookupLanguage } from "@sancho/core";
import { CONSENT_KINDS, makeConsent, mintedCloudProvider, type ConsentKind } from "./consent";
import { CATALOGS } from "../i18n/catalogs";
import { useCatalogReady } from "../i18n/useCatalog";
import { englishDraftText, resolveString } from "../i18n/resolve";
import { BigChoice } from "../ui/BigChoice";
import { Button } from "../ui/button";
import { Link } from "../ui/router";
import { routePath } from "../ui/routes";
import type { LocalStore } from "../store/local";

/** Plain words for each permission kind; internal kind values never reach the patient. */
const KIND_LABELS: Readonly<Record<ConsentKind, { readonly en: string; readonly hi: string }>> = {
  microphone: { en: "microphone", hi: "माइक्रोफ़ोन" },
  camera: { en: "camera", hi: "कैमरा" },
  cloud_processing: { en: "Sending to the clinic computer", hi: "क्लिनिक के कंप्यूटर को भेजना" },
};

export function ConsentScreen({
  language = "en",
  store,
  onDone,
}: {
  language?: string;
  store?: LocalStore;
  onDone: () => void;
}): React.JSX.Element {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<boolean[]>([]);
  const entry = lookupLanguage(bundledRegistry, language);
  useCatalogReady(entry.bcp47);
  const isHindi = entry.bcp47 === "hi" || entry.bcp47.startsWith("hi-");
  const resolvedIntro = resolveString("consent.intro", entry, bundledRegistry, CATALOGS, () => undefined);
  // Nothing is reviewed yet, so resolution returns no text: show the English
  // draft instead (the still-being-checked notice below labels it), never
  // an empty paragraph in front of a consent choice.
  const englishIntro = resolvedIntro.text === "" ? englishDraftText("consent.intro", CATALOGS) : undefined;
  const text = {
    ...resolvedIntro,
    text: resolvedIntro.text !== "" ? resolvedIntro.text : (englishIntro?.text ?? ""),
    draft: resolvedIntro.draft || englishIntro !== undefined,
  };
  const label = (key: string, fallback: string): string => {
    const resolved = resolveString(key, entry, bundledRegistry, CATALOGS, () => undefined);
    return resolved.text !== "" ? resolved.text : fallback;
  };
  const kinds = CONSENT_KINDS;
  const kind = kinds[step]!;
  const choose = async (yes: boolean) => {
    const next = [...answers, yes];
    setAnswers(next);
    if (store)
      await store.saveConsent(
        makeConsent(kind, yes, entry.bcp47, mintedCloudProvider(kind, import.meta.env.VITE_DEMO_MODE !== "false")),
      );
    if (step === kinds.length - 1) onDone();
    else setStep(step + 1);
  };
  return (
    <main lang={entry.bcp47} dir={entry.dir} className="mx-auto flex min-h-dvh max-w-xl flex-col gap-6 p-6">
      <h1 className="text-3xl font-semibold">Sancho</h1>
      <h2 className="text-2xl">{isHindi ? "शुरू करने से पहले" : "Before we begin"}</h2>
      {text.text !== "" ? <p>{text.text}</p> : null}
      {text.draft || text.notReviewed ? (
        <p className="text-sm">{isHindi ? "यह पाठ अभी जाँचा जा रहा है।" : "This text is still being checked."}</p>
      ) : null}
      <p>
        {isHindi
          ? `अनुमति ${step + 1} / ${kinds.length}: ${KIND_LABELS[kind].hi}`
          : `Permission ${step + 1} of ${kinds.length}: ${KIND_LABELS[kind].en}`}
      </p>
      <BigChoice
        labels={{
          yes: label("choice.yes", "Yes"),
          no: label("choice.no", "No"),
          unsure: label("choice.unsure", "Not sure"),
          repeat: label("choice.repeat", "Repeat"),
          stop: label("choice.stop", "Stop"),
        }}
        onChoose={(value) => void choose(value === "yes")}
      />
      <Button variant="outline" onClick={onDone}>
        {isHindi ? "केवल बटन इस्तेमाल करें" : "Use buttons only"}
      </Button>
      <Link href={routePath("privacy")} className="text-center text-sm font-medium text-primary underline-offset-4 hover:underline">
        {isHindi ? "गोपनीयता सूचना और आपके अधिकार" : "Privacy notice and your rights"}
      </Link>
    </main>
  );
}
