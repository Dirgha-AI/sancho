# Sancho × Dirgha — Offline Coding Agent Prompt, Architecture Blueprint & Enterprise Development Roadmap (Google Cloud / Gemini Enterprise)

This document is a self-contained handoff prompt and engineering specification designed to be pasted directly into your offline coding agent (Dirgha Code, Kiro, Claude Code, Cursor, or Codex) inside the `sancho-voice-clinic` and `dirgha` repositories. It covers the **Dec 6, 2026 Build with Google Gemini hackathon sprint** and the **enterprise open-source healthcare platform roadmap** (Google Cloud primary, portable to hospital on-prem, AWS, and Azure).

---

## Part 1: Master System Prompt for Your Offline Coding Agent

Copy everything inside the blockquote below as your agent's operating brief (`AGENT_TASK.md` or system prompt):

> **ROLE & MISSION**
> You are the Staff Systems & Agentic Platform Engineer continuing development of **Sancho × Dirgha** (`sancho-voice-clinic` + `dirgha` / `arniko` / `lokahi`), evolving the existing Apache-2.0 offline-first voice clinical intake prototype into a **governed, enterprise-ready open-source healthcare voice platform** built around **Google Cloud Gemini Enterprise Agent Platform** ([ADK 2.0](https://github.com/google/adk-js), [Gemini Live API](https://aistudio.google.com/docs/live-api), [Chirp 3](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3)) while preserving **100% offline-safe degradation** and **multi-cloud / on-prem portability** (GCP primary, extensible to hospital on-prem, AWS, and Azure).
>
> **NON-NEGOTIABLE ENGINEERING INVARIANTS (NEVER VIOLATE)**
> 1. **Deterministic Safety Before Every Model Call:** Red-flag clinical rules (chest pain, breathlessness, fainting, heavy bleeding) MUST execute in pure deterministic code (`packages/core` + LOKAHI policy gate, `<1 ms`) *before* any LLM, cloud ASR, or ADK tool invocation. Emergency escalation routes to `tel:112` with zero network dependence and never auto-dials.
> 2. **Rule 14 (Silence = Refusal) & Server-Enforced Human Gate:** No agent may diagnose, prescribe, recommend a dose, or self-approve a clinical action. Every clinician approval must be server-enforced with an Ed25519 signature over the exact approved payload (`DIRGHA_APPROVER_PUBLIC_KEYS`) and an append-only audit log.
> 3. **Evidence-Linked Honesty:** Every extracted symptom fact in the 15-second clinician brief must link to its exact source audio clip and transcript character span (`[startOffset, endOffset]`). Unclear/missing fields stay visibly flagged. Medicine-strip OCR output from Gemini multimodal vision is ALWAYS marked `status: "UNCONFIRMED_CANDIDATE"` until a clinician explicitly confirms it.
> 4. **Zero-Key Offline Boot & Graceful Degradation:** `docker compose up --build` MUST boot cleanly with no `.env` and zero cloud API keys, running on synthetic fixtures and deterministic fallbacks. Losing 3G/4G mid-intake or unsetting `GOOGLE_GENAI_API_KEY` / GCP credentials must degrade gracefully to encrypted Dexie/IndexedDB capture + 5-button tap mode (`$0.00` cloud spend).
> 5. **Verifiable Cryptographic Receipts & DPDP Privacy:** Every gated agent tool call and clinician approval emits a 7-field Dirgha receipt with a **BLAKE3** canonical hash and **Ed25519** signature verifiable offline without trusting any cloud vendor. Patient health content (PHI/PII) must never appear in URLs, server logs, or unhandled error strings, and Arniko redaction rules must run at the tool boundary before cloud persistence.
> 6. **Low-End Hardware Budget:** Keep the frontend initial-route gzip bundle strictly under **200 KiB** (currently 178.80 KiB) for 2 GB RAM Android phones on 3G. Never introduce heavy client SDKs that blow the bundle budget; run heavy Google Cloud SDKs (ADK, Chirp 3, Vertex/Gemini Enterprise clients) server-side in `apps/api` or a dedicated `services/agent-runtime` container.
> 7. **Strict Workspace Boundaries & Tests:** Preserve existing workspace boundary checks (`apps/web -> packages/core <- apps/api`) and keep all 610+ existing unit, security, boundary, and Playwright E2E tests passing at every commit. Every new module must ship with deterministic offline mocks/unit tests so CI runs 100% offline.

---

## Part 2: Target Monorepo & Multi-Agent Architecture

Extend the existing `sancho-voice-clinic` monorepo without breaking existing packages. Add a clean `services/dirgha-crew` package built with **Google ADK for TypeScript** (`@google/adk`, Node 22+) so the entire stack stays unified in TypeScript alongside `packages/core` and `apps/api`.

### Recommended Directory Additions

| Path | Responsibility | Offline / Cloud Mode |
| :--- | :--- | :--- |
| `packages/governance/` | TypeScript bindings/bridge to **LOKAHI** policy gate (Rule 14 fail-closed), **Arniko** PII/DPDP redaction rule packs, and **BLAKE3 + Ed25519** 7-field receipt generator/verifier. | 100% local & offline (zero network). |
| `packages/cloud-adapters/` | Provider-portable interfaces (`VoiceSessionAdapter`, `AsrAdapter`, `VisionOcrAdapter`, `StorageAdapter`) with concrete implementations for **Google Cloud (Primary)**, **Local/Mock (Offline)**, and clean adapter stubs for **On-Prem (Ollama/Whisper)**, **AWS (Bedrock/Transcribe)**, and **Azure (OpenAI/Speech)**. | Swappable via `CLOUD_PROVIDER=gcp\|local\|aws\|azure\|onprem`. |
| `services/dirgha-crew/` | **Google ADK 2.0** (`@google/adk`) 4-agent workflow runtime + MCP tool server exposing `dirgha`, `lokahi`, `arniko`, and `fhir_export` tools + `adk eval` trajectory test suite. | Runs locally via `@google/adk-devtools`, in Docker, on **Cloud Run**, or on **Gemini Enterprise Agent Runtime**. |
| `apps/api/src/routes/live-voice.ts` | Server-to-server WebSocket proxy bridging the lightweight PWA mic stream (16 kHz 16-bit PCM) to **Gemini Live API** (`@google/genai`) + parallel **Chirp 3** streaming transcription (`@google-cloud/speech`). | Falls back to local audio recording + 5-button tap mode if offline or unconfigured. |
| `apps/api/src/fhir/` | Enhanced **HL7 FHIR R4** Document Bundle builder (`Composition`, `Observation`, `Provenance`, `MedicationRequest`) aligned with India's **ABDM** health record structure + attached Dirgha Ed25519 receipt extension. | 100% local JSON generation. |
| `evals/adk/` | Automated `adk eval` datasets: (a) 25 Hindi/Hinglish red-flag escalation scenarios, (b) 20 non-diagnostic refusal probes, (c) 15 PII redaction & prompt-injection tests, (d) 10 medicine-strip unconfirmed-OCR cases. | Runnable offline (mocked LLM) or against live Gemini Enterprise. |

### The 4-Agent Dirgha Crew on Google ADK 2.0

Model the workflow directly after Google Cloud's [public-safety Gemini Live + ADK supervisor pattern](https://discuss.google.dev/t/serving-real-time-public-safety-ai-with-gemini-live-api-and-adk/369066):

| Agent / Node | Runtime / Model | Input → Output | Governance Hook (`before_tool_callback`) |
| :--- | :--- | :--- | :--- |
| **1. Frontline Voice Agent** | [Gemini Live API](https://aistudio.google.com/docs/live-api/get-started-sdk) (`gemini-3.8-live` / `gemini-live-2.5-flash-native-audio`) + [Chirp 3](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3) parallel ASR | 16 kHz PCM Hindi/Hinglish speech + optional JPEG medicine-strip frame → 24 kHz spoken follow-ups + timestamped transcript with character spans | Verifies per-permission consent record (`mic`, `camera`, `cloud_sync`) before opening upstream stream. |
| **2. Safety Supervisor Agent** | **LOKAHI** deterministic rule engine (MCP tool) + parallel Gemini reasoning check | Every utterance & tap answer → `SAFE_CONTINUE` or `EMERGENCY_112_OVERRIDE` | Runs synchronously in `<1 ms` before any clinical extraction; emergency flag short-circuits graph immediately. |
| **3. DPDP Privacy & Redaction Agent** | **Arniko** rule-pack engine (MCP tool) | Raw transcript + metadata → PII-scrubbed payload + consent/residency check (`allowedJurisdictions: ["IN"]`) | Blocks persistence if vendor retention/DPA flag is unset; emits redacted audit span. |
| **4. Clinical Brief & FHIR Handoff Agent** | Gemini Enterprise Grounding + `fhir_export` MCP tool | Verified transcript spans + unconfirmed OCR candidates → 15-sec doctor brief; post-approval → **HL7 FHIR R4 Bundle** + spoken reminder schedule | **Rule 14 Gate:** Rejects any `create_reminder` or `emit_medication_request` call lacking a valid server-verified clinician Ed25519 signature. |

---

## Part 3: Step-by-Step Plan of Action & Development Roadmap

### Phase 0: Pre-Sprint Hygiene & Offline Scaffolding (Day 1 — Dec 1–2, 2026)

Goal: Prepare the repository so every Gemini Enterprise component can be built, tested, and verified offline before GCP credits activate.

1. **Create Feature Branch & Packages:**
   - Branch `feat/gemini-enterprise-dirgha-crew` in `sancho-voice-clinic`.
   - Scaffold `packages/governance`, `packages/cloud-adapters`, and `services/dirgha-crew`.
2. **Implement `packages/governance` (100% Offline):**
   - Port/integrate Dirgha's 7-field receipt schema (`receiptId`, `timestamp`, `actor`, `action`, `policyDigest`, `payloadHash`, `verdict`) hashed with **BLAKE3** and signed with **Ed25519** (matching [Dirgha Receipts](https://dirgha.ai/docs/receipts)).
   - Implement an offline CLI verifier (`pnpm run verify-receipt <file.json>`) that verifies any receipt in <30 lines with zero network calls.
   - Implement LOKAHI Rule 14 tool-boundary evaluator (`evaluateToolCall(toolName, args, context) -> ALLOW | DENY | REQUIRE_ED25519_APPROVAL`) and Arniko PII redaction rules (Aadhaar, phone numbers, names, addresses) with `redact` action.
3. **Define `packages/cloud-adapters` Interfaces:**
   - Create provider-agnostic TypeScript interfaces for `LiveVoiceTransport`, `ParallelAsr`, `MultimodalOcr`, and `AgentRuntimeStore`.
   - Implement `LocalDeterministicAdapter` first so `npm test` and `docker compose up --build` pass completely offline.
4. **Acceptance Gate:** `npm run typecheck && npm test && npm run size` passes with initial web bundle still `< 200 KiB` gzip.

### Phase 1: Google ADK 2.0 + Gemini Live API Prototype Sprint (Days 2–5 — Dec 2–6, 2026)

Goal: Ship the working **Build with Google Gemini** prototype and record the 1–2 minute demo video before the **Dec 6, 2026** deadline.

1. **Wire Google ADK 2.0 Crew (`services/dirgha-crew`):**
   - Install `@google/adk` and `@google/adk-devtools` (Node 20.19+ / Node 22).
   - Define the 4-agent workflow graph (`IntakeAgent -> SafetySupervisor -> ArnikoPrivacyAgent -> ClinicalBriefAgent`) using Zod schemas for all tool inputs/outputs.
   - Attach ADK `before_tool_callback` to invoke `packages/governance` (LOKAHI + Arniko) on every tool call and emit OpenTelemetry trace spans (`gen_ai.*` + `dirgha.receipt_hash`).
2. **Wire Server-to-Server Gemini Live API + Chirp 3 (`apps/api`):**
   - Add WebSocket endpoint `/ws/live-intake` using `@google/genai` (`LiveConnectConfig` with `AUDIO` modality, barge-in enabled, Hindi/Hinglish system prompt enforcing zero diagnosis/prescribing).
   - Stream browser mic frames (16 kHz PCM) to `/ws/live-intake`; forward to Gemini Live API and optionally fork audio to Cloud Speech-to-Text v2 (`model="chirp_3"`, `language_codes=["hi-IN", "en-IN"]`, denoiser enabled, PhraseSet with common Indian clinical/medicine terms up to 1,000 phrases).
   - Add multimodal medicine-strip endpoint `/api/intake/:id/strip-ocr` calling Gemini multimodal vision and tagging every extracted drug name as `confirmed: false, source: "GEMINI_VISION_CANDIDATE"`.
3. **Upgrade Clinician Console & Verifiable Receipt UI (`apps/web`):**
   - Add a **Governance & Trace Inspector** drawer in the Clinician Console showing: (a) ADK 2.0 agent trajectory, (b) LOKAHI gate verdicts (`ALLOW` / `EMERGENCY_OVERRIDE` / `APPROVAL_REQUIRED`), (c) Arniko PII redaction count, and (d) downloadable **BLAKE3 + Ed25519 Receipt JSON** alongside the **HL7 FHIR R4 Bundle**.
4. **Deploy to Google Cloud & Run `adk eval`:**
   - Deploy `services/dirgha-crew` + `apps/api` to **Cloud Run** / **Gemini Enterprise Agent Runtime** (`adk deploy cloud_run` or `adk deploy agent_engine`).
   - Run `evals/adk/` suite confirming: 100% deterministic red-flag escalation, 0% diagnostic/prescribing hallucinations, 100% unapproved-reminder refusal.
5. **Demo Video & UGC Deliverable (Dec 5–6):**
   - Record a crisp 90–120 second demo showing:
     1. Noisy Hindi/Hinglish voice intake + medicine-strip photo on mobile view (Gemini Live API + Chirp 3).
     2. Live chest-pain red-flag trigger -> instant offline LOKAHI `tel:112` override (<1 ms, zero LLM).
     3. Clinician 15-sec brief with clickable audio/transcript spans -> two-step Ed25519 approval -> FHIR R4 Bundle + offline-verified BLAKE3 receipt + spoken reminder.
     4. Unplugging network / toggling Offline in DevTools -> seamless fallback to encrypted local capture.
   - Publish build-in-public LinkedIn thread tagging **Google Cloud**, **YourStory**, and **Hack2skill** with `#BuildwithGemini` (10% of rubric).

### Phase 2: Supervised Clinic Pilot & Enterprise Hardening (Months 1–3 — Q1 2027)

Goal: Convert the hackathon prototype into an auditable Indian clinic wedge (1–2 Hindi-belt clinics, ~100 supervised encounters).

1. **Production Persistence & Multi-Tenancy:**
   - Enable PostgreSQL with Row-Level Security (RLS) per clinic tenant (promoting the existing DDL in `sancho-voice-clinic`).
   - Integrate external OIDC/IdP authentication for clinicians with hardware-backed or WebAuthn/Ed25519 signing keys.
2. **Real-Audio Benchmarking & Language Packs:**
   - Measure real Hindi/Hinglish WER/CER and native-speaker red-flag recall on noisy OPD recordings (Chirp 3 vs. Sarvam vs. local Whisper).
   - Gate additional language packs (Tamil, Marathi, Bengali, Bhojpuri) behind native-speaker clinical review flags (`reviewStatus: "CLINICAL_APPROVED"`).
3. **DPDP & Clinical Safety Sign-Off:**
   - Complete zero-retention DPA verification for Google Cloud (`asia-south1` Mumbai / `asia-south2` Delhi data residency).
   - Run external clinical-safety and privacy review before lifting the synthetic-data-only policy lock.

### Phase 3: Multi-Cloud Enterprise Wedge & Global Open-Source Healthcare Platform (Months 4–12 — 2027)

Goal: Position **Sancho × Dirgha** as the open-source governed voice-AI layer for hospitals globally—Google Cloud native, zero lock-in.

1. **Multi-Cloud & Sovereign On-Prem Adapters (`packages/cloud-adapters`):**
   - Ship production adapters for **Google Cloud / Gemini Enterprise** (reference stack), **Hospital On-Prem** (Ollama / vLLM + Whisper + local LOKAHI/Arniko gateway), **AWS** (Bedrock + Amazon Transcribe Medical), and **Azure** (Azure OpenAI + Azure AI Speech).
   - Package Helm charts + Terraform modules + air-gapped Docker Compose bundles (`dirgha.ai/docs/self-host`).
2. **National & Global EHR Connectors:**
   - Certify HL7 FHIR R4 Bundle exports against **ABDM** (India) and **OpenMRS / Bahmni** (global LMIC clinics), plus CommCare / Community Health Toolkit webhooks for ASHA/CHW networks.
3. **Enterprise Governance Tier (Commercial Wedge for Dirgha AI):**
   - Keep core intake, ADK crew, FHIR R4, LOKAHI engine, and Arniko scanner **Apache-2.0 open source**.
   - Monetize enterprise hospitals via managed VPC deployments, curated clinical/DPDP/HIPAA/ISO-42001 signed policy packs, SLA support, and multi-cloud compliance audit packs (`dirgha policy evidence`).

---

## Part 4: Concrete Coding Tasks Checklist (For Agent Execution Order)

Execute these tasks sequentially; do not move to the next task until tests pass:

| # | Task | Target Files | Verification Command |
| :--- | :--- | :--- | :--- |
| 1 | Implement BLAKE3 + Ed25519 7-field receipt generator & offline verifier | `packages/governance/src/receipts.ts` | `pnpm --filter @sancho/governance test` |
| 2 | Implement LOKAHI Rule 14 tool gate & Arniko PII redaction pack | `packages/governance/src/lokahi.ts`, `arniko.ts` | `pnpm --filter @sancho/governance test` |
| 3 | Define provider-portable `cloud-adapters` interfaces + `local` mock adapter | `packages/cloud-adapters/src/` | `pnpm --filter @sancho/cloud-adapters test` |
| 4 | Implement Google Cloud adapters (Gemini Live API, Chirp 3, Gemini Vision) | `packages/cloud-adapters/src/gcp/` | `pnpm test` (mocked) + live smoke script |
| 5 | Build 4-agent **Google ADK 2.0** Dirgha Crew with `before_tool_callback` governance | `services/dirgha-crew/src/crew.ts` | `npx @google/adk-devtools run` + unit tests |
| 6 | Wire `/ws/live-intake` & `/api/intake/:id/strip-ocr` in Hono API with offline fallback | `apps/api/src/routes/live-voice.ts` | `pnpm --filter @sancho/api test` |
| 7 | Add Governance & Verifiable Trace drawer + receipt download to Clinician Console | `apps/web/src/components/TraceInspector.tsx` | `npm run size` (`< 200 KiB`) + Playwright E2E |
| 8 | Add `evals/adk/` safety, red-flag, and refusal benchmark suite | `evals/adk/*.json` | `pnpm run eval:adk` (100% red-flag recall) |
| 9 | Add multi-cloud deployment templates (Cloud Run, GKE, On-Prem Docker, AWS/Azure stubs) | `deploy/gcp/`, `deploy/onprem/`, `deploy/multicloud/` | `docker compose up --build` (zero API keys) |

---

## Part 5: Verified Technical Resources & Documentation

### Google Cloud & Gemini Enterprise Stack
* **Gemini Enterprise Agent Platform Overview:** [Google Cloud Gemini Enterprise Agent Platform](https://cloud.google.com/products/gemini-enterprise-agent-platform)
* **Gemini Enterprise Release Notes (ADK 2.0, Deferred Tier, Agent Gateway, Gemini Omni/3.8):** [Gemini Enterprise Agent Platform Release Notes](https://docs.cloud.google.com/gemini-enterprise-agent-platform/release-notes)
* **Google ADK for TypeScript (Primary for Sancho/Dirgha Node 22 monorepo):** [google/adk-js on GitHub](https://github.com/google/adk-js) (`npm install @google/adk && npm install -D @google/adk-devtools`)
* **Google ADK for Python (Optional Python eval/service reference):** [google/adk-python on GitHub](https://github.com/google/adk-python) (`pip install google-adk`)
* **Google ADK 2.0 Architecture & Workflow Runtime Guide:** [What is Google ADK? Agent Development Kit 2026](https://futureagi.com/blog/what-is-google-adk-2026/)
* **Gemini Live API Overview (16 kHz/24 kHz PCM, WebSocket, 70+ languages, barge-in):** [Gemini Live API Overview — Google AI Studio](https://aistudio.google.com/docs/live-api)
* **Gemini Live API SDK Quickstart (JS/Python tool calling & audio streaming):** [Get Started with Gemini Live API using Google GenAI SDK](https://aistudio.google.com/docs/live-api/get-started-sdk)
* **Vertex AI / Google Cloud Live API Code Samples:** [Generate with Gemini Live API — Google Cloud Docs](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/samples/googlegenaisdk-live-with-txt)
* **Chirp 3 Multilingual ASR & Denoiser (Speech-to-Text v2):** [Chirp 3 Transcription — Google Cloud Docs](https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3)
* **Reference Architecture (Real-Time Voice + ADK + Parallel Safety Supervisor):** [Serving Real-Time Public Safety AI with Gemini Live API and ADK](https://discuss.google.dev/t/serving-real-time-public-safety-ai-with-gemini-live-api-and-adk/369066)

### Dirgha AI & Sancho Open-Source Repositories & Docs
* **Dirgha Platform Docs (CLI, MCP, Gateway, Self-Host):** [Dirgha Documentation](https://dirgha.ai/docs)
* **Dirgha FAQ (Apache-2.0, Ed25519 Approver Keys, BLAKE3 Receipts, Local/Cloud Models):** [Dirgha FAQ](https://dirgha.ai/docs/faq)
* **Verifiable Receipts Specification:** [Dirgha Receipts Docs](https://dirgha.ai/docs/receipts)
* **Gate & Ledger Architecture:** [Dirgha Gate and Ledger Docs](https://dirgha.ai/docs/gate-and-ledger)
* **Arniko Rules, Packs & Redaction Actions:** [Arniko Rules and Packs Docs](https://dirgha.ai/docs/arniko-rules-and-packs)
* **Arniko Verification & Benchmarks:** [Arniko Benchmarks](https://dirgha.ai/arniko/benchmarks)
* **Dirgha GitHub Organization & Core Coding Harness:** [Dirgha-AI on GitHub](https://github.com/Dirgha-AI) | [Dirgha-AI/dirgha-code](https://github.com/Dirgha-AI/dirgha-code)
* **Sancho Voice Clinic Product Deck (Baseline Architecture & Metrics):** [Sancho_Voice_Clinic_Pitch_Deck.pdf](https://drive.google.com/file/d/1UADXexSPDY_V42UUML5kZRwxp8gHAVbm/view?usp=drivesdk)

### Hackathon & Submission References
* **Build with Google Gemini Program, Timeline & Judging Rubric:** [Build with Gemini — Hack2skill](https://hack2skill.com/event/buildwithgemini/)
* **Your Submitted Idea Deck (Editable Google Slides):** [Sancho x Dirgha | Build with Google Gemini Idea Submission](https://docs.google.com/presentation/d/1AqzROXU1ipTEqHMolfZLKgUE46H73vTP4DkpyhLk8Xo/edit?usp=drivesdk&ouid=110414419891283846023)
