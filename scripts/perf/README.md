# scripts/perf - performance and evaluation harness

Baseline harness for the performance numbers this project may quote about
the web app: route load, voice turn latency, verifier throughput and the
bundle budget. Every number recorded from these files must carry its
command, date, commit and device - an uncited number is not evidence.

**No baseline has been recorded yet.** The "Measured baseline" fields in
the files below are empty on purpose; fill them from a run, never from
memory or from another machine.

## Files

| File | Measures | How to run |
| --- | --- | --- |
| `load-routes.js` | HTTP load on the four main PWA routes (k6) | `BASE_URL=... k6 run scripts/perf/load-routes.js` (needs k6) |
| `voice-turn-timer.md` | Press-to-first-audio latency of one voice turn, in ms | Manual protocol + console instrumentation (or a screen recording) |
| `verifier-throughput.md` | Evidence items/sec of the offline evidence-pack verifier | Node heredoc over the built `apps/api/dist` |
| `budget-gates.md` | Bundle-size budget gate (initial route, avatar chunks) | `npm run build && npm run size` |

## Route load test

`load-routes.js` ramps 0 -> 100 virtual users over 2 minutes, holds for
3 minutes, then ramps down, hitting `GET /`, `/intake`, `/clinician` and
`/research` against `BASE_URL` (default `http://localhost:4000`). Its
thresholds are p95 < 2 s and error rate < 1 %; k6 exits non-zero on a
breach.

k6 is not installed by this directory or by the repository. Install it on
the load-generator machine from the official k6 distribution (see
https://k6.io) - this worker deliberately did not install it. The script is
plain JavaScript and passes `node --check`, but only k6 can execute it.

## What these harnesses do not measure

- No live provider latency (speech-to-text, model, text-to-speech) unless a
  run is explicitly labelled with the provider path.
- No clinical accuracy, sensitivity/specificity or speech word-error rate.
- No capacity claim: a load number is one host, one build, one moment.
- The verifier number is a CPU microbenchmark, not a security claim.

## Rules

- Synthetic data only; never point these at a deployment holding real
  patient data.
- Record the median and the spread, not a single lucky run.
- Label the environment (device, browser, Node version, commit) with every
  number.
- Do not raise a budget or a threshold to make a failing run pass; fix the
  cause or write down why the budget changed.

## Related harness

`npm run load-baseline` at the repo root is a different harness: it loads
the API (`/v1/health`, `/v1/cases`, `/v1/chat` fixture) on an ephemeral
loopback server and compares against the SLO table in
`docs/ARCHITECTURE.md` section 8. This directory covers the PWA and the
verifier instead.
