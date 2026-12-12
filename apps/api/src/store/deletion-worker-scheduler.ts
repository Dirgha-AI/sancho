import {
  runDeletionPurgeWorker,
  type DeletionPurgeDeps,
  type DeletionPurgeRunSummary,
  type RunDeletionPurgeWorkerScope,
} from "./deletion-purge-worker.js";

/**
 * Purge-worker scheduling (E5-T4 PR4, design §3.2/§3.6). PR2 shipped the
 * one-shot driver (`runDeletionPurgeWorker`); this module adds the interval
 * loop around it: chained-timer scheduling (never `setInterval`, so a slow
 * pass cannot overlap itself), a single-flight guard, exponential backoff
 * with jitter on failures, and a graceful `stop()` that clears the pending
 * tick and waits for any in-flight pass to settle.
 *
 * Nothing here starts a daemon: embedders construct a scheduler and call
 * `start()`. Timers, clock and randomness are injectable, so tests drive
 * ticks with a fake timer queue and never wait on wall-clock intervals.
 * Failures are reported through `stats()`/`tickNow()`/`onError` — error
 * messages only, never case content (the stores' errors are PHI-free by
 * construction; a thrown error here is recorded by message, not re-logged
 * with payloads).
 */

/** Env var naming the tick interval in milliseconds. Design §3.6's `…_INTERVAL_MIN=5` proposal, in ms. */
export const DELETION_WORKER_INTERVAL_ENV = "SANCHO_DELETION_WORKER_INTERVAL_MS" as const;

/** Default tick interval: 300000 ms = 5 min, the design §3.2 poll default [OWNER-SET]. */
export const DEFAULT_DELETION_WORKER_INTERVAL_MS = 300_000;

/** Backoff ceiling: a failing worker retries at most every 30 min until a pass succeeds. */
export const DEFAULT_DELETION_WORKER_MAX_BACKOFF_MS = 1_800_000;

/** Symmetric jitter applied to every computed delay (±20% by default). */
export const DEFAULT_DELETION_WORKER_JITTER_RATIO = 0.2;

/**
 * Resolves `SANCHO_DELETION_WORKER_INTERVAL_MS` from an env object: unset or
 * blank gives the 5-minute default; a set value must be a canonical positive
 * integer number of milliseconds, otherwise this throws naming the variable
 * (fail closed at startup, like `loadConfig`'s integer fields).
 */
export function resolveDeletionWorkerIntervalMs(
  env: Readonly<Record<string, string | undefined>>,
): number {
  const raw = env[DELETION_WORKER_INTERVAL_ENV];
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_DELETION_WORKER_INTERVAL_MS;
  }
  const trimmed = raw.trim();
  if (!/^[1-9][0-9]*$/.test(trimmed)) {
    throw new Error(`${DELETION_WORKER_INTERVAL_ENV} must be a positive integer number of milliseconds`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${DELETION_WORKER_INTERVAL_ENV} must be a positive integer number of milliseconds`);
  }
  return value;
}

/**
 * One worker pass (the PR2 driver under the PR4 name): purges every due
 * register entry for the scope's tenants. The scheduler's default `runOnce`.
 */
export function runDeletionWorkerOnce(
  deps: DeletionPurgeDeps,
  scope: RunDeletionPurgeWorkerScope,
): Promise<DeletionPurgeRunSummary> {
  return runDeletionPurgeWorker(deps, scope);
}

export interface DeletionWorkerDelayInput {
  readonly intervalMs: number;
  /** Consecutive failed passes since the last success (0 = healthy). */
  readonly consecutiveFailures: number;
  readonly maxBackoffMs: number;
  /** 0..1 symmetric jitter ratio; defaults to 0.2. */
  readonly jitterRatio?: number;
  /** One uniform draw in [0, 1); 0.5 is neutral. Defaults to 0.5 when omitted (deterministic). */
  readonly randomValue?: number;
}

/**
 * Delay before the next tick. Healthy: the interval. After failures:
 * `intervalMs * 2^(failures-1)`, capped at `maxBackoffMs` — so the first
 * retry waits one interval, then doubles. Jitter scales either result by
 * `1 + jitterRatio * (2 * randomValue - 1)`, clamped to at least 1 ms.
 */
export function computeDeletionWorkerDelayMs(input: DeletionWorkerDelayInput): number {
  if (!Number.isInteger(input.intervalMs) || input.intervalMs <= 0) {
    throw new Error("deletion worker intervalMs must be a positive integer");
  }
  if (!Number.isInteger(input.maxBackoffMs) || input.maxBackoffMs <= 0) {
    throw new Error("deletion worker maxBackoffMs must be a positive integer");
  }
  if (!Number.isInteger(input.consecutiveFailures) || input.consecutiveFailures < 0) {
    throw new Error("deletion worker consecutiveFailures must be a nonnegative integer");
  }
  const jitterRatio = input.jitterRatio ?? DEFAULT_DELETION_WORKER_JITTER_RATIO;
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new Error("deletion worker jitterRatio must be between 0 and 1");
  }
  const base =
    input.consecutiveFailures === 0
      ? input.intervalMs
      : Math.min(input.maxBackoffMs, input.intervalMs * 2 ** (input.consecutiveFailures - 1));
  const randomValue = Math.min(1, Math.max(0, input.randomValue ?? 0.5));
  return Math.max(1, Math.round(base * (1 + jitterRatio * (2 * randomValue - 1))));
}

/** Minimal timer surface, so tests inject a fake queue instead of real waits. Handles are opaque. */
export interface DeletionWorkerTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemTimers: DeletionWorkerTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type DeletionWorkerTickResult =
  | { readonly kind: "completed"; readonly summary: DeletionPurgeRunSummary }
  | { readonly kind: "skipped_overlap" }
  | { readonly kind: "failed"; readonly error: unknown };

export interface DeletionWorkerStats {
  readonly ticksStarted: number;
  readonly ticksCompleted: number;
  readonly ticksFailed: number;
  readonly skippedOverlaps: number;
  readonly consecutiveFailures: number;
  readonly lastRunAtISO?: string;
  /** Message of the most recent failure only — never a stack or payload. */
  readonly lastErrorMessage?: string;
  /** Delay the pending tick (if any) was scheduled with. */
  readonly nextDelayMs?: number;
  /** Whether `start()` is active and `stop()` has not been called. */
  readonly running: boolean;
}

export interface DeletionWorkerSchedulerOptions {
  readonly deps: DeletionPurgeDeps;
  /** Tenants each pass sweeps. Fixed at construction; rebuild the scheduler to change scope. */
  readonly organizationIds: readonly string[];
  /** Tick interval in ms; defaults to `DEFAULT_DELETION_WORKER_INTERVAL_MS`. Resolve from env via `resolveDeletionWorkerIntervalMs`. */
  readonly intervalMs?: number;
  readonly maxBackoffMs?: number;
  readonly jitterRatio?: number;
  /** Uniform draw in [0, 1) for jitter; defaults to `Math.random`. */
  readonly random?: () => number;
  /** Clock for stats timestamps; defaults to the wall clock. Pass `deps.now` through for fake-clock tests. */
  readonly now?: () => Date;
  readonly timers?: DeletionWorkerTimers;
  /** One pass; defaults to `runDeletionWorkerOnce`. Injection point for tests and embedder wrappers. */
  readonly runOnce?: (deps: DeletionPurgeDeps, scope: RunDeletionPurgeWorkerScope) => Promise<DeletionPurgeRunSummary>;
  readonly onRun?: (summary: DeletionPurgeRunSummary, stats: DeletionWorkerStats) => void;
  readonly onError?: (error: unknown, stats: DeletionWorkerStats) => void;
  /** Run one pass immediately on `start()` instead of waiting one interval. Defaults to false. */
  readonly runImmediatelyOnStart?: boolean;
}

export interface DeletionWorkerHandle {
  /** Arms the tick loop (idempotent). The first tick fires after one interval unless `runImmediatelyOnStart`. */
  start(): void;
  /** Clears the pending tick and resolves once any in-flight pass settles. Idempotent; never rejects. */
  stop(): Promise<void>;
  /** Runs one pass now, or reports `skipped_overlap` when a pass is already in flight. Never throws. */
  tickNow(): Promise<DeletionWorkerTickResult>;
  stats(): DeletionWorkerStats;
}

/**
 * Creates the scheduling handle. Scheduling is chained: the next tick is
 * armed only after the previous pass settles, with delay from
 * `computeDeletionWorkerDelayMs` (interval + jitter, or backoff + jitter
 * after failures). A manual `tickNow()` during a pending tick cancels that
 * tick and re-arms from the manual pass's outcome.
 */
export function createDeletionWorkerScheduler(options: DeletionWorkerSchedulerOptions): DeletionWorkerHandle {
  const intervalMs = options.intervalMs ?? DEFAULT_DELETION_WORKER_INTERVAL_MS;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_DELETION_WORKER_MAX_BACKOFF_MS;
  const jitterRatio = options.jitterRatio ?? DEFAULT_DELETION_WORKER_JITTER_RATIO;
  // Validate eagerly (computeDeletionWorkerDelayMs re-checks per schedule).
  computeDeletionWorkerDelayMs({ intervalMs, maxBackoffMs, jitterRatio, consecutiveFailures: 0 });
  const timers = options.timers ?? systemTimers;
  const now = options.now ?? (() => new Date());
  const random = options.random ?? Math.random;
  const runOnce = options.runOnce ?? runDeletionWorkerOnce;
  const organizationIds = [...options.organizationIds];

  let running = false;
  let timerHandle: unknown;
  let hasTimer = false;
  let inFlight: Promise<DeletionWorkerTickResult> | undefined;
  let ticksStarted = 0;
  let ticksCompleted = 0;
  let ticksFailed = 0;
  let skippedOverlaps = 0;
  let consecutiveFailures = 0;
  let lastRunAtISO: string | undefined;
  let lastErrorMessage: string | undefined;
  let nextDelayMs: number | undefined;

  function stats(): DeletionWorkerStats {
    return {
      ticksStarted,
      ticksCompleted,
      ticksFailed,
      skippedOverlaps,
      consecutiveFailures,
      ...(lastRunAtISO === undefined ? {} : { lastRunAtISO }),
      ...(lastErrorMessage === undefined ? {} : { lastErrorMessage }),
      ...(nextDelayMs === undefined ? {} : { nextDelayMs }),
      running,
    };
  }

  function clearPendingTimer(): void {
    if (hasTimer) {
      timers.clearTimeout(timerHandle);
      hasTimer = false;
      timerHandle = undefined;
    }
    nextDelayMs = undefined;
  }

  function scheduleNext(): void {
    if (!running) {
      return;
    }
    clearPendingTimer();
    const delay = computeDeletionWorkerDelayMs({
      intervalMs,
      maxBackoffMs,
      jitterRatio,
      consecutiveFailures,
      randomValue: random(),
    });
    nextDelayMs = delay;
    hasTimer = true;
    timerHandle = timers.setTimeout(() => {
      hasTimer = false;
      timerHandle = undefined;
      nextDelayMs = undefined;
      void runTick();
    }, delay);
  }

  function runTick(): Promise<DeletionWorkerTickResult> {
    if (inFlight !== undefined) {
      skippedOverlaps += 1;
      return Promise.resolve({ kind: "skipped_overlap" } as const);
    }
    clearPendingTimer();
    ticksStarted += 1;
    const pass = (async (): Promise<DeletionWorkerTickResult> => {
      try {
        const summary = await runOnce(options.deps, { organizationIds });
        ticksCompleted += 1;
        consecutiveFailures = 0;
        lastRunAtISO = now().toISOString();
        lastErrorMessage = undefined;
        const result: DeletionWorkerTickResult = { kind: "completed", summary };
        try {
          options.onRun?.(summary, stats());
        } catch {
          // A listener failure never fails the purge pass.
        }
        return result;
      } catch (error) {
        ticksFailed += 1;
        consecutiveFailures += 1;
        lastRunAtISO = now().toISOString();
        lastErrorMessage = error instanceof Error ? error.message : "deletion worker pass failed";
        try {
          options.onError?.(error, stats());
        } catch {
          // A listener failure never masks the pass failure.
        }
        return { kind: "failed", error };
      } finally {
        inFlight = undefined;
        scheduleNext();
      }
    })();
    inFlight = pass;
    return pass;
  }

  return {
    start(): void {
      if (running) {
        return;
      }
      running = true;
      if (options.runImmediatelyOnStart === true) {
        void runTick();
      } else {
        scheduleNext();
      }
    },
    stop(): Promise<void> {
      running = false;
      clearPendingTimer();
      const pending = inFlight;
      if (pending === undefined) {
        return Promise.resolve();
      }
      return pending.then(
        () => undefined,
        () => undefined,
      );
    },
    tickNow(): Promise<DeletionWorkerTickResult> {
      return runTick();
    },
    stats,
  };
}
