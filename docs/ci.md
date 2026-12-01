# CI

The suite runs on a self-hosted **Gitea + Actions runner** on `dirgha-server`, not on
GitHub (GitHub Actions minutes are exhausted on this account).

## Where it runs

| Piece | Value |
| :--- | :--- |
| Gitea | `http://127.0.0.1:3030` (loopback only), `DEFAULT_PRIVATE = private` |
| Runner | `local-sancho-runner`, **host mode**, labels `ubuntu-latest:host`, `self-hosted:host` |
| Host toolchain | Node 22 (CI installs 24 via `actions/setup-node`), Python 3.12, docker |
| Workflow | `.gitea/workflows/ci.yml` (Gitea reads this path; GitHub does not, so GitHub Actions minutes are not spent) |

Two jobs run on every push and pull request:

- **gates** — `npm ci`, typecheck, lint, `npm test`, build, size, licences, notices,
  security-audit.
- **crew** — installs `services/dirgha-crew/requirements.txt`, runs the Python pytest
  suite (Rule 14 / Arniko parity, tool boundary, evals) and prints the eval report
  (`evals/adk/run.py`).
- **e2e** — installs Chromium and runs the Playwright browser gate.

All Playwright tests pass; nothing is skipped. (`[R2.3]`, the offline capture that was
not re-posted after reconnect, was a real bug and is fixed — the upload carried a
client `intake_started` audit event that the API rejects, so it is now stripped on
upload. See `research/PREP_STATUS.md`.)

## Pushing

`git push gitea <branch>` triggers a run. The `gitea` remote points at loopback, so it
is only reachable through a tunnel while working off-server:

```bash
ssh -N -L 3030:127.0.0.1:3030 dirgha-server &   # then
git push gitea feat/import-voice-lane
```

The remote uses a **repo-scoped bot account** (`sancho-ci`, Gitea user type *Bot*)
with a `write:repository` token, granted write on `sancho-enterprise` only. It cannot
read or write any other repository. Revoke it in Gitea under the bot's Settings →
Applications, or delete the bot user.

## Running the suite without Gitea

The same commands work on the host directly:

```bash
npm ci && npm run typecheck && npm test && npm run build && npm run size
npm run licences && npm run notices -- --check && npm run security-audit

python3 -m venv .venv && . .venv/bin/activate
pip install -r services/dirgha-crew/requirements.txt
python -m pytest services/dirgha-crew/tests -q
```

## Notes on the machine

`npm test` on a small laptop thrashes memory, so each workspace caps vitest at two
workers unless `CI` is set (`maxWorkers: process.env.CI ? undefined : 2`) and raises
the per-test timeout to 30 s. On the CI host the cap is lifted.
