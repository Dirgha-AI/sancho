# 0001 — Governance boundary and the approval trust anchor

Status: accepted

## Context

Sancho spans two runtimes: a TypeScript web/API monorepo (`packages/core`,
`packages/governance`, `apps/api`, `apps/web`) and a Python agent workflow
(`services/dirgha-crew` using Google ADK). Both runtimes enforce clinical red-flag
triage, structured identifier redaction, and approval verification. Splitting the
rules arbitrarily across languages risks safety drift.

## Decision

1. **Governance source of truth stays in TypeScript (`packages/governance`)** and
   **core clinical rules stay in TypeScript (`packages/core`)**. Both modules are
   pure and synchronous: they perform no network I/O and read no environment secrets,
   allowing execution before any language model or network call.
2. **Python ADK (`services/dirgha-crew`) enforces twin evaluators** (`safety.py`,
   `fhir.py`, `policy.py`, `redact.py`) kept bit-consistent with the TypeScript
   implementations through generated parity corpora (`npm run governance:parity`)
   and verified by `pytest` in CI.
3. **Every ADK tool invocation passes `governance_gate`**, a `before_tool_callback`
   enforcing Rule 14 plus a direct call-through wrapper inside `tools.py`.

## The trust anchor

Early receipt prototypes embedded an Ed25519 public key inside the approval
envelope and verified the envelope against its own key. That accepted self-signed
approvals. Rule 14 and the approval API therefore validate clinician signatures
against an explicit `trustedPublicKeys` registry configured outside the request
payload (`CLINICIAN_TRUSTED_KEYS`). Any unknown key, missing key, or unpinned
signature fails closed with HTTP `403`.

## Scope and boundaries

- Identifier redaction covers structured identifiers (Aadhaar, PAN, phone,
  e-mail). Free-text person names and street addresses remain out of scope for the
  structured regex pack and are labelled `machine_draft`.
- Signed approval receipts embed the public key for self-contained offline
  verification via WebCrypto, while production server verification pins keys
  through `trustedPublicKeys`.
