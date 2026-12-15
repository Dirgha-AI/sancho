# NNNN — <Title>

Status: proposed | accepted | rejected | superseded by NNNN | deprecated

Date: YYYY-MM-DD

## Context

<What forces this decision? Constraints, safety rules, existing code, who is
affected. Facts only; no advocacy. Link the issue, skill recipe or incident.>

## Decision

<One paragraph, active voice: "We will ...". Then numbered rules if the decision
has more than one part. Each numbered rule should be checkable.>

## Options considered

| Option | Licence / cost | Why not chosen |
|---|---|---|
| <option A> | <licence, effort, risk> | <reason> |
| <option B> | <licence, effort, risk> | <reason> |
| <chosen option> | <licence, effort, risk> | Chosen |

## Consequences

- Positive: <what gets better>
- Negative: <what gets worse, what is deferred>
- Neutral: <what changes shape but not quality>
- Follow-up: <work this decision creates, and where it is tracked>

## Licence check

| Field | Value |
|---|---|
| Repo | `<owner/name>` (or `n/a` for an in-repo decision) |
| SPDX | <Apache-2.0 / MIT / BSD-3-Clause / MPL-2.0 / PostgreSQL / GPL-3.0 / ...> |
| Checked | YYYY-MM-DD via `python3 scripts/licence_gate.py <owner/name>` |
| Mode | dependency | pattern only | external process |

No GPL, AGPL, SSPL or non-commercial licence in shipped code. Copyleft means
external process only, never vendored.

## Evidence

<What backs the decision: test output, benchmark numbers just measured, links,
API responses. Never claim a number you did not just measure. Quote commands
with their exact output.>

## Open questions

- <question> (owner: <who>, decides by: <when>)
