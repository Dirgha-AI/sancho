import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { formatBenchmarkMarkdown, median, percentile, summarizeLatency } from "../scripts/bench.mjs";

const root = resolve(import.meta.dirname, "..");

describe("benchmark statistics helpers (scripts/bench.mjs)", () => {
  it("computes nearest-rank percentiles without mutating the input", () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1).reverse();
    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(95);
    expect(percentile(values, 99)).toBe(99);
    expect(percentile(values, 0)).toBe(1);
    expect(values[0]).toBe(100);
  });

  it("rejects empty input and out-of-range percentiles", () => {
    expect(() => percentile([], 50)).toThrow();
    expect(() => percentile([1], 101)).toThrow();
  });

  it("summarizes latency with ordered percentiles and median of rounds", () => {
    const summary = summarizeLatency([3, 1, 2, 100]);
    expect(summary.samples).toBe(4);
    expect(summary.minMs).toBe(1);
    expect(summary.maxMs).toBe(100);
    expect(summary.p50Ms).toBeLessThanOrEqual(summary.p95Ms);
    expect(summary.p95Ms).toBeLessThanOrEqual(summary.p99Ms);
    expect(median([10, 30, 20])).toBe(20);
  });
});

describe("generated benchmark report (npm run bench)", () => {
  const jsonPath = resolve(root, "evaluation/benchmarks.json");
  const markdownPath = resolve(root, "docs/BENCHMARKS.md");

  it("exists as committed artifacts from a bench run", () => {
    expect(existsSync(jsonPath)).toBe(true);
    expect(existsSync(markdownPath)).toBe(true);
  });

  it("records live measurements with honest scope and no network or clinical claims", () => {
    const report = JSON.parse(readFileSync(jsonPath, "utf8")) as {
      schemaVersion: string;
      generatedAt: string;
      environment: { node: string; platform: string };
      scope: { networkCalls: number; clinicalClaims: boolean; containsPii: boolean };
      ed25519: { sign: Section; verify: Section };
      redFlags: Section & { cases: number };
      dpdpRedaction: Section & { charsPerSec: number; plantedIdentifiersInCorpus: number };
      honoApi: Section & { route: string; successful: number; successfulRate: number };
      lokahiWasm: { classifyTool: Section; screenRedFlag: Section };
    };
    type Section = {
      opsPerSec: number;
      totalIterations: number;
      rounds: number;
      latencyMs: { samples: number; p50Ms: number; p95Ms: number; p99Ms: number };
    };
    expect(report.schemaVersion).toBe("sancho-bench-1");
    expect(Number.isNaN(Date.parse(report.generatedAt))).toBe(false);
    expect(report.environment.node).toMatch(/^v\d+/);
    expect(report.scope.networkCalls).toBe(0);
    expect(report.scope.clinicalClaims).toBe(false);
    expect(report.scope.containsPii).toBe(false);

    const sections: Array<[string, Section]> = [
      ["ed25519.sign", report.ed25519.sign],
      ["ed25519.verify", report.ed25519.verify],
      ["redFlags", report.redFlags],
      ["dpdpRedaction", report.dpdpRedaction],
      ["honoApi", report.honoApi],
      ["lokahiWasm.classifyTool", report.lokahiWasm.classifyTool],
      ["lokahiWasm.screenRedFlag", report.lokahiWasm.screenRedFlag],
    ];
    for (const [name, section] of sections) {
      expect(section.opsPerSec, name).toBeGreaterThan(0);
      expect(Number.isFinite(section.opsPerSec), name).toBe(true);
      expect(section.totalIterations, name).toBeGreaterThan(0);
      expect(section.latencyMs.samples, name).toBe(section.totalIterations);
      expect(section.latencyMs.p50Ms, name).toBeLessThanOrEqual(section.latencyMs.p95Ms);
      expect(section.latencyMs.p95Ms, name).toBeLessThanOrEqual(section.latencyMs.p99Ms);
      expect(section.rounds, name).toBeGreaterThanOrEqual(3);
    }
    expect(report.redFlags.cases).toBe(14);
    expect(report.dpdpRedaction.charsPerSec).toBeGreaterThan(0);
    expect(report.dpdpRedaction.plantedIdentifiersInCorpus).toBe(10);
    expect(report.honoApi.route).toContain("/v1/health");
    expect(report.honoApi.successfulRate).toBe(1);

    const raw = readFileSync(jsonPath, "utf8");
    expect(raw).not.toContain("BEGIN PRIVATE KEY");
    expect(raw).not.toContain("BEGIN PUBLIC KEY");
  });

  it("renders BENCHMARKS.md with method, results, and not-collected scope", () => {
    const markdown = readFileSync(markdownPath, "utf8");
    expect(markdown).toContain("# Sancho benchmarks");
    expect(markdown).toContain("not_collected_in_prototype");
    expect(markdown).toContain("not clinical");
    expect(markdown).toContain("Ed25519");
    expect(markdown).toContain("/v1/health");
    expect(markdown).toContain("LOKAHI WASM");
    expect(markdown).not.toContain("BEGIN PRIVATE KEY");
    // The committed markdown must be exactly what the formatter renders from
    // the committed JSON (modulo the generated-at line it derives from it).
    const report = JSON.parse(readFileSync(jsonPath, "utf8")) as Parameters<typeof formatBenchmarkMarkdown>[0];
    expect(formatBenchmarkMarkdown(report)).toBe(markdown);
  });
});
