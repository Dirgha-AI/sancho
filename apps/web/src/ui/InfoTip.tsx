import { Question } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";

export function InfoTip({
  label,
  body,
}: {
  readonly label: string;
  readonly body: string;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const tipId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <span ref={rootRef} className="relative inline-flex items-center">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? tipId : undefined}
        title={body}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((current) => !current);
        }}
        className="inline-flex size-14 items-center justify-center rounded-lg text-ink-muted transition-colors hover:bg-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Question size={18} weight="duotone" aria-hidden="true" />
      </button>
      {open ? (
        <span
          id={tipId}
          role="note"
          className="absolute end-0 top-full z-50 mt-2 w-80 max-w-[85vw] rounded-xl border border-border bg-card p-3.5 text-sm leading-relaxed text-ink shadow-lg"
        >
          {body}
        </span>
      ) : null}
    </span>
  );
}
