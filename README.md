<!-- Hero banner slot: add your generated 16:9 banner image here, e.g. <p align="center"><img src="assets/sancho-banner.png" alt="Sancho — Voice-First Clinical Intake" width="100%" /></p> -->

<h1 align="center">Sancho</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache 2.0"></a>
  <img src="https://img.shields.io/badge/Runtime-Node_24_%2B_Python_3.12-green.svg" alt="Runtime: Node 24 + Python 3.12">
  <img src="https://img.shields.io/badge/Agents-Google_ADK_SequentialAgent-orange.svg" alt="Google ADK SequentialAgent">
  <img src="https://img.shields.io/badge/Receipts-Ed25519_%2B_BLAKE3-teal.svg" alt="Ed25519 + BLAKE3">
</p>

<p align="center">
  <strong>Voice-first clinical intake that screens emergency red flags before any AI model runs, ties every translated summary to the patient's exact words, and seals clinician approvals in offline-verifiable Ed25519 receipts.</strong>
</p>

<p align="center">
  Built for outpatient clinics where patients may not read forms and Wi-Fi cannot be trusted.<br/>
  Compatible with <strong>Google ADK</strong> · <strong>HL7 FHIR R4</strong> · <strong>SCIM 2.0</strong> · <strong>PostgreSQL RLS</strong> · <strong>Offline PWAs</strong> · <strong>Docker</strong>
</p>

---

## Why Sancho?

Hospital portals and paper intake forms assume literacy, fast connectivity, and spare nursing staff at the front desk. Language models bolted onto clinical chat create the opposite risk: hallucinated diagnoses, silent emergency misses, and unverified records. Sancho replaces open-ended AI chat with four strict boundaries:

1. **Deterministic emergency triage first.** Chest-pain and breathing red flags execute in pure synchronous code (`@sancho/core`) before any AI call—routing urgent cases straight to `112` with zero network dependencies. Unreviewed phrase packs fail closed as `unclear`, never `safe`.
2. **Quote-anchored clinician briefs (no diagnosis).** Every drafted item stays labelled *AI-drafted*, displays the original spoken transcript beside any translation, keeps unconfirmed items flagged, and rejects `diagnosis`, `assessment`, `plan`, `triage`, and `urgency` at schema validation.
3. **Human sign-off with cryptographic proof.** `POST /v1/cases/:id/approve` verifies the clinician's signature against pinned `trustedPublicKeys` (`403 approval_signature_invalid` otherwise), automatically seals a seven-field BLAKE3 + Ed25519 receipt across Memory/JSON/SQLite/Postgres stores, and lets any browser verify or detect a 1-byte tamper offline via WebCrypto at `/receipt`.
4. **Enterprise-ready tenancy & interoperability.** Includes SCIM 2.0 user provisioning (`/v1/scim/v2/Users`), Envelope KMS/CMEK abstractions with fail-closed startup guards, PostgreSQL row-level security (`PostgresRlsCaseStore`), and HL7 FHIR R4 document Bundle export.

---

## Capabilities & Scope

| Surface | Status in Repository | Package / Entrypoint |
| :--- | :--- | :--- |
| **Offline-first PWA Intake** | Voice/tap intake UI (`hi`, `hi-Latn`, `en`; `ta`/`ar` draft packs), service worker precache (`182.67 KiB` gzip route budget), on-device queue | `apps/web/` |
| **Deterministic Red-Flag Engine** | Zero-I/O rule engine + Spanish/Hindi/Hinglish/English/Tamil/Arabic fixture gates | `packages/core/src/redflags/` |
| **Hono API + Approval Receipts** | Tenant RBAC, Ed25519 approval gate, automatic 7-field receipt issuance, `GET /v1/cases/:id/receipt`, Memory/JSON/SQLite/Postgres RLS stores | `apps/api/` & `packages/governance/` |
| **Google ADK Four-Agent Crew** | `SequentialAgent` `root_agent` (`frontline_voice -> safety_supervisor -> privacy_redaction -> clinical_brief`), Rule 14 `governance_gate`, emergency short-circuit, Python FHIR R4 | `services/dirgha-crew/` & `evals/adk/` |
| **Enterprise Provisioning & Security** | SCIM 2.0 (`org_admin` bearer routes), CMEK envelope helper, Postgres RLS DDL & fail-closed startup guards | [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md) |
| **ASR & Live LLM Providers** | Pluggable `AsrProvider` + model configuration; tests and demos default to deterministic offline fixtures (`DEMO_MODE=true`) | `packages/cloud-adapters/`, `apps/api/src/providers/` |

> **Honest scope:** Repository fixtures, speaker audio stubs, and demo keys are **synthetic** (`synthetic: true`, zero real patient data). Clinical sensitivity/specificity on real clinic populations, real-world ASR WER/CER, and third-party HAPI FHIR server validation require clinical pilot deployment with reviewed phrase packs and configured provider credentials.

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

---

## Technical Architecture & Diagrams

### End-to-End Intake, Governance & Receipt Pipeline

<p align="center">
  <img src="docs/assets/sancho-architecture.svg" alt="Sancho safety architecture from spoken intake to offline Ed25519 receipt" width="100%" />
</p>

### Hard Safety & Privacy Boundaries

<p align="center">
  <img src="docs/assets/sancho-boundaries.svg" alt="Patient consent, deterministic core safety, and hospital IT boundaries" width="100%" />
</p>

<details>
<summary>Text flowchart &amp; safety state definitions (Mermaid)</summary>

```mermaid
flowchart LR
    P["Patient (Voice / Tap UI)"] --> UI["React PWA<br/>Offline Queue &amp; Consent"]
    UI --> RF["Deterministic Red Flags<br/>@sancho/core (0 I/O)"]
    RF -->|"Chest pain / breathing flag"| E["Emergency Route<br/>tel:112 · Short-circuit"]
    RF -->|"Clear / unclear -> queue"| GW["Hono API Gateway<br/>RBAC · SCIM · RLS"]
    GW --> ADK["Google ADK SequentialAgent<br/>voice -> safety -> redact -> brief"]
    ADK -->|"before_tool_callback"| R14["Rule 14 Gate + DPDP Redact<br/>@sancho/governance"]
    R14 --> BR["Clinician Brief + FHIR R4<br/>Quote-anchored · No diagnosis keys"]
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

System latency and throughput measured in-process (`npm run bench`, recorded in [`evaluation/benchmarks.json`](evaluation/benchmarks.json) and [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md), `0` network calls, synthetic fixtures):

| Subsystem | Throughput (median) | p50 Latency | p95 Latency | Samples |
| :--- | :--- | :--- | :--- | :--- |
| **Ed25519 Receipt Sign (`@sancho/governance`)** | `2,219.5 ops/s` | `0.430 ms` | `0.690 ms` | `1,800` |
| **Ed25519 Receipt Verify (`@sancho/governance`)** | `2,318.3 ops/s` | `0.412 ms` | `0.563 ms` | `1,800` |
| **Deterministic Red-Flag Screen (`@sancho/core`)** | `4,068.3 ops/s` | `0.194 ms` | `0.459 ms` | `9,000` |
| **Structured DPDP Redaction (`@sancho/governance`)** | `54,031.0 ops/s` (`24.2M chars/s`) | `0.016 ms` | `0.028 ms` | `30,000` |
| **API Health Endpoint (`@sancho/api`)** | `8,612.4 ops/s` | `0.108 ms` | `0.314 ms` | `3,000` |

### Verification Commands

```bash
npm run typecheck && npm run lint && npm test
npm run build && npm run size && npm run licences && npm run notices -- --check && npm run security-audit
npm run eval:metrics && npm run bench
npm run e2e
```

---

## Documentation Index

- [`AGENTS.md`](AGENTS.md) — Coding-agent guide: module ownership, when to use what, safety invariants, and gates
- [`SUBMISSION.md`](SUBMISSION.md) — Executive project summary, architecture walkthrough, and scope disclosures
- [`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md) — RBAC, SCIM 2.0, CMEK, Postgres RLS, DPDP, and deployment controls
- [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) — In-process cryptography, redaction, and API latency benchmarks
- [`docs/decisions/0001-governance-boundary.md`](docs/decisions/0001-governance-boundary.md) — Dual-runtime TS/Python parity & signature key pinning ADR
- [`CHANGELOG.md`](CHANGELOG.md) — Versioned engineering changes

---

## License

Licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for third-party attributions.
