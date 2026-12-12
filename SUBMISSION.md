# Sancho × Dirgha — Technical Summary

**Multilingual Healthcare Intake — Offline-First Clinical Safety & Cryptographic Governance**

**Voice-first, offline-capable clinical intake with deterministic red-flag triage before any AI, LOKAHI Rust/WASM Rule 14 governance, Arniko DPDP redaction, a direct Gemini adapter plus a governed Google ADK crew bridged over MCP/HTTP, quote-anchored briefs, and offline-verifiable BLAKE3 + Ed25519 approval receipts with HL7 FHIR R4 export.**

**Built stack:** Multi-workspace Node/TypeScript gateway & PWA (`@sancho/core`, `@sancho/governance`, `@sancho/cloud-adapters`, `apps/api`, `apps/web`) with a Capacitor 8 Android native shell, Docker / Cloud Run deployment config (`docker-compose.yml`, `services/dirgha-crew/Dockerfile`, `deploy/cloudrun-sancho.yaml`), Python Google ADK `SequentialAgent` crew (`services/dirgha-crew`) with MCP stdio and HTTP servers, deterministic metric & latency benchmarks ([`docs/BENCHMARKS.md`](docs/BENCHMARKS.md) / `evaluation/benchmarks.json`), and enterprise tenancy/security controls ([`docs/ENTERPRISE_READINESS.md`](docs/ENTERPRISE_READINESS.md)). Package names (`@sancho/*`, `services/dirgha-crew`, `LOKAHI`, `Arniko`) are preserved as shipped.

---

## Personalised medical research plan

Sancho turns a person's own case into a question they can actually research, while a clinician keeps the pen. The research plan lives at `/research` (`apps/web/src/research/ResearchPlanScreen.tsx`) and runs in four steps on one screen:

| Step | Status | What happens |
| :--- | :--- | :--- |
| 1. Separate research consent | **LIVE** | Its own consent, default **OFF**, in plain language (English/Hindi strings). While it is off, the pre-action guard refuses `create_research_brief` (reason `research_consent_missing_or_declined`) and the refusal is shown on screen; nothing is created or sent. |
| 2. Snapshot preview — what would leave this device | **LIVE** | Pseudonym-style case reference (`case_<short>`), age band or "not recorded", scrubbed symptom/medicine category lists, and the question in the patient's words — beside an explicit OFF list: name, phone, email and IDs never leave this device (the OFF list also covers government IDs, exact address and the voice recording). |
| 3. Research brief with citations, gaps and clinician questions | **REPLAY** | A recorded synthetic example (`fixtures/research-brief.example.json`), labelled "REPLAY - recorded synthetic example" on screen. Two candidate explanations with supports/contradicts, citations, gaps and clinician questions; every paper is invented and marked synthetic (`synthetic-t2d-001`, …) — no real literature is claimed. Footer: "Research synthesis - non-diagnostic, requires clinician verification", with safety literals `diagnostic: false · prescription: false · clinicalAuthority: false · synthetic: true`. |
| 4. Spoken summary | **LIVE where the device allows** | "Hear the summary" uses the existing device text-to-speech path (`apps/web/src/audio/tts.ts`). Where no speech voices exist, the button is disabled with that reason shown — never faked — and the summary text stays on screen. |

### AI guardrails

Rules decide urgency, the model drafts, and the clinician decides. A deterministic pre-action guard (`packages/governance/src/guardrail.ts`) decides an action's posture — ordered `allow < clamp < clinician_review < refuse` — from consent, red-flag state, pack review status, speech confidence and input source, returning machine-readable reasons. It is wired into the research-plan action (`create_research_brief`) in this build and exported from `@sancho/governance` for consult/crew actions. Detector signals feed a monotone bridge, `tighten(posture, signal)`: a signal can only raise the restriction, never lower it, so low or missing speech confidence on voice input, machine-draft spoken input, a model draft beyond `clamp`, and a photo candidate facing an instruction all abstain to or refuse toward a clinician — fail closed, with tap input deliberately unaffected by speech confidence. The existing red-flag screen and Rule 14 signature gate are unchanged underneath it. `node scripts/guardrail-explorer.mjs` enumerates the consent × actor × action decision table, prints the shortest bad path under an unsafe policy (model draft with no consent creates a reminder in 3 steps), and reports a bounded pass over all 240 states under the repaired policy; the monotone property and a 9,600-row decision table are covered by property/exhaustive tests in `packages/governance/test/guardrail.test.ts`. See [`docs/GUARDRAILS.md`](docs/GUARDRAILS.md) for the tradeoff table and [`docs/PERSONAL-RESEARCH-PLAN.md`](docs/PERSONAL-RESEARCH-PLAN.md) for the research-plan flow and what is not claimed.

---

## The Problem

Patients who cannot read digital forms or type in English still have to navigate outpatient clinic intake. Unreliable clinic Wi-Fi stalls cloud forms, while free-form LLM chatbots risk missing critical warning signs or inventing diagnoses. Clinics also need tamper-evident records showing exactly what a clinician signed—verifiable even when the network goes down.

---

## How Sancho × Dirgha Solves It

1. **Voice + Tap PWA & Android Native Shell (`apps/web/`):** Offline-first React PWA within the `< 200 KiB` initial gzip budget, plus a Capacitor 8 Android shell (`@capacitor/android 8.6.2`; Kotlin `SanchoAlarms`, `SanchoAudio`, `SanchoVault`), separate mic/camera/cloud consent toggles, an on-device queue, and a visual card fallback for patients who cannot rely on voice alone.
2. **Deterministic red-flag triage before any AI (`@sancho/core` + `dirgha_crew/safety.py`):** Urgent warning signs (chest pain, breathing distress) execute synchronously in pure zero-I/O code before any model runs, routing straight to `tel:112` without waiting on network latency or API keys. Bundled language packs (all currently `machine_draft`) fail closed to `unclear`, never `safe`.
3. **LOKAHI Rust/WASM Rule 14 policy gate:** Compiled `packages/governance/wasm/lokahi_gate.wasm` (`wasm32-unknown-unknown`, 16,581 bytes ≈ 16.6 KB) loaded browser/Node-safely via `@sancho/governance/lokahi-wasm`, mirrored in Python by the ADK crew's `before_tool_callback` (`governance_gate`). Exact post-W8 `lokahiWasm` measurements from `evaluation/benchmarks.json` / `docs/BENCHMARKS.md`: Rule 14 classify (`classifyToolWithWasm`) `283,560.0 ops/s`, p50 `0.002 ms`, p95 `0.005 ms`, 30,000 samples; red-flag gate (`screenRedFlagWithWasm`) `1,454,122.4 ops/s`, p50 `0.000 ms`, p95 `0.001 ms`, 30,000 samples.
4. **Arniko structured DPDP redaction:** `packages/governance/src/redact.ts` and Python `redact.py` scrub Aadhaar, PAN, phone, and e-mail before cloud dispatch or logging.
5. **Direct Gemini adapter, governed Google ADK crew & MCP/HTTP bridge:**
   - `apps/api/src/providers/gemini.ts` (`PROVIDER_MODE=gemini`, `GEMINI_API_KEY` sent only via the `x-goog-api-key` header, `gemini-2.5-flash` extract, multimodal medicine-strip OCR returned as unconfirmed candidates, and chat).
   - `services/dirgha-crew`: four-agent `SequentialAgent` `root_agent` (`frontline_voice -> safety_supervisor -> privacy_redaction -> clinical_brief`) with mandatory Rule 14 `before_tool_callback`, deterministic emergency short-circuiting, span-verified `_read_transcript`, and HL7 FHIR R4 document Bundle export (`_fhir_export`); `mcp_server.py` (MCP JSON-RPC 2.0 over stdio, every `tools/call` routed through the Rule 14 gate, advertising the read-only governed tools `read_case`, `read_transcript`, `lokahi_screen`, `arniko_redact`, `dirgha_brief`, `fhir_export`); and `http_server.py` (`GET /health`, `POST /v1/crew/run`, `POST /v1/tools/call`), bridged from the Node gateway via `POST /v1/crew/run` (`apps/api/src/routes/crew.ts`) behind `DIRGHA_CREW_URL`, rate limiting, tenant auth, and `requireCloudConsent` — failing closed with `provider_unconfigured` when no crew URL is configured.
   - Container & Cloud Run ready config: `docker-compose.yml`, `services/dirgha-crew/Dockerfile` (sidecar on port `8100`), and `deploy/cloudrun-sancho.yaml` (gateway on port `4000`, secrets bound only via Secret Manager `secretKeyRef`). These are deployment-ready manifests in-repo, not a claim of a live public deployment.
6. **Quote-anchored briefs, pinned Ed25519 receipts & HL7 FHIR R4:** Every drafted summary entry keeps its exact original-language patient quote next to any translation; the schema strictly rejects `diagnosis`, `assessment`, `plan`, `triage`, and `urgency` keys. `POST /v1/cases/:id/approve` checks clinician signatures against pinned `trustedPublicKeys` (`HTTP 403` fail-closed on missing/untrusted signatures), seals a seven-field BLAKE3 + Ed25519 `SignedReceipt` atomically across Memory/JSON/SQLite/Postgres stores, serves it via `GET /v1/cases/:id/receipt`, and enables instant WebCrypto verification (and 1-byte tamper detection) in the offline browser verifier at `/receipt`. FHIR R4 Bundle export includes a `MedicationRequest` only with a matching clinician approval audit event.
7. **Enterprise tenancy & fail-closed configuration:** OIDC-only provisioning — the clinic IdP owns users, groups, passwords, MFA and lifecycle (disable/leaver); Sancho stores no user directory and consumes verified `sub`/`organizationId`/`roles` claims per request — plus envelope encryption (`CmekManager` + KMS injection), PostgreSQL RLS (`PostgresRlsCaseStore`), and fail-closed startup guards whenever Postgres or CMEK flags are enabled without external backing stores.

Measured context (exact post-W8 values from `docs/BENCHMARKS.md` / `evaluation/benchmarks.json`, in-process, `0` network calls): red-flag screen `4,367.8 ops/s` (p50 `0.190 ms`, 9,000 samples); DPDP redaction `55,534.3 ops/s` (p50 `0.016 ms`, 30,000 samples); receipt sign `1,766.3 ops/s` / verify `2,303.4 ops/s` (1,800 samples each); API health `8,056.3 ops/s` (3,000 samples). Historical run: recorded 2026-12-06 on win32/x64 (Node v24.12.0, i5-4200U, 8122 MB) and not re-measured on the 2026-12-12 final tree; treat these figures as a dated host record, not a final-tree measurement. Re-run `npm run bench` to refresh. These are system measurements, not clinical accuracy claims.

---

## Offline & Container Checks

| Check | Outcome |
| :--- | :--- |
| `npm run demo:offline` | Full intake -> triage -> brief -> approve -> server-issued receipt -> 1-byte tamper rejection with `0` outbound network calls |
| `node scripts/validate-fhir.mjs` | Offline structural validation pass across generated HL7 FHIR R4 document Bundles |
| `docker compose up --build` | Healthy API & PWA container serving `/v1/health` and `/receipt` on port `4000` with synthetic fixtures |
| `npm run bench` & `npm run eval:metrics` | In-process crypto/triage/redaction/HTTP + LOKAHI WASM benchmarks ([`docs/BENCHMARKS.md`](docs/BENCHMARKS.md)) and deterministic fixture metric checks |
| `pytest services/dirgha-crew/tests` & `evals/adk/run.py` | Python TS-parity checks, tool-boundary enforcement, MCP/HTTP server tests, and offline ADK safety/FHIR/injection/DPDP eval suite |
| Final-tree gates (2026-12-12) | 875 unit tests, e2e 54/54, initial route 186.60 KiB (< 200 KiB); Android APK 6,283,662 bytes (`org.dirgha.sancho`, targetSdk 36, sha256 `f44c42674ed4...`); guardrail explorer bounded pass over 240 states |

---

## Scope Disclosures

- Repository fixtures, audio tones, and demonstration signing keys are **synthetic** (`synthetic: true`, zero real PHI); bundled demos and CI run deterministically offline.
- Live Gemini sessions require a configured `GEMINI_API_KEY` (sent via `x-goog-api-key`, bound from Secret Manager in Cloud Run config, never committed), and live third-party ASR calls (Wispr Flow, Sarvam, Whisper) require configured external credentials; live voice binding remains pending clinical review.
- HL7 FHIR R4 output passes repository structural checks; external HAPI FHIR profile validation, native-speaker review of the bundled phrase packs (all currently `machine_draft`: `en`, `hi`, `hi-Latn`, `ta`, `ar`, `fr`, `es`), live-model `adk eval` trajectory verification against a model, and clinical regulatory clearance remain deployment prerequisites.
- Container and Cloud Run manifests are ready-to-deploy configuration; no live public deployment is claimed by this repository documentation.
