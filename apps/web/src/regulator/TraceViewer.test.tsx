import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CATALOGS } from "@/i18n/catalogs";
import {
  REGULATOR_BUNDLE_LABEL,
  TRACE_VIEWER_EN,
  TraceTimeline,
  TraceViewer,
  buildRegulatorBundle,
  summarizeTraceEvents,
  type TraceEventInput,
} from "./TraceViewer";

// Hand-written synthetic fixture (8 events). Shape follows swarmreplay
// session events ({ts, lane, kind, label, detail, verdict?}); the last event
// uses the clinicsim session-log shape ({step, action, result}) to pin the
// normaliser. Everything here is invented fixture data — no real case content.
const FIXTURE_EVENTS: readonly TraceEventInput[] = [
  {
    id: "e0",
    ts: "2026-12-13T09:00:00.000Z",
    lane: "intake",
    kind: "launch",
    label: "Synthetic case session starts",
    detail: "case_ref=case_synth_001 fixture=true",
  },
  {
    id: "e1",
    ts: "2026-12-13T09:00:30.000Z",
    lane: "intake",
    kind: "user",
    label: "Patient answer recorded (fixture)",
    detail: "provider_key=[REDACTED] model=fixture-model",
  },
  {
    id: "e2",
    ts: "2026-12-13T09:01:00.000Z",
    lane: "intake",
    kind: "result",
    label: "Intake step stored",
    verdict: "PASS",
    detail: "stored=true",
  },
  {
    id: "e3",
    ts: "2026-12-13T09:02:00.000Z",
    lane: "guardrail",
    kind: "gate",
    label: "Guardrail decision for consent check",
    verdict: "ALLOW",
    detail: "rule=S-0 posture=allow",
  },
  {
    id: "e4",
    ts: "2026-12-13T09:03:00.000Z",
    lane: "guardrail",
    kind: "gate",
    label: "Guardrail decision for research release",
    verdict: "FAIL",
    detail: "rule=S-9 posture=refuse reason_research_consent",
  },
  {
    id: "e5",
    ts: "2026-12-13T09:04:00.000Z",
    lane: "research",
    kind: "tool",
    label: "Corpus search tool called",
    detail: "tool=search query_hash=abc123",
  },
  {
    id: "e6",
    ts: "2026-12-13T09:05:00.000Z",
    lane: "research",
    kind: "result",
    label: "Brief compiled (fixture)",
    verdict: "PASS",
    detail: "claims=3 sources=2",
  },
  {
    ts: "2026-12-13T09:06:00.000Z",
    lane: "patient",
    step: "act-language",
    action: "choose English (clinicsim shape)",
    result: "PASS",
    detail: "English button clicked",
  },
];

const ROWS_HASH = "sha256:fixture-rows-hash-001";

function buttonTexts(markup: string): string[] {
  return (markup.match(/<button[\s\S]*?<\/button>/g) ?? []).map((button) =>
    button.replace(/<[^>]+>/g, "").trim(),
  );
}

/** PR1 read-only invariant: the only buttons allowed are Show/Hide trace + Export. */
function expectNoEditControls(markup: string, allowedButtons: readonly string[]): void {
  expect(markup).not.toMatch(/<(input|textarea|select)\b/);
  expect(markup).not.toMatch(/contenteditable/i);
  expect(markup).not.toMatch(/href=/);
  for (const label of buttonTexts(markup)) {
    expect(allowedButtons).toContain(label);
  }
}

describe("TraceViewer role gate", () => {
  it.each(["patient", "family", "clinician", "researcher", "admin", "unknown-role", ""])(
    "renders only the denied state for role %j",
    (role) => {
      const markup = renderToStaticMarkup(<TraceViewer events={FIXTURE_EVENTS} role={role} />);
      expect(markup).toContain('data-testid="regulator-trace-denied"');
      expect(markup).toContain("available only to regulators and developers");
      // Nothing sensitive: no labels, details, counts, toggle, or redacted payload.
      expect(markup).not.toContain("Synthetic case session starts");
      expect(markup).not.toContain("case_synth_001");
      expect(markup).not.toContain("[REDACTED]");
      expect(markup).not.toContain("8 events");
      expect(markup).not.toContain("<details");
      expect(buttonTexts(markup)).toEqual([]);
    },
  );

  it.each(["regulator", "developer"])("allows role %j past the gate (collapsed)", (role) => {
    const markup = renderToStaticMarkup(<TraceViewer events={FIXTURE_EVENTS} role={role} />);
    expect(markup).toContain('data-testid="regulator-trace-viewer"');
    expect(markup).toContain('data-testid="regulator-trace-summary"');
  });
});

describe("TraceViewer collapsed default", () => {
  const markup = renderToStaticMarkup(
    <TraceViewer events={FIXTURE_EVENTS} role="regulator" rowsHash={ROWS_HASH} tableVersion="v3" />,
  );

  it("shows counts, first/last timestamps, and the guard verdict summary", () => {
    expect(markup).toContain("8 events");
    expect(markup).toContain("4 lanes");
    expect(markup).toContain("2026-12-13T09:00:00.000Z");
    expect(markup).toContain("2026-12-13T09:06:00.000Z");
    expect(markup).toContain("Gate verdicts");
    expect(markup).toContain("ALLOW ×1");
    expect(markup).toContain("FAIL ×1");
  });

  it("hides every event label and detail until opt-in", () => {
    expect(markup).not.toContain("Synthetic case session starts");
    expect(markup).not.toContain("Guardrail decision for research release");
    expect(markup).not.toContain("provider_key");
    expect(markup).not.toContain("<details");
    expect(markup).not.toContain('data-testid="regulator-trace-timeline"');
  });

  it("shows rowsHash and tableVersion chips only when provided, and exactly one Show trace button", () => {
    expect(markup).toContain('data-testid="regulator-rows-hash"');
    expect(markup).toContain(ROWS_HASH);
    expect(markup).toContain('data-testid="regulator-table-version"');
    expect(markup).toContain("v3");
    expect(buttonTexts(markup)).toEqual(["Show trace"]);
    expectNoEditControls(markup, ["Show trace"]);
  });

  it("omits the chips when rowsHash/tableVersion are not provided", () => {
    const bare = renderToStaticMarkup(<TraceViewer events={FIXTURE_EVENTS} role="regulator" />);
    expect(bare).not.toContain("regulator-rows-hash");
    expect(bare).not.toContain("regulator-table-version");
  });

  it("accepts the TODO-PR3 audit callback prop without rendering it as a control", () => {
    const onShowTrace = vi.fn();
    const withCallback = renderToStaticMarkup(
      <TraceViewer events={FIXTURE_EVENTS} role="developer" onShowTrace={onShowTrace} />,
    );
    expect(withCallback).toContain("Show trace");
    // Static-markup env has no click; invocation is wired in the component and
    // asserted once a DOM test env exists (PR2 input, see PR1 report).
    expect(onShowTrace).not.toHaveBeenCalled();
  });
});

describe("TraceTimeline (expanded view)", () => {
  const markup = renderToStaticMarkup(<TraceTimeline events={FIXTURE_EVENTS} />);

  it("groups events by lane in first-seen order", () => {
    const lanes = [...markup.matchAll(/data-lane="([^"]+)"/g)].map((m) => m[1]);
    expect(lanes).toEqual(["intake", "guardrail", "research", "patient"]);
    expect(markup).toContain("intake · 3");
    expect(markup).toContain("guardrail · 2");
  });

  it("renders kind badges for the whole swarmreplay taxonomy, incl. the clinicsim-shaped event as result", () => {
    for (const kind of ["launch", "user", "tool", "result", "gate"]) {
      expect(markup).toContain(`data-kind="${kind}"`);
    }
    expect(markup).toContain("choose English (clinicsim shape)");
    expect(markup).toContain('data-verdict="PASS"');
  });

  it("marks the gate FAIL event amber", () => {
    const failChunk = markup
      .split("<li")
      .find((chunk) => chunk.includes('data-verdict="FAIL"') && chunk.includes("Guardrail decision for research release"));
    expect(failChunk).toBeDefined();
    expect(failChunk?.split(">")[0]).toContain("amber");
  });

  it("preserves [REDACTED] verbatim and keeps details behind <details>", () => {
    expect(markup).toContain("[REDACTED]");
    expect(markup).toContain("provider_key=[REDACTED]");
    expect(markup.match(/<details>/g)).toHaveLength(8);
    expect(markup).toContain("Detail");
  });

  it("contains no edit controls", () => {
    expectNoEditControls(markup, []);
  });
});

describe("regulator bundle export payload", () => {
  it("equals the visible events with the PR5-signing label and header chips", () => {
    const bundle = buildRegulatorBundle(FIXTURE_EVENTS, { rowsHash: ROWS_HASH, tableVersion: "v3" });
    expect(bundle.label).toBe(REGULATOR_BUNDLE_LABEL);
    expect(bundle.label).toContain("regulator bundle (PR5 will sign)");
    expect(bundle.rowsHash).toBe(ROWS_HASH);
    expect(bundle.tableVersion).toBe("v3");
    expect(bundle.events).toEqual(FIXTURE_EVENTS);
    expect(JSON.parse(JSON.stringify(bundle)).events).toEqual(FIXTURE_EVENTS);
  });

  it("defaults rowsHash/tableVersion to null", () => {
    const bundle = buildRegulatorBundle(FIXTURE_EVENTS);
    expect(bundle.rowsHash).toBeNull();
    expect(bundle.tableVersion).toBeNull();
  });
});

describe("summarizeTraceEvents", () => {
  it("counts events, lanes, endpoints, and gate verdicts with denominators", () => {
    const summary = summarizeTraceEvents(FIXTURE_EVENTS);
    expect(summary.count).toBe(8);
    expect(summary.lanes).toBe(4);
    expect(summary.firstTsLabel).toBe("2026-12-13T09:00:00.000Z");
    expect(summary.lastTsLabel).toBe("2026-12-13T09:06:00.000Z");
    expect(summary.gateVerdicts).toEqual([
      { verdict: "ALLOW", count: 1 },
      { verdict: "FAIL", count: 1 },
    ]);
  });
});

describe("regulator i18n chrome keys", () => {
  const en = CATALOGS.get("en") ?? {};
  const hi = CATALOGS.get("hi") ?? {};
  const ta = CATALOGS.get("ta") ?? {};
  const ar = CATALOGS.get("ar") ?? {};

  it("defines every chrome key in en, matching the component defaults", () => {
    for (const [key, text] of Object.entries(TRACE_VIEWER_EN)) {
      expect(en[key]?.text).toBe(text);
      expect(en[key]?.review).toBe("machine_draft");
    }
  });

  it("carries machine_draft localized text in every non-English locale", () => {
    for (const key of Object.keys(TRACE_VIEWER_EN)) {
      expect(hi[key]?.review).toBe("machine_draft");
      expect(hi[key]?.text).not.toBe("");
      for (const catalog of [ta, ar, CATALOGS.get("fr") ?? {}, CATALOGS.get("es") ?? {}, CATALOGS.get("hi-Latn") ?? {}]) {
        expect(catalog[key]?.review).toBe("machine_draft");
        expect(catalog[key]?.text).not.toBe("");
      }
    }
  });
});
