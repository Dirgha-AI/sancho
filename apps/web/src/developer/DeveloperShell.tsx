import { useMemo, useState } from "react";
import { VoiceOrb } from "@/voice/VoiceOrb";
import { TraceViewer, type TraceEventInput } from "@/regulator/TraceViewer";
import type { AuthorizationSource, EmitAudit } from "@/regulator/trace-gate";

/**
 * Developer shell (Dual-Surface PR2, read-only v1).
 *
 * Voice-first shell over a synthetic Dirgha session snapshot: orb placeholder
 * + text command fallback feed one closed command grammar (`parseDeveloperCommand`),
 * panels render fixture/session data read-only, and every command answers with
 * one plain spoken-summary sentence (counts only, never `%`).
 *
 * Hard limits in PR2: NO terminal/command execution anywhere — "run …" is a
 * stub labelled queued-for-PR3 (Turnstile gate + read-back arrive in PR3), and
 * push/commit/deploy intents are refused. The trace panel reuses the PR1
 * `TraceViewer` collapsed by default behind its own "Show trace" opt-in.
 */

export type DeveloperPanelId = "files" | "diff" | "tests" | "lanes" | "trace";

export interface DeveloperFileEntry {
  readonly path: string;
  readonly kind: "file" | "dir";
}

export interface DeveloperDiffFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface DeveloperTestFailure {
  readonly name: string;
  readonly group?: string;
}

export interface DeveloperLane {
  readonly name: string;
  readonly status: "running" | "idle" | "stalled" | "done" | "failed";
  readonly events: number;
}

/** Synthetic Dirgha session snapshot. PR3 replaces this prop with a real feed. */
export interface DeveloperSnapshot {
  readonly files: readonly DeveloperFileEntry[];
  readonly diff: {
    readonly files: readonly DeveloperDiffFile[];
    readonly unified: string;
  };
  readonly tests: {
    readonly passed: number;
    readonly failed: number;
    readonly failures: readonly DeveloperTestFailure[];
    readonly ranAt?: string;
  };
  readonly lanes: readonly DeveloperLane[];
}

export type DeveloperCommandIntent =
  | { readonly kind: "focus"; readonly panel: DeveloperPanelId; readonly target?: string }
  | { readonly kind: "run-checks" }
  | { readonly kind: "summary" }
  | { readonly kind: "refused-push" }
  | { readonly kind: "unknown"; readonly utterance: string };

export const RUN_QUEUED_MESSAGE = "Queued — Turnstile gate arrives in PR3. Nothing was executed.";
export const PUSH_REFUSED_MESSAGE = "Pushing is refused in developer voice mode. Use Dirgha Code itself to ship.";
export const UNKNOWN_COMMAND_MESSAGE =
  "I did not understand that. Try: show tests, show diff, show lanes, show files, or show trace.";

/**
 * Closed command grammar. Pure and exported so the mapping table is testable
 * without a DOM. Matching is by keyword on the normalised utterance; anything
 * unmatched is `unknown` (never a guessed action).
 */
export function parseDeveloperCommand(utterance: string): DeveloperCommandIntent {
  const text = utterance.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  if (text === "") return { kind: "unknown", utterance };
  if (/\b(push|commit|deploy|ship)\b/.test(text)) return { kind: "refused-push" };
  if (/\brun\b/.test(text) && /\b(tests?|checks?|suite)\b/.test(text)) return { kind: "run-checks" };
  const fileTarget = text.match(/\b(?:open|show) file (\S+)/);
  if (text.includes("trace")) return { kind: "focus", panel: "trace" };
  if (text.includes("diff")) return { kind: "focus", panel: "diff" };
  if (text.includes("lane") || text.includes("swarm")) return { kind: "focus", panel: "lanes" };
  if (fileTarget?.[1] !== undefined) return { kind: "focus", panel: "files", target: fileTarget[1] };
  if (/\b(files?|tree)\b/.test(text)) return { kind: "focus", panel: "files" };
  if (/\b(tests?|checks?)\b/.test(text)) return { kind: "focus", panel: "tests" };
  if (/\b(summarise|summarize|summary|status)\b/.test(text)) return { kind: "summary" };
  return { kind: "unknown", utterance };
}

/** One plain sentence per panel. Counts and names only — no `%`, no jargon rates. */
export function summarizeDeveloperPanel(
  panel: DeveloperPanelId,
  snapshot: DeveloperSnapshot,
  traceEventCount: number,
): string {
  switch (panel) {
    case "tests": {
      const { passed, failed, failures } = snapshot.tests;
      if (failed === 0) return `${passed} checks pass, 0 fail.`;
      const groups = new Set(failures.map((failure) => failure.group).filter((g): g is string => g !== undefined));
      const where = groups.size === 1 ? ` in ${[...groups][0]}` : "";
      return `${passed} checks pass, ${failed} fail${where}.`;
    }
    case "files":
      return `${snapshot.files.length} files in the synthetic workspace.`;
    case "diff": {
      const additions = snapshot.diff.files.reduce((sum, file) => sum + file.additions, 0);
      const deletions = snapshot.diff.files.reduce((sum, file) => sum + file.deletions, 0);
      return `${snapshot.diff.files.length} files changed, ${additions} additions, ${deletions} deletions.`;
    }
    case "lanes": {
      const running = snapshot.lanes.filter((lane) => lane.status === "running").length;
      const stalled = snapshot.lanes.filter((lane) => lane.status === "stalled").length;
      return `${running} of ${snapshot.lanes.length} lanes running, ${stalled} stalled.`;
    }
    case "trace":
      return `${traceEventCount} trace events, hidden until you tap Show trace.`;
  }
}

/** The spoken-summary sentence for a parsed command. Pure; the shell renders it verbatim. */
export function developerCommandMessage(
  intent: DeveloperCommandIntent,
  snapshot: DeveloperSnapshot,
  focusedPanel: DeveloperPanelId,
  traceEventCount: number,
): string {
  switch (intent.kind) {
    case "focus":
      return summarizeDeveloperPanel(intent.panel, snapshot, traceEventCount);
    case "summary":
      return summarizeDeveloperPanel(focusedPanel, snapshot, traceEventCount);
    case "run-checks":
      return RUN_QUEUED_MESSAGE;
    case "refused-push":
      return PUSH_REFUSED_MESSAGE;
    case "unknown":
      return UNKNOWN_COMMAND_MESSAGE;
  }
}

function panelSection(
  id: DeveloperPanelId,
  focused: DeveloperPanelId,
  title: string,
  children: React.ReactNode,
): React.JSX.Element {
  const isFocused = id === focused;
  return (
    <section
      data-panel={id}
      {...(isFocused ? { "data-focused": "true" } : {})}
      aria-label={title}
      className={`grid gap-2 rounded-2xl border bg-canvas p-4 shadow-soft ${
        isFocused ? "border-primary/40" : "border-border/25"
      }`}
    >
      <h2 className="font-display text-lg font-semibold text-ink">{title}</h2>
      {children}
    </section>
  );
}

export function FilesPanel({
  snapshot,
  focused,
}: {
  readonly snapshot: DeveloperSnapshot;
  readonly focused: DeveloperPanelId;
}): React.JSX.Element {
  return panelSection(
    "files",
    focused,
    "Files — synthetic workspace (read-only)",
    <ul className="grid gap-1 font-mono text-xs text-ink">
      {snapshot.files.map((file) => (
        <li key={file.path} className="rounded-lg border border-border/15 bg-surface px-2 py-1">
          {file.kind === "dir" ? `${file.path}/` : file.path}
        </li>
      ))}
    </ul>,
  );
}

export function DiffPanel({
  snapshot,
  focused,
}: {
  readonly snapshot: DeveloperSnapshot;
  readonly focused: DeveloperPanelId;
}): React.JSX.Element {
  return panelSection(
    "diff",
    focused,
    "Diff — agent changes (read-only)",
    <>
      <ul className="grid gap-1 text-sm text-ink">
        {snapshot.diff.files.map((file) => (
          <li key={file.path} className="font-mono text-xs">
            {file.path} · +{file.additions} · −{file.deletions}
          </li>
        ))}
      </ul>
      <pre className="overflow-x-auto whitespace-pre rounded-lg bg-surface px-3 py-2 font-mono text-xs text-ink">
        {snapshot.diff.unified}
      </pre>
    </>,
  );
}

export function TestsPanel({
  snapshot,
  focused,
  summary,
}: {
  readonly snapshot: DeveloperSnapshot;
  readonly focused: DeveloperPanelId;
  readonly summary: string;
}): React.JSX.Element {
  const { passed, failed, failures } = snapshot.tests;
  return panelSection(
    "tests",
    focused,
    "Tests — last run (read-only)",
    <>
      <p className="text-sm text-ink" data-testid="developer-tests-counts">
        {passed} passed · {failed} failed
        {snapshot.tests.ranAt !== undefined ? ` · ran ${snapshot.tests.ranAt}` : ""}
      </p>
      <p className="text-sm font-medium text-ink">{summary}</p>
      {failures.length > 0 ? (
        <ul className="grid gap-1 font-mono text-xs text-danger">
          {failures.map((failure) => (
            <li key={failure.name}>{failure.name}</li>
          ))}
        </ul>
      ) : null}
    </>,
  );
}

export function LanesPanel({
  snapshot,
  focused,
}: {
  readonly snapshot: DeveloperSnapshot;
  readonly focused: DeveloperPanelId;
}): React.JSX.Element {
  return panelSection(
    "lanes",
    focused,
    "Swarm lanes",
    <ul className="grid gap-1 text-sm text-ink">
      {snapshot.lanes.map((lane) => (
        <li key={lane.name} className="flex flex-wrap gap-2 rounded-lg border border-border/15 bg-surface px-2 py-1">
          <span className="font-mono text-xs" data-lane-status={lane.status}>
            {lane.name}
          </span>
          <span className="text-xs text-ink-muted">{lane.status}</span>
          <span className="text-xs text-ink-muted">{lane.events} events</span>
        </li>
      ))}
    </ul>,
  );
}

function VoiceBar({
  onCommand,
}: {
  readonly onCommand: (utterance: string) => DeveloperCommandIntent;
}): React.JSX.Element {
  const [draft, setDraft] = useState("");
  return (
    <div data-testid="developer-voicebar" className="grid gap-2 rounded-2xl border border-border/25 bg-canvas p-4 shadow-soft">
      <div className="flex items-center gap-3">
        <VoiceOrb state="idle" sizeClass="size-12" />
        <span className="sr-only">Developer voice (placeholder)</span>
        <p className="text-sm text-ink-muted">
          Voice input is a placeholder in PR2 — type a command below. Spoken summaries appear under the orb.
        </p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onCommand(draft);
          setDraft("");
        }}
      >
        <label className="grid min-w-56 flex-1 gap-1 text-sm font-medium text-ink" htmlFor="developer-command-input">
          Type a command
          <input
            id="developer-command-input"
            data-testid="developer-command-input"
            className="min-h-11 rounded-xl border border-border/40 bg-surface px-3 font-mono text-xs text-ink focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="show tests · show diff · show lanes · show trace · run checks"
            autoComplete="off"
          />
        </label>
        <button
          type="submit"
          className="press inline-flex min-h-14 items-center rounded-2xl bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          Send command
        </button>
      </form>
    </div>
  );
}

export interface DeveloperShellProps {
  readonly role: string;
  readonly snapshot: DeveloperSnapshot;
  readonly events?: readonly TraceEventInput[];
  readonly rowsHash?: string;
  readonly tableVersion?: string | number;
  /** PR3 trace-gate audit emitter, forwarded to the embedded TraceViewer (fail-closed). */
  readonly emitAudit?: EmitAudit;
  readonly authorization?: AuthorizationSource;
  /** Session identity for the trace gate; a change resets the trace to collapsed. */
  readonly traceSessionId?: string;
  readonly caseRefHash?: string;
  readonly now?: () => number;
  readonly onShowTrace?: () => void;
  readonly onHideTrace?: () => void;
}

export function DeveloperShell({
  role,
  snapshot,
  events = [],
  rowsHash,
  tableVersion,
  emitAudit,
  authorization,
  traceSessionId,
  caseRefHash,
  now,
  onShowTrace,
  onHideTrace,
}: DeveloperShellProps): React.JSX.Element {
  const [focusedPanel, setFocusedPanel] = useState<DeveloperPanelId>("tests");
  const [summaryOverride, setSummaryOverride] = useState<string | undefined>(undefined);
  const summary = useMemo(
    () => summaryOverride ?? summarizeDeveloperPanel(focusedPanel, snapshot, events.length),
    [summaryOverride, focusedPanel, snapshot, events.length],
  );

  if (role === "regulator") {
    return (
      <section aria-label="Developer shell" data-testid="developer-trace-only" className="mx-auto grid max-w-3xl gap-3 px-4 py-6 sm:px-6">
        <p role="status" className="text-sm text-ink-muted">
          Trace only: developer panels are not shown to regulators. The PR1 regulator trace viewer below is your surface.
        </p>
        <TraceViewer
          events={events}
          role="regulator"
          surface="regulator"
          {...(rowsHash !== undefined ? { rowsHash } : {})}
          {...(tableVersion !== undefined ? { tableVersion } : {})}
          {...(emitAudit !== undefined ? { emitAudit } : {})}
          {...(authorization !== undefined ? { authorization } : {})}
          {...(traceSessionId !== undefined ? { sessionId: traceSessionId } : {})}
          {...(caseRefHash !== undefined ? { caseRefHash } : {})}
          {...(now !== undefined ? { now } : {})}
          {...(onShowTrace !== undefined ? { onShowTrace } : {})}
          {...(onHideTrace !== undefined ? { onHideTrace } : {})}
        />
      </section>
    );
  }

  if (role !== "developer") {
    return (
      <section aria-label="Developer shell" data-testid="developer-denied" className="mx-auto grid max-w-3xl gap-2 px-4 py-6 sm:px-6">
        <h2 className="font-display text-xl font-semibold text-ink">Developer shell</h2>
        <p role="status" className="text-sm text-ink-muted">
          The developer shell is available only to developers.
        </p>
      </section>
    );
  }

  const handleCommand = (utterance: string): DeveloperCommandIntent => {
    const intent = parseDeveloperCommand(utterance);
    if (intent.kind === "focus") setFocusedPanel(intent.panel);
    setSummaryOverride(developerCommandMessage(intent, snapshot, focusedPanel, events.length));
    return intent;
  };

  return (
    <section aria-label="Developer shell" data-testid="developer-shell" className="mx-auto grid max-w-3xl gap-4 px-4 py-6 sm:px-6">
      <header className="grid gap-1 border-b border-border/25 pb-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-ink">Developer shell</h1>
        <p className="text-xs text-ink-muted">Synthetic workspace on this device. Read-only in PR2 — nothing here executes.</p>
      </header>

      <VoiceBar onCommand={handleCommand} />

      {/* Spoken-summary line: what the voice layer would say aloud. Counts only. */}
      <p
        role="status"
        aria-live="polite"
        data-testid="developer-summary"
        className="rounded-2xl border border-primary/25 bg-[var(--color-pastel-mint)] px-4 py-3 text-sm font-semibold text-ink"
      >
        {summary}
      </p>

      <FilesPanel snapshot={snapshot} focused={focusedPanel} />
      <DiffPanel snapshot={snapshot} focused={focusedPanel} />
      <TestsPanel snapshot={snapshot} focused={focusedPanel} summary={summarizeDeveloperPanel("tests", snapshot, events.length)} />
      <LanesPanel snapshot={snapshot} focused={focusedPanel} />

      <section
        data-panel="trace"
        {...(focusedPanel === "trace" ? { "data-focused": "true" } : {})}
        aria-label="Trace"
        className="grid gap-2"
      >
        <TraceViewer
          events={events}
          role="developer"
          surface="developer"
          {...(rowsHash !== undefined ? { rowsHash } : {})}
          {...(tableVersion !== undefined ? { tableVersion } : {})}
          {...(emitAudit !== undefined ? { emitAudit } : {})}
          {...(authorization !== undefined ? { authorization } : {})}
          {...(traceSessionId !== undefined ? { sessionId: traceSessionId } : {})}
          {...(caseRefHash !== undefined ? { caseRefHash } : {})}
          {...(now !== undefined ? { now } : {})}
          {...(onShowTrace !== undefined ? { onShowTrace } : {})}
          {...(onHideTrace !== undefined ? { onHideTrace } : {})}
        />
      </section>
    </section>
  );
}
