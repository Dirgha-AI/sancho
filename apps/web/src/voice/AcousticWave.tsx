import { cn } from "@/ui/utils";

/**
 * AcousticWave — a quiet bar strip shown while the chat dock is capturing,
 * thinking, or Sancho is speaking.
 *
 * Two honest modes, mirroring VoiceOrb's level contract:
 * - Recorder tier supplies a real RMS `level` (0..1): bar heights follow it.
 * - Otherwise (browser SR tier, or TTS playback) there is no level signal,
 *   so bars run a state-paced CSS oscillation. Nothing is faked as measured.
 */
export type AcousticWaveState = "listening" | "speaking" | "processing";

const BAR_COUNT = 15;
const CENTER = (BAR_COUNT - 1) / 2;

function envelope(index: number): number {
  const distance = Math.abs(index - CENTER) / CENTER;
  return 0.35 + 0.65 * Math.cos(distance * Math.PI * 0.42);
}

export function AcousticWave({
  state,
  level = null,
}: {
  readonly state: AcousticWaveState;
  /** Recorder RMS 0..1 when available; omit for the CSS-paced mode. */
  readonly level?: number | null;
}): React.JSX.Element {
  const duration = state === "listening" ? "0.75s" : state === "speaking" ? "1.05s" : "1.5s";
  const clamped = level === null ? null : Math.min(1, Math.max(0, level));
  return (
    <div data-acoustic-wave data-state={state} aria-hidden="true" className="flex h-8 items-center gap-[3px]">
      {Array.from({ length: BAR_COUNT }, (_, index) => {
        const shape = envelope(index);
        return (
          <span
            key={index}
            data-acoustic-bar
            className={cn(
              "w-[3px] shrink-0 rounded-full",
              state === "processing" ? "bg-primary/60" : "bg-primary",
              clamped === null ? "acoustic-bar" : "transition-[height] duration-100",
            )}
            style={
              clamped !== null
                ? { height: `${4 + Math.round(clamped * 26 * shape)}px` }
                : {
                    height: `${8 + Math.round(18 * shape)}px`,
                    animationDelay: `${(index % 7) * 90}ms`,
                    animationDuration: duration,
                  }
            }
          />
        );
      })}
    </div>
  );
}
