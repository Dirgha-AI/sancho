import { useId } from "react";
import { cn } from "@/ui/utils";
import type { HoldToTalkPhase } from "./voiceUx";

export interface HoldToTalkProps {
  /** True while the microphone is listening (holding or toggled). */
  readonly listening: boolean;
  readonly phase: HoldToTalkPhase;
  /** Accessible name and visible label, resolved in the active language. */
  readonly label: string;
  readonly hint?: string;
  readonly disabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly onPointerDown?: () => void;
  readonly onPointerUp?: () => void;
  readonly onPointerCancel?: () => void;
  readonly onKeyDown?: (key: string) => void;
  readonly onKeyUp?: (key: string) => void;
}

/**
 * Hold-to-talk control with a tap mirror:
 * - press and hold to talk, release to stop;
 * - a quick tap latches listening on, and the next tap stops it;
 * - keyboard Space/Enter mirror the same gesture; Escape stops.
 * The gesture state lives in `reduceHoldToTalk` (pure, tested); this button
 * only exposes pointer/keyboard events and accessible state.
 */
export function HoldToTalk({
  listening,
  phase,
  label,
  hint,
  disabled = false,
  reducedMotion = false,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onKeyUp,
}: HoldToTalkProps): React.JSX.Element {
  const hintId = useId();
  return (
    <div className="grid gap-1 justify-items-center" data-hold-to-talk-root data-reduced-motion={reducedMotion}>
      <button
        type="button"
        data-hold-to-talk
        data-mode={phase}
        data-listening={listening}
        data-reduced-motion={reducedMotion}
        aria-pressed={listening}
        aria-label={label}
        aria-describedby={hint !== undefined ? hintId : undefined}
        disabled={disabled}
        onPointerDown={(event) => {
          event.preventDefault();
          onPointerDown?.();
        }}
        onPointerUp={(event) => {
          event.preventDefault();
          onPointerUp?.();
        }}
        onPointerCancel={() => onPointerCancel?.()}
        onPointerLeave={(event) => {
          // Mouse/touch leaving while held is a cancel; toggled listening stays latched.
          if (phase === "holding" || phase === "toggled_held") {
            if (event.buttons !== 0) onPointerCancel?.();
          }
        }}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onPointerCancel?.();
            return;
          }
          if (event.key === " " || event.key === "Enter" || event.key === "Spacebar") {
            event.preventDefault();
            if (!event.repeat) onKeyDown?.(event.key);
          }
        }}
        onKeyUp={(event) => {
          if (event.key === " " || event.key === "Enter" || event.key === "Spacebar") {
            event.preventDefault();
            onKeyUp?.(event.key);
          }
        }}
        className={cn(
          "press flex min-h-16 min-w-16 touch-none select-none flex-col items-center justify-center gap-1 rounded-2xl border-2 px-5 text-base font-semibold transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-60",
          listening ? "border-danger bg-danger/10 text-danger" : "border-border bg-card text-ink",
        )}
      >
        <span>{label}</span>
      </button>
      {hint !== undefined ? (
        <p id={hintId} data-hold-to-talk-hint className="max-w-md text-center text-sm leading-relaxed text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
