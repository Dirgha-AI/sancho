import { Suspense, lazy, useEffect, useState } from "react";
import { bundledRegistry } from "@sancho/core";
import {
  ChatCircleText,
  DownloadSimple,
  Globe,
  ShieldCheck,
  Stethoscope,
  TextAa,
  Trash,
  Wrench,
} from "@phosphor-icons/react";
import { PhoneCall } from "../ui/glyph";
import { browserStorage, readLargeText, writeLargeText, applyTextSize } from "../i18n/prefs";
import { CATALOGS } from "../i18n/catalogs";
import { CHAT_SCREEN_LOCALES, chatListedLanguages } from "../i18n/resolve";
import { useCatalogsReady } from "../i18n/useCatalog";
import { setAppLanguage, useStrings } from "../i18n/useStrings";
import { Button } from "../ui/button";
import { InfoTip } from "../ui/InfoTip";
import { Link } from "../ui/router";
import { routePath } from "../ui/routes";
import type { CaseSummary, LocalStore } from "../store/local";
import type { ZipEntry } from "../export/zip";
import { googleCalendarEnabledFromBuildEnv } from "../appointments/googleCalendarFlag";
import { appendSharedDeviceAudit } from "../shared-device/audit";
import { readSharedDeviceState } from "../shared-device/session";

const TechnicalDetails = lazy(() => import("./TechnicalDetails").then((m) => ({ default: m.TechnicalDetails })));
// PR-6a dark gate: the Google section chunk is only ever loaded when the
// build flag is exactly "true"; unset/false leaves Settings untouched and
// the PR-2 quick-add/.ics paths as the only calendar integration.
const GOOGLE_CALENDAR_ENABLED = googleCalendarEnabledFromBuildEnv({
  VITE_GOOGLE_CALENDAR_ENABLED: import.meta.env.VITE_GOOGLE_CALENDAR_ENABLED,
});
const GoogleCalendarSection = lazy(() =>
  import("./GoogleCalendarSection").then((m) => ({ default: m.GoogleCalendarSection })),
);

const CONSENT_LABELS_EN: Record<string, string> = {
  microphone: "Microphone",
  camera: "Camera",
  cloud_processing: "Send summary to clinic",
};

const CONSENT_LABELS_HI: Record<string, string> = {
  microphone: "माइक्रोफ़ोन",
  camera: "कैमरा",
  cloud_processing: "क्लिनिक को सारांश भेजना",
};

export function SettingsScreen({ store }: { store?: LocalStore }) {
  const storage = browserStorage();
  const { language: activeLang } = useStrings();
  const isHindi = activeLang.bcp47 === "hi" || activeLang.bcp47 === "hi-Latn";
  const [localStore, setLocalStore] = useState<LocalStore | undefined>(store);
  const [caseCount, setCaseCount] = useState<number | null>(null);
  const [dataBusy, setDataBusy] = useState(false);
  const [dataMessage, setDataMessage] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [storeError, setStoreError] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);

  useEffect(() => {
    if (store) return;
    let alive = true;
    void import("../store/local")
      .then(({ openLocalStore }) => openLocalStore())
      .then((opened) => { if (alive) setLocalStore(opened); })
      .catch(() => { if (alive) setStoreError(true); });
    return () => { alive = false; };
  }, [store]);

  const activeStore = store ?? localStore;

  useEffect(() => {
    if (!activeStore) return;
    let alive = true;
    activeStore.listCases()
      .then((items) => { if (alive) setCaseCount(items.length); })
      .catch(() => { if (alive) setCaseCount(null); });
    return () => { alive = false; };
  }, [activeStore]);

  const exportEverything = async () => {
    if (!activeStore) return;
    setDataBusy(true); setDataMessage("");
    try {
      const cases: readonly CaseSummary[] = await activeStore.listCases();
      const consents = await activeStore.listConsents();
      const entries: ZipEntry[] = [{ name: "data.json", bytes: new TextEncoder().encode(JSON.stringify({ exportedAt: new Date().toISOString(), cases, consents }, null, 2)) }];
      const { downloadZip, exportCaseFiles } = await import("../export/export");
      for (const item of cases) {
        for (const entry of await exportCaseFiles(activeStore, item.id)) entries.push({ name: `cases/${item.id}/${entry.name}`, bytes: entry.bytes });
      }
      downloadZip(entries, `sancho-data-${new Date().toISOString().slice(0, 10)}.zip`);
      const device = readSharedDeviceState(storage);
      if (device !== null && !device.session.locked && device.session.activeSubjectId !== null) {
        appendSharedDeviceAudit(storage, {
          action: "subject_access",
          actorRef: device.session.activeSubjectId,
          atISO: new Date().toISOString(),
          metadata: { case_count: cases.length, exported: true },
        });
      }
      setDataMessage(
        isHindi
          ? `${cases.length} केस और ${consents.length} अनुमति रिकॉर्ड डाउनलोड हो गए।`
          : `Exported ${cases.length} case${cases.length === 1 ? "" : "s"} and ${consents.length} permission record${consents.length === 1 ? "" : "s"}.`,
      );
    } catch {
      setDataMessage(
        isHindi
          ? "डाउनलोड पूरा नहीं हो सका। आपका डेटा सुरक्षित है — फिर से कोशिश करें।"
          : "Export failed. Your data is unchanged; try again.",
      );
    } finally { setDataBusy(false); }
  };

  const deleteEverything = async () => {
    if (!activeStore) return;
    setDataBusy(true); setDataMessage("");
    try {
      // PR-6a: revoke the Google grant BEFORE the purge wipes the sealed
      // token rows (a failed revoke never blocks the local delete; the
      // success note then points at Google Account permissions instead).
      let revokeFailed = false;
      if (GOOGLE_CALENDAR_ENABLED) {
        try {
          const google = await import("../appointments/googleCalendar");
          const googleVault = await google.openGoogleCalendarVault();
          revokeFailed = !(await google.revokeStoredGoogleTokens(googleVault)).ok;
        } catch {
          revokeFailed = false;
        }
      }
      await activeStore.deleteEverything();
      const deviceBeforeWipe = readSharedDeviceState(storage);
      if (deviceBeforeWipe !== null && deviceBeforeWipe.session.activeSubjectId !== null) {
        appendSharedDeviceAudit(storage, {
          action: "subject_wiped",
          actorRef: deviceBeforeWipe.session.activeSubjectId,
          atISO: new Date().toISOString(),
          metadata: { case_count: caseCount ?? 0, completed: true },
        });
      }
      // X21: delete-all clears every Dexie table (chatThreads included) and
      // deletes the database; also scrub any never-migrated legacy plaintext
      // chat keys so deleted threads cannot resurrect on the next mount.
      try {
        const { scrubLegacyChatStorage } = await import("../consult/threads");
        scrubLegacyChatStorage(storage);
      } catch {
        // The sealed store is already gone; legacy keys are inert leftovers.
      }
      setCaseCount(0); setConsents([]);
      setDataMessage(
        (isHindi ? "इस फ़ोन से सारा डेटा हटा दिया गया।" : "All data on this device was deleted.") +
          (revokeFailed
            ? isHindi
              ? " Google से संपर्क नहीं हो सका — अपने Google Account की अनुमतियों में साँचो की पहुँच हटा दें।"
              : " Google could not be reached to remove Sancho's access — please remove it in your Google Account permissions."
            : ""),
      );
    } catch {
      setDataMessage(isHindi ? "डेटा हट नहीं सका। कुछ भी बदला नहीं है।" : "Delete failed. Nothing was removed; try again.");
    } finally { setDataBusy(false); setConfirmDelete(false); }
  };

  const [large, setLarge] = useState(() => readLargeText(storage));
  const [language, setLanguage] = useState(() => storage?.getItem("vc.lang") ?? "en");
  const [consents, setConsents] = useState<readonly { kind: string; granted: boolean }[]>([]);

  useEffect(() => {
    setLanguage(activeLang.bcp47);
  }, [activeLang.bcp47]);

  useEffect(() => {
    if (!activeStore) return;
    void activeStore.listConsents()
      .then((items) => setConsents(items.map((x) => ({ kind: x.kind, granted: x.granted }))))
      .catch(() => setConsents([]));
  }, [activeStore]);

  const toggle = () => {
    const next = !large;
    setLarge(next);
    writeLargeText(storage, next);
    applyTextSize(document.documentElement, next);
  };

  const consentLabels = isHindi ? CONSENT_LABELS_HI : CONSENT_LABELS_EN;

  // Only languages with complete real chat copy are offered for chat; a
  // language already stored on this device stays selectable so its choice
  // is never silently discarded or shown blank. The chat catalogs are lazy,
  // so the list fills in once their chunks are loaded.
  const chatCatalogsReady = useCatalogsReady(CHAT_SCREEN_LOCALES);
  const listedLanguages = chatCatalogsReady ? chatListedLanguages(bundledRegistry, CATALOGS) : [];
  const currentLanguageEntry = bundledRegistry.find((x) => x.bcp47 === language);
  const languageOptions =
    currentLanguageEntry !== undefined &&
    !listedLanguages.some((x) => x.bcp47 === currentLanguageEntry.bcp47)
      ? [...listedLanguages, currentLanguageEntry]
      : listedLanguages;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-7 p-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">{isHindi ? "सेटिंग्स · Settings" : "Settings"}</h1>
        <InfoTip
          label={isHindi ? "सेटिंग्स सहायता" : "Settings help"}
          body={
            isHindi
              ? "यहाँ आप भाषा, अक्षर का आकार, माइक/कैमरा अनुमति और अपना डेटा कभी भी बदल या मिटा सकते हैं।"
              : "Change language, text size, microphone/camera permissions, or download and delete all data stored on this phone."
          }
        />
      </div>

      <section aria-labelledby="preferences-heading" className="grid grid-cols-1 gap-5 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe size={20} weight="duotone" className="text-primary" aria-hidden="true" />
            <h2 id="preferences-heading" className="text-xl font-semibold">
              {isHindi ? "पसंद · Preferences" : "Preferences"}
            </h2>
          </div>
          <InfoTip
            label={isHindi ? "भाषा और अक्षर" : "Language and text size"}
            body={
              isHindi
                ? "हिन्दी या अंग्रेज़ी चुनते ही पूरा ऐप उसी भाषा में बदल जाता है।"
                : "Switching language updates buttons, health questions, and guidance across the entire app."
            }
          />
        </div>

        <label className="flex flex-wrap items-center justify-between gap-4 text-base font-medium">
          <span>{isHindi ? "भाषा चुनें (Language)" : "Language"}</span>
          <select
            value={language}
            onChange={(e) => {
              setLanguage(e.target.value);
              void setAppLanguage(e.target.value);
            }}
            className="min-h-12 min-w-0 max-w-full rounded-lg border border-input bg-background px-3 text-base"
          >
            {languageOptions.map((x) => <option key={x.bcp47} value={x.bcp47}>{x.nativeName} · {x.englishName}</option>)}
          </select>
        </label>

        <Button variant="outline" onClick={toggle} className="w-full max-w-full shrink justify-start gap-2">
          <TextAa size={18} weight="duotone" aria-hidden="true" />
          <span>
            {large
              ? isHindi ? "सामान्य अक्षर इस्तेमाल करें" : "Use regular text"
              : isHindi ? "बड़े और साफ़ अक्षर इस्तेमाल करें" : "Use large text"}
          </span>
        </Button>
      </section>

      <section aria-labelledby="consent-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck size={20} weight="duotone" className="text-primary" aria-hidden="true" />
            <h2 id="consent-heading" className="text-xl font-semibold">
              {isHindi ? "अनुमतियाँ (Permissions)" : "Permissions"}
            </h2>
          </div>
          <InfoTip
            label={isHindi ? "अनुमतियों की जानकारी" : "About permissions"}
            body={
              isHindi
                ? "माइक, कैमरा या डॉक्टर को सारांश भेजने से पहले हम आपकी साफ़ हाँ लेते हैं।"
                : "Sancho never records voice or captures photos until you explicitly tap Allow."
            }
          />
        </div>
        <p className="text-sm text-muted-foreground">
          {isHindi
            ? "माइक्रोफ़ोन, कैमरा या क्लिनिक को सारांश भेजने से पहले हमेशा आपकी अनुमति ली जाती है।"
            : "We ask before using the microphone, camera, or sending summaries to a clinic."}
        </p>
        {consents.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {isHindi ? "अभी तक कोई अनुमति नहीं ली गई है।" : "No permissions have been requested yet."}
          </p>
        ) : (
          <ul className="grid gap-2">
            {consents.map((x) => (
              <li key={x.kind} className="flex items-center justify-between gap-4 text-sm">
                <span>{consentLabels[x.kind] ?? x.kind}</span>
                <span className="font-medium text-muted-foreground">
                  {x.granted ? (isHindi ? "मंज़ूर" : "Allowed") : (isHindi ? "मंज़ूर नहीं" : "Not allowed")}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          <Link href={routePath("consent")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            {isHindi ? "अनुमतियाँ देखें या बदलें" : "Review permissions"}
          </Link>
          <Link href={routePath("privacy")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            {isHindi ? "गोपनीयता सूचना" : "Privacy notice, rights and DPO"}
          </Link>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          <Link href={routePath("device")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            {isHindi ? "साझा फ़ोन" : "Shared phone"}
          </Link>
          <Link href={routePath("family")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            {isHindi ? "परिवार" : "Family"}
          </Link>
          <Link href={routePath("share")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            {isHindi ? "साझा करना" : "Sharing"}
          </Link>
          <Link href={routePath("contribute")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
            {isHindi ? "योगदान" : "Contribute"}
          </Link>
        </div>
      </section>

      {GOOGLE_CALENDAR_ENABLED ? (
        <Suspense fallback={null}>
          <GoogleCalendarSection />
        </Suspense>
      ) : null}

      <section aria-labelledby="data-heading" className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <div className="flex items-center justify-between gap-2">
          <h2 id="data-heading" className="text-xl font-semibold">
            {isHindi ? "आपका डेटा (Your data)" : "Your data"}
          </h2>
          <InfoTip
            label={isHindi ? "डेटा गोपनीयता" : "How your data is stored"}
            body={
              isHindi
                ? "आपकी सभी आवाज़ रिकॉर्डिंग और केस केवल आपके फ़ोन में सुरक्षित रहते हैं। आप इन्हें कभी भी डाउनलोड या पूरी तरह मिटा सकते हैं।"
                : "Cases and recordings stay encrypted on this phone. You can download a copy or erase everything in one tap."
            }
          />
        </div>
        <p role={storeError ? "alert" : undefined} className="text-sm text-muted-foreground">
          {storeError
            ? (isHindi
                ? "यह ब्राउज़र एन्क्रिप्टेड स्टोरेज नहीं खोल सका — इसके लिए HTTPS चाहिए। आपका पहले से सहेजा डेटा सुरक्षित है।"
                : "This browser cannot open encrypted storage — it needs an HTTPS address — so export and delete are off. Nothing already saved was touched.")
            : caseCount === null
              ? (isHindi ? "सहेजे गए केस आपके फ़ोन पर एन्क्रिप्टेड रूप में रहते हैं।" : "Saved cases live on this device, encrypted at rest.")
              : isHindi
                ? `इस फ़ोन पर ${caseCount} सहेजा गया केस एन्क्रिप्टेड है।`
                : `${caseCount} saved case${caseCount === 1 ? "" : "s"} on this device, encrypted at rest.`}{" "}
          {storeError ? null : (isHindi ? "साँचो आपकी अनुमति के बिना इन्हें कहीं नहीं भेजता।" : "Sancho never uploads them without your consent.")}
        </p>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={() => void exportEverything()} disabled={dataBusy || !activeStore} className="gap-2">
            <DownloadSimple size={18} weight="duotone" aria-hidden="true" />
            <span>{dataBusy ? (isHindi ? "काम हो रहा है…" : "Working…") : (isHindi ? "मेरा डेटा डाउनलोड करें" : "Export my data")}</span>
          </Button>
          {confirmDelete ? (
            <>
              <Button variant="destructive" onClick={() => void deleteEverything()} disabled={dataBusy}>
                {isHindi ? "हाँ, सब कुछ मिटा दें" : "Yes, delete everything"}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmDelete(false)} disabled={dataBusy}>
                {isHindi ? "रद्द करें" : "Cancel"}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirmDelete(true)} disabled={!activeStore} className="gap-2">
              <Trash size={18} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "सारा डेटा मिटाएँ" : "Delete all data"}</span>
            </Button>
          )}
        </div>
        {confirmDelete && !dataBusy ? (
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">
            {isHindi
              ? "इससे इस फ़ोन पर सहेजे गए सभी केस, रिकॉर्डिंग और अनुमति रिकॉर्ड हमेशा के लिए हट जाएंगे।"
              : "This removes every saved case, recording and permission record on this device. It cannot be undone."}
          </p>
        ) : null}
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{dataMessage}</p>
      </section>

      <section aria-labelledby="help-heading" className="rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="help-heading" className="text-xl font-semibold">
          {isHindi ? "मदद और सहायता" : "Help and support"}
        </h2>
        <ul className="mt-3 divide-y divide-border">
          <li className="grid gap-2 py-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
            <span className="text-sm leading-snug">
              {isHindi ? "आपातकाल — सीने में दर्द, साँस की तकलीफ़ या भारी रक्तस्राव" : "Emergency — chest pain, breathing trouble, heavy bleeding"}
            </span>
            <a href="tel:112" className="inline-flex min-h-12 items-center gap-2 rounded-lg bg-danger px-4 font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger focus-visible:ring-offset-2 dark:text-[#191612]">
              <PhoneCall size={18} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "112 पर कॉल करें" : "Call 112"}</span>
            </a>
          </li>
          <li className="grid gap-2 py-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
            <span className="text-sm leading-snug">
              {isHindi ? "डॉक्टर के लिए — डेमो समीक्षा कतार देखें" : "For clinicians — review the demo queue"}
            </span>
            <Link href={routePath("clinician")} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline">
              <Stethoscope size={16} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "डॉक्टर कतार खोलें" : "Open clinician view"}</span>
            </Link>
          </li>
          <li className="grid gap-2 py-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
            <span className="text-sm leading-snug">
              {isHindi ? "लक्षण के बारे में साँचो से बातचीत करें" : "Talk to Sancho about a symptom"}
            </span>
            <Link href={routePath("consult")} className="inline-flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline">
              <ChatCircleText size={16} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "बातचीत शुरू करें" : "Start a consult"}</span>
            </Link>
          </li>
          <li className="grid gap-2 py-3 sm:flex sm:items-center sm:justify-between sm:gap-4">
            <span className="text-sm leading-snug">
              {isHindi ? "आपातकालीन सहायता स्क्रीन देखें" : "See what the emergency screen does"}
            </span>
            <Link href={routePath("emergency")} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
              {isHindi ? "आपातकालीन मदद" : "Emergency help"}
            </Link>
          </li>
        </ul>
      </section>

      <section aria-labelledby="legal-heading" className="flex flex-col gap-4">
        <h2 id="legal-heading" className="text-xl font-semibold">
          {isHindi ? "साँचो के बारे में" : "About Sancho"}
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {isHindi
            ? "साँचो एक स्वास्थ्य सहायक है, डॉक्टर नहीं। यह आपकी अपनी भाषा में परेशानी सुनकर डॉक्टर के लिए साफ़ सारांश तैयार करता है। यह कभी निदान नहीं करता और न ही दवाई लिखता है। आपातकाल में 112 पर कॉल करें।"
            : "Sancho is a triage assistant, not a doctor. It helps you describe a problem in your own language and gets a clinician to check it. It never diagnoses and never prescribes. In an emergency, call 112."}
        </p>
        <section className="rounded-xl border border-border p-4">
          <h3 className="font-medium">{isHindi ? "चिकित्सीय अस्वीकरण" : "Clinical disclaimer"}</h3>
          <p className="pt-2 text-sm leading-relaxed text-muted-foreground">
            {isHindi
              ? "यहाँ दिखने वाले सारांश केवल डॉक्टर की जाँच के लिए शुरुआती मसौदा हैं। यदि तबीयत गंभीर लगे, तो तुरंत नज़दीकी अस्पताल या डॉक्टर से मिलें।"
              : "Answers are drafts for a clinician to review. Every recommendation shows where it came from and is marked as reviewed or unreviewed. Do not delay care because an answer here looked reassuring."}
          </p>
        </section>
      </section>

      <details
        className="rounded-xl border border-border bg-card p-4"
        onToggle={(event) => {
          if (event.currentTarget.open) setShowTechnical(true);
        }}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-base font-medium text-ink">
          <span className="inline-flex items-center gap-2">
            <Wrench size={18} weight="duotone" className="text-primary" aria-hidden="true" />
            <span>{isHindi ? "तकनीकी जानकारी (क्लिनिक स्टाफ़ व परीक्षण के लिए)" : "Technical details (for clinic staff & diagnostics)"}</span>
          </span>
          <span className="text-xs text-muted-foreground">{isHindi ? "खोलें" : "Show"}</span>
        </summary>
        {showTechnical ? (
          <Suspense fallback={<p className="pt-4 text-sm text-muted-foreground">Loading…</p>}>
            <TechnicalDetails language={language} />
          </Suspense>
        ) : null}
      </details>
    </main>
  );
}
