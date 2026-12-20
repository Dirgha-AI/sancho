import { useEffect, useMemo, useRef, useState } from "react";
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
import { DEMO_INBOX_CASES } from "../model/demoCases";
import { MemoryDisputeStore, openDisputeCounts, type DisputeStore } from "../model/disputeStore";
import type { CaseSource } from "../model/source";
import {
  clinicianInboxUsesStore,
  resolveClinicianInboxCases,
  type ClinicianHomeCase,
} from "../model/storeInbox";
import {
  OFFLINE_SNAPSHOT_KEY,
  offlineSnapshotFromInboxCases,
  readOfflineSnapshot,
  type OfflineSnapshot,
  type SnapshotStorage,
} from "../model/workflow";
import { ApproveMirrorPanel } from "./ApproveMirrorPanel";
import { ClinicianInbox, type ClinicianInboxCase } from "./ClinicianInbox";
import { OfflineSnapshotPanel } from "./ClinicianWorkflow";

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
 *
 * Case list (R3): explicit `cases` win; otherwise demo builds keep the
 * labelled static demo cases, while live builds (and an injected
 * `caseSource`) read the inbox from the case store via
 * `GET /v1/cases?status=needs_review` — never falling back to demo
 * fixtures — with loading/error states while that read is in flight or
 * has failed.
 */

export interface ClinicianHomeProps {
  /** Role stub for the demo mount. Only "clinician" sees the inbox. */
  readonly role?: string;
  readonly cases?: readonly ClinicianHomeCase[];
  /** Case-store source to read the inbox through (live builds default to the gateway source). */
  readonly caseSource?: CaseSource;
  /** Build/demo flag override; defaults to the web `VITE_DEMO_MODE` convention. */
  readonly demoMode?: boolean;
  /** Fetch implementation for the gateway case source (defaults to global `fetch`). */
  readonly fetchFn?: typeof fetch;
  /** Bearer token for the live gateway read, when the embedding session has one. */
  readonly accessToken?: string;
  readonly speechProvider?: BriefSpeechProvider;
  readonly disputeStore?: DisputeStore;
  readonly nowISO?: string;
  /** Offline read: preloaded snapshot (tests/demo) or storage backing the last saved queue list. */
  readonly offlineSnapshot?: OfflineSnapshot;
  readonly offlineStorage?: SnapshotStorage;
  /** Test seam: start in the store-load-failed state so the offline fallback renders synchronously. */
  readonly initialStoreError?: boolean;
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
  const nowISO = props.nowISO ?? new Date().toISOString();

  // R3: live builds (or an injected case source) read the inbox from the case
  // store; demo builds render the labelled static demo cases synchronously.
  // The source/fetch seams are captured once so an inline prop cannot refetch-loop.
  const usesStore = clinicianInboxUsesStore({
    ...(props.cases === undefined ? {} : { cases: props.cases }),
    ...(props.caseSource === undefined ? {} : { caseSource: props.caseSource }),
    ...(props.demoMode === undefined ? {} : { demoMode: props.demoMode }),
  });
  const storeInputRef = useRef({
    caseSource: props.caseSource,
    demoMode: props.demoMode,
    fetchFn: props.fetchFn,
    accessToken: props.accessToken,
    offlineStorage: props.offlineStorage,
    nowISO,
  });
  const [storeCases, setStoreCases] = useState<readonly ClinicianHomeCase[] | null>(null);
  const [storeLoadFailed, setStoreLoadFailed] = useState(props.initialStoreError ?? false);
  const [offlineSnapshot, setOfflineSnapshot] = useState<OfflineSnapshot | null>(props.offlineSnapshot ?? null);
  useEffect(() => {
    if (!usesStore || role !== "clinician") return;
    let cancelled = false;
    const input = storeInputRef.current;
    void resolveClinicianInboxCases({
      ...(input.caseSource === undefined ? {} : { caseSource: input.caseSource }),
      ...(input.demoMode === undefined ? {} : { demoMode: input.demoMode }),
      ...(input.fetchFn === undefined ? {} : { fetchFn: input.fetchFn }),
      ...(input.accessToken === undefined ? {} : { accessToken: input.accessToken }),
    })
      .then((loaded) => {
        if (cancelled) return;
        setStoreCases(loaded);
        if (input.offlineStorage !== undefined) {
          try {
            const snapshot = offlineSnapshotFromInboxCases(loaded, input.nowISO);
            input.offlineStorage.setItem(OFFLINE_SNAPSHOT_KEY, JSON.stringify(snapshot));
          } catch {
            // Offline snapshot is best-effort; live inbox rendering never depends on storage.
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        setStoreLoadFailed(true);
        if (input.offlineStorage !== undefined) {
          const cached = readOfflineSnapshot(input.offlineStorage);
          if (cached !== null) setOfflineSnapshot(cached);
        }
      });
    return () => {
      cancelled = true;
    };
    // Mount-once by design: the case-source seams are captured in storeInputRef.
  }, [usesStore, role]);
  const storePending = usesStore && storeCases === null && !storeLoadFailed;
  const cases: readonly ClinicianHomeCase[] = props.cases ?? (usesStore ? (storeCases ?? []) : DEMO_INBOX_CASES);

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
          setPlayback(() => ({ caseId: playingCaseRef.current, part, total, state: "playing" }));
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

  if (storePending) {
    return (
      <section className="grid gap-5">
        <p role="status" data-testid="clinician-inbox-loading" className="text-sm text-muted-foreground">
          Loading clinician inbox…
        </p>
      </section>
    );
  }

  if (usesStore && storeLoadFailed) {
    if (offlineSnapshot !== null) {
      return (
        <section className="grid min-w-0 gap-5">
          <OfflineSnapshotPanel snapshot={offlineSnapshot} />
        </section>
      );
    }
    return (
      <section className="grid gap-5">
        <p role="alert" data-testid="clinician-inbox-error" className="text-sm text-muted-foreground">
          Clinician inbox unavailable. Cases could not be loaded from the case store.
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
    const inboxCase = cases.find((candidate) => candidate.id === caseLike.id) ?? caseLike;
    const segments = buildCaseBrief(inboxCase);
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
          actionLabel={`Approve reminder tomorrow morning for ${selectedCase.name ?? selectedCase.id}`}
          factId={selectedCase.facts[0]?.id}
          text={text}
          disputeStore={disputeStore}
          onDispute={() => setDisputeTick((tick) => tick + 1)}
        />
      ) : null}
    </section>
  );
}
