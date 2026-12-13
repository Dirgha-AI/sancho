import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  REQUIRED_SECURITY_DOCS,
  evaluateSecurityPackage,
  findForbiddenTelemetryKeys,
  findHealthDataInUrlSource,
  findTrackedSecretHits,
} from "../lib/security.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function source(relativePath) {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

describe("E08 repository security audit", () => {
  it("reports secret rule IDs without returning secret material", () => {
    const aws = `AKIA${"A".repeat(16)}`;
    const hits = findTrackedSecretHits([{ path: "fixture.txt", text: `Authorization: Bearer ${"x".repeat(24)} ${aws}` }]);
    expect(hits).toEqual([
      { path: "fixture.txt", rule: "aws-access-key-id" },
      { path: "fixture.txt", rule: "bearer-token-assignment" },
    ]);
    expect(JSON.stringify(hits)).not.toContain(aws);
  });

  it("ignores synthetic provider-key fixtures but still flags real-looking assignments", () => {
    expect(findTrackedSecretHits([
      { path: "fixture.test.ts", text: `const API_KEY = "synthetic-nebius-token-0123456789";` },
    ])).toEqual([]);
    expect(findTrackedSecretHits([
      { path: "fixture.ts", text: `const API_KEY = "${"a1".repeat(12)}";` },
    ])).toEqual([{ path: "fixture.ts", rule: "provider-key-assignment" }]);
  });

  it("rejects health data in URL construction and telemetry", () => {
    expect(findHealthDataInUrlSource("new URLSearchParams({ transcript: text })")).toBe(true);
    expect(findHealthDataInUrlSource("new URLSearchParams({ status: 'ready' })")).toBe(false);
    expect(findForbiddenTelemetryKeys("logger.log({ route, status, transcript })")).toEqual(["transcript"]);
    expect(findForbiddenTelemetryKeys("logger.log({ route, status, durationMs })")).toEqual([]);
  });

  it("passes the real logger and app sources with no PHI telemetry or URL fields", () => {
    expect(findForbiddenTelemetryKeys(source("apps/api/src/logger.ts"))).toEqual([]);
    expect(findHealthDataInUrlSource(source("apps/api/src/app.ts"))).toBe(false);
  });

  it("requires all E08 documents and passes the current tracked source set", () => {
    const textFiles = [
      ...REQUIRED_SECURITY_DOCS.map((file) => ({ path: file, text: source(file) })),
      { path: "apps/api/src/logger.ts", text: source("apps/api/src/logger.ts") },
      { path: "apps/api/src/app.ts", text: source("apps/api/src/app.ts") },
    ];
    expect(evaluateSecurityPackage({
      trackedPaths: [...REQUIRED_SECURITY_DOCS, "apps/api/src/logger.ts", "apps/api/src/app.ts"],
      textFiles,
      sourceFiles: textFiles,
    })).toEqual([]);
  });
});
