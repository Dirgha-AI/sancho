import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * Trace gate + audit emission (Dual-Surface PR3, fail-closed).
 *
 * Spec §1.8/§6: trace visibility is a deliberate, per-session opt-in. The gate
 * state machine is
 *
 *   collapsed → requesting → expanded (TTL-bounded) → collapsed (hide/expire/reset)
 *                          ↘ error (emit failed/timed out; stays collapsed)
 *
 * Expansion happens ONLY after the injected `emitAudit` resolves ok
 * (`trace_shown`); a rejection or timeout leaves the gate collapsed with a plain
 * error state. Role or session-id change resets to collapsed — an expansion (or
 * a late emit resolution) never carries across roles/sessions. Expiry is by an
 * injected clock, so tests drive it with fake timestamps.
 *
 * Postures follow the E5 catalogue pattern: trace expansion is fail-closed
 * (like `voice_session_issued` / released briefs); `mode_entered` on surface
 * mount and `trace_hidden` are fail-open (best-effort, never block the UI).
 * Audit payloads are PHI-free by construction: fixed keys only, hash refs
 * (`caseRefHash`) only when the caller supplies a hash — never case content.
 */

export const TRACE_TTL_MS = 10 * 60 * 1000;
export const TRACE_EMIT_TIMEOUT_MS = 5_000;
export const TRACE_ERROR_MESSAGE = "Trace could not be opened securely. Try again.";

/** Surface kinds for audit rows. `regulator`/`developer` are PR1–PR3; others join per §6 later PRs. */
export type TraceSurface = "regulator" | "developer" | (string & {});

/** The only keys an audit event may carry. Strings are kind tokens + ISO ts + optional hash ref. */
export interface TraceAuditEvent {
  readonly type: "trace_shown" | "trace_hidden" | "mode_entered";
  readonly role: string;
  readonly surface: TraceSurface;
  readonly ts: string;
  readonly caseRefHash?: string;
}

/** Resolves ok only when the audit row is durably emitted. Rejection/timeout = fail-closed. */
export type EmitAudit = (event: TraceAuditEvent) => Promise<void>;

interface TraceEventBase {
  readonly role: string;
  readonly sessionId: string;
}

export type TraceGateState =
  | { readonly status: "collapsed" }
  | { readonly status: "requesting" } & TraceEventBase
  | ({ readonly status: "expanded"; readonly shownAt: number; readonly expiresAt: number } & TraceEventBase)
  | { readonly status: "error" };

export type TraceGateAction =
  | ({ readonly type: "REQUEST"; readonly at: number } & TraceEventBase)
  | ({ readonly type: "EMIT_OK"; readonly at: number; readonly ttlMs: number } & TraceEventBase)
  | ({ readonly type: "EMIT_FAIL" } & TraceEventBase)
  | { readonly type: "HIDE" }
  | { readonly type: "TICK"; readonly now: number }
  | { readonly type: "RESET" };

export const COLLAPSED: TraceGateState = { status: "collapsed" };

export function traceGateReducer(state: TraceGateState, action: TraceGateAction): TraceGateState {
  switch (action.type) {
    case "REQUEST":
      // Only from collapsed/error: a second click while requesting/expanded is a no-op.
      return state.status === "collapsed" || state.status === "error"
        ? { status: "requesting", role: action.role, sessionId: action.sessionId }
        : state;
    case "EMIT_OK":
      // Late resolutions after a reset/hide are ignored: identity must still match.
      if (
        state.status !== "requesting" ||
        state.role !== action.role ||
        state.sessionId !== action.sessionId
      ) {
        return state;
      }
      return {
        status: "expanded",
        role: action.role,
        sessionId: action.sessionId,
        shownAt: action.at,
        expiresAt: action.at + action.ttlMs,
      };
    case "EMIT_FAIL":
      if (
        state.status !== "requesting" ||
        state.role !== action.role ||
        state.sessionId !== action.sessionId
      ) {
        return state;
      }
      return { status: "error" };
    case "HIDE":
      return COLLAPSED;
    case "TICK":
      return state.status === "expanded" && action.now >= state.expiresAt ? COLLAPSED : state;
    case "RESET":
      return COLLAPSED;
  }
}

/** Effective visibility at `now`: an expired-but-unticked expansion does not count. */
export function isTraceExpanded(state: TraceGateState, now: number): boolean {
  return state.status === "expanded" && now < state.expiresAt;
}

/** Whole minutes left (ceil), 0 when not expanded/expired. Counts only — never a %. */
export function traceRemainingMinutes(state: TraceGateState, now: number): number {
  if (state.status !== "expanded" || now >= state.expiresAt) return 0;
  return Math.max(0, Math.ceil((state.expiresAt - now) / 60_000));
}

/** "Trace ON — 10 minutes left" while expanded; null otherwise (badge renders only when expanded). */
export function formatTraceBadge(
  state: TraceGateState,
  now: number,
  labels: { readonly on: string; readonly minute: string; readonly minutes: string } = {
    on: "Trace ON",
    minute: "minute left",
    minutes: "minutes left",
  },
): string | null {
  if (!isTraceExpanded(state, now)) return null;
  const remaining = traceRemainingMinutes(state, now);
  return `${labels.on} — ${remaining} ${remaining === 1 ? labels.minute : labels.minutes}`;
}

interface AuditEventInput {
  readonly role: string;
  readonly surface: TraceSurface;
  readonly ts: string;
  readonly caseRefHash?: string;
}

/**
 * Builders construct fresh objects with the fixed key set only — extra fields a
 * caller might smuggle in are dropped by construction (PHI-free assertion target).
 * `caseRefHash` is a hash ref supplied by the caller, never a raw case reference.
 */
export function buildTraceShownEvent(input: AuditEventInput): TraceAuditEvent {
  return {
    type: "trace_shown",
    role: input.role,
    surface: input.surface,
    ts: input.ts,
    ...(input.caseRefHash !== undefined ? { caseRefHash: input.caseRefHash } : {}),
  };
}

export function buildTraceHiddenEvent(input: AuditEventInput): TraceAuditEvent {
  return {
    type: "trace_hidden",
    role: input.role,
    surface: input.surface,
    ts: input.ts,
    ...(input.caseRefHash !== undefined ? { caseRefHash: input.caseRefHash } : {}),
  };
}

export function buildModeEnteredEvent(input: AuditEventInput): TraceAuditEvent {
  return {
    type: "mode_entered",
    role: input.role,
    surface: input.surface,
    ts: input.ts,
    ...(input.caseRefHash !== undefined ? { caseRefHash: input.caseRefHash } : {}),
  };
}

type AuditFetchInit = {
  readonly method?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
};
type AuditFetch = (input: string, init: AuditFetchInit) => Promise<{ readonly ok: boolean }>;

export type AuthorizationSource = string | (() => string | undefined);

function authorizationHeader(source: AuthorizationSource | undefined): Record<string, string> {
  const value = typeof source === "function" ? source() : source;
  return value !== undefined && value !== "" ? { authorization: value } : {};
}

/**
 * Default emitter: POST JSON to the audit endpoint, failing closed on !ok and on
 * network throw. Tests inject a mock fetch — no real server is ever called here.
 * `trace_shown` POSTs are refused 410 by the server since PR5b (single
 * emission via GET) — use `createTraceEndpointEmitter` for gate expansion.
 */
export function createFetchAuditEmitter(
  opts: {
    readonly endpoint?: string;
    readonly fetchImpl?: AuditFetch;
    readonly authorization?: AuthorizationSource;
  } = {},
): EmitAudit {
  const endpoint = opts.endpoint ?? "/v1/audit/events";
  return async (event) => {
    const doFetch: AuditFetch = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    const response = await doFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...authorizationHeader(opts.authorization) },
      body: JSON.stringify(event),
    });
    if (!response.ok) throw new Error("audit-emit-failed");
  };
}

/**
 * PR5b single-emission emitter: the gate's emit step for `trace_shown` IS the
 * trace endpoint GET — the server appends its `trace_shown` row and returns
 * data, and the gate opens only on HTTP ok. `mode_entered`/`trace_hidden`
 * delegate to the POST audit emitter (still client-emitted). Fails closed on
 * !ok/network like every emitter here.
 */
export function createTraceEndpointEmitter(
  opts: {
    readonly caseRefHash: string;
    readonly endpoint?: string;
    readonly auditEndpoint?: string;
    readonly fetchImpl?: AuditFetch;
    readonly authorization?: AuthorizationSource;
  },
): EmitAudit {
  const postAudit = createFetchAuditEmitter({
    ...(opts.auditEndpoint !== undefined ? { endpoint: opts.auditEndpoint } : {}),
    ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
    ...(opts.authorization !== undefined ? { authorization: opts.authorization } : {}),
  });
  const traceEndpoint = opts.endpoint ?? "/v1/regulator/trace";
  return async (event) => {
    if (event.type !== "trace_shown") {
      return postAudit(event);
    }
    const doFetch: AuditFetch = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    const response = await doFetch(
      `${traceEndpoint}?caseRefHash=${encodeURIComponent(opts.caseRefHash)}`,
      { headers: { accept: "application/json", ...authorizationHeader(opts.authorization) } },
    );
    if (!response.ok) throw new Error("trace-endpoint-failed");
  };
}

/** Race the emit against a timeout. A late emit rejection after timeout is swallowed. */
export async function emitAuditWithTimeout(
  emit: EmitAudit,
  event: TraceAuditEvent,
  timeoutMs: number = TRACE_EMIT_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("audit-emit-timeout")), timeoutMs);
  });
  const attempt = emit(event);
  attempt.catch(() => undefined);
  try {
    await Promise.race([attempt, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface RequestTraceExpansionOptions {
  readonly state: TraceGateState;
  readonly role: string;
  readonly sessionId: string;
  readonly surface: TraceSurface;
  readonly emitAudit: EmitAudit;
  readonly now: () => number;
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
  readonly caseRefHash?: string;
}

/**
 * Pure async driver for one expansion attempt (the hook uses the same steps via
 * dispatch). Resolves the next gate state: expanded only after emit ok;
 * error on reject/timeout; unchanged when already requesting/expanded.
 */
export async function requestTraceExpansion(opts: RequestTraceExpansionOptions): Promise<TraceGateState> {
  const ttlMs = opts.ttlMs ?? TRACE_TTL_MS;
  const requested = traceGateReducer(opts.state, {
    type: "REQUEST",
    role: opts.role,
    sessionId: opts.sessionId,
    at: opts.now(),
  });
  if (requested.status !== "requesting") return requested;
  const event = buildTraceShownEvent({
    role: opts.role,
    surface: opts.surface,
    ts: new Date(opts.now()).toISOString(),
    ...(opts.caseRefHash !== undefined ? { caseRefHash: opts.caseRefHash } : {}),
  });
  try {
    await emitAuditWithTimeout(opts.emitAudit, event, opts.timeoutMs ?? TRACE_EMIT_TIMEOUT_MS);
  } catch {
    return traceGateReducer(requested, { type: "EMIT_FAIL", role: opts.role, sessionId: opts.sessionId });
  }
  return traceGateReducer(requested, {
    type: "EMIT_OK",
    role: opts.role,
    sessionId: opts.sessionId,
    at: opts.now(),
    ttlMs,
  });
}

export interface UseTraceGateOptions {
  readonly role: string;
  readonly surface: TraceSurface;
  readonly sessionId: string;
  readonly emitAudit?: EmitAudit;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
  readonly caseRefHash?: string;
}

export interface TraceGate {
  readonly state: TraceGateState;
  readonly status: TraceGateState["status"];
  readonly expanded: boolean;
  readonly remainingMinutes: number;
  /** Attempts expansion; resolves true only when the trace is actually expanded. */
  readonly show: () => Promise<boolean>;
  /** Collapses immediately; `trace_hidden` emission is fail-open. */
  readonly hide: () => void;
}

export function useTraceGate(opts: UseTraceGateOptions): TraceGate {
  const { role, surface, sessionId } = opts;
  const [gateState, setGateState] = useState<TraceGateState>(COLLAPSED);
  const [nowMs, setNowMs] = useState<number>(() => (opts.now ?? Date.now)());
  const [identity, setIdentity] = useState({ role, sessionId });

  // Role/session change resets during render (React's adjust-state-on-prop-change
  // pattern): an expansion — or a late emit resolution for the old identity —
  // never carries into the new role/session. Covered by reducer RESET/identity tests.
  if (identity.role !== role || identity.sessionId !== sessionId) {
    setIdentity({ role, sessionId });
    setGateState(COLLAPSED);
  }

  const emitAudit = useMemo<EmitAudit>(
    () => opts.emitAudit ?? createFetchAuditEmitter(),
    [opts.emitAudit],
  );
  const nowFn = opts.now ?? Date.now;

  // Expiry ticker: re-evaluate against the injected clock so an idle expanded
  // trace collapses at its deadline without any further user action.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = nowFn();
      setNowMs(now);
      setGateState((current) => traceGateReducer(current, { type: "TICK", now }));
    }, 15_000);
    return () => clearInterval(timer);
    // nowFn identity is caller-controlled; the interval reads the latest via closure deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowFn]);

  const show = useCallback(async (): Promise<boolean> => {
    const startedAt = nowFn();
    setNowMs(startedAt);
    setGateState((current) =>
      traceGateReducer(current, { type: "REQUEST", role, sessionId, at: startedAt }),
    );
    const event = buildTraceShownEvent({
      role,
      surface,
      ts: new Date(startedAt).toISOString(),
      ...(opts.caseRefHash !== undefined ? { caseRefHash: opts.caseRefHash } : {}),
    });
    try {
      await emitAuditWithTimeout(emitAudit, event, opts.timeoutMs ?? TRACE_EMIT_TIMEOUT_MS);
    } catch {
      setGateState((current) =>
        traceGateReducer(current, { type: "EMIT_FAIL", role, sessionId }),
      );
      return false;
    }
    const completedAt = nowFn();
    setNowMs(completedAt);
    let expandedNow = false;
    setGateState((current) => {
      const next = traceGateReducer(current, {
        type: "EMIT_OK",
        role,
        sessionId,
        at: completedAt,
        ttlMs: opts.ttlMs ?? TRACE_TTL_MS,
      });
      expandedNow = isTraceExpanded(next, completedAt);
      return next;
    });
    return expandedNow;
  }, [emitAudit, nowFn, opts.caseRefHash, opts.timeoutMs, opts.ttlMs, role, sessionId, surface]);

  const hide = useCallback(() => {
    setGateState(COLLAPSED);
    const event = buildTraceHiddenEvent({
      role,
      surface,
      ts: new Date(nowFn()).toISOString(),
      ...(opts.caseRefHash !== undefined ? { caseRefHash: opts.caseRefHash } : {}),
    });
    // Fail-open: hiding must never block on the audit sink.
    void emitAudit(event).catch(() => undefined);
  }, [emitAudit, nowFn, opts.caseRefHash, role, surface]);

  const expanded = isTraceExpanded(gateState, nowMs);
  return {
    state: expanded ? gateState : gateState.status === "expanded" ? COLLAPSED : gateState,
    status: expanded ? "expanded" : gateState.status === "expanded" ? "collapsed" : gateState.status,
    expanded,
    remainingMinutes: traceRemainingMinutes(gateState, nowMs),
    show,
    hide,
  };
}
