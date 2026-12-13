import { Button } from "@/ui/button";
import { cn } from "@/ui/utils";
import {
  READBACK_CHOICES,
  highRiskTokens,
  splitHighRiskTranscript,
  type EntitySpan,
  type ReadBackChoice,
  type ReadBackReason,
} from "@/intake/readback";

export { MAX_READBACK_RETRIES, decideReadBack, shouldShowReadBackMirror, needsReadBackClinicianReview } from "@/intake/readback";
export type { EntitySpan, ReadBackChoice, ReadBackReason } from "@/intake/readback";

export interface ReadBackMirrorLabels {
  readonly title: string;
  readonly confirm: string;
  readonly retry: string;
  readonly unsure: string;
  readonly checkMedicines: string;
  readonly mayStillMishear: string;
}

export interface ReadBackMirrorProps {
  /** The final transcript, already resolved by the caller. Never an interim stream. */
  readonly transcript: string;
  /** Optional provider entity spans; when present they are the highlighted tokens. */
  readonly entitySpans?: readonly EntitySpan[];
  readonly labels: ReadBackMirrorLabels;
  readonly onChoice: (choice: ReadBackChoice) => void;
}

const CHOICE_LABEL_KEY: Readonly<Record<ReadBackChoice, "confirm" | "retry" | "unsure">> = {
  confirm: "confirm",
  retry: "retry",
  unsure: "unsure",
};

/**
 * The read-back mirror: what was heard, in the patient's own words, with the three
 * large tap choices (confirm / didn't-catch-say-again / not sure). High-risk tokens
 * (medicine names, doses, numbers) are marked so they can be checked; the panel
 * never shows a score and never implies the rest is guaranteed correct.
 */
export function ReadBackMirror({ transcript, entitySpans = [], labels, onChoice }: ReadBackMirrorProps): React.JSX.Element {
  const segments = splitHighRiskTranscript(transcript, entitySpans);
  const tokens = highRiskTokens(segments);
  return (
    <section data-readback-mirror aria-live="polite" className="mt-4 rounded-xl border border-warning/50 bg-warning/10 p-4">
      <h2 className="text-lg font-semibold">{labels.title}</h2>
      <p data-readback-transcript className="mt-2 text-lg leading-relaxed">
        {segments.map((segment, index) =>
          segment.highRisk ? (
            <mark key={index} data-high-risk-token className="rounded bg-warning/30 px-1 font-semibold text-inherit">
              {segment.text}
            </mark>
          ) : (
            <span key={index}>{segment.text}</span>
          ),
        )}
      </p>
      {tokens.length > 0 ? (
        <p data-readback-check className="mt-2 text-base font-medium">
          {labels.checkMedicines}: {tokens.join(", ")}
        </p>
      ) : null}
      <p className="mt-1 text-base leading-relaxed text-muted-foreground">{labels.mayStillMishear}</p>
      <div role="group" aria-label={labels.title} className="mt-3 grid gap-2">
        {READBACK_CHOICES.map((choice) => (
          <Button
            key={choice}
            type="button"
            variant={choice === "confirm" ? "default" : "outline"}
            data-readback-choice={choice}
            className={cn("min-h-14 min-w-14 w-full justify-center whitespace-normal text-center text-lg")}
            onClick={() => onChoice(choice)}
          >
            {labels[CHOICE_LABEL_KEY[choice]]}
          </Button>
        ))}
      </div>
    </section>
  );
}

export interface ReadBackClinicianReviewLabels {
  readonly title: string;
  readonly reasonNotSure: string;
  readonly reasonDidntCatch: string;
  readonly continueLabel: string;
}

export interface ReadBackClinicianReviewProps {
  readonly reason: ReadBackReason;
  readonly labels: ReadBackClinicianReviewLabels;
  readonly onContinue: () => void;
}

/**
 * Terminal read-back state: the answer could not be confirmed (not sure, or didn't
 * catch after the retry budget), so it is saved for the clinician with a plain
 * reason instead of being silently posted as heard.
 */
export function ReadBackClinicianReview({ reason, labels, onContinue }: ReadBackClinicianReviewProps): React.JSX.Element {
  return (
    <section data-readback-clinician-review data-reason={reason} role="status" className="mt-4 rounded-xl border border-warning/50 bg-warning/10 p-4">
      <h2 className="text-lg font-semibold">{labels.title}</h2>
      <p className="mt-2 text-base leading-relaxed">{reason === "not_sure" ? labels.reasonNotSure : labels.reasonDidntCatch}</p>
      <Button
        type="button"
        data-readback-continue
        className="mt-3 min-h-14 min-w-14 w-full justify-center whitespace-normal text-center text-lg"
        onClick={onContinue}
      >
        {labels.continueLabel}
      </Button>
    </section>
  );
}
