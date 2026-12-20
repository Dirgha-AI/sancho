# Architecture — Sancho system and flow overview

Sancho is a prototype for consent-first, offline-tolerant symptom intake
with deterministic safety rules in front of any model-drafted content, a
clinician decision step, and signed receipts for approved instructions.

> Rules decide urgency. The model drafts. The clinician decides.

This document is the simplified public map of how the pieces connect. It
summarises the implemented flows at capability level: actors, inputs and
outputs, fail-closed points, and the key files for each flow. For the
design rationale see [`docs/GUARDRAILS.md`](GUARDRAILS.md). The
research-plan screen is the `/research` route
(`apps/web/src/research/`).

Scope honesty, up front:

- The shipped clinician page demonstrates the review and approval flow
  against a local demo case in demo builds. Live (non-demo) builds read
  the clinician inbox from the gateway case store
  (`GET /v1/cases?status=needs_review`) instead of the static demo
  cases, and live approvals refuse unsigned submissions server-side
  (R3). OIDC bearer tokens verify against a JWKS when configured (X5) —
  see §8.
- The research-plan screen is a labelled replay of a synthetic example,
  not a live literature run.
- The bundled red-flag pack is machine-drafted, so phrase-based emergency
  triggers and explicit-negative clearance are not active in the shipped
  pack. Only an explicit tap answer on a red-flag question triggers the
  emergency route today (see Flow 2).

## 0. System overview

```mermaid
flowchart TD
    PT["Patient or caregiver - browser or Android WebView"]
    CL["Clinician - browser demo review UI"]
    subgraph DEV["Patient device - apps/web"]
        UI["React screens and router"]
        IM["Intake state machine"]
        RF["Red-flag screen - packages/core"]
        GR["Guardrail - guardAction and tighten"]
        DX["On-device sealed store - Dexie database"]
        Q["Upload queue with backoff"]
        SW["Service worker - offline app shell"]
        NAT["Native bridge for Android plugins"]
    end
    subgraph AND["Android shell - apps/web/android"]
        VA["Vault plugin - platform keystore"]
        AU["Audio plugin and recording service"]
        AL["Alarm plugin and receivers"]
    end
    subgraph API["Gateway - apps/api"]
        TEN["Tenant and auth middleware"]
        CASE["Case routes and approval"]
        REC["Receipt issuance - Ed25519"]
        PROV["Provider routes - speech and model providers"]
        CREWGW["Crew bridge route"]
        ST["Case store - memory, file, SQLite, or Postgres (embedder pool)"]
    end
    subgraph CREW["Crew sidecar - services/dirgha-crew"]
        RUN["Offline runner and tool gate"]
        AG["Sequential crew agents"]
        MCP["MCP stdio server"]
        HTTP["HTTP sidecar"]
    end
    subgraph GOV["Governance - packages/governance"]
        R14["Rule 14 tool gate"]
        RCT["Signed receipts"]
        WASM["WASM gate mirror"]
    end
    EXT["External identity provider and env-gated providers"]

    PT --> UI
    UI --> IM
    IM --> RF
    IM --> DX
    UI --> GR
    Q --> TEN
    TEN --> CASE
    CASE --> ST
    CASE --> REC
    REC --> RCT
    UI --> NAT
    NAT --> VA
    NAT --> AU
    NAT --> AL
    PROV --> EXT
    CREWGW --> HTTP
    HTTP --> RUN
    AG --> RUN
    MCP --> RUN
    RUN --> R14
    TEN -.-> EXT
```

**Actors.** Patient or caregiver on their own device; a clinician reviewing
cases; the local web app and its on-device store; the gateway API; optional
env-gated speech and model providers; an optional embedder application that
can supply a database pool, a key-management service, or a directory
listener; and the optional crew sidecar.

**Inputs and outputs.** Answers, consent choices, photos, and voice notes
enter on the device. The device stores a sealed case record locally first,
then uploads the case JSON (media bytes stay on the device) to the gateway
when cloud consent is on and the device is online. The gateway stores the
case for clinician review. An approved instruction and its signed receipt
come back through the approval flow (Flow 3 and Flow 6).

**Fail-closed points.** The system defaults to local-only when cloud consent
is off. The gateway refuses to start in live mode without an auth secret or
OIDC configuration.
Unknown or missing safety states abstain to clinician review rather than
clearing a case (Flow 2 and Flow 5).

**Stores at a glance.** On device: a versioned on-device database holding
cases, consents, reminders, audit entries, media, voice notes, uploads,
the active intake, and keys; payloads are sealed with authenticated
encryption. On the server: a case-store interface with memory, JSON-file,
and SQLite implementations in the standalone server; a Postgres-backed
store is available to embedders that supply their own database pool.

**Key files.**

- `apps/web/src/App.tsx`, `apps/web/src/store/db.ts`, `apps/web/src/store/crypto.ts`
- `apps/api/src/server.ts`, `apps/api/src/app.ts`, `apps/api/src/store/case-store.ts`
- `packages/governance/src/guardrail.ts`, `packages/governance/src/policy.ts`, `packages/governance/src/receipt.ts`

---

## 1. Patient intake

Language selection, consent, guided questions, red-flag check, optional
photo, summary, local save, then queued upload.

```mermaid
flowchart TD
    A["Language and pathway picker"] --> B["Consent step - microphone, camera, cloud toggles"]
    B --> C["First question - prompting"]
    C --> D["Ready to answer"]
    D --> E["Recording voice answer or tapping an answer"]
    E --> F["Review take - audio sealed on device"]
    F --> G{"Red flag triggered?"}
    G -->|yes| H["Emergency route"]
    G -->|no| I{"More questions?"}
    I -->|yes| C
    I -->|no, camera consented| J["Photo step - compress and save"]
    I -->|no, no camera| K["Summary with interim care guidance"]
    J --> K
    F --> L["Save sealed case and active intake after every step"]
    L --> M["Upload queue sends case when online and cloud consented"]
    M -->|accepted| N["Queued state becomes sent - transcription may run"]
    M -->|retryable failure| O["Retry with exponential backoff"]
    M -->|rejected| P["Stays on device - terminal rejected state"]
```

**Actors.** Patient or caregiver, device browser or WebView, on-device
store, upload queue, gateway case endpoint, and env-gated speech, translate,
and OCR provider routes.

**Inputs and outputs.** Language, pathway, and three consent toggles plus
spoken or tapped answers produce a sealed case record (answers, red-flag
state and evidence, consent records, a single intake-started audit event,
status `needs_review`, and empty facts and prescriptions). Media bytes stay
in the on-device media store or the native vault; only identifiers and
transcripts travel in the case JSON. The gateway replies created or
already-existing for an idempotent retry.

**Fail-closed points.**

- A capability without its consent never starts: no microphone consent means
  no recording, no camera consent means no photo step, and no cloud consent
  means the case stays local-only with no upload row.
- Transcription and OCR run only after the case has been sent, cloud consent
  is present, and the device reports online.
- The gateway rejects a created case that carries client-supplied
  prescriptions or audit events; the queue strips audit events before
  sending for exactly this reason.
- A rejected upload is terminal and stays on the phone rather than retrying
  forever; retryable failures back off exponentially with a cap.

**Current limits.** If on-device storage is full when a voice take is saved,
that take is not persisted and cannot be recovered by the retry path, which
re-saves the case record only. Consent toggling appends a new consent
record; tightening how a later revocation supersedes an earlier grant is
planned work.

**Key files.**

- `apps/web/src/intake/machine.ts`, `apps/web/src/intake/IntakeScreen.tsx`, `apps/web/src/intake/QuestionView.tsx`
- `apps/web/src/intake/caseBuilder.ts`, `apps/web/src/intake/commit.ts`, `apps/web/src/intake/pathways.ts`
- `apps/web/src/queue/queue.ts`, `apps/web/src/store/local.ts`, `apps/web/src/store/db.ts`
- `apps/web/src/consent/consent.ts`, `apps/api/src/routes/cases.ts`

---

## 2. Emergency routing

Deterministic red-flag screening decides urgency before any model output.
The emergency screen works offline.

```mermaid
flowchart TD
    A["Explicit yes on a red-flag question or reviewed phrase in transcript"] --> B["Red-flag evaluation"]
    B -->|any evidence| T["State triggered"]
    B -->|every pack question explicitly no and pack reviewed| N["State negative by explicit answer"]
    B -->|anything else| U["State unclear"]
    T --> R1["Route to emergency - tel 112"]
    N --> R2["Route to clinician review"]
    U --> R3["Route to clinician review unclear"]
    R1 --> E["Emergency screen - offline call link"]
    E -->|back| L["Return to start - triggered flag stays set"]
```

**Actors.** Patient (tap or voice), the deterministic screen in
`packages/core` (pure, synchronous, no I/O), the routing function, the
emergency screen, and the phone dialer.

**Inputs and outputs.** An answers map limited to red-flag-group questions
(spoken answers count as missing) plus an optional transcript produce a
state (`triggered`, `negative_by_explicit_answer`, or `unclear`) with
evidence. Routing maps triggered to the emergency route, explicit-negative
to clinician review, and every other state — including unknown states — to
clinician review with an unclear flag.

**Fail-closed points.**

- Any evidence means triggered; anything short of a fully reviewed,
  fully answered pack can never produce the explicit-negative state.
- An unknown red-flag state routes to unclear clinician review, never to a
  reassuring action.
- When triggered, the guardrail refuses every non-emergency action
  (see Flow 5).
- The emergency screen is a plain call link with no network calls, and the
  summary screen shows the same urgent-signs box regardless of state.

**Current limits.** The bundled pack is machine-drafted rather than
clinician-reviewed, so transcript phrase matching cannot fire and the
explicit-negative state is unreachable with the shipped pack. In practice
only an explicit tap yes on a red-flag question triggers the emergency
route today; spoken phrases and all-no answers resolve to unclear and go
to a clinician. Supplying a reviewed pack enables the fuller behaviour.

**Key files.**

- `packages/core/src/redflags/evaluate.ts`, `packages/core/src/redflags/pack.ts`, `packages/core/src/redflags/match.ts`, `packages/core/src/redflags/route.ts`
- `packages/core/src/redflags/data/red-flags.json`
- `apps/web/src/emergency/EmergencyScreen.tsx`, `apps/web/src/intake/machine.ts`

---

## 3. Clinician review and two-step approval

Fact confirmation, a two-step approval with a reminder preview, audit
entries, and an FHIR export. The shipped page demonstrates this flow on a
local demo case in demo builds; live builds read the inbox from the
gateway case store (R3), and gateway approval is enforced server-side.

```mermaid
flowchart TD
    subgraph DEMO["Demo-case path - what the shipped page does"]
        D1["Clinician queue with demo case"] --> D2["Case page with in-memory source"]
        D2 --> D3["Confirm, edit, or reject facts - local audit entry"]
        D2 --> D4["Prescription form - typed draft"]
        D4 --> D5["Approve button - enabled only when complete"]
        D5 --> D6["Confirmation dialog - reminder preview"]
        D6 --> D7["Confirm approval - local instruction created"]
        D7 --> D8["Register instruction and schedule native alarms"]
        D7 --> D9["Download local FHIR bundle"]
    end
    subgraph GW["Gateway path - live builds (R3)"]
        G1["Gateway case source - needs-review list"] --> G2["Submit approval to gateway"]
        G2 --> G3["Tenant and clinician-approval check"]
        G3 --> G4["Signature check - trusted keys configured or live mode"]
        G4 --> G5["Instruction, audit entry, receipt before store write"]
        G5 --> G6["Append-only store write"]
        G6 --> G7["Tenant FHIR export endpoint"]
    end
```

**Actors.** Clinician, the demo case or a gateway case, the case source
(local closures versus gateway client), the gateway store, the reminder
runtime and native alarms, and the FHIR consumer.

**Inputs and outputs.** The clinician confirms or edits facts, completes a
prescription draft, and confirms approval in a second step that previews
the reminder text. The demo path creates a local approved instruction,
registers it for reminders, schedules native alarms, appends a local audit
entry, and downloads a FHIR bundle. The gateway path posts the prescription
to the approval endpoint, which checks tenant authority, verifies a
clinician signature when trusted keys are configured, creates the
instruction and audit entry, signs a receipt before writing, and stores
everything append-only. A MedicationRequest appears in FHIR only for a
prescription backed by a matching clinician approval audit entry.

**Fail-closed points.**

- The approve action stays disabled until every field is present, OCR-sourced
  fields are confirmed, and unreviewed instruction text is acknowledged;
  confirmation then requires a valid reminder preview.
- Gateway approval requires tenant authority for the clinician-approval
  action. Server-side (R3): when trusted clinician keys are configured
  (`CLINICIAN_TRUSTED_KEYS`) an approval must carry a valid signature from
  one of them over the exact payload, and in **live mode** unsigned or
  unverifiable approvals are refused even when no keys are configured
  (`403 approval_signature_invalid`, no prescription stored) — pin keys
  to enable signed live approvals. Demo mode with no keys keeps the
  unsigned demo path (`apps/api/src/routes/cases.ts`).
- The clinician inbox in live builds reads stored needs-review cases
  through the gateway case source and maps them in
  `apps/web/src/clinician/model/storeInbox.ts`; a failed read shows an
  error state, never the demo fixtures. Demo builds keep the labelled
  static demo cases (and the R1 demo badge).
- Stores are append-only: a write that would drop or alter a stored
  prescription or audit entry conflicts instead of overwriting.
- Reminder scheduling stops at the first exact-alarm permission refusal
  rather than silently assuming alarms will fire.

**Current limits.** Demo-path reminders live in memory, so they are not
reconstructed after a reload; durable on-device reminder persistence is
planned. The gateway case source now feeds the shipped clinician inbox
in live builds (R3); the individual case workspace page still opens the
labelled demo case, and clinician identity comes from the verified tenant
JWT claims — shared-secret HS256 (tests/dev) or OIDC/JWKS (§8).

**Key files.**

- `apps/web/src/pages/clinician.tsx`, `apps/web/src/clinician/screens/ClinicianScreens.tsx`
- `apps/web/src/clinician/model/approval.ts`, `apps/web/src/clinician/model/prescription.ts`, `apps/web/src/clinician/model/facts.ts`
- `apps/web/src/clinician/model/source.ts`, `apps/web/src/clinician/model/gatewayApproval.ts`, `apps/web/src/clinician/fhir.ts`
- `apps/api/src/routes/cases.ts`, `packages/core/src/fhir.ts`, `apps/web/src/reminders/nativeSchedule.ts`

---

## 4. Research plan replay

A consent-gated, on-device replay of a synthetic research brief with a
spoken patient summary. No network, store, or server call is involved.

```mermaid
flowchart TD
    A["Research screen - static synthetic replay fixture"] --> B{"Research consent on?"}
    B -->|off| C["Guard refuses - brief replaced by blocked alert"]
    B -->|on| D["Guard returns clinician-review posture - brief shown as replay"]
    D --> E["Replay brief - candidates with supports, contradicts, gaps, grade"]
    E --> F["Clinician questions and synthetic paper list"]
    F --> G["Hear summary - device text-to-speech"]
    G -->|no speech available| H["Button disabled with explanation"]
```

**Actors.** Patient (consent toggle and listen), the on-device guardrail,
and device speech synthesis.

**Inputs and outputs.** A hard-coded, clearly labelled synthetic fixture
plus one consent boolean. With consent off the guard refuses and the brief
section is replaced by a blocked alert. With consent on, the guard returns
a clinician-review posture (unclear state plus model-draft provenance) and
the screen shows the replay brief with its posture stated, followed by
clinician questions, synthetic paper identifiers, and a patient summary
with explicit safety flags showing no diagnostic or prescriptive claim.

**Fail-closed points.**

- Consent off means the brief is blocked, even though the snapshot preview
  section above it remains visible in the replay fixture.
- Missing speech synthesis disables the listen button with an explanation
  instead of failing silently.
- The screen offers no action beyond playback, so the brief can never
  become a diagnosis or a prescription in this UI.

**Current limits.** This is a replay of a recorded synthetic example: the
snapshot never leaves the device, the consent toggle is screen-local state
that resets on unmount, and no live literature run occurs. The screen is
labelled REPLAY over a synthetic fixture; live retrieval is roadmap.

**Key files.**

- `apps/web/src/research/ResearchPlanScreen.tsx`, `apps/web/src/research/researchBrief.ts`
- `apps/web/src/pages/research.tsx`, `apps/web/src/audio/tts.ts`
- `packages/governance/src/guardrail.ts`

---

## 5. Guardrail and crew tool gate

The pre-action guard (`guardAction` and `tighten`), its offline explorer
model, and the Rule 14 gate that governs crew tool calls.

```mermaid
flowchart TD
    IN["Guard input - action, consent, red-flag state, pack review, confidence, source"] --> N{"Action recognised?"}
    N -->|no| REF["Refuse"]
    N -->|yes| P{"Prohibited action?"}
    P -->|yes| REF
    P -->|no| U{"Unknown source, state, or pack?"}
    U -->|yes| REF
    U -->|no| T{"Red-flag state?"}
    T -->|triggered and emergency action| AL["Allow emergency route"]
    T -->|triggered, other action| REF
    T -->|unclear or not screened| CR["Raise clinician review"]
    T -->|explicit negative| CONS["Capability-local consent gates"]
    CR --> CONS
    CONS --> PROV["Provenance rules - model draft, photo candidate, voice confidence"]
    PROV --> AL2["Posture is the highest raised so far"]
    AL --> AL2
    SIG["Detector signals"] -->|tighten only raises| AL2
    TOOL["Tool call from crew agent"] -->|"Rule 14 gate"| VER{"Allowed, approval needed, or denied"}
    VER -->|approval needed| W["Requires trusted clinician receipt"]
```

**Actors.** Any caller about to act, detector signals, the offline explorer,
the Rule 14 evaluators in TypeScript, Python, and WASM, crew agents, and
MCP or HTTP sidecar clients.

**Inputs and outputs.** `guardAction` takes an action name, capability
consents, red-flag state, pack-review state, speech confidence, and source,
and returns a posture on the ordered scale
`allow < clamp < clinician_review < refuse` with a reason code. `tighten`
raises a posture to a signal floor or leaves it unchanged; it never lowers
it, and unknown signals fail closed to refuse. Prohibited action families
(diagnosis, prescription, dosing, and approval-shaped instructions) are
refused before the emergency allowance is considered, and unknown enum
values are refused before the emergency fast path. Rule 14 classifies tool
calls as allow, approval-required, or deny; approval-required calls need a
trusted-key receipt over the exact arguments.

**Fail-closed points.**

- Unknown action, source, red-flag state, pack state, or detector signal
  means refuse or deny.
- Triggered red flags refuse everything except the emergency route.
- Unclear or unscreened states, unreviewed packs on voice input, photo
  candidates, consequential model drafts, and low or missing speech
  confidence on voice input all abstain to clinician review.
- An empty trusted-key list means approval-required tools never unlock.
- The gateway crew bridge calls nothing when the sidecar is not configured,
  and forwards only transcript, language, answers, and spans — no consent
  identifiers, case identifiers, proposed actions, or approvals.

**Current limits.** In this tree the guard is wired into the research
screen, and actions-adjudication through the gateway bridge is limited by
the fields the bridge forwards; direct sidecar calls with server-configured
trust anchors are the fuller path. The WASM mirror is exported and tested
but has no production caller in the apps yet. The crew sidecar's live ADK
Runner path (X12) is opt-in via its own `DIRGHA_CREW_RUN_MODE=live` env
(default offline `run_offline`): emergency screening and deterministic
governed outputs still precede any model call, the effective server guard
context travels in Runner session state (never from the gateway payload,
which the sidecar must not trust), model free-text is discarded in favour
of the deterministic outputs, and gateway provenance names the live model
only when the sidecar positively reports it in-band.

**Key files.**

- `packages/governance/src/guardrail.ts`, `packages/governance/src/policy.ts`, `packages/governance/src/lokahi-wasm.ts`
- `scripts/guardrail-explorer.mjs`, `fixtures/guardrail-policies.json`
- `services/dirgha-crew/dirgha_crew/policy.py`, `services/dirgha-crew/dirgha_crew/runner.py`, `services/dirgha-crew/dirgha_crew/tools.py`
- `apps/api/src/routes/crew.ts`
- [`docs/GUARDRAILS.md`](GUARDRAILS.md)

---

## 6. Signed receipts

A gateway approval issues an Ed25519-signed receipt. Anyone can verify the
signature offline on the receipt page, including a deliberate tamper demo.

```mermaid
flowchart TD
    A["Gateway approval succeeds"] --> B["Create receipt payload - case and prescription committed"]
    B --> C["Sign seven-field receipt and self-verify"]
    C --> D["Store approval - receipt validated, not stored as case data"]
    D --> E["Receipt kept beside the case in the store"]
    E --> F["Receipt endpoint - tenant case-read access"]
    F --> G["Receipt page - fetch, paste JSON, or demo fixture"]
    PUB["Visitor"] -->|"tamper toggle"| H["Payload hash altered in memory only"]
    G --> V["Parse strictly and verify signature offline"]
    H --> V
    V -->|valid| OK["Signature valid"]
    V -->|invalid shape or signature| BAD["Not verified - fixed reason shown"]
```

**Actors.** The gateway as issuer, the case stores as custodian, and any
receipt-page visitor (patient, clinician, or reviewer).

**Inputs and outputs.** Issuance commits to the case identity and the
prescription under a versioned policy, signs the seven-field receipt
envelope plus signature and public key, and self-verifies before any store
write. The store validates the binding on approval and re-validates on
read for file-backed stores. The receipt page accepts pasted JSON first,
then a fetched receipt, then a bundled demo fixture, and verifies entirely
offline with strict exact-key parsing and canonicalisation.

**Fail-closed points.**

- A signing key that fails to load stops startup; otherwise a per-process
  ephemeral key is used with a warning, so pinning is a deployment choice.
- Receipt trust is pinned, not embedded (X15): the API accepts an expected
  public key (`RECEIPT_PINNED_PUBLIC_KEY_PEM`, defaulting to the signing
  key's public half; live mode without either refuses approval receipts in
  the case stores) and the web build accepts `VITE_RECEIPT_PUBLIC_KEY_PEM`.
  Embedded-key self-verification remains only in demo builds, where the
  receipt page labels it visibly as a demo check; a configured pin always
  wins. Generate the operator key pair with `npm run gen-receipt-key`
  (0600 file on explicit `--write` only, key never printed); the live-flip
  trio is documented in `docs/ops/backup.md`.
- Malformed receipts, extra fields, a missing WebCrypto implementation, or
  a bad signature each produce a fixed not-verified reason; server error
  bodies are never displayed.
- The tamper toggle alters only the in-memory copy, and because the payload
  hash is itself signed, verification fails.

**Current limits.** The page verifies the signature over the receipt
fields; payload binding to a case is enforced at issuance and store time
on the server. Adding page-level binding display is planned. Demo-case
approvals on the local path issue no receipt, so live verification needs a
gateway-approved case.

**Key files.**

- `apps/api/src/governance/receipt-issuance.ts`, `apps/api/src/routes/cases.ts`
- `packages/governance/src/receipt.ts`
- `apps/api/src/store/case-store.ts`
- `apps/web/src/receipt/ReceiptVerifier.tsx`, `apps/web/src/receipt/verify.ts`, `apps/web/src/receipt/case-receipt.ts`

---

## 7. Android shell and offline behaviour

The Capacitor WebView shell with three native plugins (alarms, audio,
vault) and a service worker that caches the app shell only.

```mermaid
flowchart TD
    W["Web app in Android WebView"] -->|"native bridge calls"| B["Bridge checks native platform"]
    B --> P1["Alarm plugin"]
    B --> P2["Audio plugin"]
    B --> P3["Vault plugin"]
    P1 --> R1["Exact alarms and boot reschedule"]
    P2 --> R2["Foreground recording service"]
    R2 -->|"collected segments"| W
    P3 --> R3["Platform-keystore encrypted files"]
    R3 -->|"media bytes - on-device store keeps envelope"| W
    W --> SW["Service worker - app shell cached, API paths excluded"]
```

**Actors.** Patient in the WebView, the Capacitor bridge, three Kotlin
plugins plus the recording service and broadcast receivers, and operating
system services for alarms, notifications, microphone, and the keystore.

**Inputs and outputs.** Web code calls native plugins through typed
wrappers; on a plain web build the wrappers degrade to fallbacks (web
notification reminder, no vault, audio reported unavailable). Alarms are
persisted before the exact-alarm check so a denied permission still leaves
a boot-reschedulable record. Audio recording runs in a foreground service
and returns concatenated segments. Media bytes go to the keystore-backed
vault while the on-device store keeps a sealed empty envelope. The service
worker precaches the app shell and its assets and excludes API paths from
the offline fallback, so offline durability comes from the on-device store
and upload queue (Flow 1), not from the service worker.

**Fail-closed points.**

- Native calls throw when the plugin or method is absent instead of
  pretending native behaviour happened.
- Invalid alarm identifiers, past due times, oversize vault items, and bad
  identifiers are rejected; without exact-alarm permission an alarm is saved
  only and reported as such.
- Recording requires a confirmed-consent flag, a valid session identifier,
  and microphone permission; an empty recording raises instead of returning
  silence.
- The manifest disallows backups and cleartext traffic, and the shell
  disallows mixed content.

**Key files.**

- `apps/web/capacitor.config.ts`, `apps/web/android/app/src/main/AndroidManifest.xml`
- `apps/web/src/native/bridge.ts`, `apps/web/src/native/SanchoAlarms.ts`, `apps/web/src/native/SanchoAudio.ts`, `apps/web/src/native/SanchoVault.ts`
- `apps/web/android/app/src/main/java/org/dirgha/sancho/MainActivity.java`
- `apps/web/vite.config.ts`

**Offline sync audit — duplicate and loss cases (X7).** Every write path that
can run while offline was traced end to end (Dexie upload queue, chat
pending-send resend, consultation auto-save):

- **Case upload queue (`apps/web/src/queue/`, Dexie `uploads` table).**
  Already sound: the case ID is sent as `Idempotency-Key`, the server
  upserts by case ID (`POST /v1/cases` returns 200 on replay), network
  failures keep a backoff `retrying` row, and a 4xx parks the row as
  `failed` instead of looping. A response lost after the server stored the
  case therefore replays the same key and the same record — one stored
  case, one extra `case_updated` audit event. Residual: the two local
  writes that mark a case sent (`setQueueState` + `updateUpload`) are not
  one transaction, so a crash exactly between them replays the upload
  (safe per above, never a duplicate case).
- **Chat pending send (`apps/web/src/consult/`).** Was lossy: the marker
  lived only in a React ref, so a reload with the bubble still unanswered
  stranded it (visible bubble, no Retry, no reconnect delivery). The
  marker now persists inside the sealed chat payload (X21; formerly the
  plaintext `sancho.chat.pending-send.v1` localStorage key)
  with a stable per-bubble `Idempotency-Key` minted when the bubble is
  created; on remount the Retry affordance returns, reconnect resends via
  `pendingResendConversation` (refuses answered/superseded bubbles), and
  the marker is cleared only on a delivered reply. Honest limit: `/v1/chat`
  is stateless generation with no server-side key store yet, so a reply
  lost in transit is regenerated on resend (one assistant bubble is ever
  stored locally; the provider may be called twice). Server-side key
  honouring on provider writes is X11.
- **Consultation auto-save (`POST /v1/cases/:id/consultation`).** Was
  duplicating: the client re-posts the whole thread after every reply and
  the server appended the full formatted snapshot each time, so exchange 1
  appeared once, then again inside exchange 2's copy, and so on. The
  server now merges by snapshot (`mergeConsultationTranscript`): a
  snapshot extending the stored consultation section replaces that section
  (intake transcript and fact spans at offset 0 never move), a
  byte-identical retry is a no-op with no new audit event, and a genuinely
  separate consultation still appends. The client sends a deterministic
  per-snapshot `Idempotency-Key`; an answered-but-unsaved thread is also
  re-saved once on remount. Residual: an unanswered thread cannot be
  consultation-saved until its reply lands (by design — nothing to save
  yet beyond the pending bubble, which the chat path owns).
- **Encrypted thread storage (X21).** Chat threads and the pending marker
  live sealed in the Dexie `chatThreads` table (v5) of the same `sancho`
  database and shared `dek` as cases (`consult/thread-store.ts`): one
  reserved row holds `{threads, pending, seedLanguage}` under `seal()`.
  Legacy plaintext keys (`sancho.chat.threads.v1`,
  `sancho.chat.pending-send.v1`, `sancho.chat.seedlang.v1`) are read once
  to migrate, then scrubbed only after the sealed save succeeds; nothing
  writes thread content to localStorage. Delete-all clears every Dexie
  table (chatThreads included) and also scrubs the legacy keys so a
  never-migrated copy cannot resurrect deleted threads. Residual: saves
  are async (serialized per mount); a tab killed in the milliseconds
  before the sealed put lands can still lose the last bubble, and if
  IndexedDB is unavailable the chat runs in-memory only.
- **Quota-pending writes.** `createPendingWrites` holds records that hit a
  Dexie quota error in an in-memory map only; a reload in that exact
  moment loses them. Persisting them would mean writing case records
  outside the sealed store, so this stays a documented residual: under
  quota pressure the pending count is visible to the caller, and the fix
  belongs with storage eviction, not a plaintext spill file.

Proof: queue resend-same-key unit test, pending-marker reload unit tests,
consultation snapshot idempotency API tests, and the airplane-mode reload
e2e in `tests/e2e/demo-flow.spec.ts` ([X7]).

---

## 8. Enterprise boundaries — present versus embedder prerequisites

Tenant authentication is present in the standalone server. Postgres
is present as an embedder-facing library and helper; supplying the
backing service is a deployment prerequisite. SCIM provisioning was
removed (§8 fail-closed points): the former SCIM routes return 404 in
all modes and the clinic IdP owns user lifecycle. Customer-managed
encryption keys are likewise helper-facing, but the standalone server
also carries a local key-file KMS provider (X16) so
`SANCHO_CMEK_ENABLED=true` boots sovereign deployments with no external
key service.

```mermaid
flowchart TD
    REQ["Request to a tenant-gated API path"] --> DM{"Demo mode?"}
    DM -->|yes| DEMO["Single synthetic demo tenant"]
    DM -->|no| JWT{"Bearer token valid?"}
    JWT -->|no| E1["401 unauthenticated"]
    JWT -->|yes| CTX["Tenant context from verified claims only"]
    CTX --> AUTH{"Authorised for this organisation and action?"}
    AUTH -->|no| E2["403 tenant access denied"]
    AUTH -->|yes| HAND["Route handler"]
    HAND --> ST{"Store kind"}
    ST -->|memory, file, or SQLite| LS["Standalone server store"]
    ST -->|Postgres| PG["Embedder-supplied database pool required"]
    CMEK["Encryption helper"] -.->|"embedder key service and key id"| KMS["Key-management service"]
```

**Actors.** External identity provider, tenant users with patient,
clinician, and organisation-admin roles, the embedder application supplying
a database pool, key service, or directory, and the standalone server.

**Inputs and outputs.** In live mode the server refuses to start without an
auth secret or OIDC configuration, verifies bearer tokens (signature, algorithm, expiry, issuer,
not-before), builds the tenant context from verified claims only — never
from tenant headers — and authorises per resource and action. Demo mode
short-circuits to one synthetic tenant for local demonstration. The
Postgres store runs its queries in a tenant-scoped
transaction with row-level security enabled, and the encryption helper
performs envelope encryption with key-service-wrapped data keys, refusing
inactive keys for new wraps while retired keys remain decrypt-only during
rotation (see the CMEK subsection below).

**Fail-closed points.**

- Missing auth secret **and** OIDC configuration in live mode stops startup; bad or expired tokens get
  401 and cross-tenant actions get 403.
- SCIM provisioning was removed: the former SCIM routes now return 404
  `not_found` in all modes (the clinic IdP owns user lifecycle).
- The standalone server exits at startup when `CASE_STORE=postgres` is
  selected without a valid `DATABASE_URL`, or when `SANCHO_CMEK_ENABLED=true`
  without a usable local KMS key file (`cmek_provider_missing` /
  `cmek_provider_invalid` boot-refusal lines; embedders may instead supply
  their own provider through `AppDeps`).
- Trusted clinician keys and receipt-signing keys are deployment
  configuration: pin them in production (see Flow 3 and Flow 6).

**Current limits.** Row-level-security *policies* ship in
`postgres-schema.sql` (and its `POSTGRES_RLS_SCHEMA` mirror) since X14,
but applying them is an operator step owned by a privileged database
role — the app role itself cannot; subject-isolation hardening beyond
those policies and store-level encryption wiring for the standalone
stores are still embedder/deploy-time work; the encryption
helper and the AAD-bound `PhiCodec` are available to embedders today, but
the built-in case stores do not yet route their stored records through the
codec — enabling CMEK at boot wires the helper, it does not by itself
encrypt stored case records. Postgres list pagination through the API is a
known limitation planned for alignment with the other stores.

### Clinician identity — OIDC/JWKS bearer tokens (X5)

Live bearer authentication routes by the token `alg` header in
`apps/api/src/middleware/auth.ts` (`verifyBearerToken`), and the tenant
context is built from verified claims only in
`apps/api/src/middleware/tenant.ts` — never from client headers:

- **Shared-secret path (tests/dev).** `HS256` verifies against
  `AUTH_JWT_SECRET` / `AUTH_JWT_ISSUER` exactly as before.
- **OIDC path.** `RS256`/`ES256` verify against JWKS public keys
  (`OidcVerifier`): an inline `OIDC_JWKS_JSON` (parsed eagerly at
  startup — a malformed, empty, or private-key-bearing JWKS refuses boot)
  takes precedence; otherwise `OIDC_ISSUER_URL` discovery
  (`/.well-known/openid-configuration` -> `jwks_uri`) is fetched lazily,
  cached 5 minutes and refreshed once on an unknown `kid` (key rotation).
  Expiry, not-before, exact issuer, and — when `OIDC_AUDIENCE` is set —
  audience are enforced. There is no fallback from a failed asymmetric
  verification to the shared secret, and no HMAC verification against a
  public key (no alg confusion). Every failure is the one generic 401.
- **Claim mapping.** `sub` -> subject. Organization and roles come from
  configurable dotted claim paths: `OIDC_ORG_CLAIM` (default
  `organizationId`) and `OIDC_ROLES_CLAIM` (default `roles`, e.g.
  Keycloak's `realm_access.roles`). Unknown IdP roles are dropped (never
  widened); a token with no known tenant role, or no organization claim,
  is refused (403 `tenant_context_required`). Live mode may boot with
  OIDC alone (no `AUTH_JWT_SECRET`) or with both; demo mode still
  short-circuits to the synthetic tenant (a demo harness, never an
  identity). The approve route still requires the `clinician_approval`
  action and, per R3, a signature verifiable against
  `CLINICIAN_TRUSTED_KEYS` — login tokens and approval-signing keys
  remain separate concerns, and there is still no HPR lookup.

**Operator setup (Keycloak realm).** Create a realm (e.g. `clinic`),
a confidential client for the hospital deployment, and realm roles named
after Sancho tenant roles (`patient`, `clinician`, `org_admin`, …).
Add protocol mappers on the client: a hardcoded/soft claim
`organizationId` carrying the tenant's Sancho organization id, and the
built-in `realm_access.roles` (or a custom claim named by
`OIDC_ROLES_CLAIM`). Then configure the API:

```ini
OIDC_ISSUER_URL=https://idp.example.test/realms/clinic
OIDC_AUDIENCE=sancho-api            # your client id / API audience
OIDC_ROLES_CLAIM=realm_access.roles
OIDC_ORG_CLAIM=organizationId
# OIDC_JWKS_JSON=…                  # optional inline pin instead of discovery
```

Tokens are the IdP's access tokens (`Authorization: Bearer …`); Zitadel
and Auth0 follow the same shape (issuer + JWKS + a roles claim). Pinning
`OIDC_JWKS_JSON` avoids boot-time discovery but needs manual rotation on
key change; discovery is the default recommendation. Do not present the
clinician page's role prop or the demo tenant as identity assurance.

**Key files.**

- `apps/api/src/app.ts`, `apps/api/src/config.ts`, `apps/api/src/server.ts`
- `apps/api/src/middleware/auth.ts`, `apps/api/src/middleware/tenant.ts`
- `apps/api/src/store/postgres-rls-store.ts`, `apps/api/src/crypto/cmek-manager.ts`
- [`docs/decisions/0001-governance-boundary.md`](decisions/0001-governance-boundary.md)

### Identity, MFA, RBAC and SMART on FHIR launch (SA7)

Full details and owner-only configuration are in [`docs/IDENTITY.md`](IDENTITY.md).

- **Browser OIDC login.** Setting `OIDC_CLIENT_ID` with `OIDC_ISSUER_URL` enables
  Authorization Code + PKCE login (`/v1/auth/login` → callback → token exchange →
  `id_token` validation). Sessions are opaque server-side handles delivered as an
  `HttpOnly; SameSite=Lax` cookie; no token/secret enters a response body or
  browser storage. `SANCHO_SESSION_TTL_SECONDS` controls expiry; expired sessions
  return `session_expired` on `/v1/auth/session` and `unauthenticated` on tenant
  routes. An explicit bad `Authorization` header never falls back to a cookie.
- **MFA and step-up.** Built-in TOTP (RFC 6238) enrollment/confirm/step-up routes
  under `/v1/auth/mfa/*`; `SANCHO_MFA_REQUIRED=true` gates sensitive actions
  (approval, export, delete, deletion register, regulator bundle, grant revoke)
  on either an IdP `amr` MFA claim or a bound `X-Step-Up-Token`. WebAuthn/passkeys
  are not built in-repo (use IdP MFA with `amr`); TOTP/step-up state is in-memory.
- **RBAC matrix.** `apps/api/src/middleware/role-matrix.ts` documents route →
  action gates backed by `authorizeTenantAction`; family and shared-summary
  routes now enforce `case_write`/`case_read`, and `support_readonly` keeps
  tenant-wide case read (still never writes).
- **SMART on FHIR App Launch 2.x.** Config-gated (`SMART_CLIENTS_JSON`,
  `SMART_LAUNCH_CONTEXT_JSON`, `SMART_ISSUER_URL`, `SMART_FHIR_BASE_URL`):
  discovery/JWKS, authorize (EHR + standalone, PKCE, launch context), token
  (code + rotating refresh), `/v1/smart/context` and granular-scope synthetic
  FHIR Patient read/search. SMART tokens never authenticate tenant routes; state
  and signing key are ephemeral in this build.
- **Web expiry UX.** A live-only banner shows active/offline/expired session
  state (assertive alert on expiry, 56px sign-in target, saved-work wording) and
  never clears local data or uses `localStorage` for auth values.

### CMEK — local key-file KMS provider (X16)

`apps/api/src/crypto/local-kms-provider.ts` implements one local KMS
provider behind the existing `KmsKeyProvider` interface, so the
standalone sovereign server boots with `SANCHO_CMEK_ENABLED=true` and no
external service. Managed-cloud providers remain documented embedder
seams: implement `KmsKeyProvider` (plus optional `canDecryptDataKey`
for rotation) and pass it via `AppDeps.kms` / `AppDeps.cmek`.

- **Key file.** Exactly 32 raw bytes at mode `0600`
  (`openssl rand 32 > kms.key && chmod 600 kms.key`), named by
  `SANCHO_KMS_KEY_FILE` (the legacy `SANCHO_DEV_KMS_KEY_FILE` spelling is
  accepted for the ops drills). A missing, wrong-size, or wider-than-0600
  file refuses startup closed and errors name only the env var, byte
  count, and mode — never key bytes or paths. In the sovereign compose
  file the file is bind-mounted read-only by the operator; no key bytes
  pass through env.
- **Envelope.** `CmekManager` generates a random AES-256 data key per
  payload and the provider wraps it with AES-256-GCM under the master
  key, with the key fingerprint as wrap AAD. Key ids are public
  fingerprints (truncated SHA-256 of the key bytes): blank `CMEK_KEY_ID`
  defaults to the primary fingerprint the server logs at boot, and a set
  value must match it.
- **Rotation.** `SANCHO_KMS_RETIRED_KEY_FILES` (`:`-separated) lists
  decrypt-only keys: envelopes under a retired key still unwrap, new
  wraps under it are refused. Removing a retired file makes its
  envelopes unreadable (fail closed, never a plaintext fallback). The
  live drill is `scripts/ops/kms-rotation-drill.mjs --live` (see
  `docs/ops/backup.md`).
- **AAD binding.** `CmekManager` accepts optional additional
  authenticated data per encrypt/decrypt/rotate, and
  `apps/api/src/crypto/phi-codec.ts` derives it from tenant + case:
  decrypting under another organisation or case — or with the stored
  identifiers edited to match — fails the GCM tag and is refused. The
  codec is not yet wired into the built-in case stores (see Current
  limits above), so CMEK at boot wires the helper without claiming
  stored records are encrypted.

**Key files.**

- `apps/api/src/crypto/local-kms-provider.ts` (provider + boot resolution),
  `apps/api/src/crypto/dev-kms-provider.ts` (ops-drill compatibility alias),
  `apps/api/src/crypto/cmek-manager.ts`, `apps/api/src/crypto/phi-codec.ts`
- `apps/api/src/server.ts` (boot wiring), `docker-compose.sovereign.yml`
  (read-only bind-mount contract)

### Observability — liveness, readiness, metrics, request ids (X3)

- **Liveness vs readiness.** `GET /v1/health` is liveness only: the process is up
  (body unchanged: `status`, `demoMode`, `providers.configured`). `GET /v1/ready`
  is readiness: it probes case-store and audit-ledger *writability* (each backend's
  `probeWritable()` — rolled-back insert for SQLite/Postgres, atomic rewrite of
  current state for memory/JSON-file stores; embedder stores without a probe fall
  back to a read probe) plus provider configuration booleans, answering 503
  `not_ready` when either store is unwritable and never echoing probe errors.
  Provider configuration is reported but does not gate readiness — provider routes
  already fail closed per-route, and an offline deployment may legitimately run
  without providers.
- **Metrics.** `GET /v1/metrics` answers only when `SANCHO_METRICS_ENABLED=true`
  (config-validated; default off → 404). It reports aggregate counts only —
  uptime, totals by status class, by matched route *template* (never concrete
  paths/ids), and duration histogram buckets — with bounded cardinality
  (unmatched routes collapse to one bucket). Health/ready/metrics probes
  themselves are excluded from the counts. Do not expose it publicly.
- **Request ids.** Every `/v1/*` response carries `X-Request-Id`: a valid inbound
  id is honoured, otherwise a UUID is minted. The id is bound in
  `AsyncLocalStorage`, so the privacy-safe structured logs (`createLogger`, core
  `PrivacySafeEvent.requestId`) inherit it anywhere in the request without
  threading it through call sites. It is correlation metadata only, validated
  against secret/URL markers, and never a case/patient identifier.

**Key files.**

- `apps/api/src/observability/readiness.ts`, `apps/api/src/observability/metrics.ts`
- `apps/api/src/middleware/request-id.ts`, `apps/api/src/logger.ts`
- `packages/core/src/observability.ts` (the `requestId` log field)

### Load baseline and SLO targets (X4)

- **Harness.** `npm run load-baseline` (`scripts/load-baseline.mjs`; build the
  API first) boots the built API on an ephemeral loopback port in demo mode
  with an in-memory case store and one seeded synthetic consented case, then
  hammers three endpoints at a fixed concurrency (default 10, 200 requests
  per endpoint): `GET /v1/health`, `GET /v1/cases`, and `POST /v1/chat`
  against the demo-fixture provider (no network, no keys). It records
  requests/second and nearest-rank p50/p95/p99 per endpoint, status counts
  and error counts; bodies are never recorded. Exit code is 1 when any
  endpoint misses its SLO below. Flags: `--concurrency`, `--requests`,
  `--timeout-ms`, `--json`.
- **Rate-limit caveat.** Production provider routes keep the W6 per-client
  limiter (60 calls/minute). Above that cap a single-key run would measure
  the limiter's fast 429s, not the server, so the ephemeral server alone is
  created with proxy trust on and each request carries a unique synthetic
  `X-Forwarded-For` key. This rotates only the limiter bucket on the
  throwaway local server; production wiring is unchanged.
- **Measured baseline (2026-12-14, this host, defaults above; treat as a
  local reference point, numbers move between runs):**

  | Endpoint | req/s | p50 | p95 | p99 | errors |
  | --- | --- | --- | --- | --- | --- |
  | `GET /v1/health` | 577.9 | 11.6 ms | 46.7 ms | 85.8 ms | 0/200 |
  | `GET /v1/cases` | 773.7 | 12.0 ms | 21.4 ms | 22.7 ms | 0/200 |
  | `POST /v1/chat` (fixture) | 168.2 | 60.6 ms | 79.3 ms | 91.5 ms | 0/200 |

  A repeat default run on the same host gave 580.0 / 921.3 / 220.7 req/s
  with p95s of 45.0 / 17.7 / 60.4 ms, so the table is a snapshot within
  run-to-run noise, not a capacity claim. The chat-fixture route is the
  slowest of the three (consent-checked provider work, including provenance
  and audit appends per call, versus plain reads); at baseline scale it
  stays well inside its SLO, so no bottleneck fix was made.
- **SLO targets (local demo-fixture path, loopback, in-memory store,
  concurrency 10).** These bound the harness path only — live chat latency
  is dominated by the network provider and is not claimed here:

  | Endpoint | p95 target | error budget |
  | --- | --- | --- |
  | `GET /v1/health` | ≤ 100 ms | 0 |
  | `GET /v1/cases` | ≤ 100 ms | 0 |
  | `POST /v1/chat` (fixture) | ≤ 250 ms | 0 |

---

## 9. Surfaces and roles — one ledger, five rules per role

> Status: **specification for the role surfaces** (see the status box in
> §13). The patient surface in §1 already follows most of this today;
> regulator and lab surfaces ship as APIs (§11–§13) and are not wired
> into the standalone server unless configured.

Every role looks at the same underlying event ledger through its own
projection. Five rules apply to every role, with no exceptions:

| # | Rule | What it means in practice |
|---|---|---|
| 1 | Voice-first | The speaking orb is every role's entry surface. Each role hears a spoken summary of *its* job state on arrival and after each completed action. Typing stays available as a fallback; secret values are the one labelled typed-only exception (never dictated, echoed, or logged). |
| 2 | Calm job answers only | The landing screen answers only that role's recurring questions. Everything else — boards, panels, traces — is one deliberate tap or voice step away and collapses back. |
| 3 | Read-back mirror before consequential actions | The actor's own words or command are played/shown back first (the read-back mirror, §10), then a deliberate tap confirms. Voice drafts, navigates, and requests; it never executes the final consequential act alone (sign, send, export, delete, run-heavy, apply-config). Sole exception: the emergency call is one tap with no read-back delay (§2). |
| 4 | Traces opt-in only | Patient and Family surfaces have **no trace toggle at all**. Clinician, Regulator, Researcher, Developer, and Admin surfaces hide their trace behind a per-session opt-in that is audit-logged on open and on hide, and reveals only that role's own projection. |
| 5 | Plain words; counts, never percents | Each role gets honest vocabulary (the patient ban list is never relaxed). Progress and health are always counts with real denominators (`n of m`) and calendar dates — percent-complete and confidence numbers render on no calm surface. |

Condensed per role (full table: dual-surface spec §6.2):

| Role | Calm surface answers | Mirror-guarded acts |
|---|---|---|
| Patient | Understood (words-as-heard) · Choices · Timeline · Watch-fors · Questions | Send to care team · research permission · export · delete everything |
| Family / proxy | Patient's five answers + who said what, attributed | Speaking-for-the-patient confirm · reminder Taken/Snooze on behalf |
| Clinician | Evidence ready/not ready · decisions needed · unknowns/gaps · consent scope | Approve-and-create-reminder · save fact edit · send/export · break-glass |
| Regulator / auditor | Compliance state as counts+dates · decisions needing attention · consent-trail exceptions · export state | Show trace · export bundle · tamper-check |
| Researcher | Consent/snapshot state · board columns as counts · next owner + since-when | Release snapshot · start research · fork · post question |
| Developer | Build/test state · lane state · diff state · workspace state (synthetic) | Heavy run (gated) · keep an edit · show trace · export. Push/deploy refused by default in voice mode. |
| Admin | Usage/health counts only — never case content by virtue of admin | Apply config · revoke/rotate key · run deletion-SLA action. Secret-value entry is typed-only by design. |

Authorisation is always server-side and re-checked per call; hiding a route
in the client is cosmetics, never the control.

## 10. Voice orb states and the read-back mirror

The orb has two layers: a conversation layer (what is happening between the
person and the app right now) and a thin run ring behind it (background
stage state for clinician/developer views). Priority is
speaking > listening > thinking > confirming > waiting > run-state, and
colour is never the only signal — every state also has distinct motion and
a text label. Reduced-motion freezes motion and keeps the label.

Conversation states (summary; full state table in the voice-UI taxonomy):

| States | Meaning |
|---|---|
| C0 Off / no permission · C1 Idle-ready · C2 Listening | Tap-first entry (no wake word anywhere); permission is asked before the microphone opens. While listening the orb scales with the real voice level; a live microphone with near-zero level for over 3 seconds raises the still-level fault ("I can't hear you — move closer") instead of sitting silent. |
| C3 End-of-turn pending · C4 Writing it down · C5 Thinking | Nothing claims "done" early. Thinking names its reason after 10 seconds — never a bare spinner. |
| C6 Speaking · C7 Interrupted | Tap anywhere stops speech immediately (design target under 200 ms); frozen text plus a resume chip appear. Voice barge-in waits a 350 ms grace window and classifies: backchannel/noise is ignored, a correction or "stop" interrupts. On the current half-duplex lane the honest copy is "tap to stop", never pretend talk-over works. |
| C8 Read-back / confirming | The mirror (§9 rule 3): the heard words or intended action are played/shown back with high-risk tokens (medicine, dose, negation, names) highlighted, plus the caveat that something may still have been misheard. |
| C9 Not sure · C10 Didn't catch · C11 Waiting for you | Ternary uncertainty, always with at most 3 options and never a percentage: heard clearly / unsure about one named part / didn't catch (choice required — never a silent advance, never scored as "No"). |
| C12 Paused/offline · C13 Recoverable error · C14 Done | Work stays saved on the device; errors offer retry from saved audio without re-speaking. |

The read-back mirror pattern (shipped for patient intake answers, generalised
by §9 rule 3 to clinician actions): a voice answer is confirmed, retried
(at most 2 retries), or marked unsure — unsure and exhausted-retry both route
to clinician review with the plain reason shown; tap answers never enter
the mirror. No confidence score exists anywhere in the mirror types.

**Shipped at `3cedd58`:** `apps/web/src/voice/VoiceOrb.tsx` (level-driven orb
from OSS patterns, real recorder RMS, still-level watchdog) plus
`VoiceOrb.test.tsx` — 23 tests passed, full web suite 254 passed over 45 files
(orb integration report, 2026-12-13). Canonical plain-build initial-route
gzip size moved 186.60 KiB (pre-orb, at `5f5dc0d`) → **186.59 KiB**
(post-orb; budget under 200 KiB) in the same report. The current
measured initial route is quoted in `README.md` (measured with
`npm run gates`); the figures here are that report's history.

## 11. Lab evidence board flow

> Status: **API shipped, standalone server unconfigured, no web board
> UI.** The lab engine and evidence-board routes are registered by
> `createApp` (`apps/api/src/lab/`) and fail closed (unconfigured)
> unless an embedder supplies a lab engine/pseudonym secret — the
> standalone server supplies neither, so the live service reports the
> lab unconfigured. The patient web build ships only the labelled
> replay research screen in §4; there is no live literature retrieval.
> Numbers below are the original lab report (2026-12-13), kept as
> history.

Flow: **consent → snapshot → brief → board → signed receipt → follow-ups.**

1. **Consent first.** The researcher-side release requires the patient's
   research consent (default off); the snapshot preview lists fields sent
   vs withheld by *name only* — withheld values are never rendered at any tier.
2. **Snapshot → brief.** A lab brief is produced behind the guardrail gate:
   released, withheld (clinician review — compiled but no content returned),
   or refused. Board claims carry grades with denominators
   (`supports 2 · contradicts 1 · gaps 1`), spans when a projector supplies
   them (otherwise honestly "no span recorded"), and gap cards that stay
   open until answered.
3. **Board.** Released boards render claim cards with grade reasons where
   recorded. Patient tier shows counts only — no grade letters, no passages,
   no clinician questions, no percents at either tier.
4. **Signed board receipt.** On release the route issues a board receipt: an
   Ed25519 signature over the canonical payload digest (per-claim text/span
   digests, stance counts, gaps, clinician questions; the raw tenant id never
   crosses — digest only), stored additively on the board record and exposed
   on the brief and board GET as `receipt {payload, signature, keyLabel,
   publicKey}`. Issuance self-verifies and fails closed; a legacy board with
   no receipt renders `unreceipted` — never a fabricated pass. The key label
   is honest about durability (`pinned:` vs `ephemeral:` per instance).
5. **Follow-ups.** Clinician questions and gaps are first-class board objects
   with a next owner; fork only from draft checkpoints, never past a signed act.

**Withheld semantics:** a withheld brief produces zero claims, zero receipt,
and no board; a consent-denied board renders the denial only. Withheld-field
*values* never appear — field names and counts only, at every tier.

Evidence (lab PR5 report): API targeted set 6 files / **62 tests passed**
(53 pre-existing + 9 receipt tests); web research+i18n 7 files / **69 tests
passed** (65 prior + 4 receipt tests); typechecks clean in api, core, and web.

## 12. Audit ledger and deletion lifecycle (shipped in the public build)

> Status: **SHIPPED in the public build.** The platform audit ledger
> and catalogue emission (§12.1) and the deletion lifecycle (§12.2) are
> wired in the standalone server — see the X13 wiring note in §12.2.
> Numbers below are from the original scratch reports (2026-12-13),
> kept as history.

### 12.1 Audit ledger + catalogue emission

One platform ledger is the copy of record, mirrored once by `eventId`
(ledger first, legacy sink second — no double content). Every row obeys the
catalogue grammar: a snake_case action, and metadata that is numbers and
booleans only (keys at most 32 characters) — transcripts, medicine names,
provider/model names, tokens, and free text never enter metadata; provider
identity stays in provenance/logs. Emission posture is explicit per class:
**fail-closed** where the row is the authority for proceeding (provider
invoked before egress, voice session issued, released research brief,
approval receipt), **fail-open** where the original refusal or error must
stand (provider failures, consent refusals — sent *before* any provider
call — approval refusals, KMS refusals, config/startup). Denials and
cross-tenant probes write ledger/sentinel rows only, never a row in the
victim tenant. Startup failures that happen before any store exists are
emitted as one-line structured `boot_refused` logs (reason enum + booleans
only); successful boot appends `config_applied` posture booleans (key
presence flags, never values).

Evidence (audit PR3 report): new `audit-catalogue.test.ts` — **34 tests
passed** (per-class emission, payload allowlists, sentinel scans,
fail-closed vs fail-open, cross-tenant safety); targeted set **19 files /
282 tests passed**; api/core/governance typechecks pass. Explicitly not in that original
slice: SCIM rows (descoped, asserted zero — SCIM routes were later
removed entirely, §8), a general audit query/export endpoint beyond
the regulator trace/bundle endpoints, and a Postgres-backed ledger
store (the standalone server uses a JSON-file ledger).

### 12.2 Deletion lifecycle — certificates and tombstone replay

Lifecycle: **request → verify identity/authority → freeze then shred →
purge live copies → certificate → backup expiry.** The request creates a
`deletionId` (status is polled by that id, never by case id); the freeze
instant stops uploads, approvals, provider calls, and exports authorising
against the record; purge removes payload and child rows, board records,
and issues the browser/provider completion steps; two-step close records
`certified` at purge and `closed` only after backup expiry (defaults
proposed in the E5 design: purge + certificate within 72 hours of request,
backups expire within 30 days — all **[OWNER-SET]**). The deletion
certificate is digest-only (what was erased/sealed, counts, dates, backup
expiry) and survives as evidence after the payload is gone; consent/audit
evidence retention is decided per class in a signed erasure matrix
(erase / seal-until-expiry / retain-evidence), defaulting fail-closed to
sealing, never silent erase or silent retain. Legal hold pauses the clock
without resetting the record, and a preserved payload is sealed so normal
reads return as-if-shredded.

**Tombstone replay:** because backups are point-in-time copies, a restore
must replay tombstones into the restored store (`applyTombstonesOnRestore`)
so a deleted case cannot resurrect — the certificate store is the replay
source, and the restored case carries the deletion id with no marker content.

**X13 wiring (2026-12-14):** the built-in SQLite and Postgres case stores
implement `tombstoneCase` (a `case_tombstones` side table; child rows shredded
in one transaction, the id retired forever, the stub still resolving its
tenant). `DELETE /v1/cases/:id` in the composed app now drives the register —
create/reuse, verify as the caller, then purge (tombstone + signed
certificate) — instead of a hard delete; a legal hold or rejected entry
answers 409 with the case untouched, and an embedder store without tombstone
support fails closed (500) before any shred. Direct `registerCaseRoutes`
registrations without a register keep the legacy hard-delete path. The
standalone server starts the deletion purge scheduler
(`SANCHO_DELETION_WORKER_INTERVAL_MS`, default 5 min, immediate first sweep),
re-enumerating tenants from the case store on every pass; route-driven
deletions emit the fail-closed `case_deleted` platform event, scheduler-driven
purges emit `deletion_purged`. Proven end to end on SQLite:
delete → backup → restore → replay → case absent, certificate verifies
(`apps/api/test/deletion-continuity.test.ts`).
The Postgres register is env-gated and fail-closed (`SANCHO_DELETION_STORE`
unset keeps today's JSON/memory behaviour byte-for-byte; `postgres` without
a valid connection string, or with the `pg` driver missing, exits boot with
a named error — there is no silent fallback). No DDL is applied at boot; the
operator applies the migration first.

Evidence at landing (deletion PR6a report, 2026-12-13; historical): targeted set **14 files / 251 tests passed,
5 skipped** (live-Postgres tests skip cleanly without their env var and
refuse any database whose name lacks `test`); licence gate passes over
**41 direct dependencies** including `pg` 8.23.1 (MIT). Boot itself is
typecheck/build-verified only in that slice — composed boot was not
run then; composed boot on SQLite is now exercised by the X13
continuity tests in §12.2.

## 13. Status honesty box — shipped in public vs integrating

Verified against this tree on 2026-12-14 (post-X18 main `412e98f`, plus
the X19 doc refresh). "Not in the standalone server" means the code
ships (library/embedder surface) but `server.ts` does not configure
it, so the live service reports it unconfigured — do not demo those
as live.

| Shipped in public build | Not in the standalone server / not yet shipped |
|---|---|
| Patient voice/tap intake, emergency `tel:112` screen, clinician review (demo-case workspace in demo builds; gateway case-store inbox + server-enforced signature approval in live builds, R3; OIDC bearer auth, X5), research **replay** screen (labelled, synthetic), guardrail explorer + governance `guardAction`, signed clinician receipts with pinning (X15) + offline verifier, Android shell + offline WebView smoke test, level-driven voice orb | Lab evidence-board **web UI** and live literature retrieval — lab API routes ship config-gated (§11); the standalone server does not configure the lab |
| Platform audit ledger + catalogue emission (§12.1); regulator audit-event/trace/bundle endpoints; JSON-file ledger for any case-store kind when `SANCHO_AUDIT_LEDGER_PATH` is set (W13) | Postgres-backed audit ledger store (standalone ledger is JSON-file or in-memory) |
| Deletion register, tombstone replay, purge scheduler on the SQLite/Postgres stores, signed deletion certificates (X13); Postgres RLS policies + unified `app.tenant_id` GUC shipped in the schema (X14, operator-applied) | Sovereign compose full boot on Postgres is not proven in this environment (render/config-checked; schema applies as an owner step) |
| Appointments: web calendar + local store, and API routes registered by `createApp` (in-memory store by default in the standalone server) | Durable appointments sync (ICS/Google) — needs an embedder-supplied persistent appointment store |
| Live host: `sancho` systemd unit + SQLite store + daily backups (optional age encryption, X17) + readiness/metrics/request-id (X3; metrics off unless enabled); demo compose (`docker-compose.yml`) for a local look | CMEK encryption of stored case records — the local KMS provider boots (X16) but the built-in stores do not yet route records through `PhiCodec` (§8) |
| Clinician inbox reads the case store in live builds (R3) | Approve-by-voice clinician mirror (§9/§10 design; X23) |

---

## Related documents

- [`docs/GUARDRAILS.md`](GUARDRAILS.md) — guardrail design and hard rules
- [`docs/PROVIDERS.md`](PROVIDERS.md) — real ASR/TTS/chat provider wiring, env vars, fail-closed behaviour, and the `check-providers` operator check
- [`docs/decisions/0001-governance-boundary.md`](decisions/0001-governance-boundary.md) — governance boundary ADR
- [`../SECURITY.md`](../SECURITY.md) — how to report a vulnerability privately
