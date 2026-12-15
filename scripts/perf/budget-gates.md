# Bundle-size budget gate

The web bundle has hard gzip budgets from `scripts/lib/size.mjs`:

| Budget | Limit | Source |
| --- | --- | --- |
| Initial route (entry JS + CSS, gzip) | 200 KiB | `INITIAL_ROUTE_LIMIT_BYTES` |
| Each chunk whose name contains "avatar" (gzip) | 30 KiB | `AVATAR_CHUNK_LIMIT_BYTES` |
| Voice chunk | reported, not capped | `VOICE_CHUNK_HINT` - it is lazy and must stay out of the initial route |

"KB" here means KiB (1024 bytes), per design D9.

**Measured baseline: not recorded yet.** Fill the table below from a run;
never copy a number from the README or a previous release without re-running.

## Command

```bash
npm run build   # must run first: size reads apps/web/dist/.vite/manifest.json
npm run size    # node scripts/size.mjs; exit code 1 on a breach
```

`npm run gates` runs the same step and records each step's result in
`tests/results/gates.json`.

## Reading the result

- `Initial route (gzip):` lists every first-load file and their total.
  Record the total.
- `Avatar chunk (gzip): ...` one line per avatar chunk. Record the largest.
- `Voice chunk (gzip, lazy): ...` informational only.
- `size ok` with exit 0 = pass. A line naming a file and its limit with
  exit 1 = fail; the fix is to shrink the bundle, not to raise the budget
  without a written reason.

## Recording table

| Date | Commit | Build mode | Initial route total (KiB gzip) | Largest avatar chunk (KiB) | Verdict | Delta vs baseline |
| --- | --- | --- | --- | --- | --- | --- |
| _(empty - measured baseline not recorded yet)_ | | | | | | |

Record the build mode: a plain build and the e2e-mode build
(`VITE_DEMO_MODE=true`, `VITE_DESIGN_GALLERY=true`) load different code and
are not comparable.
