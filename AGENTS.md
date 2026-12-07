# AGENTS.md — Agent Guide for Sancho

Guide for automated coding, review, and verification agents working in this repository.
Sancho is a **voice-first, offline-capable clinic intake platform** with deterministic
safety gates and offline-verifiable clinician approvals. It is an intake and workflow
system, not a diagnostic engine or medical device.

---

## Repository Map & When to Use What

| Path | Runtime | Purpose | When to Edit |
| :--- | :--- | :--- | :--- |
| `packages/core/` | TypeScript | Deterministic red-flag engine (`evaluateRedFlags`, `routeRedFlags`), schema validators (banning `diagnosis`/`assessment`/`plan`/`triage`/`urgency`), HL7 FHIR R4 bundle builder (`fhir.ts`) | Changing clinical intake schemas, red-flag routing states, or FHIR export rules |
| `packages/governance/` | TypeScript | Rule 14 policy gate (`trustedPublicKeys` pinning), BLAKE3 + Ed25519 seven-field `SignedReceipt` (`createReceipt`/`verifyReceipt`), structured DPDP redaction (`redactText`) | Changing receipt cryptography, approval trust anchors, or structured PII redaction patterns |
| `packages/cloud-adapters/` | TypeScript | Provider port adapters (storage, ASR/LLM interfaces) isolated behind explicit contracts | Adding or modifying external speech, storage, or KMS/CMEK integrations |
| `apps/api/` | TypeScript (Hono) | HTTP gateway (`/v1/cases`, `/v1/cases/:id/approve`, `/v1/cases/:id/receipt`, `/v1/scim/v2/Users`, `/v1/health`), Memory/JSON/SQLite/Postgres RLS stores, SCIM 2.0 & CMEK wiring | Modifying REST API endpoints, auth/RBAC, tenancy isolation, persistence, or startup checks |
| `apps/web/` | React + Vite PWA | Offline-first intake UI, clinician review queue, browser WebCrypto `/receipt` verifier (`ReceiptVerifier.tsx`), service worker precache | Changing patient/clinician workflows, localization, offline queue, or receipt verification UI |
| `services/dirgha-crew/` | Python (Google ADK) | `SequentialAgent` `root_agent` (`frontline_voice -> safety_supervisor -> privacy_redaction -> clinical_brief`), `before_tool_callback` Rule 14 gate (`governance_gate`), Python twins (`safety.py`, `fhir.py`, `policy.py`, `redact.py`) | Modifying multi-agent ADK orchestration, Python tool gating, or offline model-free eval runner |
| `evals/adk/` | JSON + Python | Adversarial & safety evaluation corpora (`redflags.json`, `fhir.json`, `injection.json`, `dpdp.json`, `privacy.json`, `refusals.json`) executed by `evals/adk/run.py` | Adding regression eval cases or checking ADK safety/redaction gates |
| `evaluation/` & `scripts/bench.mjs` | Node ESM | Deterministic quality harness (`evaluation/metrics.mjs`) and in-process latency benchmark (`scripts/bench.mjs` -> `evaluation/benchmarks.json`, `docs/BENCHMARKS.md`) | Measuring red-flag/DPDP harness metrics or system throughput/latency |

---

## Non-Negotiable Invariants

1. **Deterministic safety runs before any model call.**
   Red-flag evaluation (`evaluateRedFlags` / `routeRedFlags` and Python twin `safety.py`)
   is pure and synchronous with zero network I/O. Positive chest-pain or breathing flags
   must short-circuit directly to the emergency route (`tel:112`). Unreviewed phrase packs
   must return `unclear`, never `safe`.
2. **Every extracted fact traces to exact source words.**
   Brief compilation requires each AI-drafted claim to retain its original-language transcript
   quote alongside any translation. Never strip quotes or allow `diagnosis`, `assessment`,
   `plan`, `triage`, or `urgency` keys in clinical brief output schemas.
3. **Rule 14 and explicit key pinning.**
   Clinician approvals (`POST /v1/cases/:id/approve` and ADK `governance_gate`) must verify
   signatures against externally configured `trustedPublicKeys` (`CLINICIAN_TRUSTED_KEYS`),
   never trusting an unpinned key inside the payload. Unsigned or untrusted approvals fail
   closed with HTTP `403`.
4. **TypeScript ↔ Python twin parity.**
   Any change to `packages/core/src/redflags`, `packages/core/src/fhir.ts`,
   `packages/governance/src/policy.ts`, or `packages/governance/src/redact.ts` requires
   updating the corresponding module in `services/dirgha-crew/dirgha_crew/`, regenerating
   parity fixtures with `npm run governance:parity`, and passing both test suites.
5. **Fail-closed enterprise startup.**
   Standalone startup with `CASE_STORE=postgres` without Postgres configuration or
   `SANCHO_CMEK_ENABLED=true` without an external KMS wrapper must exit loudly instead of
   silently degrading to memory store or unencrypted storage.
6. **Zero real PHI or secrets in git.**
   All committed fixtures under `fixtures/` and `evaluation/` are strictly synthetic. Keep
   `.env`, real keys, and patient recordings untracked.
7. **Bundle budget & i18n parity.**
   Initial PWA route gzip size must stay below `200 KiB` (`npm run size`). Keep localized
   UI copy synchronized across configured locales and avoid hardcoded network URLs in core logic.

---

## Verification & Quality Gates

Run the full stack checks before committing or opening a pull request:

```bash
# 1. TypeScript typecheck, lint, workspace & integration tests
npm run typecheck
npm run lint
npm test

# 2. Production PWA build, size budget, license & security checks
npm run build
npm run size
npm run licences
npm run notices -- --check
npm run security-audit

# 3. End-to-end offline path, FHIR structural check & benchmarks
npm run demo:offline
node scripts/validate-fhir.mjs
npm run eval:metrics
npm run bench
npm run e2e

# 4. Python Google ADK crew tests & adversarial evals (inside Python 3.12+ venv)
python -m pytest services/dirgha-crew/tests -q
python evals/adk/run.py
```

### Container Verification

```bash
docker compose build
docker compose up -d
# Verify health and web UI on port 4000, then tear down:
docker compose down
```

---

## Autonomous Build-and-Verify Discipline (non-negotiable)

Agents build and prove work themselves. The founder is not a test runner,
a browser, or a fallback for work that code and tools can do.

1. **Synthetic/bot tests first, always.** Every behaviour change lands with
   synthetic tests (unit, property, Robolectric, emulator connected tests,
   offline demo, ADK evals) that fail before the fix and pass after it.
   Fixtures are synthetic only — never real PHI, recordings, or secrets.
2. **Verify with build tools, not opinions.** Run the gates above plus the
   platform proofs that apply (Gitea CI, GitHub KVM emulator, artifact
   hashes, `node scripts/finale-check.mjs`). A claim needs the command and
   its output behind it. If a check could not run, say so plainly, name the
   blocker, and name the next lever — never imply it passed.
3. **Research online when blocked.** Check official docs and issue trackers
   before inventing workarounds (e.g. sdkmanager proxy/TLS behaviour,
   emulator KVM/TCG requirements). Prefer proven upstream paths over heroic
   bypasses, and timebox exploratory detours: when a standard hosted path
   exists (e.g. KVM runners), use it instead of rebuilding it by hand.
4. **Do not escalate code-doable work to the founder.** Do not ask the
   founder to run commands, click through flows, or test-manually what a
   script, emulator, or CI job can do. The human loop is reserved for the
   genuinely human-only: credentials and keystore custody, legal/license
   acceptance, physical-device or live-voice presence, and
   publishing/submission/merge approval.
5. **Done means demo-ready without babysitting.** The offline path runs
   end-to-end with zero network (`demo:offline`, finale gate green),
   artifacts are hashed and verified, and all applicable CI tiers are
   green. "Should work" is not done; evidence is done.
