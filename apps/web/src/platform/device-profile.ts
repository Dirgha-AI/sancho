/**
 * Low-end device hardening: classify the device from the few signals browsers
 * expose, choose a conservative degradation plan, and gate startup metrics
 * against a budget.
 *
 * Degradation is cosmetic and resource-related only. It never turns off the
 * red-flag engine, offline queuing, consent, encryption, or any accessibility
 * feature; those are invariants of the app, not features of a fast phone.
 */

export type DeviceProfile = "low" | "balanced" | "high";

export interface DeviceSignals {
  /** `navigator.deviceMemory`, in GiB (Chromium only). */
  readonly deviceMemoryGb?: number;
  /** `navigator.hardwareConcurrency`. */
  readonly hardwareConcurrency?: number;
  /** `navigator.connection.saveData`. */
  readonly saveData?: boolean;
  /** `navigator.connection.effectiveType`. */
  readonly effectiveType?: string;
  /** `(prefers-reduced-motion: reduce)`. */
  readonly prefersReducedMotion?: boolean;
}

export interface DegradationPlan {
  readonly profile: DeviceProfile;
  readonly reduceMotion: boolean;
  readonly animateMascot: boolean;
  readonly preloadVoice: boolean;
  readonly maxUploadConcurrency: number;
  readonly caseHistoryLimit: number;
  readonly reason: string;
}

/**
 * Unknown signals count as balanced, never as high: an old WebView may expose
 * nothing at all, and guessing "high" would ship it the heavy path.
 */
export function classifyDevice(signals: DeviceSignals): DeviceProfile {
  if (signals.saveData === true) return "low";
  if (signals.effectiveType === "slow-2g" || signals.effectiveType === "2g") return "low";
  if (signals.deviceMemoryGb !== undefined && signals.deviceMemoryGb <= 2) return "low";
  if (signals.hardwareConcurrency !== undefined && signals.hardwareConcurrency <= 2) return "low";
  if (
    signals.deviceMemoryGb !== undefined &&
    signals.deviceMemoryGb >= 8 &&
    (signals.hardwareConcurrency === undefined || signals.hardwareConcurrency >= 8)
  ) {
    return "high";
  }
  return "balanced";
}

function reasonFor(profile: DeviceProfile, signals: DeviceSignals): string {
  if (profile !== "low") return "";
  if (signals.saveData === true) return "data-saver";
  if (signals.effectiveType === "slow-2g" || signals.effectiveType === "2g") return "slow-network";
  if (signals.deviceMemoryGb !== undefined && signals.deviceMemoryGb <= 2) return "low-memory";
  return "few-cores";
}

export function degradationFor(profile: DeviceProfile, signals: DeviceSignals = {}): DegradationPlan {
  const reduceMotion = profile === "low" || signals.prefersReducedMotion === true;
  const scale = profile === "low" ? 0 : profile === "high" ? 2 : 1;
  return {
    profile,
    reduceMotion,
    animateMascot: !reduceMotion,
    preloadVoice: profile !== "low",
    maxUploadConcurrency: 1 + scale,
    caseHistoryLimit: [50, 200, 500][scale] ?? 200,
    reason: reasonFor(profile, signals),
  };
}

export interface StartupMetrics {
  readonly loadMs?: number;
  readonly lcpMs?: number;
  readonly jsHeapBytes?: number;
  readonly transferGzipBytes?: number;
}

export interface StartupBudget {
  readonly loadMs: number;
  readonly lcpMs: number;
  readonly jsHeapBytes: number;
  readonly transferGzipBytes: number;
}

const KIB = 1024;
const MIB = 1024 * KIB;

/** Budgets per profile. The transfer budget matches the 200 KiB initial-route gate. */
export function startupBudget(profile: DeviceProfile): StartupBudget {
  const transferGzipBytes = 200 * KIB;
  if (profile === "low") return { loadMs: 4000, lcpMs: 3000, jsHeapBytes: 48 * MIB, transferGzipBytes };
  if (profile === "high") return { loadMs: 2500, lcpMs: 2000, jsHeapBytes: 96 * MIB, transferGzipBytes };
  return { loadMs: 3000, lcpMs: 2500, jsHeapBytes: 64 * MIB, transferGzipBytes };
}

const METRIC_LABELS: Readonly<Record<keyof StartupBudget, string>> = {
  loadMs: "load",
  lcpMs: "LCP",
  jsHeapBytes: "JS heap",
  transferGzipBytes: "transfer",
};

/**
 * Compares injected metrics (Playwright/CDP, native WebView timing, or a
 * synthetic fixture) with a budget. Metrics the caller does not have are
 * skipped, not assumed to pass.
 */
export function evaluateStartupBudget(metrics: StartupMetrics, budget: StartupBudget): string[] {
  const problems: string[] = [];
  for (const key of Object.keys(METRIC_LABELS) as (keyof StartupBudget)[]) {
    const value = metrics[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < 0) {
      problems.push(`${METRIC_LABELS[key]} metric is invalid: ${value}`);
      continue;
    }
    if (value > budget[key]) {
      problems.push(`${METRIC_LABELS[key]} is ${Math.round(value)}; the budget is ${budget[key]}`);
    }
  }
  return problems;
}

/** Animation length after the motion preference: zero means no animation at all. */
export function motionDuration(ms: number, plan: Pick<DegradationPlan, "reduceMotion">): number {
  return plan.reduceMotion ? 0 : Math.max(0, ms);
}

export interface NavigatorLike {
  readonly deviceMemory?: number;
  readonly hardwareConcurrency?: number;
  readonly connection?: { readonly saveData?: boolean; readonly effectiveType?: string };
}

/** Reads browser signals defensively: every field is optional and absent APIs stay undefined. */
export function readDeviceSignals(
  nav: NavigatorLike | undefined,
  matchMedia?: (query: string) => { readonly matches: boolean },
): DeviceSignals {
  let prefersReducedMotion: boolean | undefined;
  try {
    prefersReducedMotion = matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    prefersReducedMotion = undefined;
  }
  return {
    deviceMemoryGb: nav?.deviceMemory,
    hardwareConcurrency: nav?.hardwareConcurrency,
    saveData: nav?.connection?.saveData,
    effectiveType: nav?.connection?.effectiveType,
    prefersReducedMotion,
  };
}

/** Publishes the plan on the root element so CSS can drop motion and effects. */
export function applyDeviceProfile(
  root: Pick<HTMLElement, "setAttribute">,
  plan: DegradationPlan,
): void {
  root.setAttribute("data-device-profile", plan.profile);
  root.setAttribute("data-reduced-motion", String(plan.reduceMotion));
}
