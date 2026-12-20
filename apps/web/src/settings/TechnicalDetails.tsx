import { useEffect, useMemo, useState } from "react";
import { apiPath, CapabilitiesResponseSchema, type CapabilitiesResponse } from "@sancho/core";
import {
  createBrowserSpeechPackStore,
  downloadSpeechPack,
  getSpeechPackStatus,
  removeSpeechPack,
  SPEECH_PACKS,
  type SpeechPack,
  type SpeechPackInstallState,
  type SpeechPackStatus,
} from "../models/speech-packs";
import { SanchoAlarms, type NativeAlarmReadiness } from "../native/SanchoAlarms";
import { SanchoAudio, type NativeAudioReadiness } from "../native/SanchoAudio";
import { SanchoVault, type NativeVaultReadiness } from "../native/SanchoVault";
import { formatBytes, readDiagnostics, type Diagnostics } from "../pwa/diagnostics";
import { requestPersistence } from "../store/persist";
import { Button } from "../ui/button";

type ProviderRoute = CapabilitiesResponse["supportedLanguages"][number]["capabilities"][number];
type CapabilityStatus = "checking" | "available" | "unavailable";
type PermissionState = "checking" | Diagnostics["persistentStorage"];

/** Plain words for internal capability codes; raw codes never reach the patient. */
const CAPABILITY_LABELS: Readonly<Record<ProviderRoute, { readonly en: string; readonly hi: string }>> = {
  asr: { en: "speech to text", hi: "आवाज़ को लिखना" },
  translate: { en: "translation", hi: "अनुवाद" },
  tts: { en: "text to speech", hi: "लिखा हुआ बोलना" },
  ocr: { en: "reading photos", hi: "फ़ोटो पढ़ना" },
  extract: { en: "picking key details", hi: "ज़रूरी जानकारी निकालना" },
  lid: { en: "language detection", hi: "भाषा पहचानना" },
};

/** Plain words for pack install states; snake_case values never reach the patient. */
const PACK_STATE_LABELS: Readonly<Record<SpeechPackInstallState, { readonly en: string; readonly hi: string }>> = {
  not_installed: { en: "Not downloaded yet", hi: "अभी डाउनलोड नहीं हुआ" },
  downloading: { en: "Downloading", hi: "डाउनलोड हो रहा है" },
  installed: { en: "Downloaded and checked", hi: "डाउनलोड और जाँच हो गया" },
  removing: { en: "Being removed", hi: "हटाया जा रहा है" },
  failed: { en: "Download did not work", hi: "डाउनलोड नहीं हो पाया" },
};

function upsertPackStatus(current: readonly SpeechPackStatus[], next: SpeechPackStatus): readonly SpeechPackStatus[] {
  return [...current.filter((state) => state.packId !== next.packId), next];
}

function permissionStateLabel(value: PermissionState, isHindi: boolean): string {
  switch (value) {
    case "granted":
      return isHindi ? "इस फ़ोन में सहेजा गया" : "Saved on this phone";
    case "denied":
      return isHindi ? "स्थायी रूप से नहीं सहेजा गया" : "Not saved permanently";
    case "unsupported":
      return isHindi ? "यहाँ उपलब्ध नहीं" : "Not supported here";
    default:
      return isHindi ? "जाँच रहे हैं…" : "Checking…";
  }
}

/** Plain words for permission-support enums ("supported" / "unsupported" / "checking"). */
function supportLabel(value: string | undefined, isHindi: boolean): string {
  if (value === "supported") return isHindi ? "उपलब्ध है" : "Available";
  if (value === "unsupported") return isHindi ? "उपलब्ध नहीं है" : "Not available";
  return isHindi ? "जाँच रहे हैं…" : "Checking…";
}

export function TechnicalDetails({ language }: { readonly language: string }): React.JSX.Element {
  const isHindi = language === "hi" || language.startsWith("hi-");
  const t = (en: string, hi: string): string => (isHindi ? hi : en);
  const packStore = useMemo(() => createBrowserSpeechPackStore(), []);
  const [persist, setPersist] = useState<PermissionState>("checking");
  const [diagnostics, setDiagnostics] = useState<Diagnostics>();
  const [packStates, setPackStates] = useState<readonly SpeechPackStatus[]>(() =>
    SPEECH_PACKS.map((pack) => ({ packId: pack.id, state: "not_installed", updatedAt: new Date(0).toISOString() })),
  );
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(null);
  const [capabilityStatus, setCapabilityStatus] = useState<CapabilityStatus>("checking");
  const [audioReadiness, setAudioReadiness] = useState<NativeAudioReadiness>();
  const [alarmReadiness, setAlarmReadiness] = useState<NativeAlarmReadiness>();
  const [vaultReadiness, setVaultReadiness] = useState<NativeVaultReadiness>();

  const capabilityStatusLabel =
    capabilityStatus === "available"
      ? t("Connected", "जुड़ा हुआ है")
      : capabilityStatus === "unavailable"
        ? t("Not connected right now", "अभी जुड़ा नहीं है")
        : t("Checking…", "जाँच रहे हैं…");

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    void requestPersistence().then(setPersist);
    void readDiagnostics().then(setDiagnostics);
    void Promise.all(SPEECH_PACKS.map((pack) => getSpeechPackStatus(pack.id, packStore))).then((statuses) => {
      if (alive) setPackStates(statuses);
    });
    void fetch(apiPath("/v1/capabilities", {}), { headers: { accept: "application/json" }, signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("capabilities_unavailable");
        const parsed = CapabilitiesResponseSchema.safeParse(await response.json());
        if (!parsed.success) throw new Error("invalid_capabilities");
        if (alive) {
          setCapabilities(parsed.data);
          setCapabilityStatus("available");
        }
      })
      .catch(() => {
        if (alive) {
          setCapabilities(null);
          setCapabilityStatus("unavailable");
        }
      });
    void Promise.all([SanchoAudio.readiness(), SanchoAlarms.readiness(), SanchoVault.readiness()])
      .then(([audio, alarms, vault]) => {
        if (alive) {
          setAudioReadiness(audio);
          setAlarmReadiness(alarms);
          setVaultReadiness(vault);
        }
      })
      .catch(() => undefined);
    const refresh = () => void readDiagnostics().then(setDiagnostics);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    return () => {
      alive = false;
      controller.abort();
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    };
  }, [packStore]);

  const changePack = async (pack: SpeechPack, action: "install" | "remove") => {
    if (action === "install") {
      setPackStates((current) =>
        upsertPackStatus(current, { packId: pack.id, state: "downloading", updatedAt: new Date().toISOString() }),
      );
      await downloadSpeechPack(pack, { store: packStore });
      const status = await getSpeechPackStatus(pack.id, packStore);
      setPackStates((current) => upsertPackStatus(current, status));
      return;
    }
    const status = await removeSpeechPack(pack.id, { store: packStore });
    setPackStates((current) => upsertPackStatus(current, status));
  };

  return (
    <div className="grid gap-6 pt-5">
      <section aria-labelledby="model-heading" className="grid gap-3">
        <h2 id="model-heading" className="font-semibold">{t("Speech packs on this phone", "इस फ़ोन पर आवाज़ पैक")}</h2>
        <p className="text-sm text-muted-foreground">
          {t(
            "Optional offline speech packs. Audio recording continues to work even without model packs.",
            "वैकल्पिक ऑफ़लाइन आवाज़ पैक। पैक न होने पर भी रिकॉर्डिंग चलती रहती है।",
          )}
        </p>
        {SPEECH_PACKS.map((pack) => {
          const state = packStates.find((item) => item.packId === pack.id)?.state ?? "not_installed";
          const supported = pack.languages.includes(language) || pack.languages.includes(language.split("-")[0] ?? "");
          return (
            <article key={pack.id} className="grid gap-2 rounded border border-border p-3">
              <h3 className="font-medium">{pack.name}</h3>
              <p className="text-sm">
                {t("Language", "भाषा")}:{" "}
                {supported
                  ? language
                  : t("Recording only (no speech pack for this language)", "केवल रिकॉर्डिंग (इस भाषा के लिए आवाज़ पैक नहीं है)")}
              </p>
              <p className="text-sm">
                {t("Size", "आकार")}: {formatBytes(pack.sizeBytes)} · {t("Licence", "लाइसेंस")}: {pack.licence}
              </p>
              <p role="status" className="text-sm">
                {t("Status", "स्थिति")}: {isHindi ? PACK_STATE_LABELS[state].hi : PACK_STATE_LABELS[state].en}
              </p>
              <div className="flex gap-2">
                {state === "installed" || state === "removing" ? (
                  <Button type="button" variant="outline" onClick={() => void changePack(pack, "remove")}>
                    {t("Remove pack", "पैक हटाएँ")}
                  </Button>
                ) : (
                  <Button type="button" onClick={() => void changePack(pack, "install")} disabled={state === "downloading"}>
                    {t("Download the offline language pack", "ऑफ़लाइन भाषा पैक डाउनलोड करें")}
                  </Button>
                )}
              </div>
            </article>
          );
        })}
      </section>

      <section aria-labelledby="capabilities-heading" className="grid gap-3">
        <h2 id="capabilities-heading" className="font-semibold">{t("Clinic connection", "क्लिनिक कनेक्शन")}</h2>
        <p role="status" className="text-sm">
          {t("Clinic connection", "क्लिनिक कनेक्शन")}: {capabilityStatusLabel}
        </p>
        {capabilities ? (
          <ul className="grid gap-2">
            {capabilities.supportedLanguages.map((item) => (
              <li key={item.bcp47} className="rounded border border-border p-3 text-sm">
                <strong lang={item.bcp47}>{item.bcp47}</strong> ·{" "}
                {item.capabilities.map((code) => (isHindi ? CAPABILITY_LABELS[code].hi : CAPABILITY_LABELS[code].en)).join(", ")}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby="native-heading" className="grid gap-3">
        <h2 id="native-heading" className="font-semibold">{t("This phone", "यह फ़ोन")}</h2>
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="font-medium">{t("Microphone recording", "माइक्रोफ़ोन रिकॉर्डिंग")}</dt>
            <dd>{audioReadiness?.foregroundAudio ? t("Ready", "तैयार है") : t("Works in the browser", "ब्राउज़र में चलेगा")}</dd>
          </div>
          <div>
            <dt className="font-medium">{t("Medicine reminders", "दवाई की याद")}</dt>
            <dd>
              {alarmReadiness?.exactAlarms
                ? t("Reminders will sound even if the app is closed", "ऐप बंद होने पर भी याद दिलाया जाएगा")
                : t("Reminders inside the app", "ऐप के अंदर याद दिलाया जाएगा")}{" "}
              · {t("Notifications", "सूचनाएँ")}:{" "}
              {alarmReadiness?.notifications ? t("allowed", "अनुमति है") : t("not allowed", "अनुमति नहीं है")}
            </dd>
          </div>
          <div>
            <dt className="font-medium">{t("Local storage protection", "फ़ोन में सहेजी जानकारी की सुरक्षा")}</dt>
            <dd>
              {vaultReadiness?.available
                ? t("Protected storage ready", "सुरक्षित भंडारण तैयार है")
                : t("Browser protected storage", "ब्राउज़र का सुरक्षित भंडारण")}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-labelledby="diagnostics-heading">
        <h2 id="diagnostics-heading" className="font-semibold">{t("Storage and connection", "भंडारण और कनेक्शन")}</h2>
        <dl className="mt-3 grid grid-cols-1 gap-2 break-words text-sm sm:grid-cols-2">
          <dt>{t("Storage used", "इस्तेमाल हुआ भंडारण")}</dt>
          <dd>{formatBytes(diagnostics?.storage.usage)}</dd>
          <dt>{t("Storage space", "भंडारण जगह")}</dt>
          <dd>{formatBytes(diagnostics?.storage.quota)}</dd>
          <dt>{t("Saved permanently on this phone", "इस फ़ोन में स्थायी रूप से सहेजा गया")}</dt>
          <dd>{permissionStateLabel(diagnostics?.persistentStorage ?? persist, isHindi)}</dd>
          <dt>{t("Microphone", "माइक्रोफ़ोन")}</dt>
          <dd>{supportLabel(diagnostics?.microphone, isHindi)}</dd>
          <dt>{t("Camera", "कैमरा")}</dt>
          <dd>{supportLabel(diagnostics?.camera, isHindi)}</dd>
          <dt>{t("Notifications", "सूचनाएँ")}</dt>
          <dd>{supportLabel(diagnostics?.notifications, isHindi)}</dd>
          <dt>{t("Connection", "कनेक्शन")}</dt>
          <dd>{diagnostics ? (diagnostics.online ? t("Online", "ऑनलाइन") : t("Offline", "ऑफ़लाइन")) : t("Checking…", "जाँच रहे हैं…")}</dd>
          <dt>{t("App version", "ऐप संस्करण")}</dt>
          <dd>{diagnostics?.version ?? t("Checking…", "जाँच रहे हैं…")}</dd>
        </dl>
      </section>
    </div>
  );
}
