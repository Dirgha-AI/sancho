/**
 * Plain denied screens for mounted surfaces (Dual-Surface PR4, calm pass).
 *
 * Generic variant (patient/family and any other non-entitled role): says only
 * "Not available" — it must not name the panel, product area, or vocabulary of
 * the surface behind it, and it must not leak any fixture/count/label content.
 * Clinician variant: a trace-denied note in clinician words. Both use plain
 * "safety check" wording (never the developer word) and counts-free copy.
 */
export function SurfaceDenied({
  variant,
}: {
  readonly variant: "generic" | "clinician";
}): React.JSX.Element {
  if (variant === "clinician") {
    return (
      <section
        aria-label="Not available for your role"
        data-testid="surface-trace-denied"
        className="mx-auto grid max-w-3xl gap-2 px-4 py-6 sm:px-6"
      >
        <h1 className="font-display text-xl font-semibold text-ink">Not available for your role</h1>
        <p role="status" className="text-sm text-ink-muted">
          Trace details are not available for your role yet. Safety checks are listed in your clinician workspace.
        </p>
      </section>
    );
  }
  return (
    <section
      aria-label="Not available"
      data-testid="surface-denied"
      className="mx-auto grid max-w-3xl gap-2 px-4 py-6 sm:px-6"
    >
      <h1 className="font-display text-xl font-semibold text-ink">Not available</h1>
      <p role="status" className="text-sm text-ink-muted">
        This page is not available. Safety checks for your care stay in your care app.
      </p>
    </section>
  );
}
