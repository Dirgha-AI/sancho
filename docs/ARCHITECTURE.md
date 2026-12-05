# Sancho architecture

Status: captain baseline, 5 December 2026. Describes the code at `cbc447a` (branch `feat/import-voice-lane`), which `sancho/main` now carries. Paths in this document are real paths in this repository; a component named here without a path is not built yet.

Sancho is a clinical intake and approval system. It is **not** an EMR. It owns the front door (a patient who cannot read, in a noisy OPD, possibly offline) and the audit trail (who approved what, over which exact payload), then hands a FHIR R4 bundle to whatever system of record the clinic already runs.

---

## 1. System context

```mermaid
flowchart LR
  P["Patient<br/>(low literacy, phone or kiosk)"] --> W["Sancho PWA<br/>apps/web"]
  C["Clinician"] --> W
  A["Clinic admin / ops"] --> W
  W --> API["Sancho API<br/>apps/api (Hono)"]
  API --> STORE[("Case store<br/>memory | SQLite | Postgres RLS)"]
  API --> VOICE["Voice stack<br/>LiveKit + agent + speech"]
  API --> DIRGHA["Dirgha control plane<br/>policy, receipts, ledger, host"]
  API --> EMR["EMR / HIS<br/>OpenMRS, Bahmni, Medplum"]
  API --> ABDM["ABDM / NHA<br/>HIP, HIU, consent"]
  API --> LAB["Labs<br/>HL7 v2 via Mirth"]
  API --> PAY["Payments<br/>Razorpay / UPI"]
  API --> DHIS["DHIS2<br/>aggregate reporting"]
  DIRGHA -. "offline verifier" .-> V["Third party<br/>/receipt"]
```

External systems are seams, not dependencies. With none of them reachable, the app must still boot, triage, and record a refusal — that is a hard invariant in `AGENTS.md`, not an aspiration.

---

## 2. Containers

```mermaid
flowchart TB
  subgraph Browser["Browser / Android shell"]
    WEB["apps/web<br/>React 19 + Vite PWA"]
    IDB[("Encrypted IndexedDB<br/>Dexie offline queue")]
    WEB --> IDB
  end

  subgraph Node["Node 22 process"]
    API["apps/api<br/>Hono routes"]
    MW["middleware<br/>auth, tenant, consent,<br/>rate limit, body limit"]
    PROV["providers<br/>factory + router"]
    EX["extract<br/>brief assembly"]
    API --> MW --> PROV
    API --> EX
  end

  subgraph Shared["Shared packages"]
    CORE["packages/core<br/>contracts, red flags,<br/>language registry, FHIR"]
    GOV["packages/governance<br/>canonical JSON, BLAKE3,<br/>Ed25519 receipts, Rule 14"]
    CLOUD["packages/cloud-adapters<br/>ASR / voice / OCR / storage ports"]
  end

  subgraph Voice["infra/voice"]
    LK["LiveKit SFU"]
    EGR["LiveKit egress<br/>local recordings only"]
    AG["sancho_voice agent<br/>gate.py"]
    SP["speech<br/>STT / TTS"]
    PC["Pipecat lane<br/>telephony profile"]
    LK --> EGR
    LK --> AG
    AG --> SP
    PC --> AG
  end

  subgraph Crew["services/dirgha-crew"]
    ADK["Google ADK graph<br/>frontline -> safety -><br/>privacy -> brief"]
  end

  WEB --> API
  API --> CORE
  API --> GOV
  API --> CLOUD
  API --> Voice
  API --> ADK
  ADK --> GOV
```

Dependency direction is `web -> core <- api`. The web app never imports API code. `packages/core` has no I/O and no framework imports. Provider selection happens in `apps/api/src/providers/factory.ts`; routes never read `process.env` directly.

---

## 3. The intake-to-receipt path

```mermaid
sequenceDiagram
  autonumber
  actor P as Patient
  participant W as PWA
  participant A as API
  participant K as packages/core
  participant G as packages/governance
  actor D as Clinician

  P->>W: speak or tap, choose language
  W->>K: redflags.evaluate(transcript)
  alt red flag
    K-->>W: EMERGENCY
    W-->>P: emergency screen + tel:112 (no network)
  else no red flag
    W->>A: POST case (consent flags attached)
    A->>K: validate contract, redact identifiers
    A->>A: assemble brief with source spans
    A-->>D: 15-second brief, unconfirmed OCR marked
    D->>A: approve exact instruction
    A->>G: evaluateToolCall + verify signed approval
    G-->>A: ALLOW or REQUIRE_ED25519_APPROVAL
    A->>G: createReceipt(payload, policy, verdict)
    A-->>W: signed receipt + FHIR R4 bundle
    W-->>P: what the doctor approved, in their language
  end
```

Four invariants hold at every step:

1. **Red-flag routing is deterministic.** `packages/core/src/redflags/evaluate.ts` is plain rules over a reviewed phrase pack. No model, no network, no key. A chest-pain patient reaches the emergency screen in airplane mode.
2. **The approval gate is server-side.** `packages/governance/src/policy.ts` denies unknown tools; approval-required actions unlock only with a trusted Ed25519 signature over the exact payload hash. The UI cannot mint that.
3. **No diagnosis, no prescription.** `PROHIBITED_ACTIONS` refuses `diagnose`, `prescribe_dose`, `adjust_dose` and friends regardless of any signature.
4. **Consent is per permission.** Microphone, camera and clinician sharing are separate recorded choices (`apps/api/src/middleware/consent.ts`); with sharing off, nothing leaves the device.

The receipt is seven fields — `receiptId`, `timestamp`, `actor`, `action`, `policyDigest`, `payloadHash`, `verdict` — signed over RFC 8785-style canonical JSON. `verifyReceipt` needs only the public key; it never trusts the issuing service. That property is what makes the record legible to an auditor who does not run our software.

---

## 4. Trust boundaries

| Boundary | What crosses | Control |
| :--- | :--- | :--- |
| Patient device -> API | transcript, consent flags, synthetic IDs | TLS; per-permission consent; no PHI in URL or logs (`packages/core/src/privacy/api-path.ts`) |
| API -> provider | the minimum text needed for ASR/extraction | `providers/factory.ts` single selection point; local deterministic fallback when a key is absent |
| API -> case store | full case record | tenant scoping; Postgres row-level security (`apps/api/src/store/postgres-rls-store.ts`); application-level encryption for SQLite |
| API -> voice stack | audio, session state | internal token; LiveKit room scoped per encounter; recordings stay on the host (`infra/voice/egress.yaml`) |
| API -> Dirgha | policy input, payload digest, verdict | receipts carry digests, not clinical content |
| Sancho -> EMR | FHIR R4 bundle | outbound only; clinic credentials held per tenant |
| Sancho -> ABDM | consent artefact, FHIR bundle | ABHA/consent tokens short-lived; gateway adapter is the only path |

---

## 5. Deployment topologies

| Topology | Runs where | Works with no internet | Intended buyer |
| :--- | :--- | :--- | :--- |
| **Clinic box** | one Docker host in the clinic: `docker compose up` (app + store + voice) | yes, for intake, triage, brief, signature, receipt; ASR degrades to on-prem model or tap mode | single clinic, district hospital OPD, camp |
| **Cloud** | managed Postgres, object storage, LiveKit SFU with TURN, ABDM gateway | no; explicit offline queue in the PWA | chain, telehealth network |
| **Hybrid** | clinic box for capture and signature; nightly consented sync to cloud | intake stays local; reporting and remote review need sync | state programme, insurer, research network |

```mermaid
flowchart LR
  subgraph Clinic["Clinic box (offline-capable)"]
    W1["PWA on LAN"] --> A1["API"]
    A1 --> S1[("SQLite / local Postgres")]
    A1 --> L1["LiveKit + speech (on-prem)"]
  end
  subgraph Cloud["Cloud (optional)"]
    A2["API"] --> S2[("Managed Postgres")]
    A2 --> L2["LiveKit SFU + TURN"]
    A2 --> G2["ABDM gateway"]
  end
  S1 -. "consented, de-identified or encrypted sync" .-> S2
  A1 -. "FHIR bundle + receipt" .-> A2
```

The topology is a deployment choice, not a code fork. One image, environment-selected store (`CASE_STORE`), provider set, and voice endpoints.

---

## 6. The Dirgha boundary

Dirgha is consumed, never forked. The contract is deliberately narrow.

| Dirgha provides | Sancho owns | Never crosses |
| :--- | :--- | :--- |
| Deterministic policy evaluation (ALLOW / CLAMPED / FORBIDDEN / REFUSE) | clinical workflow and state machine | patient audio or full transcripts |
| Offline-verifiable receipt issue and verify | which clinical actions exist, and who may approve them | clinician private keys |
| Append-only decision ledger | case record, FHIR mapping, retention | ABDM credentials |
| Host execution and sandboxing for tools | telemedicine session and recording consent | billing data |
| Evidence/claims discipline | product surface, apps, copy | customer identity beyond a tenant ID |

What Sancho must not do: write a second policy language, a second receipt format, or a second ledger. Those are solved upstream. What Dirgha must not do: decide what a clinic's approval workflow means. That mapping is the contribution, and it is ours.

Interface shape: a versioned HTTP/JSON boundary plus the published receipt verifier. Sancho pins a Dirgha version and records it in `NOTICE`; an upgrade is a tested change, not a floating dependency.

---

## 7. Failure semantics

| Failure | Required behaviour | Where enforced |
| :--- | :--- | :--- |
| no network | intake, red-flag triage, local brief, signature capture, receipt verification all continue; cloud actions queue | PWA service worker, Dexie queue, core rules |
| no API key | provider factory selects the deterministic local implementation and the UI shows a notice | `providers/factory.ts`, startup contract |
| ASR unavailable | tap mode; the encounter is not blocked | `apps/web/src/voice`, `infra/voice/agent/sancho_voice/gate.py` |
| store unavailable | read-only or queued write; never silently drop an encounter | `case-store.ts` interface |
| clock skew | receipt timestamp is signed data, not freshness proof; freshness is a separate check | `packages/governance/src/receipt.ts` |
| model returns an out-of-policy instruction | tool gate returns DENY; no patient-facing instruction is produced | `packages/governance/src/policy.ts` |
| voice room drops | session ends; the case remains editable; no partial approval | `infra/voice/agent/sancho_voice/session.py` |

Silence is refusal. An unknown tool, an unparseable approval, or a missing key yields DENY, not a default allow.

---

## 8. What exists, and what is scaffolding

| Component | State on `sancho/main` | Evidence |
| :--- | :--- | :--- |
| PWA intake (string catalogs `en,hi,ta,ar`; pathway questions English/Hindi only; clinical packs unreviewed — see `docs/LANGUAGE-AUDIT.md`), offline queue | built, language packs uncertified | `apps/web/src/intake`, `i18n/strings/{en,hi,ta,ar}.json` |
| deterministic red flags | built | `packages/core/src/redflags`, 12-case parity suite |
| evidence-linked brief, unconfirmed OCR | built | `packages/core/src/brief`, `apps/api/src/extract.ts` |
| server-side approval gate | built | `packages/governance/src/policy.ts`, `apps/api/src/governance/approval-signature.ts` |
| Ed25519 receipt + browser verifier | built | `packages/governance/src/receipt.ts`, `apps/web/src/receipt` |
| FHIR R4 document bundle | built, structural check only | `packages/core/src/fhir.ts`, `scripts/validate-fhir.mjs` |
| case store: memory, SQLite, Postgres RLS | built | `apps/api/src/store` |
| LiveKit voice lane + local egress | built, room flow exercised | `infra/voice/docker-compose.yml` |
| Pipecat telephony lane | scaffolding, SIP trunk absent | `infra/voice/pipecat` |
| ADK four-agent crew | built, offline parity suite | `services/dirgha-crew` |
| FHIR store (not just export) | absent | gap R2 |
| identity / OIDC / org admin | absent (tenant header only) | gap R1 |
| ABDM / ABHA / HPR | absent, mocked seam only | gap R3 |
| HL7 v2 / DICOM | absent | gap R4 |
| retention, break-glass, de-identification service | partial / absent | gaps R10–R13 |
| admin and ops console | absent | gap R16 |

The honest read: the safety spine and the audit spine work. The hospital plumbing does not exist yet, and no document in this repository may imply otherwise.

---

## 9. Non-goals

- A general EMR or a billing system. Integrate the clinic's existing one.
- A second clinical data model. FHIR R4 at the boundary, our contracts inside.
- A general-purpose policy language or receipt format. Dirgha owns both.
- DICOM imaging and radiology workflow. A medicine-strip photo is not a study.
- A model in the emergency path. Ever.
