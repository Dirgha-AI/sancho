# Sancho benchmarks

Generated: 2026-12-06T12:18:22.998Z by `npm run bench` (`scripts/bench.mjs`).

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
| Sign (createReceipt) | 847.6 | 0.854 | 1.718 | 6.996 | 1800 |
| Verify (verifyReceipt) | 788.2 | 0.977 | 2.498 | 4.587 | 1800 |

Ephemeral in-process keypair per run, discarded afterwards; no key material is recorded.

### Red-flag evaluation (@sancho/core)

| ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples | Cases cycled |
|---|---|---|---|---|---|
| 1538.8 | 0.387 | 1.192 | 3.890 | 9000 | 14 |

Uses the evaluation harness's synthetic reviewed copy of the bundled pack to exercise the deterministic logic; the production bundled pack remains machine_draft.

### DPDP redaction (@sancho/governance)

| ops/sec (median) | chars/sec | p50 ms | p95 ms | p99 ms | Samples |
|---|---|---|---|---|---|
| 26660.1 | 11943717.4 | 0.028 | 0.068 | 0.194 | 30000 |

Corpus: 448 chars with 10 planted structured identifiers. Pack review: machine_draft (structured identifiers only).

### Hono API (@sancho/api, in-process)

| ops/sec (median) | p50 ms | p95 ms | p99 ms | Samples | HTTP 200 |
|---|---|---|---|---|---|
| 4946.7 | 0.181 | 0.526 | 1.081 | 3000 | 3000/3000 |

`GET /v1/health` via `app.request` on the real `createApp({ demoMode: true })`; no socket is opened.

## Honest scope

- Synthetic fixtures and in-process host measurements only; numbers move between machines and runs. Treat `evaluation/benchmarks.json` as the record of the run that produced this file.
- Clinical sensitivity/specificity, ASR WER/CER, native-speaker review, and on-device latency/RAM: `not_collected_in_prototype`.
- Re-run with `npm run bench` after building `@sancho/core` and `@sancho/governance`.

