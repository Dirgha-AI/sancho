import type * as React from "react";
import { timelineWhenLabel, voiceSegmentId, type ExplainerTimelineItem } from "./brief";
import { ExplainerIcon } from "./icons";
import "./strings";

/**
 * Screen 4 timeline (R12 PR1, static form).
 *
 * A segmented bar plus a plain list. Segment shapes carry no text — every
 * label sits outside the shapes in the list (R12 §4: colour is never the
 * only signal; done items get a check icon AND the word for done).
 * PR2 sync point: each item carries `data-voice-segment="timeline-<i>"`.
 */
export function TimelineBar({
  items,
  text,
  activeSegmentId = null,
}: {
  readonly items: readonly ExplainerTimelineItem[];
  readonly text: (key: string) => string;
  /** Voice-sync (PR2): segment id currently active; gets a static ring. */
  readonly activeSegmentId?: string | null;
}): React.JSX.Element {
  if (items.length < 1 || items.length > 5) {
    return <p data-testid="explainer-holding">{text("explainer.holding")}</p>;
  }
  const segmentWidth = 100 / items.length;
  return (
    <div>
      <svg data-testid="timeline-bar" className="w-full" height="18" role="presentation" aria-hidden="true" focusable="false">
        {items.map((item, index) => (
          <rect
            key={index}
            data-timeline-segment={index}
            data-done={item.done ? "true" : "false"}
            x={`${index * segmentWidth}%`}
            y="3"
            width={`${segmentWidth}%`}
            height="12"
            rx="6"
            fill={item.done ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="2"
          />
        ))}
      </svg>
      <ol>
        {items.map((item, index) => (
          <li
            key={index}
            data-voice-segment={voiceSegmentId("timeline", index)}
            data-done={item.done ? "true" : "false"}
            data-active={voiceSegmentId("timeline", index) === activeSegmentId ? "true" : undefined}
            className={voiceSegmentId("timeline", index) === activeSegmentId ? "ring-2 ring-primary rounded-xl" : undefined}
          >
            <ExplainerIcon name={item.done ? "check" : "upcoming"} size={32} />
            <span>
              {item.done ? text("explainer.timeline.done") : text("explainer.timeline.upcoming")}: {item.label}
            </span>
            <span>{timelineWhenLabel(item)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
