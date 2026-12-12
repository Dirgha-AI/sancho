import { useEffect, useMemo, useRef } from "react";
import {
  buildModeEnteredEvent,
  createFetchAuditEmitter,
  createTraceEndpointEmitter,
  formatTraceBadge,
  useTraceGate,
  type AuthorizationSource,
  type EmitAudit,
  type TraceSurface,
} from "./trace-gate";

/**
 * Regulator trace viewer (Dual-Surface PR1, read-only; PR3 trace gate wired).
 *
 * One ledger, projected: this component renders ONLY the collapsed summary
 * by default (counts, first/last timestamps, guard verdicts). The raw event
 * timeline appears only after the explicit "Show trace" opt-in (spec §1.8 /
 * §6), and only for `regulator` / `developer` subjects (other roles get their
 * own projections in later PRs). There are deliberately no edit controls.
 *
 * PR3: expansion is fail-closed through `useTraceGate` — the timeline renders
 * only after the injected `emitAudit` resolves a PHI-free `trace_shown` row
 * (default: POST /v1/audit/events, failing closed on !ok/network). Surface
 * mount emits `mode_entered` fail-open. `onShowTrace`/`onHideTrace` remain as
 * post-transition notifications for callers.
 */

export type TraceEventKind = "launch" | "user" | "tool" | "result" | "gate";

const TRACE_EVENT_KINDS: readonly TraceEventKind[] = ["launch", "user", "tool", "result", "gate"];

/**
 * One trace event. Accepts both feeder shapes without copying either:
 * - swarmreplay/session-log:  { ts, lane, kind, label, detail, verdict? }
 * - clinicsim session-log:    { ts, lane, step, action, result, detail }
 * Normalisation (kind/label/verdict/ts) happens in `normalizeTraceEvent`.
 * Payloads arrive already redacted upstream; `[REDACTED]` tokens are rendered
 * verbatim and are never transformed by this component.
 */
export interface TraceEventInput {
  readonly id?: string;
  readonly ts: string | number;
  readonly lane: string;
  readonly laneId?: string;
  readonly kind?: TraceEventKind | string;
  readonly label?: string;
  readonly step?: string;
  readonly action?: string;
  readonly result?: string;
  readonly verdict?: string;
  readonly detail?: string;
}

export interface NormalizedTraceEvent {
  readonly id?: string;
  readonly tsMs: number;
  readonly tsLabel: string;
  readonly lane: string;
  readonly kind: TraceEventKind;
  readonly label: string;
  readonly verdict?: string;
  readonly detail?: string;
}

export const REGULATOR_TRACE_ROLES: ReadonlySet<string> = new Set(["regulator", "developer"]);

export interface TraceSummary {
  readonly count: number;
  readonly lanes: number;
  readonly firstTsLabel: string;
  readonly lastTsLabel: string;
  /** Gate verdicts in first-seen order, e.g. [{ verdict: "FAIL", count: 1 }]. */
  readonly gateVerdicts: readonly { readonly verdict: string; readonly count: number }[];
}

/** English chrome defaults; must stay in sync with `regulator.*` in en.json. */
export const TRACE_VIEWER_EN: Readonly<Record<string, string>> = {
  "regulator.title": "Regulator trace viewer",
  "regulator.denied": "Trace details are available only to regulators and developers.",
  "regulator.showTrace": "Show trace",
  "regulator.hideTrace": "Hide trace",
  "regulator.exportBundle": "Export regulator bundle (PR5 will sign)",
  "regulator.rowsHash": "rowsHash",
  "regulator.tableVersion": "Table version",
  "regulator.events": "events",
  "regulator.lanes": "lanes",
  "regulator.gateSummary": "Gate verdicts",
  "regulator.detail": "Detail",
  "regulator.empty": "No events in this trace.",
  "regulator.fixtureNote": "Synthetic fixture — not live data.",
  "regulator.traceError": "Trace could not be opened securely. Try again.",
  "regulator.traceOn": "Trace ON",
  "regulator.minutesLeft": "minutes left",
  "regulator.minuteLeft": "minute left",
};

export const REGULATOR_BUNDLE_LABEL = "regulator bundle (PR5 will sign)";

function tsOf(ts: string | number): { readonly tsMs: number; readonly tsLabel: string } {
  if (typeof ts === "number") {
    return { tsMs: ts, tsLabel: new Date(ts).toISOString() };
  }
  const parsed = Date.parse(ts);
  return { tsMs: Number.isNaN(parsed) ? 0 : parsed, tsLabel: ts };
}

export function normalizeTraceEvent(event: TraceEventInput): NormalizedTraceEvent {
  const { tsMs, tsLabel } = tsOf(event.ts);
  const kind =
    event.kind !== undefined && (TRACE_EVENT_KINDS as readonly string[]).includes(event.kind)
      ? (event.kind as TraceEventKind)
      : event.result !== undefined || event.step !== undefined
        ? "result"
        : "tool";
  const verdict = event.verdict ?? event.result;
  return {
    ...(event.id !== undefined ? { id: event.id } : {}),
    tsMs,
    tsLabel,
    lane: event.lane,
    kind,
    label: event.label ?? event.action ?? event.step ?? "",
    ...(verdict !== undefined ? { verdict } : {}),
    ...(event.detail !== undefined ? { detail: event.detail } : {}),
  };
}

export function summarizeTraceEvents(events: readonly TraceEventInput[]): TraceSummary {
  const normalized = events.map(normalizeTraceEvent);
  const tsLabels = normalized.map((event) => event.tsLabel);
  const gateCounts = new Map<string, number>();
  for (const event of normalized) {
    if (event.kind !== "gate") continue;
    const verdict = (event.verdict ?? "—").toUpperCase();
    gateCounts.set(verdict, (gateCounts.get(verdict) ?? 0) + 1);
  }
  return {
    count: normalized.length,
    lanes: new Set(normalized.map((event) => event.lane)).size,
    firstTsLabel: tsLabels[0] ?? "—",
    lastTsLabel: tsLabels[tsLabels.length - 1] ?? "—",
    gateVerdicts: [...gateCounts.entries()].map(([verdict, count]) => ({ verdict, count })),
  };
}

export interface RegulatorBundle {
  readonly label: string;
  readonly rowsHash: string | null;
  readonly tableVersion: string | number | null;
  readonly events: readonly TraceEventInput[];
}

/** The exact payload the export button downloads. Pure, so tests can assert it. */
export function buildRegulatorBundle(
  events: readonly TraceEventInput[],
  opts: { readonly rowsHash?: string; readonly tableVersion?: string | number } = {},
): RegulatorBundle {
  return {
    label: REGULATOR_BUNDLE_LABEL,
    rowsHash: opts.rowsHash ?? null,
    tableVersion: opts.tableVersion ?? null,
    events,
  };
}

function kindBadgeClassName(kind: TraceEventKind, verdict: string | undefined): string {
  const base = "inline-flex w-fit items-center rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider";
  if (kind === "gate") {
    const v = (verdict ?? "").toUpperCase();
    return v === "FAIL" || v === "BLOCK" || v === "REFUSE"
      ? `${base} border-amber-500/40 bg-amber-500/10 text-ink`
      : `${base} border-primary/25 bg-[var(--color-pastel-mint)] text-primary`;
  }
  if (kind === "result") return `${base} border-primary/25 bg-[var(--color-pastel-mint)] text-primary`;
  if (kind === "user") return `${base} border-primary/35 bg-surface text-primary`;
  return `${base} border-border/35 bg-surface text-ink-muted`;
}

export interface TraceTimelineProps {
  readonly events: readonly TraceEventInput[];
  readonly text?: (key: string) => string;
}

/** Expanded timeline: grouped by lane (first-seen order), kind badges, detail disclosure. Read-only. */
export function TraceTimeline({ events, text }: TraceTimelineProps): React.JSX.Element {
  const t = (key: string): string => text?.(key) ?? TRACE_VIEWER_EN[key] ?? key;
  const normalized = useMemo(() => events.map(normalizeTraceEvent), [events]);
  const byLane = useMemo(() => {
    const grouped = new Map<string, NormalizedTraceEvent[]>();
    for (const event of normalized) {
      const laneEvents = grouped.get(event.lane) ?? [];
      laneEvents.push(event);
      grouped.set(event.lane, laneEvents);
    }
    return [...grouped.entries()];
  }, [normalized]);

  if (normalized.length === 0) {
    return <p className="text-sm text-ink-muted">{t("regulator.empty")}</p>;
  }

  return (
    <div className="grid gap-4" data-testid="regulator-trace-timeline">
      {byLane.map(([lane, laneEvents]) => (
        <section key={lane} data-lane={lane} className="grid gap-2">
          <h3 className="font-mono text-xs font-semibold uppercase tracking-wider text-ink-muted">
            {lane} · {laneEvents.length}
          </h3>
          <ol className="grid gap-2">
            {laneEvents.map((event, index) => {
              const gateFail =
                event.kind === "gate" &&
                ["FAIL", "BLOCK", "REFUSE"].includes((event.verdict ?? "").toUpperCase());
              return (
                <li
                  key={event.id ?? `${lane}-${index}`}
                  data-kind={event.kind}
                  {...(event.verdict !== undefined ? { "data-verdict": event.verdict } : {})}
                  className={`grid gap-1 rounded-xl border px-3 py-2 ${
                    gateFail ? "border-amber-500/40 bg-amber-500/10" : "border-border/15 bg-surface"
                  }`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={kindBadgeClassName(event.kind, event.verdict)}>{event.kind}</span>
                    <time className="font-mono text-[11px] text-ink-muted">{event.tsLabel}</time>
                    {event.verdict !== undefined ? (
                      <span className="font-mono text-[11px] font-semibold text-ink">{event.verdict}</span>
                    ) : null}
                  </div>
                  <p className="text-sm text-ink">{event.label}</p>
                  {event.detail !== undefined ? (
                    <details>
                      <summary className="cursor-pointer text-xs font-medium text-ink-muted">
                        {t("regulator.detail")}
                      </summary>
                      {/* Redaction invariant: detail renders verbatim as a React text node.
                          `[REDACTED]` tokens from upstream survive untouched. */}
                      <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-canvas px-2 py-1 font-mono text-xs text-ink">
                        {event.detail}
                      </pre>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

export interface TraceViewerProps {
  readonly events: readonly TraceEventInput[];
  readonly role: string;
  readonly rowsHash?: string;
  readonly tableVersion?: string | number;
  /** Audit emitter for `trace_shown` (fail-closed). Defaults to fetch POST /v1/audit/events. */
  readonly emitAudit?: EmitAudit;
  /** Audit surface kind; defaults to the role (`developer` inside the dev shell). */
  readonly surface?: TraceSurface;
  /** Session identity for the gate; changing it (or role) resets to collapsed. Never persists. */
  readonly sessionId?: string;
  /** Hash ref only (never a raw case reference) carried on audit rows when provided. */
  readonly caseRefHash?: string;
  /** Bearer credential source forwarded to the default emitters (server claim is truth). */
  readonly authorization?: AuthorizationSource;
  /** Injected clock (tests). Defaults to Date.now. */
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly emitTimeoutMs?: number;
  /** Post-transition notification after a successful gated expansion. */
  readonly onShowTrace?: () => void;
  /** Post-transition notification after hiding. */
  readonly onHideTrace?: () => void;
  readonly text?: (key: string) => string;
}

export function TraceViewer({
  events,
  role,
  rowsHash,
  tableVersion,
  emitAudit,
  surface,
  sessionId = "default-session",
  caseRefHash,
  authorization,
  now,
  ttlMs,
  emitTimeoutMs,
  onShowTrace,
  onHideTrace,
  text,
}: TraceViewerProps): React.JSX.Element {
  const t = (key: string): string => text?.(key) ?? TRACE_VIEWER_EN[key] ?? key;
  const summary = useMemo(() => summarizeTraceEvents(events), [events]);
  const resolvedSurface: TraceSurface = surface ?? (role === "developer" ? "developer" : "regulator");
  const nowFn = now ?? Date.now;
  const nowRef = useRef(nowFn);
  nowRef.current = nowFn;
  // PR5b single emission: with a caseRefHash the gate's emit step IS the trace
  // GET (server appends the only trace_shown); without one (local fixtures) an
  // injected emitAudit is the seam, else the POST emitter (410 for trace_shown).
  const resolvedEmit = useMemo<EmitAudit>(() => {
    if (emitAudit !== undefined) return emitAudit;
    const auth = authorization !== undefined ? { authorization } : {};
    return caseRefHash !== undefined
      ? createTraceEndpointEmitter({ caseRefHash, ...auth })
      : createFetchAuditEmitter({ ...auth });
  }, [emitAudit, caseRefHash, authorization]);
  const gate = useTraceGate({
    role,
    surface: resolvedSurface,
    sessionId,
    emitAudit: resolvedEmit,
    now: nowFn,
    ...(ttlMs !== undefined ? { ttlMs } : {}),
    ...(emitTimeoutMs !== undefined ? { timeoutMs: emitTimeoutMs } : {}),
    ...(caseRefHash !== undefined ? { caseRefHash } : {}),
  });
  const expanded = gate.expanded;

  // mode_entered on surface mount / identity change — fail-open (E5 pattern):
  // a sink failure here never blocks the surface, unlike trace expansion.
  useEffect(() => {
    const event = buildModeEnteredEvent({
      role,
      surface: resolvedSurface,
      ts: new Date(nowRef.current()).toISOString(),
      ...(caseRefHash !== undefined ? { caseRefHash } : {}),
    });
    void resolvedEmit(event).catch(() => undefined);
  }, [resolvedEmit, role, resolvedSurface, sessionId, caseRefHash]);

  if (!REGULATOR_TRACE_ROLES.has(role)) {
    return (
      <section
        aria-label={t("regulator.title")}
        data-testid="regulator-trace-denied"
        className="mx-auto grid max-w-3xl gap-2 px-4 py-6 sm:px-6"
      >
        <h2 className="font-display text-xl font-semibold text-ink">{t("regulator.title")}</h2>
        <p role="status" className="text-sm text-ink-muted">
          {t("regulator.denied")}
        </p>
      </section>
    );
  }

  const downloadBundle = (): void => {
    const bundle = buildRegulatorBundle(events, {
      ...(rowsHash !== undefined ? { rowsHash } : {}),
      ...(tableVersion !== undefined ? { tableVersion } : {}),
    });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "regulator-trace-bundle.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      aria-label={t("regulator.title")}
      data-testid="regulator-trace-viewer"
      className="mx-auto grid max-w-3xl gap-4 px-4 py-6 sm:px-6"
    >
      <header className="flex flex-wrap items-center gap-2 border-b border-border/25 pb-3">
        <h2 className="font-display text-xl font-semibold text-ink">{t("regulator.title")}</h2>
        {rowsHash !== undefined ? (
          <span
            data-testid="regulator-rows-hash"
            className="inline-flex items-center rounded-full border border-border/35 bg-surface px-2 py-0.5 font-mono text-[11px] text-ink"
          >
            {t("regulator.rowsHash")}: {rowsHash}
          </span>
        ) : null}
        {tableVersion !== undefined ? (
          <span
            data-testid="regulator-table-version"
            className="inline-flex items-center rounded-full border border-border/35 bg-surface px-2 py-0.5 font-mono text-[11px] text-ink"
          >
            {t("regulator.tableVersion")}: {tableVersion}
          </span>
        ) : null}
      </header>

      <div data-testid="regulator-trace-summary" className="grid gap-1 text-sm text-ink">
        <p>
          {summary.count} {t("regulator.events")} · {summary.lanes} {t("regulator.lanes")}
        </p>
        <p className="font-mono text-xs text-ink-muted">
          {summary.firstTsLabel} → {summary.lastTsLabel}
        </p>
        {summary.gateVerdicts.length > 0 ? (
          <p className="text-xs text-ink-muted">
            {t("regulator.gateSummary")}:{" "}
            {summary.gateVerdicts.map((entry) => `${entry.verdict} ×${entry.count}`).join(", ")}
          </p>
        ) : null}
        <p className="text-xs text-ink-muted">{t("regulator.fixtureNote")}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="press inline-flex min-h-14 items-center rounded-2xl bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
          aria-expanded={expanded}
          aria-busy={gate.status === "requesting" || undefined}
          disabled={gate.status === "requesting"}
          onClick={() => {
            if (expanded) {
              gate.hide();
              onHideTrace?.();
            } else {
              void gate.show().then((ok) => {
                if (ok) onShowTrace?.();
              });
            }
          }}
        >
          {expanded ? t("regulator.hideTrace") : t("regulator.showTrace")}
        </button>
        {expanded ? (
          <span
            data-testid="regulator-trace-on-badge"
            className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-ink"
          >
            {formatTraceBadge(gate.state, nowFn(), {
              on: t("regulator.traceOn"),
              minute: t("regulator.minuteLeft"),
              minutes: t("regulator.minutesLeft"),
            })}
          </span>
        ) : null}
        {expanded ? (
          <button
            type="button"
            className="press inline-flex min-h-14 items-center rounded-2xl border border-border/40 bg-surface px-5 text-sm font-semibold text-ink transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            onClick={downloadBundle}
          >
            {t("regulator.exportBundle")}
          </button>
        ) : null}
      </div>

      {gate.status === "error" ? (
        <p
          role="alert"
          data-testid="regulator-trace-error"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-ink"
        >
          {t("regulator.traceError")}
        </p>
      ) : null}

      {expanded ? <TraceTimeline events={events} {...(text !== undefined ? { text } : {})} /> : null}
    </section>
  );
}
