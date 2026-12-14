# Host automation, queue lock, and secret backstop (X20)

This page is the in-repo operator summary for the unattended Sancho
consolidation workers on the live host. The verbatim automation prompts
(names, triggers, targets, models) are versioned in the appendix of the
host queue file `/root/SANCHO-AUTONOMOUS-QUEUE-2026-12-13.md`, which the
daily backup now carries (see the automation scope in
[backup.md](backup.md)). Automation ids change when a definition is
recreated; names are the stable identity.

## Automations

| Name | Trigger | Action | Model / target |
|---|---|---|---|
| `sancho-autonomous-queue-10m` | every 10 minutes | prompt: execute exactly one `TODO`/`RETRY` queue item under the queue lock | subagent `general`, `openrouter/meta/muse-ember-1.1:free` |
| `sancho-heartbeat-5m` | every 5 minutes | prompt: health/lock check, then exactly one queue item when unlocked (never duplicates the 10-minute worker) | subagent `general`, `openrouter/meta/muse-ember-1.1:free` |
| `sancho-health-watchdog` | every 5 minutes | shell: restart `sancho` after repeated local health failures | no model |

Kill switch: pause `sancho-autonomous-queue-10m` and `sancho-heartbeat-5m`
(leaving the shell watchdog running). Nothing unattended resumes work
until they are resumed deliberately.

## Queue lock: flock + PID + heartbeat

`scripts/queue-lock.sh` replaces the bare `mkdir` lock. A detached holder
process owns an `flock` on `/run/sancho-queue.lock.flock` for the whole
run and writes `owner.pid`, `started`, `heartbeat`, and a per-acquire
`token` inside `/run/sancho-queue.lock/` (the `started` file keeps the
pre-X20 heartbeat check working during transition).

```sh
cd /root/sancho-final
scripts/queue-lock.sh acquire    # exit 0 = held; 75 = locked (stop, do no work)
scripts/queue-lock.sh heartbeat  # touch before each long step (gates, CI poll)
scripts/queue-lock.sh release    # always, on success, failure, or blocked
scripts/queue-lock.sh status     # state/pid/started/heartbeat age
```

A heartbeat older than 30 minutes is stale: the holder exits by itself
when a worker dies without releasing, and `acquire` may reclaim a vanished
holder's leftover directory. A fresh pre-X20 `mkdir`-only lock directory
is honoured as locked while fresh, so old and new workers never overlap
during the switch.

## CI-green gate before DONE

No queue item is marked `DONE` on a local pass alone. After the branch
push/PR checks (`gates`, `e2e`, `crew`) pass and the PR merges, poll
`gh run list --commit <merge-sha> --workflow gates.yml` until the Gates
run for that exact commit succeeds. One retry is allowed: rerun the
failed jobs once (`gh run rerun <id> --failed`) and re-poll once after
5 minutes. Anything else is `BLOCKED` with the exact failing command and
run identifier in the queue Notes — never a silent retry loop.

## Pre-commit secret backstop

`.githooks/pre-commit` scans staged changes with `gitleaks protect
--staged --redact` when gitleaks is on `PATH`, and falls back to the same
rule families as `scripts/security-audit.mjs` (grep over the staged blob,
file + rule names only, matched content never printed). Scanner errors
fail closed. Enable it once per clone — committing secrets is never the
way to find out a hook was off:

```sh
git config core.hooksPath .githooks
```

The hook tests (`scripts/test/githooks.test.mjs`) prove the block on a
synthetic fixture built at runtime in a temp repo; no credential-shaped
literal is tracked, and fixtures never enter this tree.
