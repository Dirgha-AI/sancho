import { bundledRegistry, createCaseId, type LanguageEntry } from "@sancho/core";
import { apiUrl } from "../net/api-url";
import { FirstAidKit, Heartbeat, Microphone, ShieldCheck, SpeakerHigh, WarningCircle } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { speakTextBilingual, stopSpeech } from "@/audio/tts";
import { Link } from "@/ui/router";
import { routePath } from "@/ui/routes";
import { InfoTip } from "@/ui/InfoTip";
import { buildCaseRecord } from "./caseBuilder";
import { reduceIntake, type IntakeEvent, type IntakeState } from "./machine";
import {
  findPathwayQuestion,
  getPathway,
  ILLNESS_PATHWAYS,
  KAMLA_DEVI_DEMO,
  pathwayToQuestions,
  pickLangText,
  type PathwayId,
} from "./pathways";

type Stage = "language" | "consent" | "chat" | "emergency" | "summary" | "done";
type Msg = { role: "assistant" | "user"; text: string; tone?: "warn" | "ok" };

function initialIntake(language: LanguageEntry, pathwayId: PathwayId): IntakeState {
  const pathway = getPathway(pathwayId);
  return {
    caseId: createCaseId(),
    language,
    questions: pathwayToQuestions(pathway),
    step: { kind: "language" },
    answers: [],
    redFlag: { state: "not_screened", evidence: [] },
    triggered: false,
    micAvailable: false,
    consent: { microphone: false, camera: false, cloud: false },
    queueState: "local_only",
    ocrCandidates: [],
  };
}

export function ChatIntake(): React.JSX.Element {
  const [stage, setStage] = useState<Stage>("language");
  const [pathwayId, setPathwayId] = useState<PathwayId>("fever_cough");
  const [messages, setMessages] = useState<Msg[]>([
    {
      role: "assistant",
      text: "नमस्ते / Namaste. I'm Sancho. Pick Hindi or English below so we can listen to what is bothering you.",
    },
  ]);
  const [intake, setIntake] = useState<IntakeState | null>(null);
  const [consents, setConsents] = useState({ microphone: false, camera: false, cloud: false });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [caseId, setCaseId] = useState("");
  const freeText = useRef<Map<string, string>>(new Map());
  const logRef = useRef<HTMLDivElement>(null);
  const recRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState("");
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [speakingIdx, setSpeakingIdx] = useState<number | string | null>(null);

  const activePathway = getPathway(pathwayId);
  const isHindi = intake?.language.bcp47 === "hi" || intake?.language.bcp47 === "hi-Latn";
  const activeLangTag = intake?.language.bcp47 ?? "hi";

  useEffect(() => () => stopSpeech(), []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [messages, stage, busy]);

  const speakLine = (text: string, id: number | string, langTag = activeLangTag) => {
    void speakTextBilingual({
      text,
      languageTag: langTag,
      onStart: () => setSpeakingIdx(id),
      onEnd: () => setSpeakingIdx((curr) => (curr === id ? null : curr)),
    });
  };

  const say = (text: string, tone?: Msg["tone"], langOverride?: string) => {
    setMessages((m) => {
      const idx = m.length;
      if (autoSpeak) {
        speakLine(text, idx, langOverride ?? activeLangTag);
      }
      return [...m, { role: "assistant", text, tone }];
    });
  };
  const user = (text: string) => setMessages((m) => [...m, { role: "user", text }]);

  const askQuestion = (state: IntakeState, pid: PathwayId = pathwayId) => {
    if (state.step.kind !== "question") return;
    const q = state.questions[state.step.index]!;
    const pathway = getPathway(pid);
    const pq = findPathwayQuestion(pathway, q.id);
    const prompt = pq ? pickLangText(pq.prompt, state.language.bcp47) : q.promptKey;
    const prefix = state.language.bcp47 === "hi" || state.language.bcp47 === "hi-Latn"
      ? `सवाल ${state.step.index + 1}/${state.questions.length}`
      : `Question ${state.step.index + 1} of ${state.questions.length}`;
    say(`${prefix} — ${prompt}`);
  };

  const pickLanguage = (entry: LanguageEntry) => {
    const next = initialIntake(entry, pathwayId);
    setIntake(next);
    user(entry.nativeName);
    const hi = entry.bcp47 === "hi" || entry.bcp47 === "hi-Latn";
    say(
      hi
        ? "आगे बढ़ने से पहले: यह डेमो सुरक्षित उदाहरण डेटा का उपयोग करता है। नीचे समस्या चुनें और अनुमति दें।"
        : "Before we begin: pick what health issue you have today and choose your permissions below.",
      undefined,
      entry.bcp47,
    );
    setStage("consent");
  };

  const selectPathway = (pid: PathwayId) => {
    setPathwayId(pid);
    if (intake) {
      setIntake({ ...intake, questions: pathwayToQuestions(getPathway(pid)) });
    }
  };

  const start = () => {
    if (!intake) return;
    if (!consents.microphone) {
      say(
        isHindi
          ? "आप माइक्रोफ़ोन के बिना भी बड़े बटन दबाकर या लिखकर जवाब दे सकते हैं।"
          : "You can answer with large buttons or typing without using the microphone.",
        "warn",
      );
    }
    const questions = pathwayToQuestions(activePathway);
    const s: IntakeState = {
      ...intake,
      questions,
      consent: { ...consents },
      micAvailable: consents.microphone,
      step: { kind: "question", index: 0, phase: "ready" },
    };
    setIntake(s);
    setStage("chat");
    askQuestion(s, pathwayId);
  };

  const tryKamlaDemo = () => {
    const hiLang = bundledRegistry.find((e) => e.bcp47 === "hi") ?? bundledRegistry[0]!;
    const pathway = getPathway(KAMLA_DEVI_DEMO.pathwayId);
    const questions = pathwayToQuestions(pathway);
    setPathwayId(pathway.id);
    freeText.current.clear();
    for (const [qid, ans] of Object.entries(KAMLA_DEVI_DEMO.answersByQuestionId)) {
      freeText.current.set(qid, ans);
    }
    const demoState: IntakeState = {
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
      ocrCandidates: [],
    };
    setIntake(demoState);
    setConsents({ microphone: true, camera: true, cloud: true });
    setMessages([
      { role: "assistant", text: "डेमो उदाहरण लोड किया गया: कमला देवी, 64 (सीतापुर क्लिनिक)।" },
      { role: "user", text: KAMLA_DEVI_DEMO.spokenTranscript },
      { role: "assistant", text: "बुखार और खाँसी प्रोटोकॉल के सभी सवाल दर्ज हो गए हैं। नीचे घरेलू देखभाल सलाह और डॉक्टर को भेजने का बटन देखें।", tone: "ok" },
    ]);
    setStage("summary");
    if (autoSpeak) {
      speakLine(
        "कमला देवी का उदाहरण लोड किया गया। कल रात से चक्कर और बुखार के लक्षण दर्ज हैं। नीचे घरेलू देखभाल सलाह सुनें या डॉक्टर को भेजें।",
        "kamla-summary",
        "hi",
      );
    }
  };

  const apply = (event: IntakeEvent) => {
    if (!intake) return;
    const next = reduceIntake(intake, event);
    setIntake(next);
    if (next.step.kind === "emergency") {
      setStage("emergency");
      say(
        isHindi
          ? "यह तुरंत जाँच की ज़रूरत वाला लक्षण हो सकता है। कृपया अभी 112 या नज़दीकी अस्पताल से मदद लें।"
          : "This can be an emergency. Please seek urgent medical help now.",
        "warn",
      );
      return;
    }
    if (next.step.kind === "photo") {
      setIntake(reduceIntake(next, { type: "photoDone" }));
      setStage("summary");
      return;
    }
    if (next.step.kind === "summary") {
      setStage("summary");
      return;
    }
    askQuestion(next);
  };

  const answer = (value: "yes" | "no" | "unsure") => {
    if (!intake || intake.step.kind !== "question") return;
    user(
      isHindi
        ? value === "unsure"
          ? "पता नहीं"
          : value === "yes"
            ? "हाँ"
            : "नहीं"
        : value === "unsure"
          ? "Not sure"
          : value === "yes"
            ? "Yes"
            : "No",
    );
    apply({ type: "choice", value });
  };

  const sendText = async () => {
    const text = draft.trim();
    if (!text || !intake || intake.step.kind !== "question") return;
    setDraft("");
    user(text);
    const q = intake.questions[intake.step.index]!;
    const scanned = reduceIntake(intake, { type: "phraseSeen", text });
    if (scanned.step.kind === "emergency") {
      setIntake(scanned);
      setStage("emergency");
      say(
        isHindi
          ? "यह तुरंत ध्यान देने वाला लक्षण हो सकता है। कृपया अभी 112 पर कॉल करें।"
          : "This can be an emergency. Please seek help now.",
        "warn",
      );
      return;
    }
    freeText.current.set(q.id, text);
    say(
      isHindi ? "आपके शब्द डॉक्टर की समीक्षा के लिए सुरक्षित सहेजे गए हैं।" : "Saved your exact words for the doctor to review.",
      "ok",
    );
    apply({ type: "choice", value: "unsure" });
  };

  const submit = async () => {
    if (!intake || busy) return;
    setBusy(true);
    setError("");
    try {
      const record = buildCaseRecord(intake, null);
      const withText = {
        ...record,
        answers: record.answers.map((a) => {
          const t = freeText.current.get(a.questionId);
          return t ? { ...a, transcriptOriginal: t, transcriptStatus: "done" as const } : a;
        }),
      };
      const res = await fetch(apiUrl("/v1/cases", {}), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(withText),
      });
      if (!res.ok) throw new Error("submit failed");
      setCaseId(withText.id);
      setStage("done");
      say(
        isHindi
          ? "रिकॉर्ड तैयार है — डॉक्टर समीक्षा कतार में भेजा गया (डेमो)।"
          : "Brief saved and sent for clinician review (synthetic demo).",
        "ok",
      );
    } catch {
      setError(
        isHindi
          ? "अभी सर्वर से जुड़ नहीं पाया। आपके जवाब फ़ोन पर सुरक्षित हैं — दोबारा कोशिश करें।"
          : "Could not send right now. Your answers stay saved on this device.",
      );
    } finally {
      setBusy(false);
    }
  };

  const stop = () => {
    user(isHindi ? "सहेजें और सारांश देखें" : "Save & review");
    if (intake) {
      setIntake({ ...intake, step: { kind: "summary" } });
      setStage("summary");
    }
  };
  const back = () => {
    if (intake) apply({ type: "back" });
  };

  const speechLang = (() => {
    const tag = intake?.language.bcp47 ?? "en";
    const map: Record<string, string> = { hi: "hi-IN", "hi-Latn": "hi-IN", ta: "ta-IN", ar: "ar-SA", en: "en-IN", fr: "fr-FR", es: "es-ES" };
    return map[tag] ?? (tag === "und" ? "en-IN" : tag);
  })();
  const SpeechRecognitionCtor =
    (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
  const canVoice = typeof SpeechRecognitionCtor === "function";

  const toggleMic = () => {
    if (listening) {
      recRef.current?.stop();
      setListening(false);
      return;
    }
    if (!canVoice) {
      say(
        isHindi
          ? "इस ब्राउज़र में सीधी आवाज़ पहचान उपलब्ध नहीं है — आप लिखकर या ऊपर बटन से जवाब दे सकते हैं।"
          : "Voice input isn't supported in this browser — please type or tap the buttons.",
        "warn",
      );
      return;
    }
    const rec = new SpeechRecognitionCtor!();
    rec.lang = speechLang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.onresult = (e: any) => {
      let text = "";
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      setDraft(text);
      setVoiceNote(text);
      if (e.results[e.results.length - 1].isFinal) setListening(false);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    setVoiceNote("");
    try {
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const q = intake && intake.step.kind === "question" ? intake.questions[intake.step.index]! : null;
  const total = intake?.questions.length ?? 0;
  const index = intake && intake.step.kind === "question" ? intake.step.index : 0;
  const progress = stage === "chat" || stage === "summary" || stage === "done" ? Math.round(((index + (stage === "chat" ? 0 : 1)) / Math.max(total, 1)) * 100) : 0;

  return (
    <main className="relative min-h-dvh w-full overflow-hidden bg-canvas">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-70"
        style={{
          background:
            "radial-gradient(circle at 80% 8%, rgba(15,107,64,.08), transparent 44%), linear-gradient(rgba(15,36,25,.03) 1px,transparent 1px), linear-gradient(90deg,rgba(15,36,25,.03) 1px,transparent 1px)",
          backgroundSize: "auto, 32px 32px, 32px 32px",
          WebkitMaskImage: "radial-gradient(ellipse at 50% 30%, #000 10%, transparent 78%)",
          maskImage: "radial-gradient(ellipse at 50% 30%, #000 10%, transparent 78%)",
        }}
      />
      <div className="relative mx-auto flex min-h-dvh w-full max-w-2xl flex-col px-4 py-5 sm:px-6">
        <header className="flex items-center gap-3 pb-3">
          <div className="grid size-11 place-items-center rounded-2xl bg-primary font-display text-lg font-semibold text-primary-foreground shadow-sm">
            S
          </div>
          <div className="min-w-0">
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-primary">Sancho</p>
            <h1 className="truncate font-display text-xl font-semibold leading-tight text-ink">
              {isHindi ? "मार्गदर्शित लक्षण बातचीत" : "Guided symptom check"}
            </h1>
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                const next = !autoSpeak;
                setAutoSpeak(next);
                if (!next) stopSpeech();
              }}
              className={`inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                autoSpeak
                  ? "border-primary/30 bg-[var(--color-pastel-mint)] text-primary"
                  : "border-border/35 bg-card text-ink-muted"
              }`}
            >
              <SpeakerHigh size={15} weight={autoSpeak ? "duotone" : "regular"} aria-hidden="true" />
              <span className="hidden sm:inline">{autoSpeak ? (isHindi ? "आवाज़ चालू" : "Voice on") : (isHindi ? "आवाज़ बंद" : "Voice off")}</span>
            </button>
            <InfoTip
              label={isHindi ? "मदद" : "Help"}
              body={
                isHindi
                  ? "अपने शब्दों में बोलें या लिखें। आप किसी भी समय 'सारांश देखें' दबाकर सुरक्षित घरेलू सलाह पढ़ सकते हैं।"
                  : "Speak or type in your own words. You can jump to the summary anytime to view safe home-care guidance."
              }
            />
            <Link href={routePath("home")} className="rounded-xl border border-border/35 bg-card px-3 py-2 text-sm font-medium text-ink hover:bg-surface">
              {isHindi ? "होम" : "Home"}
            </Link>
          </div>
        </header>

        {(stage === "chat" || stage === "summary") && total > 0 && (
          <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-surface">
            <div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${Math.min(100, Math.max(6, progress))}%` }} />
          </div>
        )}

        <div ref={logRef} aria-live="polite" className="flex-1 space-y-3 overflow-y-auto rounded-3xl border border-border/30 bg-card/95 p-4 shadow-soft backdrop-blur" style={{ minHeight: "40vh" }}>
          {messages.map((m, i) => (
            <div key={i} className={`flex items-end gap-2 ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              {m.role === "assistant" && (
                <div className="mb-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-[var(--color-pastel-mint)] font-display text-xs font-semibold text-primary">
                  S
                </div>
              )}
              <div
                className={[
                  "max-w-[84%] rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed shadow-xs",
                  m.role === "user" ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md border border-border/25 bg-[var(--color-pastel-mint)] text-ink",
                  m.tone === "warn" ? "ring-1 ring-danger/50" : "",
                  m.tone === "ok" ? "ring-1 ring-action/30" : "",
                ].join(" ")}
              >
                <p>{m.text}</p>
                {m.role === "assistant" ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (speakingIdx === i) {
                        stopSpeech();
                        setSpeakingIdx(null);
                      } else {
                        speakLine(m.text, i, /[\u0900-\u097F]/.test(m.text) ? "hi" : activeLangTag);
                      }
                    }}
                    className="mt-2 inline-flex items-center gap-1 rounded-lg border border-primary/25 bg-canvas px-2.5 py-1 text-xs font-semibold text-primary hover:bg-surface"
                  >
                    <SpeakerHigh size={13} weight="duotone" aria-hidden="true" />
                    <span>{speakingIdx === i ? (isHindi ? "बोल रहे हैं…" : "Speaking…") : (isHindi ? "सुनें" : "Listen")}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ))}

          {(stage === "summary" || stage === "done") && (
            <div className="grid gap-2.5 rounded-2xl border border-border/35 bg-canvas p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2 font-semibold text-ink">
                  <Heartbeat size={18} weight="duotone" className="text-primary" aria-hidden="true" />
                  <span>{pickLangText(activePathway.interimCareTitle, intake?.language.bcp47 ?? "en")}</span>
                </p>
                <button
                  type="button"
                  onClick={() => {
                    const lang = intake?.language.bcp47 ?? "en";
                    const summaryText = activePathway.interimCareSteps
                      .map((step) => `${pickLangText(step.title, lang)}: ${pickLangText(step.detail, lang)}`)
                      .join(". ");
                    if (speakingIdx === "care") {
                      stopSpeech();
                      setSpeakingIdx(null);
                    } else {
                      speakLine(summaryText, "care", lang);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-primary/25 bg-[var(--color-pastel-mint)] px-3 py-1.5 text-xs font-semibold text-primary hover:bg-surface"
                >
                  <SpeakerHigh size={14} weight="duotone" aria-hidden="true" />
                  <span>
                    {speakingIdx === "care"
                      ? (isHindi ? "बोल रहे हैं…" : "Speaking…")
                      : (isHindi ? "सलाह सुनें" : "Listen to advice")}
                  </span>
                </button>
              </div>
              <p className="text-xs text-ink-muted">
                {pickLangText(activePathway.interimCareDisclaimer, intake?.language.bcp47 ?? "en")}
              </p>
              {activePathway.interimCareSteps.map((step, idx) => (
                <div key={idx} className="rounded-xl border border-border/25 bg-surface/65 p-3">
                  <p className="font-semibold text-ink">{pickLangText(step.title, intake?.language.bcp47 ?? "en")}</p>
                  <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{pickLangText(step.detail, intake?.language.bcp47 ?? "en")}</p>
                </div>
              ))}
              <p className="flex items-center gap-1.5 text-xs font-semibold text-danger">
                <WarningCircle size={16} weight="duotone" aria-hidden="true" />
                <span>{pickLangText(activePathway.urgentSignsTitle, intake?.language.bcp47 ?? "en")}</span>
              </p>
            </div>
          )}
        </div>

        {error && <p role="alert" className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}

        <div className="mt-3 rounded-2xl border border-border bg-card p-3.5 shadow-sm">
          {stage === "language" && (
            <div className="grid gap-3">
              <div className="flex flex-wrap gap-2">
                {bundledRegistry.map((e) => (
                  <button
                    key={e.bcp47}
                    onClick={() => pickLanguage(e)}
                    className={`rounded-lg border px-3.5 py-2.5 text-sm transition-colors hover:border-primary/50 hover:bg-muted ${
                      e.bcp47 === "hi" || e.bcp47 === "en" ? "border-primary/40 bg-primary/5 font-medium" : "border-border bg-background"
                    }`}
                  >
                    {e.nativeName} <span className="text-muted-foreground">· {e.englishName}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={tryKamlaDemo}
                className="inline-flex min-h-11 w-fit items-center gap-2 rounded-lg border border-dashed border-primary/50 bg-primary/5 px-3.5 py-2 text-sm font-medium text-primary hover:bg-primary/10"
              >
                <Microphone size={16} weight="duotone" aria-hidden="true" />
                <span>डेमो उदाहरण देखें · Kamla Devi (Fever &amp; Dizziness)</span>
              </button>
            </div>
          )}

          {stage === "consent" && (
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <FirstAidKit size={15} weight="duotone" className="text-primary" aria-hidden="true" />
                  <span>{isHindi ? "स्वास्थ्य विषय चुनें (WHO / NHM):" : "Choose topic (WHO / NHM guide):"}</span>
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {ILLNESS_PATHWAYS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => selectPathway(p.id)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        p.id === pathwayId ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background hover:bg-muted"
                      }`}
                    >
                      {pickLangText(p.title, intake?.language.bcp47 ?? "en")}
                    </button>
                  ))}
                </div>
              </div>

              {(
                [
                  ["microphone", isHindi ? "माइक्रोफ़ोन (बोलकर जवाब दें)" : "Microphone (voice answers)"],
                  ["camera", isHindi ? "कैमरा (दवाई पत्ता फ़ोटो)" : "Camera (medicine strip photo)"],
                  ["cloud", isHindi ? "डॉक्टर समीक्षा के लिए भेजें" : "Send to doctor queue"],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
                  <span className="flex items-center gap-2 text-sm">
                    <ShieldCheck size={16} weight="duotone" className="text-primary" aria-hidden="true" />
                    <span>{label}</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={consents[k]}
                    onChange={(e) => setConsents((c) => ({ ...c, [k]: e.target.checked }))}
                    className="size-5 accent-[var(--color-action)]"
                  />
                </label>
              ))}
              <button
                onClick={start}
                className="mt-1 rounded-lg bg-primary px-4 py-3 font-medium text-primary-foreground shadow-sm transition-colors hover:bg-primary/80"
              >
                {isHindi ? "जाँच शुरू करें" : "Start symptom check"}
              </button>
            </div>
          )}

          {stage === "chat" && q && (
            <div className="grid gap-2">
              {q.answer === "yes_no" && (
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => answer("yes")} className="rounded-lg bg-primary px-4 py-2.5 text-primary-foreground shadow-sm hover:bg-primary/80">
                    {isHindi ? "हाँ" : "Yes"}
                  </button>
                  <button onClick={() => answer("no")} className="rounded-lg border border-border bg-background px-4 py-2.5 hover:bg-muted">
                    {isHindi ? "नहीं" : "No"}
                  </button>
                  <button onClick={() => answer("unsure")} className="rounded-lg border border-border bg-background px-4 py-2.5 hover:bg-muted">
                    {isHindi ? "पता नहीं" : "Not sure"}
                  </button>
                </div>
              )}
              <div className="flex gap-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void sendText();
                  }}
                  placeholder={
                    listening
                      ? voiceNote || (isHindi ? "सुन रहे हैं…" : "Listening…")
                      : isHindi
                        ? "अपने शब्दों में लिखें या माइक दबाएँ…"
                        : "Type or tap mic to speak…"
                  }
                  className="min-h-12 flex-1 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                />
                <button
                  type="button"
                  onClick={toggleMic}
                  aria-label={listening ? "Stop voice input" : "Start voice input"}
                  title={listening ? "Stop voice input" : "Start voice input"}
                  className={`grid size-12 shrink-0 place-items-center rounded-lg border border-border transition-colors ${
                    listening ? "bg-danger text-canvas" : "bg-background hover:bg-muted"
                  }`}
                >
                  <Microphone size={20} weight="duotone" />
                </button>
                <button onClick={() => void sendText()} className="rounded-lg bg-primary px-4 text-primary-foreground shadow-sm hover:bg-primary/80">
                  {isHindi ? "भेजें" : "Send"}
                </button>
              </div>
              <div className="flex gap-4 text-sm">
                <button onClick={() => apply({ type: "choice", value: "repeat" })} className="text-primary hover:underline">
                  {isHindi ? "दोहराएँ" : "Repeat"}
                </button>
                <button onClick={back} className="text-primary hover:underline">
                  {isHindi ? "वापस" : "Back"}
                </button>
                <button onClick={stop} className="text-primary hover:underline">
                  {isHindi ? "सहेजें व सारांश देखें" : "Save & review"}
                </button>
              </div>
            </div>
          )}

          {stage === "emergency" && (
            <div className="grid gap-2">
              <p className="text-sm font-medium text-danger">
                {isHindi ? "आपातकालीन सहायता दिखाई जा रही है।" : "Emergency guidance is shown."}
              </p>
              <div className="flex flex-wrap gap-2">
                <a href="tel:112" className="inline-flex min-h-14 items-center rounded-lg bg-danger px-4 py-3 font-semibold text-canvas shadow-sm">
                  {isHindi ? "112 पर कॉल करें" : "Call 112"}
                </a>
                <button
                  onClick={() => {
                    setStage("summary");
                    if (intake) setIntake({ ...intake, step: { kind: "summary" } });
                  }}
                  className="rounded-lg border border-border bg-background px-4 py-3 hover:bg-muted"
                >
                  {isHindi ? "सहेजें" : "Save & exit"}
                </button>
              </div>
            </div>
          )}

          {stage === "summary" && (
            <div className="grid gap-2">
              <p className="text-sm">
                {isHindi ? "आपकी सारी जानकारी दर्ज हो गई है। डॉक्टर समीक्षा के लिए भेजें?" : "Everything is captured. Ready to send for clinician review?"}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => void submit()}
                  disabled={busy}
                  className="rounded-lg bg-primary px-4 py-3 font-medium text-primary-foreground shadow-sm hover:bg-primary/80 disabled:opacity-50"
                >
                  {busy ? (isHindi ? "भेजा जा रहा है…" : "Sending…") : isHindi ? "डॉक्टर को भेजें" : "Send to clinician"}
                </button>
                <button onClick={stop} className="rounded-lg border border-border bg-background px-4 py-3 hover:bg-muted">
                  {isHindi ? "फ़ोन पर रखें" : "Keep on device"}
                </button>
              </div>
            </div>
          )}

          {stage === "done" && (
            <div className="grid gap-2">
              <p className="text-sm text-muted-foreground">
                {isHindi ? `रिकॉर्ड ${caseId.slice(0, 8)} डॉक्टर के पास भेजा गया।` : `Case ${caseId.slice(0, 8)} sent for clinician review.`}
              </p>
              <div className="flex flex-wrap gap-2">
                <Link href={routePath("reminders")} className="rounded-lg bg-primary px-4 py-3 font-medium text-primary-foreground shadow-sm hover:bg-primary/80">
                  {isHindi ? "दवाइयाँ" : "Medicines"}
                </Link>
                <Link href={routePath("home")} className="rounded-lg border border-border bg-background px-4 py-3 hover:bg-muted">
                  {isHindi ? "होम" : "Home"}
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}