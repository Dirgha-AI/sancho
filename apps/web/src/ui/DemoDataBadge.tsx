/**
 * Build-flag demo predicate, shared by the badge: the web's existing
 * convention (`VITE_DEMO_MODE !== "false"` in ChatConsult, ConsentScreen,
 * IntakeScreen, transcribe) means an unset flag is demo mode and only the
 * exact string "false" (set by the live Docker builder stage) is live.
 */
export function isWebDemoModeValue(value: string | undefined): boolean {
  return value !== "false";
}

export interface DemoDataBadgeProps {
  /** Overrides the build flag when given (AppShell/tests). */
  readonly demoMode?: boolean;
  readonly isHindi?: boolean;
}

/**
 * Visible "Demo data" badge (R1): rendered on every route by AppShell when
 * the build/demo flag is on, and never in a live build. Demo is clarity,
 * never a claim: the wording says synthetic / not real patient data.
 */
export function DemoDataBadge({ demoMode, isHindi = false }: DemoDataBadgeProps): React.JSX.Element | null {
  const demo = demoMode ?? isWebDemoModeValue(import.meta.env.VITE_DEMO_MODE);
  if (!demo) return null;
  return (
    <div
      role="note"
      data-testid="demo-data-badge"
      className="flex shrink-0 items-center justify-center border-b border-hairline bg-[var(--color-pastel-mint)] px-3 py-1 text-center text-[11px] font-semibold tracking-wider text-ink uppercase"
    >
      {isHindi ? "डेमो डेटा · नकली — असली मरीज़ डेटा नहीं" : "Demo data — synthetic, not real patient data"}
    </div>
  );
}
