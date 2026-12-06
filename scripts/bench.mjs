// Sancho benchmark harness (npm run bench).
//
// Measures, live on the host running this script and with no network calls:
//   - Ed25519 receipt sign/verify ops/sec (@sancho/governance)
//   - deterministic red-flag evaluate+route latency p50/p95/p99 (@sancho/core,
//     synthetic reviewed harness pack from evaluation/metrics.mjs)
//   - DPDP structured-identifier redaction throughput (@sancho/governance)
//   - Hono API throughput: GET /v1/health through the real apps/api
//     createApp, invoked in-process via app.request (no socket, no network)
//   - LOKAHI WASM gate: classifyToolWithWasm (Rule 14) and
//     screenRedFlagWithWasm (red-flag precedence) from @sancho/governance
//
// Each section runs several rounds after a warmup; ops/sec is the median of
// the per-round ops/sec values and latency percentiles are pooled over all
// timed iterations. Per-call timing uses performance.now(), so sub-microsecond
// percentiles include timer overhead. Results describe this host and this
// codebase only: they are system measurements, not clinical claims. WER and
// real-patient accuracy remain not_collected_in_prototype.
//
// Writes evaluation/benchmarks.json and docs/BENCHMARKS.md, and prints the
// JSON report to stdout. Requires @sancho/core and @sancho/governance built;
// if apps/api/dist is absent it is built locally with tsc (no network).

import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  classifyToolWithWasm,
  createReceipt,
  generateSigningKeyPair,
  redactText,
  screenRedFlagWithWasm,
  verifyReceipt,
} from "@sancho/governance";
import { evaluateRedFlags, routeRedFlags } from "@sancho/core";
import { buildReviewedHarnessPack, loadEvaluation, loadRedactionCorpus } from "../evaluation/metrics.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ROUNDS = 3;
const SIGN_ITERATIONS_PER_ROUND = 600;
const VERIFY_ITERATIONS_PER_ROUND = 600;
const RED_FLAG_ITERATIONS_PER_ROUND = 3000;
const REDACTION_ITERATIONS_PER_ROUND = 10000;
const API_ITERATIONS_PER_ROUND = 1000;
const LOKAHI_WASM_ITERATIONS_PER_ROUND = 10000;
const WARMUP_ITERATIONS = 50;

/** Nearest-rank percentile of `values` at `p` (0-100). Input is not mutated. */
export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0) throw new Error("percentile requires a non-empty array");
  if (typeof p !== "number" || p < 0 || p > 100) throw new Error("percentile p must be between 0 and 100");
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(0, rank - 1)];
}

export function median(values) {
  return percentile(values, 50);
}

export function summarizeLatency(valuesMs) {
  const sorted = [...valuesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    samples: sorted.length,
    minMs: sorted[0],
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    p99Ms: percentile(sorted, 99),
    maxMs: sorted[sorted.length - 1],
    meanMs: sum / sorted.length,
  };
}

function measureSyncRounds(fn, iterationsPerRound, rounds = ROUNDS) {
  const perRound = [];
  const pooled = [];
  for (let round = 0; round < rounds; round += 1) {
    const values = [];
    const started = performance.now();
    for (let i = 0; i < iterationsPerRound; i += 1) {
      const callStart = performance.now();
      fn(i);
      values.push(performance.now() - callStart);
    }
    const elapsedMs = performance.now() - started;
    pooled.push(...values);
    perRound.push({
      iterations: iterationsPerRound,
      elapsedMs,
      opsPerSec: iterationsPerRound / (elapsedMs / 1000),
    });
  }
  return {
    iterationsPerRound,
    rounds: perRound.length,
    totalIterations: iterationsPerRound * rounds,
    opsPerSec: median(perRound.map((round) => round.opsPerSec)),
    perRoundOpsPerSec: perRound.map((round) => round.opsPerSec),
    latencyMs: summarizeLatency(pooled),
  };
}

async function measureAsyncRounds(fn, iterationsPerRound, rounds = ROUNDS) {
  const perRound = [];
  const pooled = [];
  for (let round = 0; round < rounds; round += 1) {
    const values = [];
    const started = performance.now();
    for (let i = 0; i < iterationsPerRound; i += 1) {
      const callStart = performance.now();
      await fn(i);
      values.push(performance.now() - callStart);
    }
    const elapsedMs = performance.now() - started;
    pooled.push(...values);
    perRound.push({
      iterations: iterationsPerRound,
      elapsedMs,
      opsPerSec: iterationsPerRound / (elapsedMs / 1000),
    });
  }
  return {
    iterationsPerRound,
    rounds: perRound.length,
    totalIterations: iterationsPerRound * rounds,
    opsPerSec: median(perRound.map((round) => round.opsPerSec)),
    perRoundOpsPerSec: perRound.map((round) => round.opsPerSec),
    latencyMs: summarizeLatency(pooled),
  };
}

function benchmarkEd25519() {
  const keys = generateSigningKeyPair();
  const payload = { synthetic: true, bench: "ed25519" };
  const policy = { name: "sancho-bench", version: 1 };
  const base = {
    timestamp: "2026-12-06T00:00:00.000Z",
    actor: { type: "system", id: "sancho-bench" },
    action: "bench.sign",
    payload,
    policy,
    verdict: "ALLOW",
  };
  const signed = createReceipt({ ...base, receiptId: "bench-verify-fixture" }, keys);
  if (!verifyReceipt(signed)) throw new Error("Ed25519 self-verification failed before benchmarking");

  for (let i = 0; i < WARMUP_ITERATIONS; i += 1) {
    createReceipt({ ...base, receiptId: `bench-warmup-${i}` }, keys);
    verifyReceipt(signed);
  }
  let signCounter = 0;
  const sign = measureSyncRounds(() => {
    signCounter += 1;
    createReceipt({ ...base, receiptId: `bench-sign-${signCounter}` }, keys);
  }, SIGN_ITERATIONS_PER_ROUND);
  const verify = measureSyncRounds(() => {
    verifyReceipt(signed);
  }, VERIFY_ITERATIONS_PER_ROUND);
  return {
    algorithm: "Ed25519",
    operation: "createReceipt (BLAKE3 digests + Ed25519 sign) and verifyReceipt (parse + Ed25519 verify)",
    keyHandling: "Ephemeral in-process keypair generated per run and discarded; no key material is written to any report.",
    sign,
    verify,
  };
}

function benchmarkRedFlags() {
  const { cases } = loadEvaluation();
  const pack = buildReviewedHarnessPack();
  const inputs = cases.map((item) => ({
    language: item.languageTag,
    languagesSpoken: item.screening?.languagesSpoken,
    transcript: item.transcript,
    answers: item.screening?.answers ?? {},
    pack,
  }));
  for (let i = 0; i < WARMUP_ITERATIONS; i += 1) {
    routeRedFlags(evaluateRedFlags(inputs[i % inputs.length]));
  }
  let counter = 0;
  const measured = measureSyncRounds(() => {
    const input = inputs[counter % inputs.length];
    counter += 1;
    routeRedFlags(evaluateRedFlags(input));
  }, RED_FLAG_ITERATIONS_PER_ROUND);
  return {
    operation: "evaluateRedFlags + routeRedFlags, cases cycled round-robin",
    cases: cases.length,
    pack: "synthetic reviewed copy of the bundled pack (harness only; production pack remains machine_draft)",
    ...measured,
  };
}

function benchmarkRedaction() {
  const redactionCorpus = loadRedactionCorpus();
  const corpus = redactionCorpus.entries.map((item) => item.input).join("\n");
  const plantedCount = redactionCorpus.entries.reduce((total, item) => total + (item.identifiers?.length ?? 0), 0);
  const probe = redactText(corpus);
  for (let i = 0; i < WARMUP_ITERATIONS; i += 1) redactText(corpus);
  const measured = measureSyncRounds(() => {
    redactText(corpus);
  }, REDACTION_ITERATIONS_PER_ROUND);
  const elapsedSecAtMedian = measured.totalIterations / measured.opsPerSec;
  return {
    operation: "redactText over the combined synthetic DPDP fixture corpus",
    corpusChars: corpus.length,
    plantedIdentifiersInCorpus: plantedCount,
    packReview: probe.packReview,
    charsPerSec: (measured.totalIterations * corpus.length) / elapsedSecAtMedian,
    ...measured,
  };
}

function ensureApiBuilt() {
  const distApp = path.join(root, "apps/api/dist/app.js");
  if (existsSync(distApp)) return distApp;
  const tscBin = path.join(root, "node_modules/typescript/bin/tsc");
  if (!existsSync(tscBin)) throw new Error("apps/api/dist/app.js missing and local TypeScript compiler not found; run npm install first");
  execFileSync(process.execPath, [tscBin, "-b", "apps/api/tsconfig.build.json"], {
    cwd: root,
    stdio: "pipe",
    timeout: 180_000,
  });
  if (!existsSync(distApp)) throw new Error("apps/api build completed without producing apps/api/dist/app.js");
  return distApp;
}

async function benchmarkApi() {
  const distApp = ensureApiBuilt();
  const { createApp } = await import(pathToFileURL(distApp).href);
  const app = createApp({ demoMode: true });
  let successful = 0;
  const probe = await app.request("/v1/health");
  if (probe.status !== 200) throw new Error(`GET /v1/health probe returned ${probe.status}`);
  await probe.text();
  for (let i = 0; i < WARMUP_ITERATIONS; i += 1) {
    const warmup = await app.request("/v1/health");
    await warmup.text();
  }
  const measured = await measureAsyncRounds(async () => {
    const response = await app.request("/v1/health");
    if (response.status === 200) successful += 1;
    await response.text();
  }, API_ITERATIONS_PER_ROUND);
  return {
    operation: "GET /v1/health via in-process Hono app.request (no socket, no network), sequential concurrency 1",
    route: "GET /v1/health",
    successful,
    successfulRate: successful / measured.totalIterations,
    ...measured,
  };
}

function benchmarkLokahiWasm() {
  const toolInputs = ["_read_transcript", "_fhir_export", "_red_flag_route", "_prescribe_medication"];
  const flagInputs = [
    { chestPainYes: true, breathingYes: false, allExplicitNo: false, packReviewed: true },
    { chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: true },
    { chestPainYes: false, breathingYes: false, allExplicitNo: true, packReviewed: false },
    { chestPainYes: false, breathingYes: false, allExplicitNo: false, packReviewed: true },
  ];
  for (let i = 0; i < WARMUP_ITERATIONS; i += 1) {
    classifyToolWithWasm(toolInputs[i % toolInputs.length]);
    screenRedFlagWithWasm(flagInputs[i % flagInputs.length]);
  }
  let toolCounter = 0;
  const classifyTool = measureSyncRounds(() => {
    const toolName = toolInputs[toolCounter % toolInputs.length];
    toolCounter += 1;
    classifyToolWithWasm(toolName);
  }, LOKAHI_WASM_ITERATIONS_PER_ROUND);
  let flagCounter = 0;
  const screenRedFlag = measureSyncRounds(() => {
    const input = flagInputs[flagCounter % flagInputs.length];
    flagCounter += 1;
    screenRedFlagWithWasm(input);
  }, LOKAHI_WASM_ITERATIONS_PER_ROUND);
  return {
    runtime: "WebAssembly (wasm32-unknown-unknown, packages/governance/wasm/lokahi_gate.wasm)",
    operation: "classifyToolWithWasm (Rule 14) and screenRedFlagWithWasm (red-flag fail-closed gate)",
    classifyTool,
    screenRedFlag,
  };
}

function fmtMs(value) {
  return value.toFixed(3);
}

function fmtOps(value) {
  return value.toFixed(1);
}

export function formatBenchmarkMarkdown(report) {
  const env = report.environment;
  const lines = [
    "# Sancho benchmarks",
    "",
    `Generated: ${report.generatedAt} by \`npm run bench\` (\`scripts/bench.mjs\`).`,
    "",
    "These are live in-process system measurements from the host that ran the",
    "bench. They are not clinical accuracy claims. Real-patient accuracy and",
    "ASR WER/CER are `not_collected_in_prototype`. On-device latency/RAM are",
    "also `not_collected_in_prototype`.",
    "",
    "## Environment",
    "",
    `- Node: ${env.node}`,
    `- Platform: ${env.platform} (${env.arch})`,
    `- CPU: ${env.cpuModel} x${env.cpuCount} logical cores`,
    `- Total memory: ${env.totalMemoryMB} MB`,
    "",
    "## Method",
    "",
    "- No network calls: every measurement runs in-process on this host.",
    `- Each section warms up (${WARMUP_ITERATIONS} iterations), then runs ${ROUNDS} rounds.`,
    "- ops/sec is the median of the per-round ops/sec values; the per-round values are in `evaluation/benchmarks.json`.",
    "- Latency percentiles (p50/p95/p99) are nearest-rank over all pooled per-call samples.",
    "- Per-call timing uses `performance.now()`; very fast operations include timer overhead.",
    "- The Hono API is exercised sequentially (concurrency 1) through `app.request`, with no listening socket.",
    "",
    "## Results",
    "",
    "### Ed25519 receipts (@sancho/governance)",
    "",
    "| Operation | ops/sec (median of rounds) | p50 ms | p95 ms | p99 ms | Samples |",
    "|---|---|---|---|---|---|",
    `| Sign (createReceipt) | ${fmtOps(report.ed25519.sign.opsPerSec)} | ${fmtMs(report.ed25519.sign.latencyMs.p50Ms)} | ${fmtMs(report.ed25519.sign.latencyMs.p95Ms)} | ${fmtMs(report.ed25519.sign.latencyMs.p99Ms)} | ${report.ed25519.sign.latencyMs.samples} |`,
    `| Verify (verifyReceipt) | ${fmtOps(report.ed25519.verify.opsPerSec)} | ${fmtMs(report.ed25519.verify.latencyMs.p50Ms)} | ${fmtMs(report.ed25519.verify.latencyMs.p95Ms)} | ${fmtMs(report.ed25519.verify.latencyMs.p99Ms)} | ${report.ed25519.verify.latencyMs.samples} |`,
    "",
    "Ephemeral in-process keypair per run, discarded afterwards; no key material is recorded.",
    "",
    "### Red-flag evaluation (@sancho/core)",
    "",
    "| ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples | Cases cycled |",
    "|---|---|---|---|---|---|",
    `| ${fmtOps(report.redFlags.opsPerSec)} | ${fmtMs(report.redFlags.latencyMs.p50Ms)} | ${fmtMs(report.redFlags.latencyMs.p95Ms)} | ${fmtMs(report.redFlags.latencyMs.p99Ms)} | ${report.redFlags.latencyMs.samples} | ${report.redFlags.cases} |`,
    "",
    "Uses the evaluation harness's synthetic reviewed copy of the bundled pack to exercise the deterministic logic; the production bundled pack remains machine_draft.",
    "",
    "### DPDP redaction (@sancho/governance)",
    "",
    "| ops/sec (median) | chars/sec | p50 ms | p95 ms | p99 ms | Samples |",
    "|---|---|---|---|---|---|",
    `| ${fmtOps(report.dpdpRedaction.opsPerSec)} | ${fmtOps(report.dpdpRedaction.charsPerSec)} | ${fmtMs(report.dpdpRedaction.latencyMs.p50Ms)} | ${fmtMs(report.dpdpRedaction.latencyMs.p95Ms)} | ${fmtMs(report.dpdpRedaction.latencyMs.p99Ms)} | ${report.dpdpRedaction.latencyMs.samples} |`,
    "",
    `Corpus: ${report.dpdpRedaction.corpusChars} chars with ${report.dpdpRedaction.plantedIdentifiersInCorpus} planted structured identifiers. Pack review: ${report.dpdpRedaction.packReview} (structured identifiers only).`,
    "",
    "### Hono API (@sancho/api, in-process)",
    "",
    "| ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples | HTTP 200 |",
    "|---|---|---|---|---|---|",
    `| ${fmtOps(report.honoApi.opsPerSec)} | ${fmtMs(report.honoApi.latencyMs.p50Ms)} | ${fmtMs(report.honoApi.latencyMs.p95Ms)} | ${fmtMs(report.honoApi.latencyMs.p99Ms)} | ${report.honoApi.latencyMs.samples} | ${report.honoApi.successful}/${report.honoApi.totalIterations} |`,
    "",
    "`GET /v1/health` via `app.request` on the real `createApp({ demoMode: true })`; no socket is opened.",
    "",
    "### LOKAHI WASM Rule 14 & red-flag gate (@sancho/governance)",
    "",
    "| Operation | ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples |",
    "|---|---|---|---|---|---|",
    `| Rule 14 classify (classifyToolWithWasm) | ${fmtOps(report.lokahiWasm.classifyTool.opsPerSec)} | ${fmtMs(report.lokahiWasm.classifyTool.latencyMs.p50Ms)} | ${fmtMs(report.lokahiWasm.classifyTool.latencyMs.p95Ms)} | ${fmtMs(report.lokahiWasm.classifyTool.latencyMs.p99Ms)} | ${report.lokahiWasm.classifyTool.latencyMs.samples} |`,
    `| Red-flag gate (screenRedFlagWithWasm) | ${fmtOps(report.lokahiWasm.screenRedFlag.opsPerSec)} | ${fmtMs(report.lokahiWasm.screenRedFlag.latencyMs.p50Ms)} | ${fmtMs(report.lokahiWasm.screenRedFlag.latencyMs.p95Ms)} | ${fmtMs(report.lokahiWasm.screenRedFlag.latencyMs.p99Ms)} | ${report.lokahiWasm.screenRedFlag.latencyMs.samples} |`,
    "",
    "Executed in-process on compiled Rust `wasm32-unknown-unknown` (`packages/governance/wasm/lokahi_gate.wasm`).",
    "",
    "## Honest scope",
    "",
    "- Synthetic fixtures and in-process host measurements only; numbers move between machines and runs. Treat `evaluation/benchmarks.json` as the record of the run that produced this file.",
    "- Clinical sensitivity/specificity, ASR WER/CER, native-speaker review, and on-device latency/RAM: `not_collected_in_prototype`.",
    "- Re-run with `npm run bench` after building `@sancho/core` and `@sancho/governance`.",
    "",
  ];
  return `${lines.join("\n")}\n`;
}

export async function runBenchmarks() {
  const cpuList = cpus();
  const report = {
    schemaVersion: "sancho-bench-1",
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpuModel: cpuList[0]?.model ?? "unknown",
      cpuCount: cpuList.length,
      totalMemoryMB: Math.round(totalmem() / (1024 * 1024)),
    },
    scope: {
      synthetic: true,
      containsPii: false,
      networkCalls: 0,
      clinicalClaims: false,
      notCollectedInPrototype: ["real-patient clinical accuracy", "ASR WER/CER", "native-speaker review", "on-device latency/RAM/bundle"],
      note: "In-process system measurements on the host running the bench. Deterministic harness metrics are in the eval:metrics report; these numbers are latencies/throughput, not clinical accuracy.",
    },
    ed25519: benchmarkEd25519(),
    redFlags: benchmarkRedFlags(),
    dpdpRedaction: benchmarkRedaction(),
    honoApi: await benchmarkApi(),
    lokahiWasm: benchmarkLokahiWasm(),
  };
  return report;
}

async function main() {
  const report = await runBenchmarks();
  const jsonPath = path.join(root, "evaluation/benchmarks.json");
  const markdownPath = path.join(root, "docs/BENCHMARKS.md");
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(markdownPath, formatBenchmarkMarkdown(report), "utf8");
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
