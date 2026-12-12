<!-- Hero banner slot: add your generated 16:9 banner image here, e.g. <p align="center"><img src="assets/sancho-banner.png" alt="Sancho — Voice-First Clinical Intake" width="100%" /></p> -->

<h1 align="center">Sancho × Dirgha</h1>

<p align="center"><strong>Multilingual Healthcare Intake · Fail-Closed Clinical Safety &amp; Cryptographic Governance</strong></p>

> **Half of healthcare intake assumes you can type English fast. Many people can't - so Sancho listens in their language instead.**
>
> 1. **Speak or tap** — answer short questions in your language, by voice or big buttons, even offline.
> 2. **A clinician checks your exact words** — nothing is diagnosed by the computer; unclear answers are flagged for a clinician, not smoothed away.
> 3. **Only their approval creates a reminder or prescription** — no clinician approval, no instruction.
>
> Honest scope in one line: Sancho is a prototype running on synthetic (invented) data, not a medical device. The spoken phrase packs are machine drafts not yet reviewed by native speakers, and the research brief shown is a recorded synthetic example (labelled REPLAY) — not live research.

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache 2.0"></a>
  <img src="https://img.shields.io/badge/Runtime-Node_24_%2B_Python_3.12-green.svg" alt="Runtime: Node 24 + Python 3.12">
  <img src="https://img.shields.io/badge/Agents-Google_ADK_SequentialAgent-orange.svg" alt="Google ADK SequentialAgent">
  <img src="https://img.shields.io/badge/Receipts-Ed25519_%2B_BLAKE3-teal.svg" alt="Ed25519 + BLAKE3">
</p>

### For developers

<p align="center">
  <strong>Sancho × Dirgha is a voice-first, offline-capable multilingual healthcare intake platform that screens emergency red flags deterministically before any AI model runs, governs every AI/tool step with the LOKAHI Rule 14 policy gate and Arniko DPDP redaction, ties every translated summary to the patient's exact words, and seals clinician approvals in offline-verifiable BLAKE3 + Ed25519 receipts.</strong>
</p>

<p align="center">
  Built for outpatient clinics where patients may not read forms and Wi-Fi cannot be trusted.<br/>
  Adapters/config for <strong>Wispr Flow / Sarvam / Gemini</strong> (live calls require credentials - see Honest scope) · <strong>Google ADK + MCP/HTTP</strong> · <strong>Capacitor 8 Android</strong> · <strong>HL7 FHIR R4</strong> · <strong>SCIM 2.0</strong> · <strong>PostgreSQL RLS</strong> · <strong>Offline PWAs</strong> · <strong>Docker / Cloud Run</strong>
</p>

---

## Personalised medical research plan

Sancho turns a person's own case into a question they can actually research, while a clinician keeps the pen. The research plan lives at `/research` and has four steps on one screen:

| Step | Status | What happens |
| :--- | :--- | :--- |
| 1. Separate research consent | **LIVE** | Its own consent, default **OFF**, in plain language. While it is off, the guardrail refuses `create_research_brief` and the refusal is shown on screen. |
| 2. Snapshot preview — what would leave this device | **LIVE** | Pseudonym-style case reference (`case_<short>`), age band or "not recorded", scrubbed symptom/medicine lists, and the question in the patient's words — next to an explicit OFF list: name, phone, email and IDs never leave this device. |
| 3. Research brief with citations, gaps and clinician questions | **REPLAY** | A recorded synthetic example, labelled on screen. Its papers are invented (`synthetic-t2d-001`, …) and marked synthetic; no real literature is claimed. Footer: "Research synthesis - non-diagnostic, requires clinician verification", with `diagnostic: false · prescription: false · clinicalAuthority: false · synthetic: true`. |
| 4. Spoken summary | **LIVE where the device allows** | "Hear the summary" uses the app's device text-to-speech path; where no speech voices exist the button is disabled with that reason shown, never faked. |

### AI guardrails

Rules decide urgency, the model drafts, and the clinician decides. Actions are decided by a deterministic pre-action guard (`packages/governance/src/guardrail.ts`) — wired into the research plan today and exported for consult/crew actions: postures are ordered `allow < clamp < clinician_review < refuse`, and detector signals feed a monotone bridge — `tighten(posture, signal)` — that can only raise the restriction, never lower it. Low or missing speech confidence, a machine-draft pack, a model draft or a photo candidate therefore abstain to a clinician instead of proceeding, and a model draft can never create a reminder or brief on its own. `node scripts/guardrail-explorer.mjs` demonstrates the failure this prevents: under an unsafe policy (model draft, no consent) the explorer prints the shortest bad path to a created reminder; under the repaired policy it reports a bounded pass over all 240 states. See [`docs/GUARDRAILS.md`](docs/GUARDRAILS.md).

---

## Why Sancho × Dirgha?

Hospital portals and paper intake forms assume literacy, fast connectivity, and spare nursing staff at the front desk. Language models bolted onto clinical chat create the opposite risk: hallucinated diagnoses, silent emergency misses, and unverified records. Sancho × Dirgha replaces open-ended AI chat with strict, fail-closed boundaries:

1. **Deterministic emergency triage before any AI.** Chest-pain and breathing red flags execute in pure, zero-I/O synchronous code (`@sancho/core` and the Python twin `dirgha_crew/safety.py`) before any model call—routing urgent cases straight to `tel:112`. All bundled phrase packs are `machine_draft`; every spoken case fails closed as `unclear`, never `safe`, until clinical review promotes a pack.
2. **LOKAHI Rust/WASM Rule 14 policy gate.** The compiled `packages/governance/wasm/lokahi_gate.wasm` (`wasm32-unknown-unknown`, 16,581 bytes ≈ 16.6 KB) is loaded browser/Node-safely via `@sancho/governance/lokahi-wasm` and mirrored in Python in the ADK crew's `before_tool_callback` `governance_gate`. Post-W8 measured Rule 14 classify: `283,560.0 ops/s`, p50 `0.002 ms` (see Benchmarks below).
3. **Arniko structured DPDP redaction.** `packages/governance/src/redact.ts` and Python `redact.py` scrub Aadhaar, PAN, phone, and e-mail before cloud dispatch or logging.
4. **Quote-anchored clinician briefs (no diagnosis).** Every drafted item stays labelled *AI-drafted*, displays the original spoken transcript beside any translation, keeps unconfirmed items flagged (including medicine-strip OCR candidates), and rejects `diagnosis`, `assessment`, `plan`, `triage`, and `urgency` at schema validation.
5. **Human sign-off with cryptographic proof.** `POST /v1/cases/:id/approve` verifies the clinician's signature against pinned `trustedPublicKeys` (`403` fail-closed otherwise), automatically seals a seven-field BLAKE3 + Ed25519 receipt across Memory/JSON/SQLite/Postgres stores, and lets any browser verify or detect a 1-byte tamper offline via WebCrypto at `/receipt`.
6. **Governed Gemini + Google ADK + MCP/HTTP bridge.** A direct Gemini adapter (`apps/api/src/providers/gemini.ts`, `PROVIDER_MODE=gemini`, `GEMINI_API_KEY` via the `x-goog-api-key` header only, `gemini-2.5-flash` extract/OCR/chat) sits alongside the four-agent ADK crew; the Node gateway bridges to the crew sidecar via `POST /v1/crew/run` behind `DIRGHA_CREW_URL`, rate limiting, tenant auth, and `requireCloudConsent`.
7. **Enterprise-oriented tenancy & interoperability controls.** Includes SCIM 2.0 user provisioning (`/v1/scim/v2/Users`), Envelope KMS/CMEK abstractions with fail-closed startup guards, PostgreSQL row-level security (`PostgresRlsCaseStore`), HL7 FHIR R4 document Bundle export (with `MedicationRequest` gated on clinician approval), and Docker / Cloud Run deployment config; production identity provider, managed KMS and external validation remain deployment prerequisites.

---

## Capabilities & Scope

| Surface | Status in Repository | Package / Entrypoint |
| :--- | :--- | :--- |
| **Voice + Tap PWA & Android Native Shell** | Offline-first React PWA (`apps/web/`, initial route gzip budget `< 200 KiB`; all bundled phrase packs `machine_draft`), service-worker precache, on-device queue, separate mic/camera/cloud consent toggles, visual card fallback; Capacitor 8 Android shell (`@capacitor/android 8.6.2`, Kotlin `SanchoAlarms`, `SanchoAudio`, `SanchoVault`) | `apps/web/` |
| **Deterministic Red-Flag Triage Before Any AI** | Pure zero-I/O code in TypeScript and Python; chest-pain/breathing flags route straight to `tel:112`; every bundled phrase pack is `machine_draft`, so spoken cases fail closed to `unclear` | `packages/core/src/redflags/`, `dirgha_crew/safety.py` |
| **LOKAHI Rust/WASM Rule 14 Gate** | Compiled `lokahi_gate.wasm` (`wasm32-unknown-unknown`, 16,581 bytes) via `@sancho/governance/lokahi-wasm`; mirrored by the Python `before_tool_callback` gate | `packages/governance/src/lokahi-wasm.ts`, `crates/lokahi-wasm/` |
| **Arniko Structured DPDP Redaction** | Aadhaar, PAN, phone, and e-mail scrubbing before cloud dispatch/logs | `packages/governance/src/redact.ts`, `dirgha_crew/redact.py` |
| **Gemini Adapter + Google ADK Crew + MCP/HTTP Bridge** | Direct Gemini adapter (`PROVIDER_MODE=gemini`, `x-goog-api-key` header, `gemini-2.5-flash`); 4-agent `SequentialAgent` (`frontline_voice -> safety_supervisor -> privacy_redaction -> clinical_brief`); MCP stdio server and HTTP sidecar (`GET /health`, `POST /v1/crew/run`, `POST /v1/tools/call`) bridged from the gateway behind `DIRGHA_CREW_URL` + rate limit + tenant auth + `requireCloudConsent` | `apps/api/src/providers/gemini.ts`, `apps/api/src/routes/crew.ts`, `services/dirgha-crew/` |
| **Hono API + Approval Receipts + HL7 FHIR R4** | Tenant RBAC, pinned-key Ed25519 approval gate (`403` fail-closed), automatic 7-field BLAKE3 + Ed25519 receipt issuance, offline browser `/receipt` verifier, FHIR R4 Bundle with `MedicationRequest` gated on approval, Memory/JSON/SQLite/Postgres RLS stores | `apps/api/`, `packages/governance/`, `packages/core/src/fhir.ts` |
| **Enterprise, Container & Cloud Run** | SCIM 2.0 (`org_admin`), CMEK envelope helper, Postgres RLS, fail-closed startup guards; `docker-compose.yml`, `services/dirgha-crew/Dockerfile`, `deploy/cloudrun-sancho.yaml` | [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md) |
| **ASR & Live LLM Providers** | Pluggable `AsrProvider` + model configuration; tests and demos default to deterministic offline fixtures (`DEMO_MODE=true`) | `packages/cloud-adapters/`, `apps/api/src/providers/` |

> **Honest scope:** Repository fixtures, speaker audio stubs, and demo keys are **synthetic** (`synthetic: true`, zero real patient data); CI demos run offline on fixtures. Live Gemini/ASR calls require configured `GEMINI_API_KEY`/ASR credentials (server-secret only). Clinical sensitivity/specificity on real clinic populations, real-world ASR WER/CER, native-speaker review of the bundled phrase packs (all currently `machine_draft`: `en`, `hi`, `hi-Latn`, `ta`, `ar`, `fr`, `es`), live voice clinical validation, and third-party HAPI FHIR server validation require clinical pilot deployment with reviewed phrase packs and configured provider credentials. Container/Cloud Run manifests are ready config in-repo — not a claim of a live public deployment.

---

## Quickstart

### Option A — Zero-network CLI demo (Node 24+)

```bash
npm ci
npm run demo:offline
```

Runs intake creation, deterministic red-flag triage, quote-anchored brief compilation, server-issued Ed25519 receipt signing (`POST /v1/cases/:id/approve` -> `GET /v1/cases/:id/receipt`), and a 1-byte tamper failure check with all outbound network requests blocked (`0` external calls).

### Option B — Full Docker stack

```bash
docker compose up --build
```

Builds and serves the API gateway + React PWA on `http://localhost:4000` with synthetic fixtures and zero API keys required (check `/v1/health` and `/receipt`).

### Option C — Google ADK Python crew & evals (Python 3.12+)

```bash
python -m venv .venv
# Linux/macOS: source .venv/bin/activate  |  Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r services/dirgha-crew/requirements.txt
python -m pytest services/dirgha-crew/tests -q
python evals/adk/run.py
```

### Option D — Dirgha crew HTTP/MCP bridge (Python 3.12+)

```bash
python -m dirgha_crew.http_server   # GET /health · POST /v1/crew/run · POST /v1/tools/call (port 8100 by default)
python -m dirgha_crew.mcp_server    # MCP JSON-RPC 2.0 over stdio (tools/call routed through the Rule 14 gate)
```

The Node gateway reaches the HTTP sidecar via `POST /v1/crew/run` when `DIRGHA_CREW_URL` is configured (rate-limited, tenant-authenticated, consent-checked; fails closed with `provider_unconfigured` when unset). The crew also ships as a container (`services/dirgha-crew/Dockerfile`, exposed port `8100`) deployable alongside the gateway on Cloud Run (`deploy/cloudrun-sancho.yaml`) or Docker/Kubernetes with no topology change.

---

## Technical Architecture & Diagrams

### End-to-End Intake, Governance & Receipt Pipeline

<p align="center">
  <img src="docs/assets/sancho-architecture.svg" alt="Sancho × Dirgha safety architecture from voice intake through LOKAHI WASM, Gemini + Google ADK + MCP, to offline BLAKE3 + Ed25519 receipt and HL7 FHIR R4" width="100%" />
</p>

### Hard Safety & Privacy Boundaries

<p align="center">
  <img src="docs/assets/sancho-boundaries.svg" alt="Sancho × Dirgha boundaries: patient consent and Capacitor 8 device, LOKAHI WASM deterministic core safety, and governed Gemini/ADK/MCP plus Cloud Run / Docker hospital IT" width="100%" />
</p>

<details>
<summary>Text flowchart &amp; safety state definitions (Mermaid)</summary>

```mermaid
flowchart LR
    P["Patient (Voice / Tap UI)<br/>Capacitor 8 Android shell"] --> UI["React PWA<br/>Offline queue · separate mic/camera/cloud consent"]
    UI --> RF["Deterministic Red Flags<br/>@sancho/core + safety.py (0 I/O)"]
    RF -->|"Chest pain / breathing flag"| E["Emergency Route<br/>tel:112 · Short-circuit"]
    RF -->|"Clear / unclear -> queue"| GW["Hono API Gateway<br/>RBAC · SCIM · RLS · POST /v1/crew/run bridge"]
    GW --> GEM["Gemini Adapter<br/>gemini-2.5-flash · x-goog-api-key"]
    GW --> ADK["Google ADK SequentialAgent<br/>voice -> safety -> redact -> brief<br/>MCP / HTTP sidecar"]
    ADK -->|"before_tool_callback"| R14["LOKAHI WASM Rule 14 Gate + Arniko DPDP<br/>@sancho/governance/lokahi-wasm"]
    R14 --> BR["Clinician Brief + HL7 FHIR R4<br/>Quote-anchored · No diagnosis keys"]
    BR --> CL["Clinician Sign-off<br/>Pinned trustedPublicKeys"]
    CL -->|"403 if unsigned/untrusted"| GW
    CL -->|"200 Valid signature"| RC["7-Field SignedReceipt<br/>BLAKE3 + Ed25519"]
    RC --> VF["Browser /receipt Verifier<br/>Offline WebCrypto Check"]
```

```mermaid
stateDiagram-v2
    [*] --> ScreenInput: Intake transcript + screening answers
    ScreenInput --> Emergency112: Any red-flag match (bypass model)
    ScreenInput --> UnclearReview: Pack is machine_draft OR ambiguous phrase
    ScreenInput --> StandardQueue: Reviewed pack AND negative flags
    Emergency112 --> [*]: Immediate tel:112 notice (no brief generated)
    UnclearReview --> ClinicianQueue: Escalate with source quotes intact
    StandardQueue --> ClinicianQueue: Draft quote-anchored brief
    ClinicianQueue --> ReceiptSealed: Pinned clinician Ed25519 approval (HTTP 200)
    ClinicianQueue --> Refused403: Missing or untrusted key (HTTP 403, nothing stored)
```

</details>

---

## Measured Benchmarks & Quality Gates

System latency and throughput measured in-process (`npm run bench`, generated `2026-12-06T15:43:11.471Z` on win32/x64, Node `v24.12.0`; recorded in [`evaluation/benchmarks.json`](evaluation/benchmarks.json) and [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md), `0` network calls, `synthetic: true` fixtures). Historical run: recorded 2026-12-06 on win32/x64 (Node v24.12.0, i5-4200U, 8122 MB) and not re-measured on the 2026-12-12 final tree; treat these figures as a dated host record, not a final-tree measurement. Re-run `npm run bench` to refresh. These are host system measurements, not clinical accuracy claims:

| Subsystem | Throughput (median) | p50 Latency | p95 Latency | Samples |
| :--- | :--- | :--- | :--- | :--- |
| **Ed25519 Receipt Sign (`@sancho/governance`)** | `1,766.3 ops/s` | `0.445 ms` | `0.920 ms` | `1,800` |
| **Ed25519 Receipt Verify (`@sancho/governance`)** | `2,303.4 ops/s` | `0.408 ms` | `0.508 ms` | `1,800` |
| **Deterministic Red-Flag Screen (`@sancho/core`)** | `4,367.8 ops/s` | `0.190 ms` | `0.397 ms` | `9,000` |
| **Structured DPDP Redaction (`@sancho/governance`)** | `55,534.3 ops/s` (`24,879,351.8 chars/s`) | `0.016 ms` | `0.020 ms` | `30,000` |
| **API Health Endpoint (`@sancho/api`)** | `8,056.3 ops/s` | `0.110 ms` | `0.269 ms` | `3,000` |
| **LOKAHI WASM Rule 14 Classify (`classifyToolWithWasm`)** | `283,560.0 ops/s` | `0.002 ms` | `0.005 ms` | `30,000` |
| **LOKAHI WASM Red-Flag Gate (`screenRedFlagWithWasm`)** | `1,454,122.4 ops/s` | `0.000 ms` | `0.001 ms` | `30,000` |

LOKAHI numbers above are the exact `lokahiWasm` section from `evaluation/benchmarks.json` / [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) (compiled Rust `wasm32-unknown-unknown`, `packages/governance/wasm/lokahi_gate.wasm`). Real-patient accuracy, ASR WER/CER, and on-device latency/RAM remain `not_collected_in_prototype`.

### Verification Commands

```bash
npm run typecheck && npm run lint && npm test
npm run build && npm run size && npm run licences && npm run notices -- --check && npm run security-audit
npm run eval:metrics && npm run bench
npm run e2e
```

**Final-tree measurements (2026-12-12):** 875 unit tests (832 baseline + 43 new), e2e 54/54, initial-route size 186.60 KiB (< 200 KiB budget), Android APK 6,283,662 bytes (`org.dirgha.sancho`, targetSdk 36, sha256 `f44c42674ed4...`); guardrail explorer bounded pass over 240 states; spoken packs remain `machine_draft`; research brief remains a labelled replay.

---

## Documentation Index

- [`AGENTS.md`](AGENTS.md) — Coding-agent guide: module ownership, when to use what, safety invariants, and gates
- [`SUBMISSION.md`](SUBMISSION.md) — Executive project summary, architecture walkthrough, and scope disclosures
- [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md) — RBAC, SCIM 2.0, CMEK, Postgres RLS, DPDP, and deployment controls
- [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) — In-process cryptography, redaction, and API latency benchmarks
- [`docs/GUARDRAILS.md`](docs/GUARDRAILS.md) — Detective/Guard/Bridge guardrail design, hard rules, tradeoff table, and what is not claimed
- [`docs/PERSONAL-RESEARCH-PLAN.md`](docs/PERSONAL-RESEARCH-PLAN.md) — The personalised research plan at `/research`: thesis, consent/snapshot/brief flow, and LIVE/REPLAY/ROADMAP status
- [`docs/decisions/0001-governance-boundary.md`](docs/decisions/0001-governance-boundary.md) — Dual-runtime TS/Python parity & signature key pinning ADR
- [`CHANGELOG.md`](CHANGELOG.md) — Versioned engineering changes
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — Setup, quality gates, and contribution rules (synthetic data only, no PHI, no secrets)
- [`SECURITY.md`](SECURITY.md) — How to report a vulnerability privately

---

## License

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party attributions.
