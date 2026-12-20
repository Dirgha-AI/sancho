import { useEffect, useMemo, useState } from "react";
import type { ConsentRecord } from "@sancho/core";
import { browserStorage } from "../i18n/prefs";
import { useStrings } from "../i18n/useStrings";
import { openLocalStore, type LocalStore } from "../store/local";
import { makeConsent, mintedCloudProvider, withdraw, type ConsentKind } from "./consent";
import {
  createNoticeSnapshot,
  defaultNoticeLanguage,
  NOTICE_LANGUAGE_STORAGE_KEY,
  serializeNoticeSnapshot,
  storeNoticeSnapshot,
  type NoticeSnapshot,
} from "./notice";
import { serializeConsentHistoryExport } from "./history";
import { PrivacyNoticeView } from "./PrivacyNoticeView";

function downloadText(filename: string, text: string, mime: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function readSavedNoticeLanguage(storage: Storage | undefined, fallback: string): string {
  try {
    const saved = storage?.getItem(NOTICE_LANGUAGE_STORAGE_KEY);
    return saved !== null && saved !== undefined && saved !== "" ? saved : fallback;
  } catch {
    return fallback;
  }
}

export function PrivacyNoticeScreen({
  store,
  now,
}: {
  readonly store?: LocalStore;
  readonly now?: () => Date;
}): React.JSX.Element {
  const { language } = useStrings();
  const storage = browserStorage();
  const [activeStore, setActiveStore] = useState<LocalStore | undefined>(store);
  const [consents, setConsents] = useState<readonly ConsentRecord[]>([]);
  const [noticeLanguage, setNoticeLanguage] = useState(() =>
    readSavedNoticeLanguage(storage, defaultNoticeLanguage(language.bcp47)),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const currentTime = (): Date => (now ? now() : new Date());
  const snapshot: NoticeSnapshot = useMemo(
    () => createNoticeSnapshot(noticeLanguage, currentTime()),
    [noticeLanguage, now],
  );

  useEffect(() => {
    storeNoticeSnapshot(snapshot, storage);
  }, [snapshot, storage]);

  useEffect(() => {
    if (store) {
      setActiveStore(store);
      return;
    }
    let alive = true;
    openLocalStore()
      .then((opened) => {
        if (alive) setActiveStore(opened);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [store]);

  useEffect(() => {
    if (!activeStore) return;
    let alive = true;
    activeStore
      .listConsents()
      .then((items) => {
        if (alive) setConsents(items);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [activeStore]);

  const chooseNoticeLanguage = (tag: string): void => {
    const next = defaultNoticeLanguage(tag);
    setNoticeLanguage(next);
    try {
      storage?.setItem(NOTICE_LANGUAGE_STORAGE_KEY, next);
    } catch {
      // The bundled notice still renders when storage is unavailable.
    }
  };

  const setConsent = async (kind: ConsentKind, granted: boolean): Promise<void> => {
    if (!activeStore) return;
    setBusy(true);
    setMessage("");
    try {
      const at = currentTime();
      const record = granted
        ? makeConsent(
            kind,
            true,
            language.bcp47,
            mintedCloudProvider(kind, import.meta.env.VITE_DEMO_MODE !== "false"),
          )
        : withdraw(kind, language.bcp47, at);
      await activeStore.saveConsent(record);
      setConsents((previous) => [...previous, record]);
      setMessage(granted ? "Permission allowed." : "Permission turned off. Cloud processing stops for future requests.");
    } catch {
      setMessage("That change could not be saved. Nothing was changed; try again.");
    } finally {
      setBusy(false);
    }
  };

  const exportHistory = (): void => {
    const exportedAt = currentTime();
    const text = serializeConsentHistoryExport(consents, { exportedAt, noticeSnapshot: snapshot });
    downloadText(
      `sancho-consent-history-${exportedAt.toISOString().slice(0, 10)}.json`,
      text,
      "application/json",
    );
  };

  const downloadNotice = (): void => {
    downloadText(
      `sancho-privacy-notice-${snapshot.noticeVersion}.json`,
      serializeNoticeSnapshot(snapshot),
      "application/json",
    );
  };

  return (
    <PrivacyNoticeView
      appLanguage={language.bcp47}
      noticeLanguage={noticeLanguage}
      onNoticeLanguageChange={chooseNoticeLanguage}
      snapshot={snapshot}
      consents={consents}
      nowISO={currentTime().toISOString()}
      busy={busy}
      message={message}
      onSetConsent={activeStore ? (kind, granted) => void setConsent(kind, granted) : undefined}
      onExportHistory={exportHistory}
      onDownloadNotice={downloadNotice}
    />
  );
}
