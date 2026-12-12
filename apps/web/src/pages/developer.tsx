import { DeveloperShell } from "@/developer/DeveloperShell";
import { SYNTHETIC_DEVELOPER_SNAPSHOT, SYNTHETIC_SNAPSHOT_LABEL } from "@/developer/demoSnapshot";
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
 * /developer — mounted PR2 DeveloperShell over the synthetic snapshot (PR4).
 *
 * Role comes only from the session source (stub until the server PR); the URL
 * never carries role. Developer gets the shell; regulator gets the shell's
 * trace-only view (PR1 viewer, no panels); clinician gets the trace-denied
 * note; everyone else gets the generic plain denied screen. The embedded
 * TraceViewer emits `mode_entered` on mount, fail-open (PR3 wiring).
 */
export function DeveloperPage({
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
  if (role !== "developer" && role !== "regulator") {
    return <SurfaceDenied variant="generic" />;
  }
  return (
    <main>
      <p
        data-testid="developer-fixture-label"
        className="mx-auto max-w-3xl px-4 pt-4 font-mono text-[11px] font-semibold uppercase tracking-wider text-ink-muted sm:px-6"
      >
        {role === "developer" ? SYNTHETIC_SNAPSHOT_LABEL : SYNTHETIC_TRACE_LABEL} — demo data, not live.
      </p>
      <DeveloperShell
        role={role}
        snapshot={SYNTHETIC_DEVELOPER_SNAPSHOT}
        events={SYNTHETIC_TRACE_EVENTS}
        traceSessionId={resolveSessionId(session)}
        caseRefHash={SYNTHETIC_CASE_REF_HASH}
        {...(emitAudit !== undefined ? { emitAudit } : {})}
      />
    </main>
  );
}
