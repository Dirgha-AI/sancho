import { useMemo, useRef, useState } from "react";
import type * as React from "react";
import { useStrings } from "@/i18n/useStrings";
import "../strings";
import { buildCaseBrief } from "../model/clinicianBrief";
import {
  BriefPlaybackController,
  WebBriefSpeechProvider,
  type BriefPlaybackState,
  type BriefSpeechProvider,
} from "../model/briefSpeech";
import { DEMO_INBOX_CASES, type DemoClinicianCase } from "../model/demoCases";
import { MemoryDisputeStore, openDisputeCounts, type DisputeStore } from "../model/disputeStore";
import { ApproveMirrorPanel } from "./ApproveMirrorPanel";
import { ClinicianInbox, type ClinicianInboxCase } from "./ClinicianInbox";

/**
 * Clinician home surface (inbox PR4): inbox + brief playback + approval
 * mirror, mounted behind a clinician role gate.
 *
 * Role gate is a prop stub in this PR (`role="clinician"` from the demo
 * page): any other role renders only the plain denied line — no counts,
 * no case names, no fixture words. Play on a card drives the brief
 * segments (`buildCaseBrief`) through the injected speech provider;
 * tapping Play again while playing barges in (stop). Approve opens the
 * PR2 mirror panel for the selected case, wired to the PR3 dispute store.
 */

export interface ClinicianHomeProps {
  /** Role stub for the demo mount. Only "clinician" sees the inbox. */
  readonly role?: string;
  readonly cases?: readonly DemoClinicianCase[];
  readonly speechProvider?: BriefSpeechProvider;
  readonly disputeStore?: DisputeStore;
  readonly nowISO?: string;
}

interface PlaybackView {
  readonly caseId: string | null;
  readonly part: number;
  readonly total: number;
  readonly state: BriefPlaybackState;
}

export function ClinicianHome(props: ClinicianHomeProps): React.JSX.Element {
  const { text } = useStrings();
  const role = props.role ?? "clinician";
  const cases = props.cases ?? DEMO_INBOX_CASES;
  const nowISO = props.nowISO ?? new Date().toISOString();

  const defaultStoreRef = useRef<DisputeStore | null>(null);
  if (defaultStoreRef.current === null && props.disputeStore === undefined) {
    defaultStoreRef.current = new MemoryDisputeStore();
  }
  const disputeStore = props.disputeStore ?? defaultStoreRef.current!;

  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [playback, setPlayback] = useState<PlaybackView>({ caseId: null, part: 0, total: 0, state: "idle" });
  const [playbackError, setPlaybackError] = useState(false);
  const [disputeTick, setDisputeTick] = useState(0);
  void disputeTick;

  const controllerRef = useRef<BriefPlaybackController | null>(null);
  const playingCaseRef = useRef<string | null>(null);
  const getController = (): BriefPlaybackController => {
    if (controllerRef.current === null) {
      const provider = props.speechProvider ?? new WebBriefSpeechProvider();
      controllerRef.current = new BriefPlaybackController(provider, {
        onProgress: (part, total) => {
          setPlayback((prev) => ({ caseId: playingCaseRef.current, part, total, state: "playing" }));
        },
        onStateChange: (state) => {
          if (state === "error") {
            setPlayback((prev) => ({ ...prev, state }));
            return;
          }
          setPlayback((prev) => ({ ...prev, state }));
        },
        onError: () => {
          setPlaybackError(true);
        },
      });
    }
    return controllerRef.current;
  };

  const openCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const inboxCase of cases) {
      const open = disputeStore.listByCase(inboxCase.id).filter((r) => r.status === "open").length;
      if (open > 0) counts[inboxCase.id] = open;
    }
    // Include any counts for cases not in this list via the shared helper shape.
    return { ...openDisputeCounts([]), ...counts };
  }, [cases, disputeStore, disputeTick]);

  if (role !== "clinician") {
    return (
      <section aria-labelledby="clinician-home-denied">
        <p id="clinician-home-denied" data-testid="clinician-denied" className="text-lg">
          {text("clinicianHome.denied")}
        </p>
      </section>
    );
  }

  const handlePlayBrief = (caseLike: ClinicianInboxCase): void => {
    const controller = getController();
    if (controller.isPlaying && playingCaseRef.current === caseLike.id) {
      controller.stop();
      playingCaseRef.current = null;
      return;
    }
    const demoCase = cases.find((candidate) => candidate.id === caseLike.id) ?? caseLike;
    const segments = buildCaseBrief(demoCase);
    playingCaseRef.current = caseLike.id;
    setPlaybackError(false);
    void controller.playSegments(
      segments.map((segment) => segment.text),
      { lang: caseLike.languageTag ?? "en" },
    );
  };

  const selectedCase = cases.find((candidate) => candidate.id === selectedCaseId) ?? null;

  return (
    <section className="grid gap-5">
      <ClinicianInbox
        cases={cases}
        onOpen={setSelectedCaseId}
        onPlayBrief={handlePlayBrief}
        nowISO={nowISO}
        openDisputeCounts={openCounts}
      />
      {playback.total > 0 ? (
        <p data-testid="brief-progress">
          {text("clinicianHome.part")} {playback.part} of {playback.total}
        </p>
      ) : null}
      {playbackError ? (
        <p data-testid="brief-error" role="alert">
          {text("clinicianHome.playbackError")}
        </p>
      ) : null}
      {selectedCase !== null ? (
        <ApproveMirrorPanel
          caseId={selectedCase.id}
          caseVersion={selectedCase.version}
          actionLabel={`Approve reminder tomorrow morning for ${selectedCase.name}`}
          factId={selectedCase.facts[0]?.id}
          text={text}
          disputeStore={disputeStore}
          onDispute={() => setDisputeTick((tick) => tick + 1)}
        />
      ) : null}
    </section>
  );
}
