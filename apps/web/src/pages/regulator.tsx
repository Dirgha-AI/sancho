import { TraceViewer } from "@/regulator/TraceViewer";
import {
  SYNTHETIC_CASE_REF_HASH,
  SYNTHETIC_TRACE_EVENTS,
  SYNTHETIC_TRACE_LABEL,
} from "@/regulator/demoTrace";
import type { EmitAudit } from "@/regulator/trace-gate";
import {
  resolveSessionId,
  resolveSessionRole,
  stubSessionRoleSource,
  type SessionRoleSource,
} from "@/sessionRole";
import { SurfaceDenied } from "@/ui/SurfaceDenied";

/**
 * /regulator — mounted PR1 TraceViewer over the synthetic fixture (PR4).
 *
 * Role comes only from the session source (stub until the server PR); the URL
 * never carries role. Patient/family (and researcher/admin) get the generic
 * plain denied screen with no fixture content; clinician gets the trace-denied
 * note. Regulator/developer get the viewer, whose own gate emits `mode_entered`
 * on mount (fail-open) and `trace_shown` fail-closed on expansion (PR3).
 */
export function RegulatorPage({
  session = stubSessionRoleSource,
  emitAudit,
}: {
  readonly session?: SessionRoleSource;
  readonly emitAudit?: EmitAudit;
}): React.JSX.Element {
  const role = resolveSessionRole(session);
  if (role === "clinician") {
    return <SurfaceDenied variant="clinician" />;
  }
  if (role !== "regulator" && role !== "developer") {
    return <SurfaceDenied variant="generic" />;
  }
  return (
    <main>
      <p
        data-testid="regulator-fixture-label"
        className="mx-auto max-w-3xl px-4 pt-4 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-muted sm:px-6"
      >
        {SYNTHETIC_TRACE_LABEL} — demo data, not live.
      </p>
      <TraceViewer
        events={SYNTHETIC_TRACE_EVENTS}
        role={role}
        surface={role}
        caseRefHash={SYNTHETIC_CASE_REF_HASH}
        sessionId={resolveSessionId(session)}
        {...(emitAudit !== undefined ? { emitAudit } : {})}
      />
    </main>
  );
}
