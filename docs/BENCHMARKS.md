# Sancho benchmarks

Generated: 2026-12-06T15:43:11.471Z by `npm run bench` (`scripts/bench.mjs`).

These are live in-process system measurements from the host that ran the
bench. They are not clinical accuracy claims. Real-patient accuracy and
ASR WER/CER are `not_collected_in_prototype`. On-device latency/RAM are
also `not_collected_in_prototype`.

## Environment

- Node: v24.12.0
- Platform: win32 (x64)
- CPU: Intel(R) Core(TM) i5-4200U CPU @ 1.60GHz x4 logical cores
- Total memory: 8122 MB

## Method

- No network calls: every measurement runs in-process on this host.
- Each section warms up (50 iterations), then runs 3 rounds.
- ops/sec is the median of the per-round ops/sec values; the per-round values are in `evaluation/benchmarks.json`.
- Latency percentiles (p50/p95/p99) are nearest-rank over all pooled per-call samples.
- Per-call timing uses `performance.now()`; very fast operations include timer overhead.
- The Hono API is exercised sequentially (concurrency 1) through `app.request`, with no listening socket.

## Results

### Ed25519 receipts (@sancho/governance)

| Operation | ops/sec (median of rounds) | p50 ms | p95 ms | p99 ms | Samples |
|---|---|---|---|---|---|
| Sign (createReceipt) | 1766.3 | 0.445 | 0.920 | 1.164 | 1800 |
| Verify (verifyReceipt) | 2303.4 | 0.408 | 0.508 | 0.754 | 1800 |

Ephemeral in-process keypair per run, discarded afterwards; no key material is recorded.

### Red-flag evaluation (@sancho/core)

| ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples | Cases cycled |
|---|---|---|---|---|---|
| 4367.8 | 0.190 | 0.397 | 0.593 | 9000 | 14 |

Uses the evaluation harness's synthetic reviewed copy of the bundled pack to exercise the deterministic logic; the production bundled pack remains machine_draft.

### DPDP redaction (@sancho/governance)

| ops/sec (median) | chars/sec | p50 ms | p95 ms | p99 ms | Samples |
|---|---|---|---|---|---|
| 55534.3 | 24879351.8 | 0.016 | 0.020 | 0.031 | 30000 |

Corpus: 448 chars with 10 planted structured identifiers. Pack review: machine_draft (structured identifiers only).

### Hono API (@sancho/api, in-process)

| ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples | HTTP 200 |
|---|---|---|---|---|---|
| 8056.3 | 0.110 | 0.269 | 0.485 | 3000 | 3000/3000 |

`GET /v1/health` via `app.request` on the real `createApp({ demoMode: true })`; no socket is opened.

### LOKAHI WASM Rule 14 & red-flag gate (@sancho/governance)

| Operation | ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples |
|---|---|---|---|---|---|
| Rule 14 classify (classifyToolWithWasm) | 283560.0 | 0.002 | 0.005 | 0.011 | 30000 |
| Red-flag gate (screenRedFlagWithWasm) | 1454122.4 | 0.000 | 0.001 | 0.001 | 30000 |

Executed in-process on compiled Rust `wasm32-unknown-unknown` (`packages/governance/wasm/lokahi_gate.wasm`).

## Honest scope

- Synthetic fixtures and in-process host measurements only; numbers move between machines and runs. Treat `evaluation/benchmarks.json` as the record of the run that produced this file.
- Clinical sensitivity/specificity, ASR WER/CER, native-speaker review, and on-device latency/RAM: `not_collected_in_prototype`.
- Re-run with `npm run bench` after building `@sancho/core` and `@sancho/governance`.

