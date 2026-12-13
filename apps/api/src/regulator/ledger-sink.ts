import { appendFile, open } from "node:fs/promises";
import type { AuditSink, StoredAuditEvent } from "../routes/regulator.js";
import {
  createPlatformAuditEvent,
  type PlatformAuditEvent,
  type PlatformAuditSink,
} from "../audit/platform-audit.js";

/**
 * Append-only JSONL audit ledger sink (Dual-Surface PR5b).
 *
 * One JSON object per line: `{eventId, ...event}`. Writes are serialized
 * through an in-process promise queue, so concurrent appends land in call
 * order with distinct ids and never interleave lines. `fsync` after each
 * append is best-effort (documented): a plain append survives a process crash
 * on POSIX in practice, but a power loss may still lose the tail — callers
 * needing stronger durability must layer that in (rotation/replication are
 * out of scope here). A write failure rejects with `AuditSinkError`; the
 * route layer maps it to the generic fail-closed 500.
 *
 * Event ids are per-process sequence numbers (`audit_synth_N`, matching the
 * memory sink): uniqueness across restarts is PR5b's known gap, not solved here.
 *
 * Integrated wiring (step 8): this file is the env-gated persistence half of
 * the ONE unified audit sink — `createApp` composes the E5 ledger-first
 * platform sink (ledger written first, legacy sink second; see app.ts) and,
 * when `SANCHO_AUDIT_LEDGER_PATH` is set and no explicit platform sink was
 * supplied, the legacy half is `createJsonlPlatformAuditSink` over this
 * class (unless an explicit `JsonFileAuditLedgerStore` already owns that
 * exact path — W13; see app.ts). Regulator routes emit through `createLedgerFirstAuditSink`, which
 * adapts their `AuditSink` calls onto that same composed platform sink, so
 * `trace_shown`/`mode_entered`/`trace_hidden` land in the E5 ledger (and the
 * JSONL file when env-gated) through a single emission path — never a
 * second, side-by-side sink. Direct `JsonlAuditSink` use in tests/embedder
 * injection (`deps.auditSink`) remains the explicit override seam.
 */

export class AuditSinkError extends Error {
  readonly code = "audit_sink_failed" as const;
  constructor(message = "audit ledger write failed") {
    super(message);
    this.name = "AuditSinkError";
  }
}

/** Returned on failure from `JsonlAuditSink.append`. */
export type LedgerAppendResult = { readonly eventId: string };

export class JsonlAuditSink implements AuditSink {
  private counter = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  append(event: StoredAuditEvent): Promise<LedgerAppendResult> {
    const run = async (): Promise<LedgerAppendResult> => {
      this.counter += 1;
      const eventId = `audit_synth_${this.counter}`;
      const line = `${JSON.stringify({ eventId, ...event })}\n`;
      try {
        await appendFile(this.path, line, "utf8");
        await this.fsyncBestEffort();
      } catch {
        throw new AuditSinkError();
      }
      return { eventId };
    };
    // Serialize: each append waits for the previous one to settle (ok or not).
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async fsyncBestEffort(): Promise<void> {
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(this.path, "a");
      await handle.sync();
    } catch {
      // Best-effort by design (see module doc): durability failure here does
      // not turn a completed append into a rejection.
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
}

function actorTypeForStoredRole(role: string): PlatformAuditEvent["actorType"] {
  return role === "clinician" ? "clinician" : role === "patient" || role === "caregiver" ? "patient" : "system";
}

/**
 * Adapts the integrated E5 platform sink (ledger-first composition in app.ts)
 * to the regulator routes' `AuditSink` interface — the single emission path.
 * The pseudonymised `caseRefHash` rides in the platform event's `caseId`
 * field (never a raw case id; hashes are opaque refs by construction), and
 * surface/role discriminators ride as boolean metadata (strings cannot).
 * Sink failures propagate so the route layer's fail-closed mapping applies.
 */
export function createLedgerFirstAuditSink(platformAudit: PlatformAuditSink): AuditSink {
  return {
    async append(event: StoredAuditEvent): Promise<LedgerAppendResult> {
      const parsed = Date.parse(event.ts);
      const platformEvent = createPlatformAuditEvent({
        now: () => (Number.isFinite(parsed) ? parsed : Date.now()),
        actorType: actorTypeForStoredRole(event.role),
        actorId: event.actorId ?? event.role,
        action: event.type,
        organizationId: event.organizationId,
        ...(event.caseRefHash !== undefined ? { caseId: event.caseRefHash } : {}),
        metadata: {
          surface_regulator: event.surface === "regulator",
          surface_developer: event.surface === "developer",
          role_regulator: event.role === "regulator",
          role_developer: event.role === "developer",
          has_case_ref_hash: event.caseRefHash !== undefined,
        },
      });
      await platformAudit(platformEvent);
      return { eventId: platformEvent.id };
    },
  };
}

/**
 * Adapts a `JsonlAuditSink` to the E5 legacy-sink slot: every composed
 * platform event is journaled as one JSONL line in the regtrace stored-event
 * shape (`{eventId, type, surface, ts, role, organizationId, caseRefHash?}`),
 * so the env-selected file remains the regtrace-readable journal while the
 * E5 ledger stays the system of record written first by the composition.
 */
export function createJsonlPlatformAuditSink(sink: JsonlAuditSink): PlatformAuditSink {
  return async (event: PlatformAuditEvent): Promise<void> => {
    const surface =
      event.metadata?.surface_regulator === true
        ? "regulator"
        : event.metadata?.surface_developer === true
          ? "developer"
          : "unknown";
    const role =
      event.metadata?.role_regulator === true
        ? "regulator"
        : event.metadata?.role_developer === true
          ? "developer"
          : event.actorType === "clinician"
            ? "clinician"
            : event.actorType === "patient"
              ? "patient"
              : "system";
    await sink.append({
      // Journal shape only: non-trace E5 actions keep their action token in
      // `type` verbatim (the file is an append-only journal, not a re-emission).
      type: event.action as StoredAuditEvent["type"],
      surface,
      ts: event.atISO,
      role,
      actorId: event.actorId,
      organizationId: event.organizationId ?? "",
      ...(event.caseId !== undefined ? { caseRefHash: event.caseId } : {}),
    });
  };
}
