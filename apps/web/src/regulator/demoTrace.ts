import type { TraceEventInput } from "./TraceViewer";

/**
 * Demo data for the mounted /regulator route (Dual-Surface PR4).
 * SYNTHETIC TRACE FIXTURE — hand-written invented events for mounting/testing
 * only. Not live data; the server feed replaces this module in the server PR.
 */
export const SYNTHETIC_TRACE_LABEL = "SYNTHETIC TRACE FIXTURE";

/** Matches the API fixture source key (PR5a) so the gate's endpoint GET scopes to it. */
export const SYNTHETIC_CASE_REF_HASH = "sha256:fixture-case-001";

export const SYNTHETIC_TRACE_EVENTS: readonly TraceEventInput[] = [
  {
    id: "demo-e0",
    ts: "2026-12-13T09:00:00.000Z",
    lane: "demo-intake",
    kind: "launch",
    label: "demo trace intake recorded",
    detail: "demo detail token alpha",
  },
  {
    id: "demo-e1",
    ts: "2026-12-13T09:01:00.000Z",
    lane: "demo-intake",
    kind: "result",
    label: "demo trace step stored",
    verdict: "PASS",
    detail: "demo detail token beta",
  },
  {
    id: "demo-e2",
    ts: "2026-12-13T09:02:00.000Z",
    lane: "demo-guardrail",
    kind: "gate",
    label: "demo safety decision recorded",
    verdict: "ALLOW",
    detail: "demo detail token gamma",
  },
  {
    id: "demo-e3",
    ts: "2026-12-13T09:03:00.000Z",
    lane: "demo-guardrail",
    kind: "gate",
    label: "demo safety decision refused",
    verdict: "FAIL",
    detail: "demo detail token delta",
  },
  {
    id: "demo-e4",
    ts: "2026-12-13T09:04:00.000Z",
    lane: "demo-research",
    kind: "tool",
    label: "demo trace tool called",
    detail: "demo detail token epsilon",
  },
];
