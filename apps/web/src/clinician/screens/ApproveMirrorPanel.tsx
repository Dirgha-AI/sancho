import { useState } from "react";
import type * as React from "react";
import {
  isIntentExpired,
  makeApprovalIntent,
  reduceApproveMirror,
  type ApproveMirrorEvent,
  type ApproveMirrorState,
  type ConfirmVia,
  type MirrorPath,
} from "../model/approveMirror";
import type { DisputeStore } from "../model/disputeStore";
import "../strings";

/**
 * Approve-by-voice mirror panel (clinician inbox PR2).
 *
 * UI shell over the pure `approveMirror` machine: the exact action is
 * shown, the mirror must complete (Play the approval back, stubbed here,
 * or the explicit "I have read it" path — recorded distinctly in the
 * confirmed state) before Confirm arms. Confirm is a 56px tap target;
 * the voice-confirm button is a stub prop the parent wires to speech
 * recognition later. Dispute is a stub record callback — no persistence
 * engine in this PR (patient re-ask queue is PR3).
 */

export interface DisputeRecord {
  readonly caseId: string;
  readonly factId: string;
  readonly byRole: "clinician";
  readonly atISO: string;
  /** PR3: present when the dispute was persisted through a DisputeStore. */
  readonly id?: string;
  readonly status?: "open" | "reask_sent" | "resolved";
  readonly reasonText?: string;
}

export interface ApproveMirrorPanelProps {
  readonly caseId: string;
  readonly caseVersion: string;
  /** Exact action in plain words, e.g. "Approve reminder tomorrow morning for Kamla". */
  readonly actionLabel: string;
  readonly factId?: string;
  readonly text: (key: string) => string;
  /** Injected clock for tests/demo; defaults to Date.now() at action time. */
  readonly nowMs?: number;
  /** Test/demo seam: start already through the mirror via this completion path. */
  readonly initialMirroredVia?: MirrorPath;
  readonly onConfirm?: (result: { readonly via: ConfirmVia; readonly mirrorPath: MirrorPath }) => void;
  /** Voice-confirm stub hook, invoked when the voice-confirm button is used. */
  readonly onVoiceConfirm?: () => void;
  readonly onDispute?: (record: DisputeRecord) => void;
  /** PR3: when supplied, the dispute button persists through this store first. */
  readonly disputeStore?: DisputeStore;
  /** PR3: clinician's stored question for the patient re-ask, if any. */
  readonly disputeReasonText?: string;
}

function mirrorParts(actionLabel: string): readonly string[] {
  const parts = actionLabel.split(/(?<=\.)\s+/).filter((part) => part.trim().length > 0);
  return parts.length > 0 ? parts : [actionLabel];
}

export function ApproveMirrorPanel(props: ApproveMirrorPanelProps): React.JSX.Element {
  const { caseId, caseVersion, actionLabel, factId, text, onConfirm, onVoiceConfirm, onDispute, disputeStore, disputeReasonText } = props;
  const now = (): number => props.nowMs ?? Date.now();

  const [state, setState] = useState<ApproveMirrorState>(() => {
    if (props.initialMirroredVia === undefined) return { status: "idle" };
    const intent = makeApprovalIntent({ caseId, caseVersion, actionLabel }, now());
    return { status: "mirrored", intent, mirrorPath: props.initialMirroredVia };
  });

  const dispatch = (event: ApproveMirrorEvent): void => {
    const result = reduceApproveMirror(state, event);
    setState(result.state);
    if (result.effect === "confirmed" && result.state.status === "confirmed") {
      onConfirm?.({ via: result.state.via, mirrorPath: result.state.mirrorPath });
    }
  };

  const expired =
    (state.status === "mirroring" || state.status === "mirrored") &&
    isIntentExpired(state.intent, now());
  const status = expired ? "expired" : state.status;
  const parts = mirrorParts(actionLabel);
  const mirrored = state.status === "mirrored" || state.status === "confirmed";
  const completedParts = mirrored ? parts.length : 0;
  const mirrorPath: MirrorPath | undefined =
    state.status === "mirrored" || state.status === "confirmed" ? state.mirrorPath : undefined;

  const handleConfirm = (via: ConfirmVia): void => {
    if (via === "voice") onVoiceConfirm?.();
    dispatch({ type: "confirm", via, nowMs: now(), currentCaseVersion: caseVersion });
  };

  const buttonClass = "min-h-14 min-w-14 rounded-xl border px-5 text-base font-semibold disabled:opacity-50";

  return (
    <section
      data-testid="approve-mirror"
      data-state={status}
      data-mirror-path={mirrorPath}
      data-confirm-via={state.status === "confirmed" ? state.via : undefined}
      className="grid gap-3 rounded-xl border p-4"
    >
      <p data-testid="approve-action" className="text-base font-semibold">
        {actionLabel}
      </p>
      <p data-testid="approve-progress">
        {completedParts} of {parts.length} {text("clinicianInbox.mirror.parts")}
      </p>
      {status === "expired" ? (
        <p data-testid="approve-expired">{text("clinicianInbox.mirror.expired")}</p>
      ) : null}
      {state.status === "confirmed" ? (
        <p data-testid="approve-confirmed" role="status">
          {text("clinicianInbox.mirror.confirmed")}
        </p>
      ) : null}
      {state.status === "idle" ? (
        <button
          type="button"
          className={buttonClass}
          onClick={() =>
            dispatch({
              type: "intentSpoken",
              intent: { caseId, caseVersion, actionLabel },
              nowMs: now(),
            })
          }
        >
          {text("clinicianInbox.mirror.approve")}
        </button>
      ) : null}
      {state.status === "mirroring" && !expired ? (
        <>
          <button
            type="button"
            className={buttonClass}
            onClick={() => dispatch({ type: "mirrorCompleted", path: "played", nowMs: now() })}
          >
            {text("clinicianInbox.mirror.playMirror")}
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => dispatch({ type: "mirrorCompleted", path: "read", nowMs: now() })}
          >
            {text("clinicianInbox.mirror.readIt")}
          </button>
        </>
      ) : null}
      {state.status !== "confirmed" && state.status !== "idle" && !expired ? (
        <>
          <button
            type="button"
            className={buttonClass}
            disabled={state.status !== "mirrored"}
            onClick={() => handleConfirm("tap")}
          >
            {text("clinicianInbox.mirror.confirm")}
          </button>
          <button
            type="button"
            className={buttonClass}
            disabled={state.status !== "mirrored"}
            onClick={() => handleConfirm("voice")}
          >
            {text("clinicianInbox.mirror.confirmByVoice")}
          </button>
          <button
            type="button"
            className={buttonClass}
            onClick={() => {
              const atISO = new Date(now()).toISOString();
              const base = {
                caseId,
                factId: factId ?? "",
                byRole: "clinician" as const,
                atISO,
                ...(disputeReasonText !== undefined ? { reasonText: disputeReasonText } : {}),
              };
              if (disputeStore !== undefined) {
                const stored = disputeStore.append(base);
                onDispute?.({
                  caseId: stored.caseId,
                  factId: stored.factId,
                  byRole: stored.byRole,
                  atISO: stored.atISO,
                  id: stored.id,
                  status: stored.status,
                  ...(stored.reasonText !== undefined ? { reasonText: stored.reasonText } : {}),
                });
              } else {
                onDispute?.(base);
              }
            }}
          >
            {text("clinicianInbox.mirror.dispute")}
          </button>
        </>
      ) : null}
    </section>
  );
}
