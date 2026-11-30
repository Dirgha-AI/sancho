import { useState } from "react";
import { Bell, CheckCircle, Microphone, ShareNetwork, SpeakerHigh } from "@phosphor-icons/react";
import { useStrings } from "../i18n/useStrings";
import { Button } from "../ui/button";
import { InfoTip } from "../ui/InfoTip";
import { Link } from "../ui/router";
import { routePath } from "../ui/routes";
import { createAdherenceEvent } from "./model/adherence";
import { addRegisteredEvent, listRegisteredReminders } from "./model/create";
import { dueState, missedDueTimes, nextDueTime } from "./model/schedule";
import { requestNotificationOptIn } from "./notify";
import { ShareConfirm } from "./ShareConfirm";

export function ReminderList({ onCall }: { readonly onCall?: (instructionId: string, dueAtISO: string) => void }): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const [, refresh] = useState(0);
  const [shareId, setShareId] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const now = Date.now();
  const records = listRegisteredReminders();

  const optIn = async () => {
    const result = await requestNotificationOptIn({ requestPermission: () => Notification.requestPermission() });
    setAlerts(
      result === "granted"
        ? (isHindi ? "ऐप खुले रहने पर दवा की घंटी चालू है।" : "Alerts are on while Sancho is open.")
        : result === "unsupported"
          ? (isHindi ? "यह ब्राउज़र सूचना की अनुमति नहीं देता।" : "This browser does not support notifications.")
          : (isHindi ? "सूचना बंद है।" : "Alerts are off."),
    );
  };

  return (
    <main className="mx-auto grid max-w-2xl gap-6 p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <Bell size={22} weight="duotone" className="text-primary" aria-hidden="true" />
            <h1 className="text-3xl font-semibold">
              {isHindi ? "दवाइयों की याद (Medicine Reminders)" : "Medicine Reminders"}
            </h1>
          </div>
          <p className="text-sm text-muted-foreground">
            {isHindi
              ? "दवाइयाँ और समय केवल डॉक्टर की मंज़ूरी के बाद यहाँ दिखाई देते हैं।"
              : "Reminders come only from a clinician-approved prescription."}
          </p>
        </div>
        <InfoTip
          label={isHindi ? "दवा याद दिलाने की जानकारी" : "How medicine reminders work"}
          body={
            isHindi
              ? "साँचो अपनी तरफ़ से कोई दवाई नहीं जोड़ता। जब डॉक्टर आपकी पर्ची को मंज़ूरी देते हैं, तभी सुबह-दोपहर-रात की याद अपने-आप यहाँ जुड़ती है।"
              : "Sancho never invents doses. Reminders appear here only after a doctor confirms and approves your prescription."
          }
        />
      </div>

      <section className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 className="text-lg font-semibold">{isHindi ? "आवाज़ व अलर्ट" : "Alerts"}</h2>
        <p className="text-sm text-muted-foreground">
          {isHindi
            ? "ऐप खुले रहने पर दवा की घंटी और आवाज़ सुनाई देगी। फ़ोन में ऐप बंद रहने पर अलर्ट रुक सकता है।"
            : "Reminders appear while this app is open. Notifications may not ring if your phone closes the app."}
        </p>
        <Button type="button" variant="outline" onClick={() => void optIn()} className="w-fit gap-2">
          <Bell size={18} weight="duotone" aria-hidden="true" />
          <span>{isHindi ? "दवा की सूचना चालू करें" : "Turn on alerts"}</span>
        </Button>
        {alerts ? <p role="status" className="text-sm text-primary">{alerts}</p> : null}
      </section>

      {records.length === 0 ? (
        <section className="grid gap-3 rounded-2xl border border-dashed border-border bg-card p-5">
          <h2 className="text-lg font-semibold">
            {isHindi ? "अभी कोई दवाई नहीं है" : "No medicines yet"}
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {isHindi
              ? "जब डॉक्टर आपकी जांच के बाद पर्ची को मंज़ूरी देंगे, तब दवाइयाँ यहाँ दिखेंगी। शुरू करने के लिए अपनी परेशानी बोलकर दर्ज करें।"
              : "Reminders appear here once a clinician approves a prescription. Start an intake so a clinician has something to review."}
          </p>
          <Link
            href={routePath("intake")}
            className="press inline-flex min-h-12 w-fit items-center justify-center gap-2 rounded-lg bg-primary px-5 font-medium text-primary-foreground"
          >
            <Microphone size={18} weight="duotone" aria-hidden="true" />
            <span>{isHindi ? "जाँच शुरू करें" : "Start an intake"}</span>
          </Link>
        </section>
      ) : (
        records.map((record) => {
          const next = nextDueTime(record.instruction, record.events, now);
          const missed = missedDueTimes(record.instruction, record.events, now);
          const state = next ? dueState(record.instruction, next.dueAtISO, record.events, now) : null;
          return (
            <section key={record.instruction.prescriptionId} className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
              <h2 className="text-xl font-semibold">
                {record.instruction.medicineName} <span className="text-base font-normal text-muted-foreground">{record.instruction.strength}</span>
              </h2>
              <p className="whitespace-pre-line text-sm leading-relaxed">{record.reminderText}</p>
              <p className="text-sm font-medium text-primary">
                {state === "due"
                  ? (isHindi ? "अभी लेने का समय है" : "Due now")
                  : next
                    ? (isHindi ? `अगली खुराक: ${new Date(next.dueAtISO).toLocaleString()}` : `Next dose: ${new Date(next.dueAtISO).toLocaleString()}`)
                    : (isHindi ? "आगे कोई खुराक शेष नहीं है" : "No upcoming dose")}
              </p>
              {missed.length ? (
                <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
                  {isHindi
                    ? "छूटी हुई खुराक यहाँ दिख रही है। अपने डॉक्टर से पूछें — एक साथ दो खुराक न लें।"
                    : "Missed doses are listed here. Ask your clinician what to do. Do not take a double dose."}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {next && state === "due" ? (
                  <Button
                    type="button"
                    className="gap-1.5"
                    onClick={() => {
                      addRegisteredEvent(
                        record.instruction.prescriptionId,
                        createAdherenceEvent({
                          instructionId: record.instruction.prescriptionId,
                          dueAtISO: next.dueAtISO,
                          action: "taken",
                          nowMs: Date.now(),
                        }),
                      );
                      refresh((value) => value + 1);
                      onCall?.(record.instruction.prescriptionId, next.dueAtISO);
                    }}
                  >
                    <CheckCircle size={18} weight="duotone" aria-hidden="true" />
                    <span>{isHindi ? "दवाई ले ली" : "Taken"}</span>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => {
                    const spokenLine = `${record.instruction.medicineName} ${record.instruction.strength}. ${record.reminderText}`;
                    void import("../audio/tts").then(({ speakTextBilingual }) =>
                      speakTextBilingual({
                        text: spokenLine,
                        languageTag: language.bcp47,
                        onStart: () => setSpeakingId(record.instruction.prescriptionId),
                        onEnd: () => setSpeakingId((curr) => (curr === record.instruction.prescriptionId ? null : curr)),
                      }),
                    );
                  }}
                >
                  <SpeakerHigh size={18} weight="duotone" className="text-primary" aria-hidden="true" />
                  <span>
                    {speakingId === record.instruction.prescriptionId
                      ? (isHindi ? "बोल रहे हैं…" : "Speaking…")
                      : (isHindi ? "सुनें" : "Listen")}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="gap-1.5"
                  onClick={() => setShareId(record.instruction.prescriptionId)}
                >
                  <ShareNetwork size={18} weight="duotone" aria-hidden="true" />
                  <span>{isHindi ? "परिवार को भेजें" : "Share"}</span>
                </Button>
              </div>
              {shareId === record.instruction.prescriptionId ? (
                <ShareConfirm
                  instruction={record.instruction}
                  nextDueLocal={next ? new Date(next.dueAtISO).toLocaleString() : null}
                  onDone={() => setShareId(null)}
                />
              ) : null}
            </section>
          );
        })
      )}
    </main>
  );
}
