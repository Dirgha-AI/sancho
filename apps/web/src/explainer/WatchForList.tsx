import type * as React from "react";
import { voiceSegmentId } from "./brief";
import { ExplainerIcon } from "./icons";
import "./strings";

/**
 * Screen 5 watch-for lines (R12 PR1, static form).
 *
 * Big inline icon + one plain line per item. Static and immediate: no
 * animation, works with sound off. PR2 sync point per item:
 * `data-voice-segment="watchFors-<i>"`.
 */
export function WatchForList({
  items,
  text,
}: {
  readonly items: readonly { readonly text: string }[];
  readonly text: (key: string) => string;
}): React.JSX.Element {
  if (items.length === 0) {
    return <p data-testid="explainer-holding">{text("explainer.holding")}</p>;
  }
  return (
    <div>
      <h2>{text("explainer.watchFor.title")}</h2>
      <ul>
        {items.map((item, index) => (
          <li key={index} data-voice-segment={voiceSegmentId("watchFors", index)}>
            <ExplainerIcon name="watch" size={44} />
            <span>{item.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
