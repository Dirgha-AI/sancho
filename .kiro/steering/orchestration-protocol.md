---
inclusion: always
---
# Orchestration protocol

## Roles

- **Orchestrator:** the monitoring session. It owns `FINAL-PLAN.md`, `orchestration/TASKS.md`, `orchestration/tasks/`, `.kiro/agents`, `.kiro/hooks`, `.kiro/steering`, all merges and all decisions.
- **Workers:** `vc-builder` (Claude Sonnet 5.5), `vc-lite` (GPT-5.6 Luna), `vc-chore` (Claude Haiku 5.5), `vc-reviewer` (Claude Opus 5.5), `vc-researcher` (GPT-5.6 Luna). Each runs headless on one task.

## Worker rules

1. Read your task file, the spec it names, and only the files you need. Use search and targeted reads instead of loading large files.
2. Stay inside the allowed paths in the task file. The task file overrides general guidance on scope, including whether to commit.
3. Add or update tests with every behaviour change. Run the gates the task file lists.
4. Commit locally with a message that starts with the task ID, for example `WP05 3: add language registry`. Never push, add remotes, merge, rebase, deploy, publish or change git config.
5. Never read `.env` files or keys. Never use real patient data.
6. Add a `docs/licences.md` row for any new dependency in the same commit.
7. After two failed attempts at the same problem, stop and report `blocked` with the exact error.
8. Never start other agents (`kiro-cli`, `kirocrew`) and never call paid external APIs.

## Report

Write `orchestration/reports/<task-id>.md`, 60 lines or fewer:

- Status: done, blocked or partial
- Summary (three lines at most)
- Files changed
- Gates run (command and result)
- Kiro features used (spec and task IDs, hooks that fired)
- Risks and open questions
- Suggested next task
