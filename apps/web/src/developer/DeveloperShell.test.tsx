import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TraceEventInput } from "@/regulator/TraceViewer";
import {
  DeveloperShell,
  PUSH_REFUSED_MESSAGE,
  RUN_QUEUED_MESSAGE,
  UNKNOWN_COMMAND_MESSAGE,
  developerCommandMessage,
  parseDeveloperCommand,
  summarizeDeveloperPanel,
  type DeveloperSnapshot,
} from "./DeveloperShell";

// Fake Dirgha session snapshot (synthetic, hand-written). No real session data.
const SNAPSHOT: DeveloperSnapshot = {
  files: [
    { path: "workspace", kind: "dir" },
    { path: "workspace/answer.md", kind: "file" },
    { path: "workspace/tasks/question-001/spec.json", kind: "file" },
    { path: "workspace/tasks/question-001/evaluate.py", kind: "file" },
  ],
  diff: {
    files: [
      { path: "workspace/answer.md", additions: 12, deletions: 3 },
      { path: "workspace/citations.json", additions: 4, deletions: 1 },
    ],
    unified: [
      "--- a/workspace/answer.md",
      "+++ b/workspace/answer.md",
      "@@ -1,2 +1,3 @@",
      " synthetic fixture diff",
      "-old claim without citation",
      "+new claim with citation [source-1]",
    ].join("\n"),
  },
  tests: {
    passed: 312,
    failed: 2,
    ranAt: "2026-12-13 09:10",
    failures: [
      { name: "auth token refresh", group: "auth" },
      { name: "auth session expiry", group: "auth" },
    ],
  },
  lanes: [
    { name: "science-runner", status: "running", events: 42 },
    { name: "guardrail-check", status: "done", events: 7 },
    { name: "nightly-replay", status: "stalled", events: 3 },
  ],
};

const TRACE_EVENTS: readonly TraceEventInput[] = [
  {
    id: "t0",
    ts: "2026-12-13T09:00:00.000Z",
    lane: "dev-lane",
    kind: "launch",
    label: "TRACE_LABEL_SYNTHETIC_ALPHA",
    detail: "trace detail should stay hidden until opt-in",
  },
  {
    id: "t1",
    ts: "2026-12-13T09:01:00.000Z",
    lane: "dev-lane",
    kind: "gate",
    label: "TRACE_LABEL_SYNTHETIC_BETA",
    verdict: "ALLOW",
    detail: "gate detail hidden too",
  },
];

function textOf(markup: string, testId: string): string {
  const match = markup.match(new RegExp(`data-testid="${testId}"[^>]*>([\\s\\S]*?)</p>`));
  return (match?.[1] ?? "").replace(/<[^>]+>/g, "").trim();
}

describe("parseDeveloperCommand mapping table", () => {
  it.each([
    ["show tests", { kind: "focus", panel: "tests" }],
    ["show diff", { kind: "focus", panel: "diff" }],
    ["show trace", { kind: "focus", panel: "trace" }],
    ["show lanes", { kind: "focus", panel: "lanes" }],
    ["show files", { kind: "focus", panel: "files" }],
    ["open file answer.md", { kind: "focus", panel: "files", target: "answer.md" }],
    ["run checks", { kind: "run-checks" }],
    ["run tests", { kind: "run-checks" }],
    ["summarise", { kind: "summary" }],
    ["push it", { kind: "refused-push" }],
    ["deploy please", { kind: "refused-push" }],
    ["  Show   Tests. ", { kind: "focus", panel: "tests" }],
  ] as const)("maps %j", (utterance, expected) => {
    expect(parseDeveloperCommand(utterance)).toEqual(expected);
  });

  it.each(["make me a sandwich", "", "delete everything", "show me the money"])(
    "returns the plain unknown intent for %j",
    (utterance) => {
      expect(parseDeveloperCommand(utterance)).toEqual({ kind: "unknown", utterance });
    },
  );
});

describe("developerCommandMessage / spoken summaries (counts only)", () => {
  it("summarises the tests panel as one counts-only sentence", () => {
    expect(summarizeDeveloperPanel("tests", SNAPSHOT, 2)).toBe("312 checks pass, 2 fail in auth.");
    expect(developerCommandMessage({ kind: "focus", panel: "tests" }, SNAPSHOT, "files", 2)).toBe(
      "312 checks pass, 2 fail in auth.",
    );
  });

  it("summarises files, diff, lanes, and trace with counts and denominators", () => {
    expect(summarizeDeveloperPanel("files", SNAPSHOT, 2)).toBe("4 files in the synthetic workspace.");
    expect(summarizeDeveloperPanel("diff", SNAPSHOT, 2)).toBe("2 files changed, 16 additions, 4 deletions.");
    expect(summarizeDeveloperPanel("lanes", SNAPSHOT, 2)).toBe("1 of 3 lanes running, 1 stalled.");
    expect(summarizeDeveloperPanel("trace", SNAPSHOT, 2)).toBe("2 trace events, hidden until you tap Show trace.");
  });

  it("labels run as queued-not-executed, push as refused, and unknown plainly", () => {
    expect(developerCommandMessage({ kind: "run-checks" }, SNAPSHOT, "tests", 2)).toBe(RUN_QUEUED_MESSAGE);
    expect(RUN_QUEUED_MESSAGE).toContain("Turnstile gate arrives in PR3");
    expect(RUN_QUEUED_MESSAGE).toContain("Nothing was executed");
    expect(developerCommandMessage({ kind: "refused-push" }, SNAPSHOT, "tests", 2)).toBe(PUSH_REFUSED_MESSAGE);
    expect(developerCommandMessage({ kind: "unknown", utterance: "xyz" }, SNAPSHOT, "tests", 2)).toBe(
      UNKNOWN_COMMAND_MESSAGE,
    );
    expect(UNKNOWN_COMMAND_MESSAGE).toContain("I did not understand that");
  });

  it("never emits a % in any summary variant", () => {
    const variants = [
      summarizeDeveloperPanel("tests", SNAPSHOT, 2),
      summarizeDeveloperPanel("files", SNAPSHOT, 2),
      summarizeDeveloperPanel("diff", SNAPSHOT, 2),
      summarizeDeveloperPanel("lanes", SNAPSHOT, 2),
      summarizeDeveloperPanel("trace", SNAPSHOT, 2),
      RUN_QUEUED_MESSAGE,
      PUSH_REFUSED_MESSAGE,
      UNKNOWN_COMMAND_MESSAGE,
    ];
    for (const variant of variants) expect(variant).not.toContain("%");
  });
});

describe("DeveloperShell role gates", () => {
  it.each(["patient", "family", "clinician", "researcher", "admin", "unknown-role", ""])(
    "renders denied (no fixture data) for role %j",
    (role) => {
      const markup = renderToStaticMarkup(
        <DeveloperShell role={role} snapshot={SNAPSHOT} events={TRACE_EVENTS} />,
      );
      expect(markup).toContain('data-testid="developer-denied"');
      expect(markup).not.toContain("workspace/answer.md");
      expect(markup).not.toContain("auth token refresh");
      expect(markup).not.toContain("312");
      expect(markup).not.toContain("science-runner");
      expect(markup).not.toContain("TRACE_LABEL_SYNTHETIC_ALPHA");
      expect(markup).not.toContain("<details");
    },
  );

  it("gives a regulator the trace-only view (PR1 viewer, no developer panels)", () => {
    const markup = renderToStaticMarkup(
      <DeveloperShell role="regulator" snapshot={SNAPSHOT} events={TRACE_EVENTS} />,
    );
    expect(markup).toContain('data-testid="developer-trace-only"');
    expect(markup).toContain("Trace only");
    // PR1 viewer present (collapsed summary)...
    expect(markup).toContain('data-testid="regulator-trace-viewer"');
    expect(markup).toContain("2 events");
    // ...but none of the developer fixture data.
    expect(markup).not.toContain("workspace/answer.md");
    expect(markup).not.toContain("auth token refresh");
    expect(markup).not.toContain("science-runner");
    expect(markup).not.toContain("new claim with citation");
    expect(markup).not.toContain('data-testid="developer-shell"');
  });
});

describe("DeveloperShell (developer role, read-only v1)", () => {
  const markup = renderToStaticMarkup(
    <DeveloperShell role="developer" snapshot={SNAPSHOT} events={TRACE_EVENTS} />,
  );

  it("renders the voice bar: real orb (idle placeholder) + text command fallback input", () => {
    expect(markup).toContain('data-testid="developer-shell"');
    expect(markup).toContain('data-testid="developer-voicebar"');
    expect(markup).toContain("data-voice-orb");
    expect(markup).toContain('data-testid="developer-command-input"');
    expect(markup).toContain("Send command");
  });

  it("defaults the spoken-summary line to the tests panel, counts only, no %", () => {
    const summary = textOf(markup, "developer-summary");
    expect(summary).toBe("312 checks pass, 2 fail in auth.");
    expect(summary).not.toContain("%");
  });

  it("renders every panel's fixture data", () => {
    // Files
    expect(markup).toContain('data-panel="files"');
    expect(markup).toContain("workspace/answer.md");
    expect(markup).toContain("evaluate.py");
    // Diff
    expect(markup).toContain('data-panel="diff"');
    expect(markup).toContain("new claim with citation [source-1]");
    expect(markup).toContain("workspace/citations.json");
    // Tests
    expect(markup).toContain('data-panel="tests"');
    expect(markup).toContain("312 passed · 2 failed");
    expect(markup).toContain("auth token refresh");
    expect(markup).toContain("auth session expiry");
    // Lanes
    expect(markup).toContain('data-panel="lanes"');
    expect(markup).toContain("science-runner");
    expect(markup).toContain("nightly-replay");
    expect(markup).toContain("stalled");
  });

  it("focuses the tests panel by default", () => {
    const testsSection = markup.slice(markup.indexOf('data-panel="tests"'));
    expect(testsSection.slice(0, 400)).toContain('data-focused="true"');
  });

  it("keeps the embedded PR1 trace collapsed by default inside the shell", () => {
    expect(markup).toContain('data-testid="regulator-trace-summary"');
    expect(markup).toContain("Show trace");
    expect(markup).toContain("2 events");
    expect(markup).not.toContain("TRACE_LABEL_SYNTHETIC_ALPHA");
    expect(markup).not.toContain("trace detail should stay hidden");
    expect(markup).not.toContain("<details");
  });

  it("contains no execution controls: no terminal, run/push/save/edit buttons", () => {
    const buttons = (markup.match(/<button[\s\S]*?<\/button>/g) ?? []).map((button) =>
      button.replace(/<[^>]+>/g, "").trim(),
    );
    expect(buttons).toEqual(["Send command", "Show trace"]);
    expect(markup).not.toMatch(/\b(terminal|run tests|push|deploy|save|edit)\b/i);
    // The only input is the text command fallback.
    expect(markup.match(/<input\b/g)).toHaveLength(1);
    expect(markup).not.toMatch(/<(textarea|select)\b/);
  });
});
