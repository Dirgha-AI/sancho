import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DeveloperPage } from "./developer";
import { RegulatorPage } from "./regulator";
import {
  resolveSessionRole,
  stubSessionRoleSource,
  type SessionRole,
  type SessionRoleSource,
} from "@/sessionRole";

/**
 * PR4 mount tests: routing render per role via the stub session source,
 * deep-link denied screens with no fixture leakage, URL role override ignored,
 * and tiered calm-pass scans of the rendered text (spec §6.2 vocabulary tiers).
 */

function stub(role: SessionRole): SessionRoleSource {
  return { role: () => role, sessionId: () => "test-session" };
}

function textOf(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Patient-adjacent tier: no technical vocabulary at all (spec §6.2, Taxonomy §1.3). */
const PATIENT_BANNED = [
  "%",
  "guardrail",
  "trace",
  "terminal",
  "diff",
  "rowshash",
  "audit",
  "pipeline",
  "snapshot",
  "agent",
  "critic",
  "token",
];

/** Clinician tier: clinical/trace words allowed; still no %, hashes, or terminal jargon. */
const CLINICIAN_BANNED = ["%", "rowshash", "terminal", "token"];

/** Regulator/developer tiers: technical terms allowed inside their views; still no %. */
const TECHNICAL_BANNED = ["%"];

function expectTier(text: string, banned: readonly string[]): void {
  const lower = text.toLowerCase();
  for (const word of banned) {
    expect(lower).not.toContain(word);
  }
}

const DEMO_TRACE_TOKENS = ["demo trace intake recorded", "demo detail token alpha", "SYNTHETIC TRACE FIXTURE"];
const DEMO_SNAPSHOT_TOKENS = [
  "workspace/demo-answer.md",
  "demo added line with citation",
  "demo auth token refresh",
  "demo-science-runner",
  "SYNTHETIC SNAPSHOT FIXTURE",
];

describe("sessionRole stub contract", () => {
  it("defaults to patient", () => {
    expect(resolveSessionRole(stubSessionRoleSource)).toBe("patient");
  });

  it("ignores ?role= overrides in both directions (URL never carries role)", () => {
    expect(resolveSessionRole(stub("patient"), "?role=developer")).toBe("patient");
    expect(resolveSessionRole(stub("regulator"), "?role=patient")).toBe("regulator");
    expect(resolveSessionRole(stubSessionRoleSource, "?role=regulator&sessionId=x")).toBe("patient");
  });
});

describe("/regulator routing per role", () => {
  it.each(["patient", "family", "researcher", "admin"] as const)(
    "renders the generic plain denied screen for %s with no fixture leakage",
    (role) => {
      const markup = renderToStaticMarkup(<RegulatorPage session={stub(role)} />);
      const text = textOf(markup);
      expect(markup).toContain('data-testid="surface-denied"');
      expect(text).toContain("Not available");
      expect(text.toLowerCase()).toContain("safety check");
      for (const token of [...DEMO_TRACE_TOKENS, ...DEMO_SNAPSHOT_TOKENS]) {
        expect(markup).not.toContain(token);
      }
      // No panel names beyond generic "Not available".
      expect(text).not.toContain("Regulator trace viewer");
      expect(text).not.toContain("Show trace");
      expect(markup).not.toContain("<details");
      expectTier(text, PATIENT_BANNED);
    },
  );

  it("renders the trace-denied note for clinician, in safety-check words", () => {
    const markup = renderToStaticMarkup(<RegulatorPage session={stub("clinician")} />);
    const text = textOf(markup);
    expect(markup).toContain('data-testid="surface-trace-denied"');
    expect(text.toLowerCase()).toContain("safety check");
    expect(text.toLowerCase()).not.toContain("guardrail");
    for (const token of DEMO_TRACE_TOKENS) expect(markup).not.toContain(token);
    expectTier(text, CLINICIAN_BANNED);
  });

  it.each(["regulator", "developer"] as const)("mounts the collapsed trace viewer for %s over the labelled fixture", (role) => {
    const markup = renderToStaticMarkup(<RegulatorPage session={stub(role)} />);
    const text = textOf(markup);
    expect(markup).toContain("SYNTHETIC TRACE FIXTURE");
    expect(markup).toContain('data-testid="regulator-trace-viewer"');
    expect(markup).toContain('data-testid="regulator-trace-summary"');
    expect(markup).toContain("5 events");
    expect(markup).toContain("Show trace");
    // Collapsed by default even when mounted: no event labels/details leak.
    expect(markup).not.toContain("demo trace intake recorded");
    expect(markup).not.toContain("<details");
    expectTier(text, TECHNICAL_BANNED);
  });
});

describe("/developer routing per role", () => {
  it.each(["patient", "family", "researcher", "admin"] as const)(
    "renders the generic plain denied screen for %s with no fixture leakage",
    (role) => {
      const markup = renderToStaticMarkup(<DeveloperPage session={stub(role)} />);
      const text = textOf(markup);
      expect(markup).toContain('data-testid="surface-denied"');
      expect(text).toContain("Not available");
      expect(text.toLowerCase()).toContain("safety check");
      for (const token of [...DEMO_SNAPSHOT_TOKENS, ...DEMO_TRACE_TOKENS]) {
        expect(markup).not.toContain(token);
      }
      // No panel names beyond generic "Not available".
      expect(text).not.toContain("Developer shell");
      expect(text).not.toContain("Swarm lanes");
      expect(text).not.toContain("312");
      expect(markup).not.toContain("<details");
      expectTier(text, PATIENT_BANNED);
    },
  );

  it("renders the trace-denied note for clinician with no fixture leakage", () => {
    const markup = renderToStaticMarkup(<DeveloperPage session={stub("clinician")} />);
    const text = textOf(markup);
    expect(markup).toContain('data-testid="surface-trace-denied"');
    expect(text.toLowerCase()).toContain("safety check");
    for (const token of [...DEMO_SNAPSHOT_TOKENS, ...DEMO_TRACE_TOKENS]) {
      expect(markup).not.toContain(token);
    }
    expectTier(text, CLINICIAN_BANNED);
  });

  it("mounts the developer shell for developer over the labelled fixture, trace collapsed", () => {
    const markup = renderToStaticMarkup(<DeveloperPage session={stub("developer")} />);
    const text = textOf(markup);
    expect(markup).toContain("SYNTHETIC SNAPSHOT FIXTURE");
    expect(markup).toContain('data-testid="developer-shell"');
    expect(markup).toContain("workspace/demo-answer.md");
    expect(markup).toContain("demo added line with citation");
    expect(markup).toContain("312 checks pass, 2 fail in auth.");
    expect(markup).toContain('data-testid="regulator-trace-summary"');
    expect(markup).not.toContain("demo trace intake recorded");
    expect(markup).not.toContain("<details");
    expectTier(text, TECHNICAL_BANNED);
  });

  it("gives regulator the trace-only view on /developer (no panels, no snapshot leakage)", () => {
    const markup = renderToStaticMarkup(<DeveloperPage session={stub("regulator")} />);
    const text = textOf(markup);
    expect(markup).toContain('data-testid="developer-trace-only"');
    expect(markup).toContain('data-testid="regulator-trace-viewer"');
    for (const token of DEMO_SNAPSHOT_TOKENS) expect(markup).not.toContain(token);
    expect(markup).not.toContain('data-testid="developer-shell"');
    expectTier(text, TECHNICAL_BANNED);
  });
});

describe("deep-link guard: query role override ignored at the page level", () => {
  it("default stub session stays patient even with ?role=developer in the URL", () => {
    const global = globalThis as { window?: unknown };
    const previous = global.window;
    global.window = {
      location: { pathname: "/regulator", search: "?role=developer" },
      history: { pushState() {} },
      scrollTo() {},
      addEventListener() {},
      removeEventListener() {},
    };
    try {
      const markup = renderToStaticMarkup(<RegulatorPage />);
      expect(markup).toContain('data-testid="surface-denied"');
      expect(markup).not.toContain("SYNTHETIC TRACE FIXTURE");
      expect(markup).not.toContain("demo trace intake recorded");
    } finally {
      if (previous === undefined) delete global.window;
      else global.window = previous;
    }
  });
});
