# 0001 — Governance boundary and the approval trust anchor

Date: 1 December 2026
Status: accepted

## Context

T1.1–T1.3 call for `packages/governance` (receipts, the Rule 14 evaluator, Arniko
redaction) while `hackathon-win-plan.md` and `FINDINGS.md` fix the crew as **Python
ADK on Gemini Enterprise Agent Runtime**. The two documents disagree on the crew's
language, and the task brief (`AGENT_TASK_sancho_enterprise.md`) still says
"TypeScript end to end".

## Decision

- **The crew is Python ADK.** `hackathon-win-plan.md` closes the question ("Closed:
  Python ADK on Agent Runtime") and `FINDINGS.md` gives the rationale: `adk deploy`
  and `adk eval` are Python-only in documented form, and Agent Engine is Python-only.
- **Governance is TypeScript**, in `packages/governance`, per T1.1/T1.2. The Python
  crew reaches it through the MCP tool server (`lokahi`, `arniko`) rather than by
  importing it, so the safety-critical rules stay in one place and one language.
- **Nothing in `packages/governance` performs I/O or reads a key.** It is pure and
  synchronous so it can run before any model, network call, or cloud credential.

## The trust anchor (a real finding)

A first version trusted the Ed25519 key embedded in an approval envelope. A test in
`packages/governance/test/policy.test.ts` showed that this accepts a **self-signed**
approval: anyone can mint an envelope with their own key and it verifies. Rule 14 is
therefore enforced against an explicit `trustedPublicKeys` list. An approval with no
trusted key, or a key not on the list, is refused. This is the difference between
"this envelope is internally consistent" and "a clinician produced it".

## Honest scope

- Arniko redaction covers **structured identifiers only** (Aadhaar, PAN, phone,
  e-mail). Free-text names and addresses need the Arniko gazetteer and are not
  attempted. The pack reports `machine_draft` and must not be presented as reviewed.
- The receipt envelope carries its public key for convenient offline verification.
  A real deployment pins the key and checks the embedded one against the pin, which
  is exactly what `trustedPublicKeys` does at authorisation time.
