import { useStrings } from "@/i18n/useStrings";
import "../strings";
import type { DictationSession, DictationTarget } from "../model/dictation";

export interface DictationControlProps {
  readonly target: DictationTarget;
  readonly session?: DictationSession;
  /** Accessible suffix naming the field/fact, e.g. the field label. */
  readonly label?: string;
  readonly providerAvailable?: boolean;
  readonly reducedMotion?: boolean;
  readonly onDictate: () => void;
  readonly onConfirm?: () => void;
  readonly onReject?: () => void;
}

function targetKey(target: DictationTarget): string {
  return target.kind === "prescription" ? `prescription:${target.field}` : `fact:${target.factId}`;
}

/**
 * Clinician dictation control: dictate -> review transcript -> confirm or
 * reject before anything is applied. Rejecting discards the draft; a repair
 * result (empty/low confidence) asks to dictate again instead of applying.
 */
export function DictationControl({
  target,
  session,
  label,
  providerAvailable = true,
  reducedMotion = false,
  onDictate,
  onConfirm,
  onReject,
}: DictationControlProps): React.JSX.Element {
  const { text } = useStrings();
  const status = session?.status;
  const ariaSuffix = label === undefined ? "" : `: ${label}`;
  const dictateButton = (
    <button
      type="button"
      data-dictate
      data-dictate-target={targetKey(target)}
      disabled={!providerAvailable}
      aria-label={`${text("clinicianCase.dictate")}${ariaSuffix}`}
      onClick={onDictate}
      className="min-h-12 rounded-xl border border-border/60 bg-canvas px-3 py-2 text-sm font-semibold text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
    >
      {text("clinicianCase.dictate")}
    </button>
  );

  if (!providerAvailable && (session === undefined || status === "unavailable")) {
    return (
      <div data-dictation-control data-dictation-unavailable="true" data-reduced-motion={reducedMotion} className="mt-2 grid gap-1">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("clinicianCase.dictationUnavailable")}
        </p>
      </div>
    );
  }

  if (session === undefined) {
    return (
      <div data-dictation-control data-reduced-motion={reducedMotion} className="mt-2">
        {dictateButton}
      </div>
    );
  }

  if (status === "dictating") {
    return (
      <div data-dictation-control data-dictation-status="dictating" data-reduced-motion={reducedMotion} className="mt-2 grid gap-2">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("clinicianCase.dictationListening")}
        </p>
        {onReject !== undefined ? (
          <button
            type="button"
            data-dictation-reject
            onClick={onReject}
            className="min-h-12 rounded-xl border border-border/60 px-3 py-2 text-sm font-semibold"
          >
            {text("clinicianCase.dictationReject")}
          </button>
        ) : null}
      </div>
    );
  }

  if (status === "pending_confirm") {
    return (
      <div
        data-dictation-control
        data-dictation-pending="true"
        data-reduced-motion={reducedMotion}
        role="group"
        aria-live="polite"
        className="mt-2 grid gap-2 rounded-xl border border-primary/40 bg-primary/5 p-3"
      >
        <p className="text-sm font-semibold">{text("clinicianCase.dictationPending")}</p>
        <p data-dictation-text className="text-base leading-relaxed">
          {session.text}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-dictation-confirm
            onClick={onConfirm}
            className="min-h-12 rounded-xl border border-primary bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
          >
            {text("clinicianCase.dictationConfirm")}
          </button>
          <button
            type="button"
            data-dictation-reject
            onClick={onReject}
            className="min-h-12 rounded-xl border border-border/60 px-4 py-2 text-sm font-semibold"
          >
            {text("clinicianCase.dictationReject")}
          </button>
        </div>
      </div>
    );
  }

  if (status === "repair") {
    return (
      <div data-dictation-control data-dictation-repair={session.repairReason ?? "empty"} data-reduced-motion={reducedMotion} className="mt-2 grid gap-2">
        <p role="alert" aria-live="assertive" aria-atomic="true" className="text-sm leading-relaxed text-warning">
          {text("clinicianCase.dictationRepair")}
        </p>
        {dictateButton}
      </div>
    );
  }

  if (status === "confirmed") {
    return (
      <div data-dictation-control data-dictation-applied="true" data-reduced-motion={reducedMotion} className="mt-2">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("clinicianCase.dictationApplied")}
        </p>
      </div>
    );
  }

  if (status === "unavailable") {
    return (
      <div data-dictation-control data-dictation-unavailable="true" data-reduced-motion={reducedMotion} className="mt-2 grid gap-1">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("clinicianCase.dictationUnavailable")}
        </p>
      </div>
    );
  }

  return (
    <div data-dictation-control data-dictation-status={status} data-reduced-motion={reducedMotion} className="mt-2">
      {dictateButton}
    </div>
  );
}
