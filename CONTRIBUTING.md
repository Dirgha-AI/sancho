# Contributing to Sancho

Thanks for considering a contribution. This project is maintained on a
best-effort, solo-maintainer basis, so small, well-tested pull requests are
invaluable. Please read this file before opening one.

## Ground rules (non-negotiable)

- **Synthetic data only.** Every fixture, screenshot, recording, transcript,
  and example in this repository must use invented, synthetic people and
  details. Never commit data derived from a real person.
- **No PHI, ever.** Do not submit protected health information or any real
  personal, clinical, or client-identifying information — in code, tests,
  issues, screenshots, logs, or commit messages. If you realise you have
  included such material anywhere, stop, do not push it further, and contact
  the maintainer privately (see `SECURITY.md`) instead of opening a PR.
- **No real secrets.** Demo/config keys in this repo are synthetic
  placeholders by design. Never commit a real credential, token, signing
  key, or `.env` file.
- **Claims discipline.** Do not put a number in the README, docs, changelog,
  release notes, or a PR description — test counts, accuracy scores, bundle
  sizes, timings, speedups — unless you measured it yourself by running the
  relevant command (test suite, `npm run size`, …) on the exact commit being proposed, and you record the
  command and date alongside it. Numbers copied from an older tree, a
  screenshot, or someone else's announcement are not evidence. If you did
  not run it, say so plainly ("not measured") rather than repeating a stale
  figure.

## Setup

You need:

- **Node 24** with its bundled **npm** (10 or newer). Check
  `node --version` and `npm --version`. The `engines` field in `package.json`
  is the floor for CI; if it ever differs from Node 24, follow the engines
  field and flag the drift in your PR.
- **Python 3.12** — only if you work on the crew service
  (`services/dirgha-crew`). The rest of the repo does not need Python.
- **Git.**

```bash
git clone <repository-url>
cd <repository-directory>
npm ci
git config core.hooksPath .githooks   # pre-commit secret scan (X20)
```

The hook runs `gitleaks protect --staged --redact` when gitleaks is on
`PATH`, with a grep fallback over the staged blobs. See
`docs/ops/automation.md`.

### Versioning — one release version

There is one release version: the root `package.json` `version` (the
`v0.2.2` line). The workspace packages (`@sancho/core`,
`@sancho/governance`, `@sancho/cloud-adapters`, `@sancho/api`,
`@sancho/web`) are private (`"private": true`, never published) and
carry the placeholder `0.0.0` — do not bump them separately or quote
them as release versions. When the root version changes, the systemd
unit `Description`, the README badges/measured line, and this note
move with it in the same change.

### Crew service (Python 3.12, optional)

```bash
python3.12 -m venv services/dirgha-crew/.venv
source services/dirgha-crew/.venv/bin/activate   # Windows: .venv\Scripts\Activate.ps1
python -m pip install -r services/dirgha-crew/requirements.txt
python -m pytest services/dirgha-crew/tests -q
```

The virtual environment is local tooling: never commit it.

## Gates

Run the gates before opening a PR, and again before requesting merge if the
branch has moved. From the repo root:

```bash
npm run gates                 # typecheck → lint → guardrail-explorer →
                              # test → build → size → licences →
                              # security-audit → e2e, then report
cat tests/results/gates.json  # every step must be "pass", none "not_run"
```

Useful individual steps (these are the scripts actually present in
`package.json`; run the ones relevant to your change, and the full `gates`
run for anything touching shared code):

```bash
npm run typecheck
npm run lint
npm run test
npm run build
npm run size                  # bundle-size budgets (needs a prior build)
npm run e2e
npm run demo:offline          # offline demo path, network refused
npm run licences              # every dependency must be registered
node scripts/notices.mjs --check   # THIRD_PARTY_NOTICES.md up to date?
node scripts/check-docs.mjs         # markdown links, stale versions, i18n parity
```

Notes:

- `npm run gates` stops at the first failing step. Fix that step; do not
  work around the harness.
- The notices check is **not** part of the local `npm run gates` (CI runs
  it in the `gates` job, X18). If your PR adds a dependency or a font,
  run `npm run licences`, regenerate notices with `npm run notices`,
  and confirm `node scripts/notices.mjs --check` passes.
- If a branch adds new gate scripts (for example a trace harness), run them
  too and say so in the PR. A command that does not exist on your branch is
  not a pass — do not report it as one.
- Heavy steps (full test/e2e suites) can take a while on a small machine.
  CI is the preferred place to run them; a local run is welcome evidence,
  not a requirement to exhaust your laptop.

## Pull request conventions

- Branch from `main`: `feat/<short-name>`, `fix/<short-name>`,
  `docs/<short-name>`, or `chore/<short-name>`.
- One concern per PR. Keep diffs small; do not reformat unrelated files.
- Write the PR description as: what changed, why, and how you verified it —
  list each gate command you ran with its result and the date. Link the
  issue it addresses, if any.
- New dependencies need a licence that is compatible with the project's
  Apache-2.0 licence, and must pass `npm run licences` plus the notices
  check above.
- Contributions are made under the project's Apache-2.0 licence (see
  `LICENSE`).
- Expect review to be asynchronous and best-effort (see `SUPPORT.md`).
  A polite ping after a week is fine; repeated pings are not.

## Reporting bugs and asking questions

- Bugs: use the bug issue template. Synthetic reproduction only — no real
  people, records, or credentials in reports, ever.
- Questions and ideas: see `SUPPORT.md` for where to ask.
- Security problems: **do not** open a public issue. Follow `SECURITY.md`.
