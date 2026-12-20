import { createCaseId, bundledRegistry, lookupLanguage, type LanguageEntry } from "@sancho/core";
import { Camera, FirstAidKit, Heartbeat, WarningCircle } from "@phosphor-icons/react";
import { PhoneCall } from "@/ui/glyph";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/ui/button";
import { EmergencyScreen } from "@/emergency/EmergencyScreen";
import { makeConsent, mintedCloudProvider, type ConsentKind } from "@/consent/consent";
import { openLocalStore, createPendingWrites, type LocalStore } from "@/store/local";
import { buildCaseRecord } from "./caseBuilder";
import { LanguagePicker } from "./LanguagePicker";
import { ConsentStep } from "./ConsentStep";
import { QuestionView } from "./QuestionView";
import { reduceIntake, type IntakeEvent, type IntakeState } from "./machine";
import { summaryStatus, waitingAnswers } from "./summary";
import { commitTake } from "./commit";
import { compressPhoto, ocrCandidates } from "./photo";
import { asrConfidenceOf, readLabel, transcribeAnswer, translateAnswer } from "./transcribe";
import { applyDocumentLanguage } from "../i18n/resolve";
import { loadScriptFont } from "../i18n/fonts";
import { LANGUAGE_CHANGE_EVENT, setAppLanguage } from "../i18n/useStrings";
import { browserStorage } from "../i18n/prefs";
import { createQueue } from "../queue/queue";
import {
  getPathway,
  ILLNESS_PATHWAYS,
  KAMLA_DEVI_DEMO,
  pathwayToQuestions,
  pickLangText,
  type PathwayId,
} from "./pathways";
import type { Take } from "./recorder";

const initialConsents = { microphone: false, camera: false, cloud: false };
const QUEUE_STATUS_HI: Readonly<Record<string, string>> = {
  sent_to_clinician: "डॉक्टर की समीक्षा के लिए भेजा गया",
  waiting_for_network: "नेटवर्क का इंतज़ार है",
  saved_on_phone: "इस फ़ोन पर सहेजा गया",
};
const PATHWAY_STORAGE_KEY = "sancho.pathway";
const DEMO_PRESET_STORAGE_KEY = "sancho.demoPreset";

function online(): boolean {
  if (typeof navigator === "undefined") return true;
  if (navigator.onLine) return true;
  // The finale gateway runs on this laptop. Losing venue wifi must not stop
  // intake, so a loopback host counts as reachable even when the browser is offline.
  const host = typeof location === "undefined" ? "" : location.hostname;
  return host === "127.0.0.1" || host === "localhost";
}

export function IntakeScreen({ onBack }: { onBack: () => void }): React.JSX.Element {
  const storage = browserStorage();
  const [pathwayId, setPathwayId] = useState<PathwayId>(() => {
    const saved = storage?.getItem(PATHWAY_STORAGE_KEY);
    return saved === "stomach_ors" || saved === "bp_sugar" ? saved : "fever_cough";
  });
  const activePathway = getPathway(pathwayId);
  const [language, setLanguage] = useState<LanguageEntry | null>(null);
  const [state, setState] = useState<IntakeState | null>(null);
  const [consents, setConsents] = useState(initialConsents);
  const [consentRecords, setConsentRecords] = useState<Awaited<ReturnType<LocalStore["listConsents"]>>>([]);
  const [store, setStore] = useState<LocalStore | null>(null);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);
  const pendingRef = useRef<ReturnType<typeof createPendingWrites> | null>(null);
  const queueRef = useRef<ReturnType<typeof createQueue> | null>(null);
  const audioByQuestion = useRef(new Map<string, string>());

  useEffect(() => {
    if (!language) return;
    applyDocumentLanguage(document.documentElement, language);
    void loadScriptFont(language.script);
    void setAppLanguage(language.bcp47);
  }, [language]);

  // A language chosen outside intake (Settings/AppShell writes vc.lang) is
  // the user's latest explicit choice and must persist into the intake:
  // switch the restored/live intake language instead of reimposing the
  // stale picker language. Progress/answers/caseId are preserved by the
  // reducer's languageChanged transition.
  useEffect(() => {
    const onLanguageChange = () => {
      const tag = storage?.getItem("vc.lang");
      if (!tag) return;
      const preferred = lookupLanguage(bundledRegistry, tag);
      setState((current) => (current && current.language.bcp47 !== preferred.bcp47 ? reduceIntake(current, { type: "languageChanged", language: preferred }) : current));
      setLanguage((current) => (current && current.bcp47 !== preferred.bcp47 ? preferred : current));
    };
    window.addEventListener(LANGUAGE_CHANGE_EVENT, onLanguageChange);
    return () => window.removeEventListener(LANGUAGE_CHANGE_EVENT, onLanguageChange);
  }, [storage]);

  useEffect(() => {
    let alive = true;
    void openLocalStore()
      .then(async (opened) => {
        if (!alive) return;
        setStore(opened);
        const [active, consentsFound] = await Promise.all([opened.getActiveIntake(), opened.listConsents()]);
        if (!alive) return;
        setConsentRecords(consentsFound);

        const preset = storage?.getItem(DEMO_PRESET_STORAGE_KEY);
        if (preset === KAMLA_DEVI_DEMO.id) {
          storage?.removeItem(DEMO_PRESET_STORAGE_KEY);
          const hiLang = lookupLanguage(bundledRegistry, "hi");
          const pathway = getPathway(KAMLA_DEVI_DEMO.pathwayId);
          const questions = pathwayToQuestions(pathway);
          setPathwayId(pathway.id);
          setLanguage(hiLang);
          setConsents({ microphone: true, camera: true, cloud: true });
          setDemoNotice(KAMLA_DEVI_DEMO.patientLabel.hi);
          setState({
            caseId: createCaseId(),
            language: hiLang,
            questions,
            step: { kind: "summary" },
            answers: questions.map((q) => ({
              questionId: q.id,
              value: q.answer === "yes_no" ? "no" : "spoken",
              inputMode: q.answer === "yes_no" ? "button" : "voice",
              transcriptOriginal: KAMLA_DEVI_DEMO.answersByQuestionId[q.id],
              transcriptStatus: KAMLA_DEVI_DEMO.answersByQuestionId[q.id] ? "done" : "none",
            })),
            redFlag: { state: "unclear", evidence: [] },
            triggered: false,
            micAvailable: true,
            consent: { microphone: true, camera: true, cloud: true },
            queueState: "queued",
            ocrCandidates: [
              {
                id: "demo-ocr-paracetamol",
                text: KAMLA_DEVI_DEMO.ocrCandidate,
                sourcePhotoBlobId: "demo-strip-photo",
                originalLanguage: "en",
                confirmed: false,
              },
            ],
          });
          return;
        }

        if (active) {
          // vc.lang only diverges from the picker-synced active language when
          // the user explicitly changed it in Settings/AppShell after intake
          // started; that latest choice wins (see onLanguageChange above).
          const preferredTag = storage?.getItem("vc.lang");
          const preferred = preferredTag ? lookupLanguage(bundledRegistry, preferredTag) : active.language;
          const restored = preferred.bcp47 === active.language.bcp47 ? active : reduceIntake(active, { type: "languageChanged", language: preferred });
          setLanguage(restored.language);
          setState(restored);
          setConsents({
            microphone: active.consent.microphone,
            camera: active.consent.camera,
            cloud: active.consent.cloud,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      pendingRef.current?.stop();
    };
  }, [storage]);

  useEffect(() => {
    if (!store) return;
    const queue = createQueue({
      store,
      post: (path, body, signal, headers) =>
        fetch(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal }),
      online,
      now: Date.now,
      onState: (id, next) =>
        setState((current) => (current?.caseId === id ? { ...current, queueState: next === "sent" ? "sent" : "rejected" } : current)),
    });
    queueRef.current = queue;
    const stop = queue.start();
    void queue.runOnce();
    return () => {
      stop();
      queueRef.current = null;
    };
  }, [store]);

  useEffect(() => {
    if (!store || !state) return;
    const record = buildCaseRecord(state, consentRecords);
    void store.saveCase(record, state.queueState);
    void store.saveActiveIntake(state);
  }, [store, state, consentRecords]);

  useEffect(() => {
    const onOnline = () => {
      void queueRef.current?.runOnce();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  const dispatch = useCallback((event: IntakeEvent) => setState((current) => (current ? reduceIntake(current, event) : current)), []);

  const choose = (entry: LanguageEntry) => {
    const pathway = getPathway(pathwayId);
    setLanguage(entry);
    setDemoNotice(null);
    setState({
      caseId: createCaseId(),
      language: entry,
      questions: pathwayToQuestions(pathway),
      step: { kind: "language" },
      answers: [],
      redFlag: { state: "not_screened", evidence: [] },
      triggered: false,
      micAvailable: false,
      consent: initialConsents,
      queueState: "local_only",
      ocrCandidates: [],
    });
  };

  const changePathway = (nextId: PathwayId) => {
    setPathwayId(nextId);
    storage?.setItem(PATHWAY_STORAGE_KEY, nextId);
    if (state) {
      const pathway = getPathway(nextId);
      setState({ ...state, questions: pathwayToQuestions(pathway) });
    }
  };

  const setConsent = async (kind: ConsentKind, granted: boolean) => {
    if (!language) return;
    const record = makeConsent(kind, granted, language.bcp47, mintedCloudProvider(kind, import.meta.env.VITE_DEMO_MODE !== "false"));
    if (store) await store.saveConsent(record);
    setConsentRecords((current) => [...current, record]);
    setConsents((current) => ({ ...current, [kind === "cloud_processing" ? "cloud" : kind]: granted }));
  };

  const start = () =>
    setState((current) =>
      current
        ? {
            ...current,
            questions: pathwayToQuestions(getPathway(pathwayId)),
            consent: {
              microphone: consents.microphone,
              camera: consents.camera,
              cloud: consents.cloud,
              consentId: consentRecords.find((record) => record.kind === "cloud_processing" && record.granted)?.id,
            },
            micAvailable: consents.microphone,
            queueState: consents.cloud ? "queued" : "local_only",
            step: { kind: "question", index: 0, phase: "prompting" },
          }
        : current,
    );

  const saveTake = async (take: Take) => {
    if (!state || !store || state.step.kind !== "question") return;
    const previous = audioByQuestion.current.get(state.questions[state.step.index]!.id);
    const pending = pendingRef.current ?? createPendingWrites(store);
    pendingRef.current = pending;
    const record = buildCaseRecord(state, consentRecords);
    const result = await commitTake(
      { saveMedia: store.saveMedia, deleteMedia: store.deleteMedia, pending },
      {
        caseId: state.caseId,
        questionId: state.questions[state.step.index]!.id,
        kind: "audio",
        bytes: take.bytes,
        mime: take.mime,
        record,
        queueState: state.queueState,
        previousMediaId: previous,
      },
    );
    audioByQuestion.current.set(state.questions[state.step.index]!.id, result.audioBlobId || previous || "");
    dispatch({ type: "takeSaved", questionId: state.questions[state.step.index]!.id, audioBlobId: result.audioBlobId || previous || "" });
    const cloudConsentId = state.consent.consentId;
    const cloud = state.consent.cloud && cloudConsentId && state.queueState === "sent" && online();
    if (cloud && result.persisted && result.audioBlobId) {
      const outcome = await transcribeAnswer({
        consentId: cloudConsentId,
        languageTag: state.language.bcp47,
        audio: take.bytes,
        signal: new AbortController().signal,
        caseId: state.caseId,
      });
      if (outcome.ok) {
        let english: string | undefined;
        if (state.language.tier === "full_voice") {
          const translated = await translateAnswer({
            consentId: cloudConsentId,
            languageTag: state.language.bcp47,
            text: outcome.value.transcript,
            signal: new AbortController().signal,
            caseId: state.caseId,
          });
          english = translated.ok ? translated.value.text : undefined;
        }
        dispatch({
          type: "transcript",
          questionId: state.questions[state.step.index]!.id,
          status: "done",
          transcriptOriginal: outcome.value.transcript,
          transcriptEnglish: english,
          provenance: outcome.provenance,
          // X10: the ASR confidence now reaches the voice guard in the intake machine (missing/low abstains).
          asrConfidence: asrConfidenceOf(outcome.value),
        });
      } else {
        dispatch({
          type: "transcript",
          questionId: state.questions[state.step.index]!.id,
          status: outcome.reason === "unavailable" ? "waiting" : "failed",
        });
      }
    }
  };

  const retryTranscriptions = useCallback(async () => {
    if (!store || !state || state.queueState !== "sent" || !state.consent.cloud || !state.consent.consentId || !online()) return;
    const media = await store.readMediaBytes(state.caseId);
    const byId = new Map(media.filter((row) => row.kind === "audio").map((row) => [row.id, row.bytes]));
    for (const answer of state.answers) {
      if ((answer.transcriptStatus !== "waiting" && answer.transcriptStatus !== "failed") || !answer.audioBlobId) continue;
      const bytes = byId.get(answer.audioBlobId);
      if (!bytes) continue;
      const outcome = await transcribeAnswer({
        consentId: state.consent.consentId,
        languageTag: state.language.bcp47,
        audio: bytes,
        signal: new AbortController().signal,
        caseId: state.caseId,
      });
      if (outcome.ok) {
        let english: string | undefined;
        if (state.language.tier === "full_voice") {
          const translated = await translateAnswer({
            consentId: state.consent.consentId,
            languageTag: state.language.bcp47,
            text: outcome.value.transcript,
            signal: new AbortController().signal,
            caseId: state.caseId,
          });
          english = translated.ok ? translated.value.text : undefined;
        }
        dispatch({
          type: "transcript",
          questionId: answer.questionId,
          status: "done",
          transcriptOriginal: outcome.value.transcript,
          transcriptEnglish: english,
          provenance: outcome.provenance,
          asrConfidence: asrConfidenceOf(outcome.value),
        });
      } else {
        dispatch({
          type: "transcript",
          questionId: answer.questionId,
          status: outcome.reason === "unavailable" ? "waiting" : "failed",
        });
      }
    }
  }, [store, state, dispatch]);

  useEffect(() => {
    if (state?.queueState === "sent") void retryTranscriptions();
  }, [state?.queueState, retryTranscriptions]);

  if (!language || !state) return <LanguagePicker onChoose={choose} />;

  if (state.step.kind === "language") {
    const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
    return (
      <div className="mx-auto grid w-full max-w-2xl gap-3 px-4 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="rounded-xl border border-border bg-card p-4 shadow-soft">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <FirstAidKit size={18} weight="duotone" className="text-primary" aria-hidden="true" />
            <span>{isHindi ? "समस्या चुनें (सार्वजनिक स्वास्थ्य प्रोटोकॉल)" : "Health focus (Public-health guide)"}</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-3" role="radiogroup" aria-label={isHindi ? "समस्या चुनें (सार्वजनिक स्वास्थ्य प्रोटोकॉल)" : "Health focus (Public-health guide)"}>
            {ILLNESS_PATHWAYS.map((pathway) => (
              <button
                key={pathway.id}
                type="button"
                role="radio"
                aria-checked={pathway.id === pathwayId}
                onClick={() => changePathway(pathway.id)}
                className={`min-h-14 flex-1 rounded-lg border px-4 text-base transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-none ${
                  pathway.id === pathwayId
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background hover:bg-muted"
                }`}
              >
                {pickLangText(pathway.title, language.bcp47)}
              </button>
            ))}
          </div>
        </div>
        <ConsentStep
          consents={consents}
          onToggle={(kind) => void setConsent(kind === "cloud" ? "cloud_processing" : kind, !consents[kind])}
          onStart={start}
          onBack={onBack}
        />
      </div>
    );
  }

  if (state.step.kind === "emergency") {
    return (
      <EmergencyScreen
        reason={state.redFlag.evidence.map((e) => (e.kind === "question" ? e.questionId : e.matchedText)).join(", ")}
        onBack={() => setState({ ...state, step: { kind: "language" }, triggered: true })}
      />
    );
  }

  if (state.step.kind === "photo") return <PhotoStep state={state} store={store} onEvent={dispatch} />;

  if (state.step.kind === "summary") {
    const isHindi = state.language.bcp47 === "hi" || state.language.bcp47 === "hi-Latn";
    // Mirrors the retryTranscriptions guard, so the button never silently no-ops.
    const canRetryTranscription = Boolean(
      store && state.queueState === "sent" && state.consent.cloud && state.consent.consentId && online(),
    );
    return (
      <section className="safe-bottom mx-auto grid w-full max-w-2xl gap-5 px-4 pt-6 pb-8">
        <div className="grid gap-1">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-primary">
            {isHindi ? "सारांश और सुरक्षित देखभाल" : "Summary & Interim Care"}
          </p>
          <h1 className="font-display text-3xl font-semibold">
            {isHindi ? "आपकी जानकारी सहेजी गई है" : "Intake summary"}
          </h1>
          {demoNotice ? <p className="text-sm text-primary">{demoNotice}</p> : null}
          <p role="status" className="text-base leading-relaxed text-muted-foreground">
            {isHindi
              ? QUEUE_STATUS_HI[summaryStatus(state.queueState)]
              : summaryStatus(state.queueState).replaceAll("_", " ")}
          </p>
        </div>

        {state.queueState === "queued" ? (
          <p role="status" className="rounded-lg border border-border bg-card px-4 py-3 text-base leading-relaxed">
            {isHindi
              ? "नेटवर्क मिलने पर डॉक्टर की समीक्षा के लिए भेजा जाएगा।"
              : "Waiting for network. The case will retry automatically when you are online."}
          </p>
        ) : null}
        {state.queueState === "rejected" ? (
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-base leading-relaxed text-danger">
            {isHindi
              ? "अभी भेजा नहीं जा सका, लेकिन आपके सभी जवाब इस फ़ोन पर सुरक्षित हैं।"
              : "The case could not be uploaded. It remains saved on this phone for clinician review."}
          </p>
        ) : null}

        {state.answers.some((a) => a.transcriptOriginal) ? (
          <div className="grid gap-2 rounded-xl border border-border bg-card p-4 shadow-soft">
            <h2 className="font-semibold text-ink">
              {isHindi ? "आपके दर्ज किए गए जवाब" : "Captured responses for clinician review"}
            </h2>
            <ul className="grid gap-2 text-base">
              {state.answers
                .filter((a) => a.transcriptOriginal)
                .map((a) => (
                  <li key={a.questionId} className="rounded-lg border-l-[3px] border-primary/60 bg-surface px-3 py-2 text-ink">
                    {a.transcriptOriginal}
                  </li>
                ))}
            </ul>
          </div>
        ) : null}

        {waitingAnswers(state.answers).length > 0 ? (
          <div className="grid gap-1.5">
            <Button
              type="button"
              variant="outline"
              className="min-h-14 w-full text-base"
              disabled={!canRetryTranscription}
              aria-describedby={canRetryTranscription ? undefined : "retry-transcription-reason"}
              onClick={() => void retryTranscriptions()}
            >
              {isHindi ? "आवाज़ लिखने का फिर प्रयास करें" : "Retry transcription"}
            </Button>
            {!canRetryTranscription ? (
              <p id="retry-transcription-reason" className="text-base leading-relaxed text-muted-foreground">
                {isHindi
                  ? "आवाज़ लिखने के लिए मामले को भेजना, क्लाउड अनुमति और नेटवर्क ज़रूरी है। तब तक आपकी रिकॉर्डिंग इसी फ़ोन पर रहती है।"
                  : "Transcription needs the case sent, cloud permission and a connection. Until then your recordings stay on this phone."}
              </p>
            ) : null}
          </div>
        ) : null}

        {(state.ocrCandidates ?? []).map((candidate) => (
          <p key={candidate.id} className="rounded-lg border border-dashed border-border bg-card px-4 py-3 text-base leading-relaxed">
            {isHindi ? "फ़ोटो से पढ़ी गई दवाई (डॉक्टर की पुष्टि बाकी):" : "Unconfirmed tablet candidate from photo:"}{" "}
            <strong>{candidate.text}</strong>
          </p>
        ))}

        {/* Practical safe interim care from WHO/NHM protocol */}
        <div className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
          <div className="flex items-center gap-2">
            <Heartbeat size={20} weight="duotone" className="text-primary" aria-hidden="true" />
            <h2 className="font-display text-xl font-semibold">
              {pickLangText(activePathway.interimCareTitle, state.language.bcp47)}
            </h2>
          </div>
          <p className="text-base leading-relaxed text-muted-foreground">
            {pickLangText(activePathway.interimCareDisclaimer, state.language.bcp47)}
          </p>
          <ul className="grid">
            {activePathway.interimCareSteps.map((step, i) => (
              <li key={i} className="key-note flex gap-3 pt-3 first:border-t-0 first:pt-0">
                <span aria-hidden="true" className="shrink-0 text-base leading-relaxed text-primary">—</span>
                <span className="min-w-0">
                  <span className="block text-base font-semibold text-ink">{pickLangText(step.title, state.language.bcp47)}</span>
                  <span className="mt-1 block text-base leading-relaxed text-muted-foreground">{pickLangText(step.detail, state.language.bcp47)}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="grid gap-1.5 rounded-xl border border-danger/35 bg-danger/10 p-3.5 text-base leading-relaxed">
            <p className="flex items-center gap-2 font-semibold text-danger">
              <WarningCircle size={18} weight="duotone" aria-hidden="true" />
              <span>{pickLangText(activePathway.urgentSignsTitle, state.language.bcp47)}</span>
            </p>
            <ul className="list-disc ps-5 text-ink">
              {activePathway.urgentSigns.map((sign, i) => (
                <li key={i}>{pickLangText(sign, state.language.bcp47)}</li>
              ))}
            </ul>
            <a href="tel:112" className="mt-2 inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-lg bg-danger px-4 text-lg font-semibold text-white focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-danger/50 sm:w-fit">
              <PhoneCall size={16} weight="duotone" aria-hidden="true" />
              <span>{isHindi ? "आपातकाल: 112 पर कॉल करें" : "Call 112"}</span>
            </a>
          </div>
        </div>

        <Button type="button" className="min-h-14 w-full text-base" onClick={onBack}>
          {isHindi ? "होम पर वापस जाएँ" : "Done"}
        </Button>
      </section>
    );
  }

  const question = state.questions[state.step.index];
  return question ? (
    <QuestionView state={state} question={question} pathway={activePathway} onEvent={dispatch} onTake={saveTake} />
  ) : (
    <p role="alert">{language.bcp47 === "hi" ? "सवाल उपलब्ध नहीं है" : "Question unavailable"}</p>
  );
}

function PhotoStep({ state, store, onEvent }: { state: IntakeState; store: LocalStore | null; onEvent: (event: IntakeEvent) => void }): React.JSX.Element {
  const isHindi = state.language.bcp47 === "hi" || state.language.bcp47 === "hi-Latn";
  const [message, setMessage] = useState(
    isHindi ? "दवाई के पत्ते या पुरानी पर्ची की फ़ोटो जोड़ना वैकल्पिक है।" : "A medicine label photo is optional.",
  );
  const onFile = async (file: File) => {
    if (!store || !state.consent.camera) return;
    try {
      const photo = await compressPhoto(file);
      const blobId = await store.saveMedia(state.caseId, "photo", photo.bytes, photo.mime);
      if (state.consent.cloud && state.consent.consentId && state.queueState === "sent" && online()) {
        const result = await readLabel({
          consentId: state.consent.consentId,
          languageTag: state.language.bcp47,
          image: photo.bytes,
          signal: new AbortController().signal,
          caseId: state.caseId,
        });
        if (result.ok) {
          const candidates = ocrCandidates(result.value.candidates, blobId, state.language.bcp47);
          onEvent({ type: "ocrSaved", candidates });
          setMessage(
            isHindi
              ? `फ़ोटो से ${candidates.length} अपुष्ट दवाई नाम मिले (डॉक्टर पुष्टि बाकी)।`
              : `${candidates.length} unconfirmed label candidate(s) saved for clinician check.`,
          );
        } else {
          setMessage(isHindi ? "फ़ोटो सहेजी गई है। नेटवर्क मिलने पर पढ़ी जाएगी।" : "Label saved. Waiting for connection.");
        }
      } else {
        setMessage(isHindi ? "फ़ोटो इस फ़ोन पर सुरक्षित सहेजी गई है।" : "Label saved privately on this phone.");
      }
    } catch {
      setMessage(isHindi ? "फ़ोटो सहेजी नहीं जा सकी। आप इसके बिना आगे बढ़ सकते हैं।" : "The photo could not be saved. You can continue without it.");
    }
  };
  return (
    <section className="mx-auto grid w-full max-w-xl gap-4 px-4 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <h1 className="font-display text-2xl font-semibold">{isHindi ? "दवाई के पत्ते की फ़ोटो" : "Medicine label"}</h1>
      <p className="text-base leading-relaxed text-muted-foreground">{message}</p>
      {state.consent.camera ? (
        <label className="press flex min-h-16 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary/50 px-4 text-center text-lg font-semibold text-primary focus-within:outline-none focus-within:ring-3 focus-within:ring-ring/50">
          <Camera size={22} weight="duotone" aria-hidden="true" />
          <span>{isHindi ? "दवाई के पत्ते की फ़ोटो चुनें" : "Choose a medicine label photo"}</span>
          <input
            id="intake-photo-input"
            type="file"
            accept="image/*"
            capture="environment"
            aria-label={isHindi ? "दवाई के पत्ते की फ़ोटो चुनें" : "Choose a medicine label photo"}
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void onFile(file);
            }}
          />
        </label>
      ) : (
        <p className="text-base leading-relaxed text-muted-foreground">
          {isHindi ? "कैमरा की अनुमति नहीं दी गई है।" : "Camera consent was not given."}
        </p>
      )}
      <Button type="button" className="min-h-16 w-full text-lg" onClick={() => onEvent({ type: "photoDone" })}>
        {isHindi ? "आगे बढ़ें" : "Continue"}
      </Button>
    </section>
  );
}
