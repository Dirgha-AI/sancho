import { useMemo, useRef, useState } from "react";
import type * as React from "react";
import { browserStorage } from "@/i18n/prefs";
import "./strings";
import { Link } from "@/ui/router";
import { ChoiceCards } from "./ChoiceCards";
import { ExplainerPlayer } from "./ExplainerPlayer";
import { buildApprovedDemoBrief } from "./fixture";
import { buildExplainerSegments } from "./segments";
import { WebSpeechProvider, type SpeechProvider } from "./speechProvider";
import { TimelineBar } from "./TimelineBar";
import { WatchForList } from "./WatchForList";

/**
 * Post-approval explainer screen (R12 PR4, demo-data only).
 *
 * Gate: without demo approval (`approvedDemo` false) the screen renders
 * only the plain waiting line — no fixture text, no player, no segments.
 * With approval it plays the approved **demo** brief
 * (`buildApprovedDemoBrief`, labelled by the synthetic chip) through the
 * PR2/PR3 player + diagram sync. The teach-back hook is a stub that only
 * records local state (`idle` → `requested`); no ASR runs in this PR.
 */

export const DEMO_EXPLAINER_APPROVED_KEY = "sancho.demo.explainerApproved";

/** Marks the demo approval signal the explainer route gate reads. Demo only. */
export function markExplainerDemoApproved(): void {
  try {
    browserStorage()?.setItem(DEMO_EXPLAINER_APPROVED_KEY, "1");
  } catch {
    // Storage unavailable (SSR/private mode): the gate simply stays closed.
  }
}

export function readExplainerDemoApproved(): boolean {
  try {
    return browserStorage()?.getItem(DEMO_EXPLAINER_APPROVED_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Entry affordance shown on the demo approval-complete surface only
 * (rendered by the clinician demo form in its `done` branch).
 */
export function DemoExplainerEntryButton({
  href,
  label,
}: {
  readonly href: string;
  readonly label: string;
}): React.JSX.Element {
  return (
    <a
      href={href}
      data-testid="explainer-entry"
      className="inline-flex min-h-14 items-center justify-center rounded-xl border px-5 text-base font-semibold"
    >
      {label}
    </a>
  );
}

export interface ExplainerScreenProps {
  /** Approval gate. False renders the waiting state and nothing clinical. */
  readonly approvedDemo: boolean;
  readonly text: (key: string) => string;
  readonly lang?: string;
  /** Injected speech provider for tests/preflight; defaults to WebSpeechProvider. */
  readonly voiceProvider?: SpeechProvider;
  /**
   * Embedder preflight: the device reported no usable voice. Sets manual
   * mode (player `voice` prop withheld) and shows the fallback label
   * immediately. The player's own attempt-based fallback still applies
   * when this is unset.
   */
  readonly voiceUnavailable?: boolean;
  /** Teach-back stub sink: receives the local stub state name only. */
  readonly onTeachBackStub?: (state: string) => void;
}

export function ExplainerScreen(props: ExplainerScreenProps): React.JSX.Element {
  const { approvedDemo, text, lang = "en", voiceProvider, voiceUnavailable = false, onTeachBackStub } = props;
  const [activeSegmentId, setActiveSegmentId] = useState<string | null>(null);
  const [teachBackState, setTeachBackState] = useState<"idle" | "requested">("idle");
  const defaultProviderRef = useRef<SpeechProvider | null>(null);
  if (defaultProviderRef.current === null && voiceProvider === undefined) {
    defaultProviderRef.current = new WebSpeechProvider();
  }

  const brief = useMemo(() => (approvedDemo ? buildApprovedDemoBrief() : null), [approvedDemo]);
  const segments = useMemo(
    () =>
      brief === null
        ? []
        : buildExplainerSegments(brief, { teachBackText: text("explainer.teachBack.prompt") }).segments,
    [brief, text],
  );

  if (!approvedDemo || brief === null) {
    return (
      <section aria-labelledby="explainer-waiting">
        <p id="explainer-waiting" data-testid="explainer-waiting" className="text-lg">
          {text("explainer.waiting")}
        </p>
      </section>
    );
  }

  const provider = voiceProvider ?? defaultProviderRef.current!;
  return (
    <section aria-label={text("explainer.demoChip")} className="grid gap-6">
      <p
        data-testid="explainer-demo-chip"
        className="w-fit rounded-full border px-4 py-1 text-sm font-semibold"
      >
        {text("explainer.demoChip")}
      </p>
      {voiceUnavailable ? (
        <p data-testid="explainer-voice-unavailable">{text("explainer.player.voiceUnavailable")}</p>
      ) : null}
      <ExplainerPlayer
        segments={segments}
        text={text}
        voice={voiceUnavailable ? undefined : { provider, lang }}
        onSegmentStart={setActiveSegmentId}
        onSegmentTap={setActiveSegmentId}
        onTeachBack={() => {
          setTeachBackState("requested");
          onTeachBackStub?.("requested");
        }}
      />
      {teachBackState === "requested" ? (
        <p data-testid="explainer-teachback-state">requested</p>
      ) : null}
      <ChoiceCards choices={brief.choices} text={text} activeSegmentId={activeSegmentId} />
      <TimelineBar items={brief.timeline} text={text} activeSegmentId={activeSegmentId} />
      <WatchForList items={brief.watchFors} text={text} />
    </section>
  );
}
