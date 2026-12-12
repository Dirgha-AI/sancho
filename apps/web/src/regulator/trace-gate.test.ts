import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import {
  COLLAPSED,
  TRACE_ERROR_MESSAGE,
  TRACE_TTL_MS,
  buildModeEnteredEvent,
  buildTraceHiddenEvent,
  buildTraceShownEvent,
  createFetchAuditEmitter,
  createTraceEndpointEmitter,
  emitAuditWithTimeout,
  formatTraceBadge,
  isTraceExpanded,
  requestTraceExpansion,
  traceGateReducer,
  traceRemainingMinutes,
  type EmitAudit,
  type TraceGateState,
} from "./trace-gate";
import { TraceViewer, type TraceEventInput } from "./TraceViewer";
import { DeveloperShell, type DeveloperSnapshot } from "@/developer/DeveloperShell";

const T0 = Date.parse("2026-12-13T09:00:00.000Z");

function expandedAt(at: number, role = "regulator", sessionId = "s1", ttlMs = TRACE_TTL_MS): TraceGateState {
  const requesting = traceGateReducer(COLLAPSED, { type: "REQUEST", role, sessionId, at });
  return traceGateReducer(requesting, { type: "EMIT_OK", role, sessionId, at, ttlMs });
}

describe("trace gate reducer", () => {
  it("happy path: collapsed → requesting → expanded only via EMIT_OK", () => {
    const requesting = traceGateReducer(COLLAPSED, { type: "REQUEST", role: "regulator", sessionId: "s1", at: T0 });
    expect(requesting.status).toBe("requesting");
    expect(isTraceExpanded(requesting, T0)).toBe(false);
    const expanded = traceGateReducer(requesting, {
      type: "EMIT_OK",
      role: "regulator",
      sessionId: "s1",
      at: T0,
      ttlMs: TRACE_TTL_MS,
    });
    expect(expanded).toEqual({ status: "expanded", role: "regulator", sessionId: "s1", shownAt: T0, expiresAt: T0 + TRACE_TTL_MS });
    expect(isTraceExpanded(expanded, T0)).toBe(true);
  });

  it("ignores a duplicate REQUEST while requesting or expanded", () => {
    const requesting = traceGateReducer(COLLAPSED, { type: "REQUEST", role: "regulator", sessionId: "s1", at: T0 });
    expect(traceGateReducer(requesting, { type: "REQUEST", role: "regulator", sessionId: "s1", at: T0 + 1 })).toBe(requesting);
    const expanded = expandedAt(T0);
    expect(traceGateReducer(expanded, { type: "REQUEST", role: "regulator", sessionId: "s1", at: T0 + 1 })).toBe(expanded);
  });

  it("EMIT_FAIL lands in error and never expands", () => {
    const requesting = traceGateReducer(COLLAPSED, { type: "REQUEST", role: "developer", sessionId: "s1", at: T0 });
    const failed = traceGateReducer(requesting, { type: "EMIT_FAIL", role: "developer", sessionId: "s1" });
    expect(failed.status).toBe("error");
    expect(isTraceExpanded(failed, T0)).toBe(false);
    expect(formatTraceBadge(failed, T0)).toBeNull();
  });

  it("a late EMIT_OK after RESET is ignored (never carries across)", () => {
    const requesting = traceGateReducer(COLLAPSED, { type: "REQUEST", role: "regulator", sessionId: "s1", at: T0 });
    const reset = traceGateReducer(requesting, { type: "RESET" });
    const late = traceGateReducer(reset, { type: "EMIT_OK", role: "regulator", sessionId: "s1", at: T0, ttlMs: TRACE_TTL_MS });
    expect(late).toEqual(COLLAPSED);
    expect(isTraceExpanded(late, T0)).toBe(false);
  });

  it("role-switch reset: expansion under regulator does not survive a role change", () => {
    const expanded = expandedAt(T0, "regulator", "s1");
    expect(isTraceExpanded(expanded, T0)).toBe(true);
    const afterSwitch = traceGateReducer(expanded, { type: "RESET" });
    expect(afterSwitch).toEqual(COLLAPSED);
    // And a stale EMIT_OK minted under the old role cannot expand the new one.
    const requestingNew = traceGateReducer(afterSwitch, { type: "REQUEST", role: "developer", sessionId: "s1", at: T0 });
    const stale = traceGateReducer(requestingNew, { type: "EMIT_OK", role: "regulator", sessionId: "s1", at: T0, ttlMs: TRACE_TTL_MS });
    expect(stale).toBe(requestingNew);
  });

  it("session-switch reset: same rule for a new session id", () => {
    const expanded = expandedAt(T0, "regulator", "s1");
    const afterSwitch = traceGateReducer(expanded, { type: "RESET" });
    expect(afterSwitch).toEqual(COLLAPSED);
    const requestingNew = traceGateReducer(afterSwitch, { type: "REQUEST", role: "regulator", sessionId: "s2", at: T0 });
    const stale = traceGateReducer(requestingNew, { type: "EMIT_OK", role: "regulator", sessionId: "s1", at: T0, ttlMs: TRACE_TTL_MS });
    expect(stale).toBe(requestingNew);
  });

  it("HIDE collapses from requesting and expanded (late EMIT_OK then ignored)", () => {
    const expanded = expandedAt(T0);
    expect(traceGateReducer(expanded, { type: "HIDE" })).toEqual(COLLAPSED);
    const requesting = traceGateReducer(COLLAPSED, { type: "REQUEST", role: "regulator", sessionId: "s1", at: T0 });
    const hidden = traceGateReducer(requesting, { type: "HIDE" });
    expect(traceGateReducer(hidden, { type: "EMIT_OK", role: "regulator", sessionId: "s1", at: T0, ttlMs: TRACE_TTL_MS })).toEqual(COLLAPSED);
  });

  it("expiry collapse with injected clock: TICK at/after deadline collapses, before does not", () => {
    const expanded = expandedAt(T0);
    expect(traceGateReducer(expanded, { type: "TICK", now: T0 + TRACE_TTL_MS - 1 })).toBe(expanded);
    expect(traceGateReducer(expanded, { type: "TICK", now: T0 + TRACE_TTL_MS })).toEqual(COLLAPSED);
    expect(traceGateReducer(expanded, { type: "TICK", now: T0 + TRACE_TTL_MS + 60_000 })).toEqual(COLLAPSED);
    // Effective visibility also respects the deadline even before any TICK.
    expect(isTraceExpanded(expanded, T0 + TRACE_TTL_MS)).toBe(false);
  });

  it("badge: present only while expanded, remaining minutes plain counts, no %", () => {
    expect(formatTraceBadge(COLLAPSED, T0)).toBeNull();
    const expanded = expandedAt(T0);
    expect(formatTraceBadge(expanded, T0)).toBe("Trace ON — 10 minutes left");
    expect(formatTraceBadge(expanded, T0 + 60_000)).toBe("Trace ON — 9 minutes left");
    expect(formatTraceBadge(expanded, T0 + 9 * 60_000)).toBe("Trace ON — 1 minute left");
    expect(formatTraceBadge(expanded, T0 + TRACE_TTL_MS)).toBeNull();
    expect(traceRemainingMinutes(expanded, T0)).toBe(10);
    expect(formatTraceBadge(expanded, T0)).not.toContain("%");
  });

  it("error state carries the plain secure-open message", () => {
    expect(TRACE_ERROR_MESSAGE).toBe("Trace could not be opened securely. Try again.");
  });
});

describe("requestTraceExpansion (async driver)", () => {
  const baseOpts = {
    role: "regulator",
    sessionId: "s1",
    surface: "regulator" as const,
    now: () => T0,
  };

  it("happy path: expands only after emit resolves, with a trace_shown event", async () => {
    const emitAudit = vi.fn<EmitAudit>(async () => undefined);
    const next = await requestTraceExpansion({ ...baseOpts, state: COLLAPSED, emitAudit, caseRefHash: "sha256:abc" });
    expect(next.status).toBe("expanded");
    expect(isTraceExpanded(next, T0)).toBe(true);
    expect(emitAudit).toHaveBeenCalledTimes(1);
    expect(emitAudit.mock.calls[0]?.[0]).toEqual({
      type: "trace_shown",
      role: "regulator",
      surface: "regulator",
      ts: "2026-12-13T09:00:00.000Z",
      caseRefHash: "sha256:abc",
    });
  });

  it("emit reject → error state, never expanded", async () => {
    const emitAudit = vi.fn<EmitAudit>(async () => {
      throw new Error("sink down");
    });
    const next = await requestTraceExpansion({ ...baseOpts, state: COLLAPSED, emitAudit });
    expect(next.status).toBe("error");
    expect(isTraceExpanded(next, T0)).toBe(false);
  });

  it("emit timeout → error state, never expanded", async () => {
    const emitAudit = vi.fn<EmitAudit>(() => new Promise<void>(() => undefined));
    const next = await requestTraceExpansion({ ...baseOpts, state: COLLAPSED, emitAudit, timeoutMs: 5 });
    expect(next.status).toBe("error");
    expect(isTraceExpanded(next, T0)).toBe(false);
  });

  it("does not re-emit when already expanded", async () => {
    const emitAudit = vi.fn<EmitAudit>(async () => undefined);
    const expanded = expandedAt(T0);
    const next = await requestTraceExpansion({ ...baseOpts, state: expanded, emitAudit });
    expect(next).toBe(expanded);
    expect(emitAudit).not.toHaveBeenCalled();
  });
});

describe("emitAuditWithTimeout", () => {
  const event = buildTraceShownEvent({ role: "regulator", surface: "regulator", ts: "2026-12-13T09:00:00.000Z" });

  it("resolves when the emit resolves promptly", async () => {
    await expect(emitAuditWithTimeout(async () => undefined, event, 50)).resolves.toBeUndefined();
  });

  it("rejects when the emit rejects", async () => {
    await expect(
      emitAuditWithTimeout(async () => {
        throw new Error("nope");
      }, event, 50),
    ).rejects.toThrow("nope");
  });

  it("rejects on timeout when the emit never settles (late rejection swallowed)", async () => {
    const lateReject = () =>
      new Promise<void>((_resolve, reject) => {
        setTimeout(() => reject(new Error("late")), 20);
      });
    await expect(emitAuditWithTimeout(lateReject, event, 5)).rejects.toThrow("audit-emit-timeout");
  });
});

describe("createFetchAuditEmitter (injected mock fetch, no server)", () => {
  const event = buildTraceShownEvent({ role: "developer", surface: "developer", ts: "2026-12-13T09:00:00.000Z" });

  it("POSTs the event as JSON to /v1/audit/events and resolves on ok", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true }));
    const emit = createFetchAuditEmitter({ fetchImpl });
    await expect(emit(event)).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe("/v1/audit/events");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(event);
  });

  it("fails closed on !ok", async () => {
    const emit = createFetchAuditEmitter({ fetchImpl: async () => ({ ok: false }) });
    await expect(emit(event)).rejects.toThrow("audit-emit-failed");
  });

  it("fails closed on network throw", async () => {
    const emit = createFetchAuditEmitter({
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    await expect(emit(event)).rejects.toThrow("network down");
  });
});

describe("audit event builders are PHI-free", () => {
  it("trace_shown carries only the fixed key set (extra smuggled fields dropped)", () => {
    const smuggled = {
      role: "regulator",
      surface: "regulator",
      ts: "2026-12-13T09:00:00.000Z",
      caseRefHash: "sha256:0123abcd",
      label: "SECRET LABEL MUST NOT APPEAR",
      detail: "SECRET DETAIL MUST NOT APPEAR",
      caseId: "case_RAW_IDENTIFIER",
      transcript: "patient words",
    } as unknown as Parameters<typeof buildTraceShownEvent>[0];
    const event = buildTraceShownEvent(smuggled);
    expect(Object.keys(event).sort()).toEqual(["caseRefHash", "role", "surface", "ts", "type"]);
    const json = JSON.stringify(event);
    expect(json).not.toContain("SECRET");
    expect(json).not.toContain("case_RAW_IDENTIFIER");
    expect(json).not.toContain("patient words");
  });

  it("omits caseRefHash when not provided; mode_entered/trace_hidden share the key discipline", () => {
    const shown = buildTraceShownEvent({ role: "regulator", surface: "regulator", ts: "2026-12-13T09:00:00.000Z" });
    expect(Object.keys(shown).sort()).toEqual(["role", "surface", "ts", "type"]);
    expect(buildModeEnteredEvent({ role: "developer", surface: "developer", ts: "2026-12-13T09:00:00.000Z" }).type).toBe("mode_entered");
    expect(buildTraceHiddenEvent({ role: "developer", surface: "developer", ts: "2026-12-13T09:00:00.000Z" }).type).toBe("trace_hidden");
  });
});

describe("TraceViewer wired to the gate (static render)", () => {
  const events: readonly TraceEventInput[] = [
    { id: "e0", ts: "2026-12-13T09:00:00.000Z", lane: "intake", kind: "launch", label: "GATE_LABEL_HIDDEN", detail: "gate detail hidden" },
  ];

  it("starts collapsed: no badge, no error, no details, details hidden", () => {
    const emitAudit = vi.fn<EmitAudit>(async () => undefined);
    const markup = renderToStaticMarkup(
      createElement(TraceViewer, { events, role: "regulator", emitAudit, sessionId: "s1" }),
    );
    expect(markup).toContain('data-testid="regulator-trace-summary"');
    expect(markup).toContain("Show trace");
    expect(markup).not.toContain("regulator-trace-on-badge");
    expect(markup).not.toContain("Trace ON");
    expect(markup).not.toContain("regulator-trace-error");
    expect(markup).not.toContain("GATE_LABEL_HIDDEN");
    expect(markup).not.toContain("<details");
  });

  it("developer shell embeds the gated viewer collapsed by default", () => {
    const snapshot: DeveloperSnapshot = {
      files: [{ path: "workspace/answer.md", kind: "file" }],
      diff: { files: [], unified: "" },
      tests: { passed: 1, failed: 0, failures: [] },
      lanes: [],
    };
    const emitAudit = vi.fn<EmitAudit>(async () => undefined);
    const markup = renderToStaticMarkup(
      createElement(DeveloperShell, {
        role: "developer",
        snapshot,
        events,
        emitAudit,
        traceSessionId: "s1",
      }),
    );
    expect(markup).toContain('data-testid="developer-shell"');
    expect(markup).toContain("Show trace");
    expect(markup).not.toContain("regulator-trace-on-badge");
    expect(markup).not.toContain("GATE_LABEL_HIDDEN");
    expect(markup).not.toContain("<details");
  });
});

describe("createTraceEndpointEmitter (PR5b single-emission client step)", () => {
  const shown = buildTraceShownEvent({
    role: "regulator",
    surface: "regulator",
    ts: "2026-12-13T09:00:00.000Z",
    caseRefHash: "sha256:case-a-001",
  });

  it("trace_shown does GET /v1/regulator/trace?caseRefHash=… (gate opens on endpoint ok), auth forwarded", async () => {
    const calls: { url: string; init: { headers: Record<string, string> } }[] = [];
    const fetchImpl = async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, init });
      return { ok: true };
    };
    const emit = createTraceEndpointEmitter({
      caseRefHash: "sha256:case-a-001",
      fetchImpl,
      authorization: "Bearer synthetic-token",
    });
    await expect(emit(shown)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("/v1/regulator/trace?caseRefHash=sha256%3Acase-a-001");
    expect(calls[0]?.init.headers.authorization).toBe("Bearer synthetic-token");
  });

  it("fails closed when the trace endpoint is not ok (gate stays collapsed)", async () => {
    const emit = createTraceEndpointEmitter({
      caseRefHash: "sha256:case-a-001",
      fetchImpl: async () => ({ ok: false }),
    });
    await expect(emit(shown)).rejects.toThrow("trace-endpoint-failed");
    const next = await requestTraceExpansion({
      state: COLLAPSED,
      role: "regulator",
      sessionId: "s1",
      surface: "regulator",
      emitAudit: emit,
      now: () => T0,
    });
    expect(next.status).toBe("error");
    expect(isTraceExpanded(next, T0)).toBe(false);
  });

  it("mode_entered and trace_hidden delegate to the POST audit emitter", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchImpl = async (url: string, init: { body?: string }) => {
      calls.push({ url, body: init.body ?? "" });
      return { ok: true };
    };
    const emit = createTraceEndpointEmitter({ caseRefHash: "sha256:case-a-001", fetchImpl });
    await emit(buildModeEnteredEvent({ role: "developer", surface: "developer", ts: "2026-12-13T09:00:00.000Z" }));
    await emit(buildTraceHiddenEvent({ role: "developer", surface: "developer", ts: "2026-12-13T09:00:00.000Z" }));
    expect(calls.map((c) => c.url)).toEqual(["/v1/audit/events", "/v1/audit/events"]);
    expect(calls.map((c) => (JSON.parse(c.body) as { type: string }).type)).toEqual([
      "mode_entered",
      "trace_hidden",
    ]);
  });
});
