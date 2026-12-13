import { useEffect, useRef, useState } from "react";
import {
  ArrowCounterClockwise,
  ArrowRight,
  CaretDown,
  CaretUp,
  ListBullets,
  Pause,
  Play,
  SpeakerHigh,
  Stop,
} from "@phosphor-icons/react";
import { CompanionPanel } from "./CompanionPanel";
import { TranscriptPanel } from "./TranscriptPanel";
import { VisitSummarySection } from "./VisitSummarySection";
import {
  deriveVisitSummary,
  KAMLA_SCRIPT,
  lineText,
  type DemoLine,
  type DemoRole,
} from "./data/kamlaScript";
import { useDemoSpeech } from "./useDemoSpeech";

function latestOfRole(role: DemoRole, atIndex: number): DemoLine | null {
  for (let i = Math.min(atIndex, KAMLA_SCRIPT.length - 1); i >= 0; i -= 1) {
    const line = KAMLA_SCRIPT[i];
    if (line !== undefined && line.role === role) return line;
  }
  return null;
}

/**
 * The v5 demo walkthrough: a scripted, synthetic Kamla Devi visit with a
 * caption stage, karaoke word highlight, companion timeline and a derived
 * visit summary. It is deliberately standalone from the live chat: fixed
 * lines, fixed order, no model call and no microphone.
 */
export function DemoV5Screen({ languageTag }: { readonly languageTag: string }): React.JSX.Element {
  const isHindi = languageTag === "hi" || languageTag === "hi-Latn";
  const { playLine, stop, speakingRole, progress } = useDemoSpeech();
  const [index, setIndex] = useState(0);
  const [completed, setCompleted] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const runToken = useRef(0);

  const run = async (startIndex: number, resetCompleted: boolean): Promise<void> => {
    const token = ++runToken.current;
    if (resetCompleted) setCompleted(0);
    setPlaying(true);
    for (let i = startIndex; i < KAMLA_SCRIPT.length; i += 1) {
      if (token !== runToken.current) return;
      const line = KAMLA_SCRIPT[i];
      if (line === undefined) break;
      setIndex(i);
      await playLine({
        role: line.role,
        text: lineText(line, isHindi),
        languageTag: isHindi ? "hi" : "en",
      });
      if (token !== runToken.current) return;
      setCompleted(i + 1);
    }
    if (token === runToken.current) setPlaying(false);
  };

  const pause = (): void => {
    runToken.current += 1;
    stop();
    setPlaying(false);
  };

  const reset = (): void => {
    runToken.current += 1;
    stop();
    setPlaying(false);
    setIndex(0);
    setCompleted(0);
  };

  const play = (): void => {
    if (playing) {
      pause();
      return;
    }
    if (completed >= KAMLA_SCRIPT.length) {
      void run(0, true);
      return;
    }
    void run(index, false);
  };

  const next = (): void => {
    const target = Math.min(index + 1, KAMLA_SCRIPT.length - 1);
    const wasPlaying = playing;
    runToken.current += 1;
    stop();
    setPlaying(false);
    setIndex(target);
    if (wasPlaying) void run(target, false);
  };

  const replay = (): void => {
    runToken.current += 1;
    stop();
    setCompleted(0);
    setIndex(0);
    void run(0, true);
  };

  // A language switch restarts the walkthrough in the other language.
  useEffect(() => {
    runToken.current += 1;
    stop();
    setPlaying(false);
    setIndex(0);
    setCompleted(0);
  }, [isHindi, stop]);

  const current = KAMLA_SCRIPT[index];
  const agentLine = latestOfRole("agent", index);
  const kamalaLine = latestOfRole("kamala", index);
  const agentIndex = agentLine === null ? -1 : KAMLA_SCRIPT.indexOf(agentLine);
  const agentWords = agentLine === null ? [] : lineText(agentLine, isHindi).split(/\s+/).filter(Boolean);
  const highlighting = speakingRole === "agent" && current?.role === "agent";
  const highlighted = highlighting
    ? Math.min(agentWords.length, Math.floor(progress * agentWords.length))
    : completed > agentIndex && agentIndex >= 0
      ? agentWords.length
      : 0;
  const percent = Math.round(progress * 100);
  const finished = completed >= KAMLA_SCRIPT.length;
  const atLastLine = index >= KAMLA_SCRIPT.length - 1;

  return (
    <main className="mx-auto grid w-full max-w-6xl gap-5 px-4 py-6 sm:px-6">
      <header className="grid gap-2">
        <p className="font-mono text-[11px] tracking-[0.18em] text-primary uppercase">
          {isHindi ? "डेमो वॉकथ्रू" : "Demo walkthrough"}
        </p>
        <h1 className="text-balance font-display text-2xl leading-tight font-semibold sm:text-3xl">
          {isHindi ? "साँचो वॉइस डेमो · कमला देवी" : "Sancho voice demo · Kamla Devi"}
        </h1>
        <p className="max-w-3xl text-pretty leading-relaxed text-ink-muted">
          {isHindi
            ? "यह एक स्क्रिप्टेड, नकली बातचीत है — कमला देवी के बुखार, खाँसी और चक्कर की विज़िट का रीप्ले। जवाब तय किए हुए टेक्स्ट हैं, असली AI नहीं; माइक्रोफ़ोन नहीं चलता।"
            : "A scripted, synthetic conversation that replays Kamla Devi's fever, cough and dizziness visit. The replies are fixed text, not live AI, and no microphone is used."}
        </p>
      </header>

      <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 content-start gap-4">
          <section
            aria-label={isHindi ? "कैप्शन स्टेज" : "Caption stage"}
            className="grid min-w-0 gap-4 rounded-2xl border border-border/30 bg-card p-4 shadow-soft sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                data-testid="demo-v5-synthetic-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-[var(--color-pastel-mint)] px-3 py-1 font-mono text-[11px] font-semibold tracking-wider text-primary uppercase"
              >
                {isHindi ? "नकली डेमो · स्क्रिप्टेड" : "Synthetic demo · scripted"}
              </span>
              <span className="font-mono text-xs text-ink-muted tabular-nums">
                {percent}%
              </span>
            </div>

            <div className="grid min-w-0 gap-4" aria-live="polite">
              {kamalaLine !== null ? (
                <div className="grid min-w-0 gap-0.5">
                  <p className="text-xs font-semibold text-ink-muted">Kamla Devi</p>
                  <p className="line-clamp-3 text-sm leading-relaxed break-words text-ink-muted">
                    {lineText(kamalaLine, isHindi)}
                  </p>
                </div>
              ) : null}

              <div className="grid min-w-0 gap-1.5">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                  <SpeakerHigh size={14} weight="duotone" aria-hidden="true" />
                  Sancho
                </p>
                {agentLine !== null ? (
                  <p
                    data-testid="demo-v5-stage-line"
                    className="font-editorial text-2xl leading-snug tracking-tight break-words sm:text-3xl"
                  >
                    {agentWords.map((word, wordIndex) => (
                      <span
                        key={`${agentLine.id}-${wordIndex}`}
                        className={wordIndex < highlighted ? "text-ink" : "text-ink/35"}
                      >
                        {word}
                        {wordIndex < agentWords.length - 1 ? " " : ""}
                      </span>
                    ))}
                  </p>
                ) : (
                  <p className="font-editorial text-2xl leading-snug text-ink-muted sm:text-3xl">
                    {isHindi ? "साँचो का जवाब यहाँ दिखेगा…" : "Sancho's reply appears here…"}
                  </p>
                )}
              </div>

              <div
                role="progressbar"
                aria-label={isHindi ? "डेमो पंक्ति प्रगति" : "Demo line progress"}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="h-1.5 w-full overflow-hidden rounded-full bg-surface"
              >
                <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={play}
                className="inline-flex min-h-14 items-center justify-center gap-2 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {playing ? (
                  <Pause size={18} weight="fill" aria-hidden="true" />
                ) : (
                  <Play size={18} weight="fill" aria-hidden="true" />
                )}
                {playing
                  ? isHindi
                    ? "रोकें"
                    : "Pause"
                  : finished
                    ? isHindi
                      ? "फिर चलाएँ"
                      : "Replay"
                    : isHindi
                      ? "चलाएँ"
                      : "Play"}
              </button>

              <button
                type="button"
                onClick={next}
                disabled={atLastLine && finished}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-border/50 bg-background px-4 text-sm font-medium transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <ArrowRight size={16} weight="bold" aria-hidden="true" />
                {isHindi ? "अगला" : "Next"}
              </button>

              <button
                type="button"
                onClick={replay}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-border/50 bg-background px-4 text-sm font-medium transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <ArrowCounterClockwise size={16} weight="bold" aria-hidden="true" />
                {isHindi ? "शुरू से" : "Replay from start"}
              </button>

              <button
                type="button"
                onClick={reset}
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-border/50 bg-background px-4 text-sm font-medium transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Stop size={16} weight="bold" aria-hidden="true" />
                {isHindi ? "रोकें" : "Stop"}
              </button>

              <button
                type="button"
                onClick={() => setTranscriptOpen((open) => !open)}
                aria-expanded={transcriptOpen}
                aria-controls="demo-v5-transcript"
                className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-border/50 bg-background px-4 text-sm font-medium transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <ListBullets size={16} weight="bold" aria-hidden="true" />
                {isHindi ? "ट्रांसक्रिप्ट" : "Transcript"}
                {transcriptOpen ? (
                  <CaretUp size={14} weight="bold" aria-hidden="true" />
                ) : (
                  <CaretDown size={14} weight="bold" aria-hidden="true" />
                )}
              </button>
            </div>
          </section>

          {transcriptOpen ? <TranscriptPanel isHindi={isHindi} completed={completed} /> : null}

          {finished ? (
            <VisitSummarySection summary={deriveVisitSummary(KAMLA_SCRIPT)} isHindi={isHindi} />
          ) : null}
        </div>

        <CompanionPanel isHindi={isHindi} completed={completed} />
      </div>

      <p className="text-xs leading-relaxed text-ink-muted">
        {isHindi
          ? "यह एक नकली, स्क्रिप्टेड डेमो है — असली AI या असली मरीज़ नहीं। साँचो निदान या दवा नहीं बताता।"
          : "This is a synthetic, scripted demo — not live AI and not a real patient. Sancho never diagnoses or prescribes."}
      </p>
    </main>
  );
}
