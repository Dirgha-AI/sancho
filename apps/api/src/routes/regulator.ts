import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { generateSigningKeyPair, type SigningKeyPair } from "@sancho/governance";
import type { TenantContext } from "@sancho/core";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, type TenantAuthOptions } from "../middleware/tenant.js";
import {
  EPHEMERAL_BUNDLE_KEY_LABEL,
  computeRowsHash,
  loadGuardrailDecisionTable,
  signRegulatorBundle,
  type GuardrailDecisionTable,
} from "../regulator/bundle.js";

/**
 * Regulator enforcement endpoints (Dual-Surface PR5a; PR5b single-emission).
 *
 * - `POST /v1/audit/events` — accepts ONLY catalogue-shaped PHI-free events
 *   (`mode_entered|trace_hidden` client-emitted; `trace_shown` → **410 Gone**,
 *   see single-emission note below). Unknown types and any extra content
 *   field are 400. `trace_hidden` requires a regulator/developer claim;
 *   `mode_entered` requires any authenticated session.
 * - `GET /v1/regulator/trace?caseRefHash=` — **the only `trace_shown` emitter**
 *   (server-side, before returning data, fail-closed). Role re-checked per
 *   call (regulator|developer, else generic 403).
 * - `POST /v1/regulator/bundle` — same role gate; signed bundle over
 *   {events, receipts:[], tableVersion, rowsHash, scope}.
 *
 * **Single-emission contract (PR5b):** previously the client gate POSTed
 * `trace_shown` and the GET emitted another — double rows. Now the client
 * gate's emit step *is* the GET (PR3 `createTraceEndpointEmitter`): the gate
 * opens only on endpoint 200, and the server appends exactly one
 * `trace_shown` per GET. Direct client `trace_shown` POSTs are refused 410
 * with a pointer to the GET.
 *
 * Persistence is an injected sink. Integrated wiring (step 8): `app.ts`
 * always passes the unified ledger-first adapter over the E5 platform sink
 * (`createLedgerFirstAuditSink`), so these events land in the E5 audit
 * ledger through the single emission path; `SANCHO_AUDIT_LEDGER_PATH`
 * additionally journals them to JSONL behind the same composition. The
 * in-memory sink below is only the direct-registration/test fallback.
 * Error bodies never echo input values or fixture content.
 */

export interface StoredAuditEvent {
  readonly type: "mode_entered" | "trace_shown" | "trace_hidden";
  readonly surface: string;
  readonly ts: string;
  /** Server-derived primary role (claims win; integrated adapter input). */
  readonly role: string;
  /** Verified token subject when the route layer knows it (ledger actorId). */
  readonly actorId?: string;
  readonly organizationId: string;
  readonly caseRefHash?: string;
}

export interface AuditSink {
  append(event: StoredAuditEvent): Promise<{ readonly eventId: string }>;
}

/** In-memory sink for direct registration/tests only (createApp always passes the unified ledger-first sink). Labelled: rows do not survive restart. */
export class MemoryAuditSink implements AuditSink {
  private counter = 0;
  private readonly stored: StoredAuditEvent[] = [];

  async append(event: StoredAuditEvent): Promise<{ eventId: string }> {
    this.counter += 1;
    this.stored.push(event);
    return { eventId: `audit_synth_${this.counter}` };
  }

  events(): readonly StoredAuditEvent[] {
    return [...this.stored];
  }
}

export interface TraceEventRecord {
  readonly id?: string;
  readonly ts: string | number;
  readonly lane: string;
  readonly kind?: string;
  readonly label?: string;
  readonly step?: string;
  readonly action?: string;
  readonly result?: string;
  readonly verdict?: string;
  readonly detail?: string;
  /** Hash ref scoping this record; absent = unscoped line (see partition rule). */
  readonly caseRefHash?: string;
}

export type TraceScope = "caseRefHash" | "unscoped-dev";

export interface TraceLookup {
  readonly events: readonly TraceEventRecord[];
  readonly scope: TraceScope;
  readonly warning?: string;
  readonly synthetic: boolean;
}

export interface TraceSource {
  lookup(caseRefHash: string): TraceLookup;
}

export const UNSCOPED_WARNING =
  "unscoped dev mode: some returned events carry no caseRefHash and are included unfiltered";

/**
 * Partition rule (shared by all sources): records whose `caseRefHash` equals
 * the request's are in scope; records with a *different* hash are excluded;
 * records with **no** hash field are included but force `unscoped-dev` scope
 * plus the warning — never silently pretend they were scoped.
 */
export function partitionTraceEvents(
  records: readonly TraceEventRecord[],
  caseRefHash: string,
): TraceLookup {
  const matched = records.filter((r) => r.caseRefHash === caseRefHash);
  const unscoped = records.filter((r) => r.caseRefHash === undefined);
  const events = [...matched, ...unscoped];
  return unscoped.length > 0
    ? { events, scope: "unscoped-dev", warning: UNSCOPED_WARNING, synthetic: true }
    : { events: matched, scope: "caseRefHash", synthetic: true };
}

export const SYNTHETIC_TRACE_LABEL = "SYNTHETIC TRACE FIXTURE";
export const SYNTHETIC_CASE_REF_HASH = "sha256:fixture-case-001";

/** Synthetic fixture source (labelled). The first record is scoped; the rest are unscoped lines. */
export class FixtureTraceSource implements TraceSource {
  private readonly records: readonly TraceEventRecord[] = [
    { id: "fx0", ts: "2026-12-13T09:00:00.000Z", lane: "fixture-intake", kind: "launch", label: "SERVER_FIXTURE intake recorded", caseRefHash: SYNTHETIC_CASE_REF_HASH },
    { id: "fx1", ts: "2026-12-13T09:01:00.000Z", lane: "fixture-guardrail", kind: "gate", label: "SERVER_FIXTURE safety decision", verdict: "ALLOW" },
    { id: "fx2", ts: "2026-12-13T09:02:00.000Z", lane: "fixture-guardrail", kind: "gate", label: "SERVER_FIXTURE safety decision refused", verdict: "FAIL" },
  ];

  lookup(caseRefHash: string): TraceLookup {
    return partitionTraceEvents(this.records, caseRefHash);
  }
}

/**
 * Default trace-log directory: intentionally EMPTY (integrated seam). With no
 * env/deps injection the file source is unavailable and lookups return empty
 * events plus the unscoped warning — never a repo fixture path. Tests and
 * deployments inject a real directory via `SANCHO_TRACE_LOG_DIR` or deps.
 */
export const DEFAULT_TRACE_LOG_DIR: string = "";

const TRACE_RECORD_FIELDS = [
  "id",
  "ts",
  "lane",
  "kind",
  "label",
  "step",
  "action",
  "result",
  "verdict",
  "detail",
  "caseRefHash",
] as const;

/**
 * File trace source (PR5b): reads `*.jsonl` session-log files from a directory
 * (env `SANCHO_TRACE_LOG_DIR` wired in `app.ts`; default empty/unavailable —
 * see `DEFAULT_TRACE_LOG_DIR`). Only known trace fields pass through — arbitrary line content is
 * dropped at the adapter. Malformed lines are skipped. A missing/unreadable
 * directory yields empty events plus the unscoped warning (still audited by
 * the endpoint), never a silent pretend-scoped empty result.
 */
export class FileTraceSource implements TraceSource {
  private readonly dir: string;

  constructor(dir: string = DEFAULT_TRACE_LOG_DIR) {
    this.dir = dir;
  }

  lookup(caseRefHash: string): TraceLookup {
    let names: string[];
    try {
      if (!existsSync(this.dir)) {
        return {
          events: [],
          scope: "unscoped-dev",
          warning: "unscoped dev mode: trace log directory unavailable; no events returned",
          synthetic: true,
        };
      }
      names = readdirSync(this.dir).filter((name) => name.endsWith(".jsonl")).sort();
    } catch {
      return {
        events: [],
        scope: "unscoped-dev",
        warning: "unscoped dev mode: trace log directory unavailable; no events returned",
        synthetic: true,
      };
    }
    const records: TraceEventRecord[] = [];
    for (const name of names) {
      let text: string;
      try {
        text = readFileSync(join(this.dir, name), "utf8");
      } catch {
        continue;
      }
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "") continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(trimmed) as unknown;
        } catch {
          continue;
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
        const source = parsed as Record<string, unknown>;
        if (typeof source.ts !== "string" && typeof source.ts !== "number") continue;
        if (typeof source.lane !== "string") continue;
        const record: Record<string, unknown> = {};
        for (const field of TRACE_RECORD_FIELDS) {
          const value = source[field];
          if (typeof value === "string" || typeof value === "number") record[field] = value;
        }
        records.push(record as unknown as TraceEventRecord);
      }
    }
    return partitionTraceEvents(records, caseRefHash);
  }
}

export interface RegulatorRouteDeps {
  readonly demoMode: boolean;
  readonly auth: TenantAuthOptions;
  readonly auditSink?: AuditSink;
  readonly traceSource?: TraceSource;
  readonly decisionTable?: GuardrailDecisionTable;
  readonly bundleKeyPair?: SigningKeyPair;
  readonly bundleKeyLabel?: string;
  /** Pinned-key resolver (env-backed in app.ts). Throwing → bundle endpoint generic 500. */
  readonly bundleSigning?: () => { readonly keys: SigningKeyPair; readonly label: string };
  readonly now?: () => number;
}

const SURFACE_TOKEN = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/, "surface must be a short token");
const CASE_REF_HASH = z.string().regex(/^[A-Za-z0-9:_-]{8,191}$/, "caseRefHash must be a hash reference");
const CASE_REF_HASH_SAFE = /^[A-Za-z0-9:_-]{8,191}$/;

const AuditEventRequestSchema = z.strictObject({
  type: z.enum(["mode_entered", "trace_shown", "trace_hidden"]),
  surface: SURFACE_TOKEN,
  ts: z.string().refine((value) => Number.isFinite(Date.parse(value)), "ts must be a timestamp"),
  // Accepted for client compatibility (PR3 shape) but never trusted: the
  // stored role always comes from the verified claims.
  role: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/).optional(),
  caseRefHash: CASE_REF_HASH.optional(),
});
export type AuditEventRequest = z.infer<typeof AuditEventRequestSchema>;

const BundleRequestSchema = z.strictObject({ caseRefHash: CASE_REF_HASH });

function primaryRole(context: TenantContext): string {
  return (
    context.roles.find((role) => role === "regulator" || role === "developer") ??
    context.roles[0] ??
    "unknown"
  );
}

function requireTraceRole(context: TenantContext): void {
  if (!context.roles.includes("regulator") && !context.roles.includes("developer")) {
    throw new ApiError("tenant_access_denied");
  }
}

async function appendOrFailClosed(
  sink: AuditSink,
  event: StoredAuditEvent,
): Promise<{ readonly eventId: string }> {
  try {
    return await sink.append(event);
  } catch {
    throw new ApiError("internal_error");
  }
}

export function registerRegulatorRoutes(app: Hono, deps: RegulatorRouteDeps): void {
  const sink: AuditSink = deps.auditSink ?? new MemoryAuditSink();
  const source: TraceSource = deps.traceSource ?? new FixtureTraceSource();
  const decisionTable: GuardrailDecisionTable = deps.decisionTable ?? loadGuardrailDecisionTable();
  const ephemeralKeys: SigningKeyPair = deps.bundleKeyPair ?? generateSigningKeyPair();
  const now = deps.now ?? Date.now;

  const resolveBundleKey = (): { readonly keys: SigningKeyPair; readonly label: string } => {
    if (deps.bundleKeyPair !== undefined) {
      return { keys: deps.bundleKeyPair, label: deps.bundleKeyLabel ?? EPHEMERAL_BUNDLE_KEY_LABEL };
    }
    if (deps.bundleSigning !== undefined) {
      return deps.bundleSigning();
    }
    return { keys: ephemeralKeys, label: deps.bundleKeyLabel ?? EPHEMERAL_BUNDLE_KEY_LABEL };
  };

  app.post("/v1/audit/events", async (c: Context) => {
    const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = AuditEventRequestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    if (parsed.data.type === "trace_shown") {
      // PR5b single-emission: the GET endpoint is the only trace_shown emitter.
      return c.json(
        {
          error: {
            code: "gone",
            message:
              "Trace opening is emitted by GET /v1/regulator/trace. Client POST of trace_shown is no longer accepted.",
            fields: ["type"],
          },
        },
        410,
      );
    }
    if (parsed.data.type === "trace_hidden") {
      requireTraceRole(context);
    }
    const stored: StoredAuditEvent = {
      type: parsed.data.type,
      surface: parsed.data.surface,
      ts: parsed.data.ts,
      role: primaryRole(context),
      actorId: context.subjectId,
      organizationId: context.organizationId,
      ...(parsed.data.caseRefHash !== undefined ? { caseRefHash: parsed.data.caseRefHash } : {}),
    };
    const { eventId } = await appendOrFailClosed(sink, stored);
    return c.json({ ok: true, eventId });
  });

  const traceSurface = (context: TenantContext): string =>
    context.roles.includes("regulator") ? "regulator" : "developer";

  app.get("/v1/regulator/trace", async (c: Context) => {
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    requireTraceRole(context);
    const caseRefHash = c.req.query("caseRefHash");
    if (caseRefHash === undefined || !CASE_REF_HASH_SAFE.test(caseRefHash)) {
      throw new ApiError("invalid_request", ["caseRefHash"]);
    }
    // Fail-closed server emission BEFORE any data leaves: sink failure → 500, no events.
    // This GET is the ONLY trace_shown emitter (PR5b single-emission contract).
    await appendOrFailClosed(sink, {
      type: "trace_shown",
      surface: traceSurface(context),
      ts: new Date(now()).toISOString(),
      role: primaryRole(context),
      actorId: context.subjectId,
      organizationId: context.organizationId,
      caseRefHash,
    });
    const lookup = source.lookup(caseRefHash);
    return c.json({
      events: lookup.events,
      synthetic: lookup.synthetic,
      label: SYNTHETIC_TRACE_LABEL,
      caseRefHash,
      scope: lookup.scope,
      ...(lookup.warning !== undefined ? { warning: lookup.warning } : {}),
    });
  });

  app.post("/v1/regulator/bundle", async (c: Context) => {
    const raw = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = BundleRequestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    const context = await readTenantContext(c, deps.demoMode, deps.auth);
    requireTraceRole(context);
    let signing: { readonly keys: SigningKeyPair; readonly label: string };
    try {
      signing = resolveBundleKey();
    } catch {
      // Generic 500: key material, paths, and loader detail never reach the body.
      throw new ApiError("internal_error");
    }
    const lookup = source.lookup(parsed.data.caseRefHash);
    const bundle = {
      caseRefHash: parsed.data.caseRefHash,
      events: lookup.events,
      receipts: [] as readonly unknown[],
      tableVersion: decisionTable.tableVersion,
      rowsHash: computeRowsHash(decisionTable.rows),
      scope: lookup.scope,
    };
    return c.json(signRegulatorBundle(bundle, signing.keys, signing.label));
  });
}
