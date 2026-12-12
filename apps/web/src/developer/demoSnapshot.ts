import type { DeveloperSnapshot } from "./DeveloperShell";

/**
 * Demo data for the mounted /developer route (Dual-Surface PR4).
 * SYNTHETIC SNAPSHOT FIXTURE — a fake Dirgha session snapshot, hand-written.
 * Not a real session; the PR3-inputs Dirgha feed adapter replaces this module.
 */
export const SYNTHETIC_SNAPSHOT_LABEL = "SYNTHETIC SNAPSHOT FIXTURE";

export const SYNTHETIC_DEVELOPER_SNAPSHOT: DeveloperSnapshot = {
  files: [
    { path: "workspace", kind: "dir" },
    { path: "workspace/demo-answer.md", kind: "file" },
    { path: "workspace/tasks/demo-question/spec.json", kind: "file" },
  ],
  diff: {
    files: [{ path: "workspace/demo-answer.md", additions: 5, deletions: 2 }],
    unified: [
      "--- a/workspace/demo-answer.md",
      "+++ b/workspace/demo-answer.md",
      "@@ -1,1 +1,2 @@",
      " demo fixture line",
      "+demo added line with citation",
    ].join("\n"),
  },
  tests: {
    passed: 312,
    failed: 2,
    ranAt: "2026-12-13 09:10",
    failures: [
      { name: "demo auth token refresh", group: "auth" },
      { name: "demo auth session expiry", group: "auth" },
    ],
  },
  lanes: [
    { name: "demo-science-runner", status: "running", events: 12 },
    { name: "demo-replay", status: "stalled", events: 2 },
  ],
};
