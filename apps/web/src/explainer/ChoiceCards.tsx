import type * as React from "react";
import { voiceSegmentId, type ExplainerChoice } from "./brief";
import "./strings";

/**
 * Screen 3 choices compared (R12 PR1, static form).
 *
 * 2-3 cards, identical plain rows on every card, no ranking glyphs.
 * Overflow guard: anything other than 2-3 choices fails closed to the
 * holding line and renders no choice text (mirrors the validator bound).
 * PR2 sync points: `data-voice-segment="choices-<i>-<row>"` per row.
 */
const ROWS = [
  { key: "benefit", labelKey: "explainer.choice.benefit" },
  { key: "effort", labelKey: "explainer.choice.effort" },
  { key: "watchouts", labelKey: "explainer.choice.watchouts" },
] as const;

export function ChoiceCards({
  choices,
  text,
  activeSegmentId = null,
}: {
  readonly choices: readonly ExplainerChoice[];
  readonly text: (key: string) => string;
  /** Voice-sync (PR2): card id (`choices-<i>`) or row id (`choices-<i>-<row>`) currently active; gets a static ring. */
  readonly activeSegmentId?: string | null;
}): React.JSX.Element {
  if (choices.length < 2 || choices.length > 3) {
    return <p data-testid="explainer-holding">{text("explainer.holding")}</p>;
  }
  return (
    <div>
      {choices.map((choice, choiceIndex) => (
        <article
          key={choiceIndex}
          data-choice-index={choiceIndex}
          data-voice-segment={voiceSegmentId("choices", choiceIndex)}
          data-active={voiceSegmentId("choices", choiceIndex) === activeSegmentId ? "true" : undefined}
          className={voiceSegmentId("choices", choiceIndex) === activeSegmentId ? "ring-2 ring-primary rounded-xl" : undefined}
        >
          <h3>{choice.label}</h3>
          <dl>
            {ROWS.map((row) => (
              <div
                key={row.key}
                data-voice-segment={voiceSegmentId("choices", choiceIndex, row.key)}
                data-active={voiceSegmentId("choices", choiceIndex, row.key) === activeSegmentId ? "true" : undefined}
                className={voiceSegmentId("choices", choiceIndex, row.key) === activeSegmentId ? "ring-2 ring-primary rounded-xl" : undefined}
              >
                <dt>{text(row.labelKey)}</dt>
                <dd>{choice[row.key]}</dd>
              </div>
            ))}
          </dl>
        </article>
      ))}
    </div>
  );
}
