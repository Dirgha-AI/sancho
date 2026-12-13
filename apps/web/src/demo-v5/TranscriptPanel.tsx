import { KAMLA_SCRIPT, lineText } from "./data/kamlaScript";

/** Every scripted turn with role labels; played turns are marked. */
export function TranscriptPanel({
  isHindi,
  completed,
}: {
  readonly isHindi: boolean;
  readonly completed: number;
}): React.JSX.Element {
  return (
    <section
      id="demo-v5-transcript"
      aria-label={isHindi ? "ट्रांसक्रिप्ट" : "Transcript"}
      className="grid gap-3 rounded-2xl border border-border/30 bg-card p-4 shadow-soft sm:p-5"
    >
      <h2 className="font-display text-lg font-semibold">
        {isHindi ? "बातचीत का रिकॉर्ड" : "Transcript"}
      </h2>
      <ol className="grid gap-3">
        {KAMLA_SCRIPT.map((line, index) => (
          <li
            key={line.id}
            className="grid gap-1 border-b border-hairline pb-3 last:border-b-0 last:pb-0"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
              <span
                className={`font-semibold ${line.role === "agent" ? "text-primary" : "text-ink"}`}
              >
                {line.role === "agent" ? "Sancho" : "Kamla Devi"}
              </span>
              <span aria-hidden="true">·</span>
              <span>{isHindi ? `पंक्ति ${index + 1}` : `Line ${index + 1}`}</span>
              {index < completed ? (
                <span className="rounded-full bg-surface px-2 py-0.5">
                  {isHindi ? "सुनाया गया" : "Played"}
                </span>
              ) : null}
            </div>
            <p
              className={
                line.role === "agent"
                  ? "font-editorial text-ink leading-relaxed"
                  : "text-ink-muted leading-relaxed"
              }
            >
              {lineText(line, isHindi)}
            </p>
          </li>
        ))}
      </ol>
    </section>
  );
}
