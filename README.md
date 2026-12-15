<div align="center">

# Sancho — the enterprise clinical platform

**One patient's question, their records, and the whole literature — held in
view at once, and checked before anyone decides.**<br/>
Intake (voice, tap, chat, or documents) → one whole-corpus evidence read →
agent audit → clinician decision → signed artifacts. The clinician keeps
the pen. The computer never diagnoses.

</div>


<p align="center">
  <a href="https://sancho.dirgha.ai"><strong>Live demo: sancho.dirgha.ai</strong></a> — synthetic demo data, served from this host by the `sancho` systemd unit (SQLite case store) on port 4000 behind Caddy; a public demo, not a production service.
</p>

> **The whole product in seven steps**
>
> 1. **Intake** — voice, tap, chat, or documents, in the patient's language,
>    offline-first; exact words preserved. Voice is one front door, not the product.
> 2. **Corpus** — the patient's documents plus the open-access literature,
>    fetched with provenance and licence filtering.
> 3. **One whole-corpus read** — a single long-context request (SubQ Savant)
>    sees everything at once and returns a cited evidence map. No chunking, no RAG.
> 4. **Agent audit** — claims checked by tools, conflicts adjudicated, research planned.
> 5. **Sandbox execution** — experiments run under placement policy, local first.
> 6. **Clinician review** — a queue a clinician decides; only their approval
>    creates a reminder or prescription.
> 7. **Signed artifacts** — receipt, FHIR bundle, and replayable manifest.
>    Anyone can verify the run offline.
>
> **Honest scope, in one line:** Sancho is a prototype that runs on synthetic
> (invented) data. It is not a medical device. The spoken phrase packs are
> machine drafts that no native speaker has reviewed yet. The research brief
> shown in the app is a recorded synthetic example, labelled `REPLAY` — it is
> not live research.

**New here?** Start with the [personal research plan](#the-personal-research-plan) below, then [Architecture & flows](docs/ARCHITECTURE.md).

Measured on this tree (2026-12-14, `npm run gates`): initial route **193.51 KiB**
gzip for a plain build (budget under 200 KiB; **195.08 KiB** for the
e2e-mode build with `VITE_DEMO_MODE=true` and `VITE_DESIGN_GALLERY=true`).
Vitest: **2,553 passing** across the workspaces plus the root tests/scripts
config (9 live-PostgreSQL tests skipped). Playwright e2e: **60/60 passing**
in 9 spec files. How these were measured: run `npm run gates` on this tree —
step results land in `tests/results/gates.json`, unit counts in
`tests/results/unit.json`, e2e counts in `tests/results/e2e.json`,
and bundle size from `scripts/size.mjs`. Counts are evidence about
the code, not proof of clinical safety.

**Words used in this README, defined once:** FHIR (Fast Healthcare
Interoperability Resources) is the health-data exchange standard; here it
means an HL7 FHIR R4 document bundle. OCR is optical character recognition —
text read from a photo. TTS is text-to-speech (the app speaking text aloud).
STT is speech-to-text (the app turning speech into text). ASR is automatic
speech recognition, the STT step. PHI is protected health information — health
data that can identify a person. API means application programming
interface — the endpoints (web addresses) the app calls.

## The enterprise platform (the full picture)

Sancho is built to hospital procurement reality: bounded intended use,
role-scoped access, exportable audit, FHIR/ABDM interop roadmap, and a
pilot-as-sale motion with pre-registered metrics and stop rules. The
execution and verification substrate is [Dirgha Science](https://github.com/Dirgha-AI/science)
(sealed evaluators, signed run envelopes) and its Labs layer (sandboxed
jobs under placement policy, whole-corpus evidence synthesis with
deterministic citation verification — live-proven at 1.5M tokens in one
request). No certification is claimed; see "Honest scope" below and
[Architecture & flows](docs/ARCHITECTURE.md).

## Contents

- [The enterprise platform](#the-enterprise-platform-the-full-picture)
- [Who it is for](#who-it-is-for)
- [The personal research plan](#the-personal-research-plan)
- [How the orchestration works](#how-the-orchestration-works)
- [Architecture](#architecture)
- [Quickstart](#quickstart)
- [Languages](#languages)
- [Honest scope: what is not claimed](#honest-scope-what-is-not-claimed)
- [Contributing, security and licence](#contributing-security-and-licence)

---

## Who it is for

Four groups. Each gets the same case, shown differently. The patient's exact
words survive the whole journey.

| Who | Their problem | What Sancho does for them |
| :--- | :--- | :--- |
| **Patients who cannot type or read English comfortably** | Forms assume fast English typing and reading. | Short questions in the chat, spoken aloud and shown on screen. Answer by voice or by typing — `/intake` is the front door. Works offline. |
| **Clinicians** | They re-ask what the form already asked, and paraphrases hide what the patient actually said. | A brief where every line points back to the patient's exact quote, unclear items first. Confirm, edit or reject each fact. Approve in two steps; only then is anything created. |
| **Clinics and community health worker (CHO) programmes** | Low literacy, shared phones, unreliable Wi-Fi, multilingual patients. | Offline-first capture on the device, encrypted at rest, uploaded exactly once when a connection returns. Emergency signs route to `tel:112` with no network at all. |
| **Developers and reviewers** | AI intake demos usually hide their limits. | Open code (Apache-2.0), deterministic safety rules in plain code, synthetic data only, dated test numbers you can re-run, and limits written down in this file. |

### A concrete example: Kamla (synthetic)

Kamla Devi, 64 is a **synthetic demo patient** — not a real person. She is
the patient in the scripted walkthrough at `/demo-v5` (fixed Hindi/English
lines, no microphone, no live model reply) and in the preset data at
`apps/web/src/intake/pathways.ts`. In the demo case her stated medicine and
symptoms reach the clinician labelled as **unconfirmed candidates**.
Nothing becomes a fact until the clinician confirms it.
Demo builds also show the `Demo data — synthetic, not real patient
data` badge at the top of every screen (R1); live builds render
no badge.

---

## The personal research plan

Sancho can turn a person's own case into a question they can research —
while a clinician keeps the pen. The screen lives at `/research` and has
four steps on one screen. Each step is labelled **LIVE** (works today) or
**REPLAY** (a recording, not live).

| Step | Status | What happens |
| :--- | :--- | :--- |
| 1. Separate research consent | **LIVE** | Its own consent, separate from microphone/camera/cloud. Default **OFF** in a fresh tab, in plain language; turning it on is remembered for that tab session only. While it is off, the guardrail refuses `create_research_brief` and the refusal is shown on screen. Nothing is created or sent. |
| 2. Snapshot preview — what would leave this device | **LIVE** | A pseudonym-style case reference (`case_<short>`), age band or "not recorded", scrubbed symptom and medicine lists, and the question in the patient's words — next to an explicit OFF list: name, phone, email and IDs never leave this device. Showing the preview sends nothing. |
| 3. Research brief with citations, gaps and clinician questions | **REPLAY** | A recorded synthetic example, labelled on screen. Its papers are invented (`synthetic-t2d-001`, …) and marked synthetic; no real literature is claimed. Footer: "Research synthesis — non-diagnostic, requires clinician verification", with `diagnostic: false · prescription: false · clinicalAuthority: false · synthetic: true`. |
| 4. Evidence board (spoken summary is inside Step 3) | **Board unavailable for REPLAY; speech where the device allows** | For the recorded example, Step 4 shows "Board not available for this replay fixture" — no board is fabricated. Inside Step 3, "Hear the summary" uses the device's text-to-speech (TTS) path; where no speech voices exist, the button is disabled with that reason shown — never faked. A "Play guided demo" button at the top turns consent on (visible in Step 1), scrolls to the brief, and speaks the summary. |

Two steps are deliberately **not** in this build, and are labelled roadmap:
live literature retrieval behind consent and guard, and clinically reviewed
phrase packs for spoken routing (see [Languages](#languages)).

---

## How the orchestration works

**The one rule, verbatim: rules decide urgency, the model drafts, the
clinician decides.**

Six stages handle a case. The first four are code in this repository (a
four-agent Google ADK — Agent Development Kit — `SequentialAgent`; ADK
agents run in a fixed order). Stage 5 runs today only as the labelled
replay above. Stage 6 is a human, not a model.

```text
Patient speaks/taps        fixed rules first          clinician last
        |                        |                          |
        v                        v                          v
 [1 Frontline] -> [2 Safety] -> [3 Privacy] -> [4 Brief] -> [5 Researcher/Critic] -> [6 Clinician]
   capture          red-flag     scrub IDs      draft from     REPLAY: draft with    confirm / edit /
   words            screen       before cloud   exact quotes   citations + gaps    reject, then approve
        |                        |                          |
        +---- Guard checks every action before it runs -----+
              allow < clamp < clinician_review < refuse
```

| Stage | Its job | It may **NEVER** do this |
| :--- | :--- | :--- |
| **1. Frontline Voice** | Capture spoken or tapped answers; keep the original words. | Decide urgency. Name a diagnosis. Create a reminder or prescription. |
| **2. Safety Supervisor** | Run the deterministic red-flag screen (fixed code, no model) before any AI step. A trigger routes straight to `tel:112`. | Let a model override a triggered flag. Clear a spoken case as "safe" while its phrase pack is still an unreviewed machine draft. |
| **3. Privacy Redaction** | Scrub Aadhaar and PAN (Indian identity/tax numbers), phone and email before any cloud call or log. "DPDP" here means India's Digital Personal Data Protection Act — Sancho is designed for DPDP-style controls; see the limits in [Honest scope](#honest-scope-what-is-not-claimed). | Send identifiers to a cloud provider or a log. Widen what the patient consented to. |
| **4. Clinical Brief** | Draft a brief where every item shows the original quote beside any translation; unclear items stay flagged. | Emit `diagnosis`, `assessment`, `plan`, `triage` or `urgency` fields (the schema rejects them). Smooth an unclear answer into a confident one. |
| **5. Researcher / Critic** (REPLAY today) | In the replay: draft candidate explanations with citations, grades, gaps and clinician questions. | Present invented papers as real literature. Claim diagnostic or prescribing authority (`clinicalAuthority` stays `false`). Run at all without separate research consent. |
| **6. Clinician** (human) | Confirm, edit or reject each fact, then approve in two steps. Approval — and only approval — creates the reminder/prescription and the FHIR record. | (No "never" is needed: this stage is the human check the other five exist to serve.) |

### The guardrail: rules before every action

Before an action runs, a deterministic guard
(`packages/governance/src/guardrail.ts`) classifies it. Postures are ordered
`allow < clamp < clinician_review < refuse`. Detector signals — low or
missing speech confidence, a machine-draft pack, a model draft, a photo
candidate — feed a monotone bridge, `tighten(posture, signal)`, which can
only raise the restriction, never lower it. Consequences:

- A model draft can never create a reminder or research brief on its own.
- A photo (OCR) candidate can never become an instruction; a clinician
  confirms it first.
- A triggered red flag refuses every action except showing the emergency
  screen. Tap input is never affected by speech confidence — the tap mirror
  is always available.
- Unknown actions, sources or signal names fail closed (refuse), not allowed.
- "I don't know" is a valid outcome: the guard abstains to a clinician.

Today the guard is wired into the research-plan action and exported from
`@sancho/governance` for consult and crew actions. It sits *before* the
older machinery and loosens none of it: the red-flag screen still runs
before any model, and the Rule 14 signature gate (below) is unchanged.
Design, tradeoff table and evidence: [`docs/GUARDRAILS.md`](docs/GUARDRAILS.md).
Try it: `node scripts/guardrail-explorer.mjs` prints the shortest bad path
under an unsafe policy (a model draft with no consent creates a reminder),
then a bounded pass over all **240 states** under the repaired policy.

---

## Architecture

### System diagram

```text
PATIENT DEVICE                          SERVER (your machine / clinic server)
apps/web — PWA* + Android shell         apps/api — Hono API gateway**
+---------------------------+           +----------------------------------+
| language -> consent ->    |           | tenant auth (RBAC*) -> cases     |
| chat (voice/text)         |  upload   | approval gate (pinned keys or    |
| red-flag screen (fixed)   |---------> |  403 fail-closed)                 |
| encrypted on-device queue |  exactly  | receipt sealing -> FHIR export   |
| photo -> OCR candidate    |  once     |                                  |
| /research, /receipt       |           |   optional crew bridge ->         |
+---------------------------+           |   services/dirgha-crew (Python)  |
   |   native plugins:                   |     4 ADK agents, Rule 14 gate,  |
   |   alarms, audio, vault              |     MCP* / HTTP sidecar           |
   +-> Android (Capacitor 9)            +----------------------------------+
* PWA = progressive web app (installable web app that works offline).
  RBAC = role-based access control. 403 = HTTP "forbidden" response.
** Hono is the web framework used for the API.
  MCP = Model Context Protocol, a standard way for tools to talk to models.
```

In plain words: speak/tap → red-flag screen — trigger → emergency screen
(`tel:112`, offline); clear/unclear → encrypted queue → API → clinician
brief → approval → receipt + FHIR + reminder.

### Repo map

| Path | What lives there |
| :--- | :--- |
| `apps/web/` | Patient and clinician web app (React PWA, offline-first) plus the Capacitor 9.2.0 Android shell (`org.dirgha.sancho`; native plugins `SanchoAlarms`, `SanchoAudio`, `SanchoVault` in Kotlin), with a service-worker precache for the offline app shell; no APK is published with this release. |
| `apps/api/` | API gateway (Hono): cases, approvals, receipts, FHIR export, tenant auth, provider routes, crew bridge. Stores: memory, JSON file, SQLite; PostgreSQL with row-level security (RLS, `PostgresRlsCaseStore`) when an embedder supplies a database pool. |
| `packages/core/` | Shared deterministic logic: red-flag screen, brief compiler, FHIR R4 builder, language registry, privacy helpers. |
| `packages/governance/` | Rule 14 policy gate, guardrail (`guardAction`/`tighten`), DPDP redaction, Ed25519 receipts. Receipts are signed with Ed25519 (a signature scheme) over BLAKE3 hashes (a fast hash function), so anyone can verify them offline. |
| `packages/cloud-adapters/` | Pluggable speech-to-text (STT/ASR), translate, OCR and voice provider adapters. Tests and demos default to deterministic offline fixtures. |
| `services/dirgha-crew/` | Python crew sidecar: the four-agent ADK `SequentialAgent` (`frontline_voice -> safety_supervisor -> privacy_redaction -> clinical_brief`), Python mirrors of the red-flag screen and redaction, MCP stdio server and HTTP sidecar (`GET /health`, `POST /v1/crew/run`, `POST /v1/tools/call`, port 8100). |
| `crates/lokahi-wasm/` | Rust source for the LOKAHI Rule 14 gate compiled to WebAssembly (WASM, target `wasm32-unknown-unknown`), `packages/governance/wasm/lokahi_gate.wasm`, 16,581 bytes. |
| `scripts/`, `tests/` | Quality gates and end-to-end tests. |
| `docs/`, `deploy/` | Design docs, architecture images, and container config. |

Diagrams in the repo: [system architecture](docs/assets/sancho-architecture.svg) ·
[safety boundaries](docs/assets/sancho-boundaries.svg).
System overview and flow diagrams: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

### The five flows, in brief

1. **Intake (chat).** `/intake`, `/voice` and `/chat` all open the same lazy
   chat; `/consent` and Settings hold language and the three separate
   consents (microphone, camera, cloud). The patient speaks or types; the
   case is sealed on the device and queued, uploaded exactly once when a
   connection returns. Audio and photo bytes stay on the device, only ids
   and transcripts travel. (The older guided-question intake screen remains
   in `apps/web/src/intake/` but is no longer routed.)
2. **Emergency routing.** A triggered case ends at the emergency screen
   (`/emergency`: a `tel:112` call button, works offline; spoken packs are
   still `machine_draft` — see [Languages](#languages)). Anything not
   clearly negative is `unclear` and goes to a clinician; it is never
   labelled safe by default.
3. **Clinician review and approval.** The clinician sees the exact quotes,
   confirms/edits/rejects each fact, then approves in two steps. Only that
   approval creates a reminder and a FHIR `MedicationRequest` (the FHIR
   medicine-instruction record). The gateway path checks the clinician's
   signature against pinned trusted keys and fails closed (`403`, nothing
   stored) when keys are configured and the signature is missing or
   wrong — and in live mode it also refuses unsigned approvals when no
   keys are pinned. Demo mode keeps the unsigned demo path.
4. **Receipts.** A successful gateway approval seals a seven-field BLAKE3 +
   Ed25519 receipt before the record is stored. Anyone can verify it
   offline in a browser at `/receipt` — the page loads the bundled demo
   receipt by default (or a case receipt with `?caseId=`) and shows
   "Verified — Signature checked. This record has not been changed." The
   tamper demo sits behind the collapsed "Clinician? Open verifier tools"
   panel: "Tamper with a field" flips the verdict to "Not verified —
   Signature does not match. This record may have been changed. Please ask
   the clinic." A receipt proves the *record* was not altered. It never
   proves the medicine was right.
5. **Research plan.** Consent (default off per fresh tab) → snapshot preview → labelled
   replay brief with spoken summary → evidence-board step (unavailable for the replay fixture).

Enterprise-shaped controls exist as code and config — OIDC/JWKS
bearer auth (X5), customer-managed encryption keys (CMEK) via a local
key-file KMS provider or an embedder-supplied KMS (X16), PostgreSQL
row-level security (RLS) policies shipped in the schema for the
operator to apply (X14), tenant-scoped JWT (JSON Web Token) auth —
but the standalone build ships none of the external services they
need (identity provider, managed KMS, database server), and the live
host deployment below runs none of them. Treat them as deployment
prerequisites, not a live enterprise deployment.
Architecture decision record: [`docs/decisions/0001-governance-boundary.md`](docs/decisions/0001-governance-boundary.md).

---

## Quickstart

You need **Node 24 or newer** (the `engines` floor in `package.json`;
check: `node --version`) and **npm**. Python 3.12 is
only needed for the optional crew service. Everything below uses synthetic
data and needs **no API keys**.

### Option A — Docker, zero keys (fastest look)

```bash
docker compose up --build
```

Serves the app on `http://localhost:4000` (check `/v1/health` and
`/receipt`). Demo mode is on and the case store is in-memory; nothing is
written to disk and no network services are called (with no provider keys
set — exported provider keys in your shell are passed through and their
live slices merge into demo mode when present). This compose file is
the local look only — the live `sancho.dirgha.ai` host runs the systemd
unit described in [Honest scope](#honest-scope-what-is-not-claimed),
not this appliance.

### Option B — Offline CLI demo (no Docker, no network)

```bash
npm ci
npm run demo:offline
```

Runs intake creation, the deterministic red-flag triage, brief compilation,
server-issued Ed25519 receipt signing (`POST /v1/cases/:id/approve` →
`GET /v1/cases/:id/receipt`), and a 1-byte tamper failure check — with all
outbound network requests blocked (**0 external calls**).

### Option C — Local development and the full gate suite

```bash
npm ci
npm run gates   # typecheck -> lint -> guardrail-explorer -> test -> build -> size -> licences -> security-audit -> e2e
cat tests/results/gates.json   # every step must be "pass", none "not_run"
```

Individual steps: `npm run typecheck`, `npm run lint`, `npm run test`,
`npm run build`, `npm run size` (bundle budgets; needs a prior build),
`npm run e2e`, `npm run licences`.
Contributing rules (synthetic data only, no PHI, no secrets, measure before
you quote a number): [`CONTRIBUTING.md`](CONTRIBUTING.md).

### Option D — Android app (source only; no APK published)

No APK is published with this release. The Capacitor 9.2.0 Android shell
(`apps/web/android`, package `org.dirgha.sancho`, targetSdk 36) is in this
repo: `npm run android:build -w apps/web` builds a debug APK locally. The
web demo above runs the same screens, with native alarms, recording and an
encrypted vault on a real device build.

### Option E — Python crew and live providers (optional)

```bash
python -m venv .venv
# Linux/macOS: source .venv/bin/activate  |  Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r services/dirgha-crew/requirements.txt
python -m pytest services/dirgha-crew/tests -q
python -m dirgha_crew.http_server   # crew over HTTP, port 8100 by default
python -m dirgha_crew.mcp_server    # crew over MCP (stdio)
```

Live calls are opt-in, server-side, and env-gated
(`apps/api/src/providers/factory.ts`): `PROVIDER_MODE` is one of
`demo | gemini | sarvam | whisper | wisprflow`, and demo mode wins when
`DEMO_MODE=true`. With no provider keys set, the demo serves deterministic
fixtures and unconfigured routes fail closed (`provider_unconfigured`).
Set a server-side key to enable a slice: Gemini (`GEMINI_API_KEY`, model
`gemini-2.5-flash`, OCR/extract gap-fill; key sent only in the
`x-goog-api-key` header); Sarvam (`SARVAM_API_KEY` — the adapter's
endpoints and models are marked UNVERIFIED in `sarvam.ts` and were not
checked against a live API); Wispr Flow or Whisper speech-to-text
(`PROVIDER_MODE=wisprflow|whisper` plus keys); chat via SubQ Savant
(`SUBQ_API_KEY`; wins in demo mode), Nebius (`NEBIUS_API_TOKEN`), OpenRouter
(`OPENROUTER_API_KEY`; its model slug is still marked UNVERIFIED in
`openrouter.ts`), or Gemini (`GEMINI_API_KEY`; in live mode its later slice
takes precedence over those); server text-to-speech via ElevenLabs
(`ELEVENLABS_API_KEY`, wins) with HeyGen Voice Turbo over OpenRouter as
fallback; or the self-hosted sancho-speech service (`SANCHO_SPEECH_URL`).
The gateway reaches the ADK crew over HTTP only when `DIRGHA_CREW_URL` is
set, behind rate limiting, tenant auth and cloud consent
(`requireCloudConsent`); unset, it fails closed with
`provider_unconfigured`.

---

## Languages

Language is chosen once; questions, consent, buttons and reminders follow
it. Spoken answers always have a tap mirror. Voice tiers below are from the
bundled language registry — read the last column first.

| Language | Tag | Voice / tap / text | Spoken questions (TTS) | Phrase-pack review |
| :--- | :--- | :--- | :--- | :--- |
| English | `en` | Voice + tap | Yes (machine draft) | `machine_draft` |
| Hindi | `hi` | Voice + tap | Yes (machine draft) | `machine_draft` |
| Hinglish (Hindi, Latin script) | `hi-Latn` | Voice + tap | No (`voice_no_tts`) | `machine_draft` |
| Tamil | `ta` | Voice + tap | Yes (machine draft) | `machine_draft` |
| Arabic (right-to-left, RTL) | `ar` | Transcribe-only + tap/text | No | `machine_draft` |
| French | `fr` | Text + tap only | No | `machine_draft` |
| Spanish | `es` | Text + tap only | No | `machine_draft` |

**The honesty line:** every bundled pack — including English — is
`machine_draft` for red-flag phrases: generated by a machine, **not yet
reviewed by a native speaker or clinician**. So spoken red-flag phrases
do not route cases yet, and no spoken case is ever cleared as "negative
by answer". Spoken cases fail closed as `unclear` for a clinician. Tap
answers work today. (The registry's other review fields differ per
locale — e.g. Arabic medicine/TTS and French/Spanish consent/medicine/
TTS are `missing`, and Hinglish has no TTS; see
`packages/core/src/language/data/languages.json` and the generated
[i18n coverage](docs/i18n-coverage.md) matrix.)

## Honest scope: what is not claimed

Read this section as the project's boundaries. Anything not listed here as
working should be assumed not claimed.

- **No diagnosis, no prescription by computer.** The model drafts; fixed
  rules decide urgency; a clinician decides. Diagnosis-shaped fields are
  rejected by the schema.
- **No clinical validation.** No sensitivity/specificity, no real-clinic ASR
  accuracy, no live voice clinical validation, and no native-speaker review
  of the bundled packs (all `machine_draft`: `en`, `hi`, `hi-Latn`, `ta`,
  `ar`, `fr`, `es`). Sancho is a prototype on synthetic data, not a medical
  device.
- **No live research agent.** The research brief is a labelled replay with
  invented papers. Live literature retrieval is roadmap.
- **No live multi-agent swarm or compute marketplace.** The shipped crew is
  the four-agent ADK sequence in [How the orchestration works](#how-the-orchestration-works).
  Anything beyond that is direction, not a running service.
- **No compliance claim.** Sancho is designed for DPDP-style controls and
  tested with synthetic data. That is not a DPDP, HIPAA (US health-privacy
  law) or other compliance certification, and no third-party FHIR server
  validation is claimed.
- **Demo deployment only.** `sancho.dirgha.ai` serves this tree from the
  host behind Caddy, running the `sancho` systemd unit
  (`deploy/systemd/sancho.service`: unprivileged `sancho` user, env in
  `/etc/sancho/sancho.env`, loopback `127.0.0.1:4000`) in demo mode with
  synthetic data and a durable SQLite case store (plus a JSON audit
  ledger) under `/var/lib/sancho` — not the `docker-compose.yml` demo
  appliance, and not an in-memory store. That is a public demo, not a
  production service. Production still needs an external identity
  provider, managed key custody, backups, and a clinical evaluation with
  reviewed phrase packs and configured provider credentials.

**Roadmap pointers (in this repo):**
[`docs/GUARDRAILS.md`](docs/GUARDRAILS.md) (guard wiring) ·
[`CHANGELOG.md`](CHANGELOG.md).

---

## Contributing, security and licence

- **Contributing:** setup, gates and ground rules (synthetic data only, no
  PHI, no secrets, measured numbers only) are in
  [`CONTRIBUTING.md`](CONTRIBUTING.md). Run `npm run gates` before a pull
  request.
- **Security:** please report vulnerabilities privately — see
  [`SECURITY.md`](SECURITY.md) for how. Do not open a public issue for a
  security problem, and never include real credentials or real personal or
  health information in a report.
- **Licence:** Apache-2.0 — see [`LICENSE`](LICENSE), [`NOTICE`](NOTICE) and
  [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) for third-party
  attributions.

---

*Prototype: research decision support, not medical advice. Synthetic data;
a clinician keeps the pen. Rules decide urgency. The model drafts. The
clinician decides.*
