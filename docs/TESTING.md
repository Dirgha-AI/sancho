# Testing and measured numbers

Engineering evidence lives here, not in the README. Numbers below were
measured on this tree on 2026-12-14 (`npm run gates`); re-run to refresh.

- Initial route: **193.51 KiB** gzip (plain build; budget under 200 KiB;
  195.08 KiB for the e2e-mode build).
- Vitest: **2,553 passing** across workspaces (9 live-PostgreSQL tests skipped).
- Playwright e2e: **60/60 passing** in 9 spec files.

How to reproduce:

```bash
npm run gates   # typecheck -> lint -> guardrail-explorer -> test -> build -> size -> licences -> security-audit -> e2e
cat tests/results/gates.json    # every step must be "pass", none "not_run"
cat tests/results/unit.json     # unit counts
cat tests/results/e2e.json      # e2e counts
```

Bundle size comes from `scripts/size.mjs` (`npm run size`, needs a prior build).
Counts are evidence about the code, not proof of clinical safety.

Synthetic red-flag routing harness (no network; needs built `@sancho/core`):
`npm run eval-safety` (or `node scripts/eval-safety.mjs --json`). It reports
n, sensitivity/specificity over adjudicated synthetic positive/negative spoken
fixtures, and spoken-vs-tap routing; it is **not** clinical validation. See
[CLINICAL-REVIEW.md](CLINICAL-REVIEW.md).
