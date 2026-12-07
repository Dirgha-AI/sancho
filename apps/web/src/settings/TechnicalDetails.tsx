import { useEffect, useState } from "react";
import { CapabilitiesResponseSchema, type CapabilitiesResponse } from "@sancho/core";
import { apiUrl } from "../net/api-url";
import { browserStorage } from "../i18n/prefs";
import { getModelPackState, MODEL_PACKS, removeModelPack, setModelPackState, type ModelPackState } from "../models/registry";
import { SanchoAlarms, type NativeAlarmReadiness } from "../native/SanchoAlarms";
import { SanchoAudio, type NativeAudioReadiness } from "../native/SanchoAudio";
import { SanchoVault, type NativeVaultReadiness } from "../native/SanchoVault";
import { formatBytes, readDiagnostics, type Diagnostics } from "../pwa/diagnostics";
import { requestPersistence } from "../store/persist";
import { Button } from "../ui/button";

export function TechnicalDetails({ language }: { readonly language: string }): React.JSX.Element {
  const storage = browserStorage();
  const [persist, setPersist] = useState("checking");
  const [diagnostics, setDiagnostics] = useState<Diagnostics>();
  const [packStates, setPackStates] = useState<readonly ModelPackState[]>(() =>
    MODEL_PACKS.map((pack) => getModelPackState(pack.id, storage ?? undefined)),
  );
  const [capabilities, setCapabilities] = useState<CapabilitiesResponse | null>(null);
  const [capabilityStatus, setCapabilityStatus] = useState("checking");
  const [audioReadiness, setAudioReadiness] = useState<NativeAudioReadiness>();
  const [alarmReadiness, setAlarmReadiness] = useState<NativeAlarmReadiness>();
  const [vaultReadiness, setVaultReadiness] = useState<NativeVaultReadiness>();

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    void requestPersistence().then(setPersist);
    void readDiagnostics().then(setDiagnostics);
    void fetch(apiUrl("/v1/capabilities", {}), { headers: { accept: "application/json" }, signal: controller.signal })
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
          setCapabilityStatus("offline or unavailable");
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
  }, []);

  const changePack = (packId: string, action: "install" | "remove") => {
    const next =
      action === "install"
        ? setModelPackState(packId, "installed", storage ?? undefined)
        : removeModelPack(packId, storage ?? undefined);
    setPackStates((current) => [...current.filter((state) => state.packId !== packId), next]);
  };

  return (
    <div className="grid gap-6 pt-5">
      <section aria-labelledby="model-heading" className="grid gap-3">
        <h2 id="model-heading" className="font-semibold">On-device speech packs</h2>
        <p className="text-sm text-muted-foreground">Optional offline speech packs. Audio recording continues to work even without model packs.</p>
        {MODEL_PACKS.map((pack) => {
          const state = packStates.find((item) => item.packId === pack.id)?.state ?? "not_installed";
          const supported = pack.languages.includes(language) || pack.languages.includes(language.split("-")[0] ?? "");
          return (
            <article key={pack.id} className="grid gap-2 rounded border border-border p-3">
              <h3 className="font-medium">{pack.name}</h3>
              <p className="text-sm">Language: {supported ? language : "audio recording only"}</p>
              <p className="text-sm">Size: {formatBytes(pack.sizeBytes)} · {pack.licence}</p>
              <p className="text-sm">Status: {state}</p>
              <div className="flex gap-2">
                {state === "not_installed"
                  ? <Button type="button" onClick={() => changePack(pack.id, "install")}>Enable offline pack metadata</Button>
                  : <Button type="button" variant="outline" onClick={() => changePack(pack.id, "remove")}>Remove pack</Button>}
              </div>
            </article>
          );
        })}
      </section>

      <section aria-labelledby="capabilities-heading" className="grid gap-3">
        <h2 id="capabilities-heading" className="font-semibold">Clinic gateway status</h2>
        <p role="status" className="text-sm">Clinic connection: {capabilityStatus}</p>
        {capabilities ? (
          <ul className="grid gap-2">
            {capabilities.supportedLanguages.map((item) => (
              <li key={item.bcp47} className="rounded border border-border p-3 text-sm">
                <strong lang={item.bcp47}>{item.bcp47}</strong> · {item.capabilities.join(", ")}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby="native-heading" className="grid gap-3">
        <h2 id="native-heading" className="font-semibold">Device readiness</h2>
        <dl className="grid gap-2 text-sm">
          <div><dt className="font-medium">Microphone recording</dt><dd>{audioReadiness?.foregroundAudio ? "ready" : "browser audio"}</dd></div>
          <div><dt className="font-medium">Medicine reminders</dt><dd>{alarmReadiness?.exactAlarms ? "exact alarms ready" : "in-app reminders"} · Notifications: {alarmReadiness?.notifications ? "granted" : "not granted"}</dd></div>
          <div><dt className="font-medium">Local storage protection</dt><dd>{vaultReadiness?.available ? "encrypted vault ready" : "browser encrypted storage"}</dd></div>
        </dl>
      </section>

      <section aria-labelledby="diagnostics-heading">
        <h2 id="diagnostics-heading" className="font-semibold">Storage and connection</h2>
        <dl className="mt-3 grid grid-cols-1 gap-2 break-words text-sm sm:grid-cols-2">
          <dt>Storage used</dt><dd>{formatBytes(diagnostics?.storage.usage)}</dd>
          <dt>Storage quota</dt><dd>{formatBytes(diagnostics?.storage.quota)}</dd>
          <dt>Persistent storage</dt><dd>{diagnostics?.persistentStorage ?? persist}</dd>
          <dt>Microphone</dt><dd>{diagnostics?.microphone ?? "checking"}</dd>
          <dt>Camera</dt><dd>{diagnostics?.camera ?? "checking"}</dd>
          <dt>Notifications</dt><dd>{diagnostics?.notifications ?? "checking"}</dd>
          <dt>Connection</dt><dd>{diagnostics ? (diagnostics.online ? "online" : "offline") : "checking"}</dd>
          <dt>App version</dt><dd>{diagnostics?.version ?? "checking"}</dd>
        </dl>
      </section>
    </div>
  );
}
