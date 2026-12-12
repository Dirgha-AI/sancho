import type * as React from "react";
import type { PatientAnswer, ReaskItem } from "../model/disputeStore";
import "../strings";

/**
 * Patient-side re-ask panel (inbox PR3).
 *
 * Renders only items the clinician deliberately sent
 * (`deriveReaskItems` filters to `reask_sent` upstream — unsent disputes
 * can never reach this component). Answers are stub callbacks in this
 * PR: Yes records a `confirmed` answer; Changed records a `corrected`
 * answer carrying the parent-supplied corrected words; the voice button
 * is a stub prop for the future ASR answer path. No answer is applied
 * anywhere inside this component.
 */

export interface PatientReaskPanelProps {
  readonly items: readonly ReaskItem[];
  readonly text: (key: string) => string;
  readonly onAnswer?: (disputeId: string, answer: PatientAnswer) => void;
  /** Voice-answer stub: parent wires real ASR later. Rendered only when provided. */
  readonly onVoiceAnswer?: (disputeId: string) => void;
  /** Parent-supplied atISO clock value for answers recorded from button taps. */
  readonly answerAtISO?: string;
  /** Draft corrected words for the Changed stub (parent-owned text entry). */
  readonly correctedText?: string;
}

export function PatientReaskPanel(props: PatientReaskPanelProps): React.JSX.Element {
  const { items, text, onAnswer, onVoiceAnswer, answerAtISO, correctedText } = props;
  const atISO = answerAtISO ?? new Date().toISOString();
  const buttonClass = "min-h-14 min-w-14 rounded-xl border px-5 text-base font-semibold";

  if (items.length === 0) {
    return <p data-testid="reask-empty">{text("clinicianInbox.reask.empty")}</p>;
  }

  return (
    <section className="grid gap-3" data-testid="reask-panel">
      {items.map((item) => (
        <article key={item.disputeId} data-dispute-id={item.disputeId} className="grid gap-2 rounded-xl border p-4">
          <p className="text-base">{item.questionText}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={buttonClass}
              onClick={() => onAnswer?.(item.disputeId, { kind: "confirmed", atISO })}
            >
              {text("clinicianInbox.reask.yes")}
            </button>
            <button
              type="button"
              className={buttonClass}
              onClick={() =>
                onAnswer?.(item.disputeId, {
                  kind: "corrected",
                  ...(correctedText !== undefined ? { words: correctedText } : {}),
                  atISO,
                })
              }
            >
              {text("clinicianInbox.reask.changed")}
            </button>
            {onVoiceAnswer !== undefined ? (
              <button
                type="button"
                className={buttonClass}
                onClick={() => onVoiceAnswer(item.disputeId)}
              >
                {text("clinicianInbox.reask.voice")}
              </button>
            ) : null}
          </div>
        </article>
      ))}
    </section>
  );
}
