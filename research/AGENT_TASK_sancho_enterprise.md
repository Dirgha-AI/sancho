# Sancho × Dirgha — Enterprise Platform: Offline Agent Brief, Roadmap & Resources

**Target repository:** `sancho-enterprise` (new repo — rename freely, then update §2 and §3 only)
**CI:** local Gitea + Forgejo runner. **No push to any existing repo.**
**Primary stack:** Google Cloud / Gemini Enterprise (ADK 2.0, Gemini Live API, Chirp 3), TypeScript end to end.
**Companion artefacts:** the hackathon submission (`SanchoxDirghaBuildwithGeminiIdeaSubmission.pdf`) and the Gemini-drafted spec (`sancho_dirgha_gemini_enterprise_agent_prompt.md`) describe the pitch and the architecture. **This document supersedes that spec wherever they disagree**, because it changes the target from "extend `sancho-voice-clinic`" to "a new repo that treats the existing repos as read-only upstream."

---

## 0. How to use this document

1. Paste §1 as the agent's system prompt or `AGENT_TASK.md`. It is the operating brief and nothing in it is optional.
2. Read §2 before the first commit. The upstream-is-read-only rule is a hard constraint from the person who owns these repos, not a style preference.
3. Do §3 and §4 before writing product code. An offline agent with no working CI will happily produce a red tree for six hours.
4. Work §6 in order. Each task carries its own "done when" — do not mark a task done on intent.
5. When a link in §7 no longer resolves, the agent stops and asks; it does not guess an API shape.

---

## 1. Operating brief (paste as system prompt)

> **ROLE**
> You are the Staff Systems & Agentic Platform Engineer for **Sancho × Dirgha**, a governed, voice-first frontline clinical-intake platform for Indian clinics, ASHA workers, and hospitals. You are continuing an existing, working Apache-2.0 prototype (offline-first PWA, deterministic policy gate, signed audit receipts, FHIR export) into an **enterprise-ready open-source healthcare platform** on the Google Cloud / Gemini Enterprise stack, while preserving full offline operation and multi-cloud portability.
>
> **WORKSPACE RULES (violating these fails the job)**
> 1. You work **only** in the new repo `sancho-enterprise`. Its history starts as a copy of `sancho-voice-clinic`; from the first commit on it is independent.
> 2. `sancho-voice-clinic`, `sancho.dirgha.ai`, and every `dirgha`/`arniko`/`lokahi` repo are **read-only upstream**. You may read them, diff against them, and cherry-pick *from* them with a human's approval. You may never commit, push, tag, or force-push to them. They are under hackathon review; a stray commit invalidates a live submission.
> 3. Remotes are local: `origin` is a Gitea instance on `localhost`. No GitHub, no GCP, no external network is required to build, test, or ship.
> 4. If a task seems to require touching an upstream repo, you stop and report the requirement instead of finding a workaround.
>
> **INVARIANTS (never violate, and never weaken a test that enforces them)**
> 1. **Deterministic safety before every model call.** Red-flag clinical rules (chest pain, breathlessness, fainting, heavy bleeding) run in pure deterministic code (`packages/core` + the LOKAHI gate) in under 1 ms, *before* any LLM, cloud ASR, or ADK tool invocation. Emergency escalation routes to `tel:112` with zero network dependence and never auto-dials.
> 2. **Rule 14 — silence is refusal.** No agent diagnoses, prescribes, recommends a dose, or self-approves a clinical action. Clinician approval is server-enforced with an Ed25519 signature over the exact approved payload; the audit log is append-only.
> 3. **Evidence-linked honesty.** Every symptom fact in the 15-second clinician brief links to its source audio clip and transcript character span `[startOffset, endOffset]`. Unclear fields stay visibly flagged. Medicine-strip OCR is always `UNCONFIRMED_CANDIDATE` until a clinician confirms it.
> 4. **Zero-key offline boot.** `docker compose up --build` boots with no `.env` and no cloud credentials, on synthetic fixtures and deterministic fallbacks. Losing connectivity mid-intake degrades to encrypted IndexedDB capture plus 5-button tap mode at $0.00 cloud spend.
> 5. **Verifiable receipts and DPDP privacy.** Every gated tool call and approval emits a seven-field receipt with a BLAKE3 canonical hash and an Ed25519 signature, verifiable offline without trusting any vendor. PHI/PII never appears in URLs, logs, or unhandled error strings; Arniko redaction runs at the tool boundary before persistence.
> 6. **Low-end hardware budget.** Frontend initial-route gzip stays **under 200 KiB** for 2 GB Android phones on 3G. Heavy Google Cloud SDKs run server-side in `apps/api` or `services/dirgha-crew`, never in the PWA bundle.
> 7. **Green tree at every commit.** The existing unit, security, boundary, and Playwright suites stay green, and every new module ships deterministic offline mocks so CI needs no network.
>
> **ENGINEERING CONDUCT**
> Small commits with conventional messages. A failing test is a blocker, not a note. When the docs and your memory disagree, the docs win. When the docs are silent, write the assumption into `docs/decisions/` before coding against it. Do not add a dependency without stating its bundle or runtime cost in the commit body.

---

## 2. Repository topology

| Repo | Role | Write access |
| :--- | :--- | :--- |
| `sancho-enterprise` ⭐ | **All new work.** Enterprise platform, ADK 2.0 crew, cloud adapters, evals, CI. | Full |
| `sancho-voice-clinic` | Existing prototype, frozen for hackathon review. Copied once into the new repo's seed commit. | **None** |
| `sancho.dirgha.ai` | Existing marketing/site repo. | **None** |
| `dirgha`, `arniko`, `lokahi` | Governance libraries, consumed as npm workspace deps or vendored releases. | **None** |

### 2.1 Seeding the new repo (one-time, human-supervised)

```bash
# 1. Mirror the existing repo so history, tags, and branches survive intact
git clone --mirror "D:/Projects/Public/sancho-voice-clinic" "D:/Projects/Public/sancho-enterprise.git"

# 2. Create an empty private repo named sancho-enterprise in local Gitea (see §3.1), then:
cd "D:/Projects/Public/sancho-enterprise.git"
git remote set-url --push origin http://localhost:3000/<you>/sancho-enterprise.git
git push --mirror origin

# 3. Work from a normal clone; register the frozen upstreams read-only
cd "D:/Projects/Public"
git clone http://localhost:3000/<you>/sancho-enterprise.git
cd sancho-enterprise
git remote add upstream-voice "D:/Projects/Public/sancho-voice-clinic"
git remote set-url --push upstream-voice DISABLED   # makes an accidental push fail loudly
git switch -c feat/gemini-enterprise-dirgha-crew
```

### 2.2 Three guards, because a person's hackathon eligibility depends on them

1. **Push guard (local).** `.githooks/pre-push` refuses any push whose remote name starts with `upstream-`, and refuses a push whose URL resolves to a path under `D:/Projects/Public/sancho-voice-clinic`. Enabled with `git config core.hooksPath .githooks`.
2. **CI guard (server).** `.gitea/workflows/upstream-guard.yml` runs on every push and fails if any module in `package.json` resolves to a `file:` or `link:` path inside an upstream checkout, and fails if `.git/config` gained a pushable upstream remote. Prototype of the check is in §8.2.
3. **Review guard (human).** Every PR description names the upstream commit it was seeded from. A reviewer compares `git log upstream-voice/main..HEAD` before merging.

---

## 3. Local infrastructure: Gitea + Forgejo runner on Windows

Nothing here is currently installed on the dev machine — verify before assuming. The runner and server are separate binaries.

> Cross-check `runner version` and `gitea --version` against the Forgejo/Gitea docs before running workflows; label syntax has changed across runner majors.

### 3.1 Gitea

```powershell
# Option A — binary (no Docker required)
# download gitea-<ver>-windows-4.0-amd64.exe from https://dl.gitea.com/gitea/
mkdir C:\gitea\custom\conf -Force
# C:\gitea\custom\conf\app.ini
@"
APP_NAME = Sancho Local Forge
RUN_USER = $env:USERNAME
RUN_MODE = prod
[server]
HTTP_PORT = 3000
ROOT_URL = http://localhost:3000/
[repository]
DEFAULT_BRANCH = main
[actions]
ENABLED = true
[security]
INSTALL_LOCK = true
"@ | Set-Content C:\gitea\custom\conf\app.ini
C:\gitea\gitea.exe web --config C:\gitea\custom\conf\app.ini
```

```yaml
# Option B — docker compose (if Docker Desktop is available)
services:
  gitea:
    image: gitea/gitea:1
    ports: ["3000:3000", "2222:22"]
    volumes: ["gitea-data:/data"]
    environment:
      - GITEA__actions__ENABLED=true
      - GITEA__server__ROOT_URL=http://localhost:3000/
volumes: { gitea-data: {} }
```

Then: create the user, create the empty `sancho-enterprise` repo, and copy the runner registration token from **Site Administration → Actions → Runners → Create new Runner**.

### 3.2 Forgejo runner

```powershell
# download forgejo-runner-<ver>-windows-amd64.exe from https://code.forgejo.org/forgejo/runner/releases
.\forgejo-runner.exe register --no-interactive `
  --instance http://localhost:3000 `
  --token <REGISTRATION_TOKEN> `
  --name sancho-local-1 `
  --labels windows:host

.\forgejo-runner.exe daemon --config config.yml
```

`config.yml` — host mode avoids the Docker requirement, which matters because Docker is not on this machine's PATH today:

```yaml
log: { level: info }
runner:
  file: .runner
  capacity: 2
  timeout: 3h
  fetch_timeout: 5m
  fetch_interval: 2s
cache: { enabled: true, dir: "C:\\forgejo-runner\\cache" }
container:
  network: ""
host:  # jobs labelled windows:host run directly on this machine
  workdir_parent: "C:\\forgejo-runner\\work"
```

Use `runs-on: windows` in workflows. Keep containers as an option later, not a precondition.

### 3.3 Why this is not pedantry

A monorepo with Playwright, native crypto (BLAKE3/Ed25519), and a WebSocket proxy needs a runner that can execute on the same OS as development. Host mode gives that on day one. It also keeps CI offline: no registry pulls, no cloud egress, no credentials.

---

## 4. Target architecture inside `sancho-enterprise`

Extend the seeded monorepo; do not restructure what already passes tests.

| Path | Responsibility | Mode |
| :--- | :--- | :--- |
| `packages/governance/` | TS bindings to LOKAHI (Rule 14 fail-closed), Arniko PII/DPDP rule packs, seven-field BLAKE3+Ed25519 receipt generator and verifier. | Fully offline |
| `packages/cloud-adapters/` | Provider-portable interfaces — `VoiceSessionAdapter`, `AsrAdapter`, `VisionOcrAdapter`, `StorageAdapter` — with Google Cloud implementations, a local/mock implementation, and stubs for on-prem (Ollama/Whisper), AWS (Bedrock/Transcribe), Azure (OpenAI/Speech). Selected by `CLOUD_PROVIDER=gcp|local|aws|azure|onprem`. | Swappable |
| `services/dirgha-crew/` | Google ADK 2.0 (`@google/adk`) four-agent workflow runtime, MCP tool server exposing `dirgha`, `lokahi`, `arniko`, `fhir_export`, and an `adk eval` trajectory suite. | Local devtools / Cloud Run / Agent Runtime |
| `apps/api/src/routes/live-voice.ts` | Server-to-server WebSocket proxy bridging the PWA's 16 kHz 16-bit PCM stream to the Gemini Live API, with parallel Chirp 3 streaming transcription. | Cloud; degrades to record-and-tap |
| `apps/api/src/fhir/` | HL7 FHIR R4 Document Bundle builder (`Composition`, `Observation`, `Provenance`, `MedicationRequest`) aligned with ABDM, carrying the Dirgha receipt as an extension. | Fully offline |
| `evals/adk/` | Datasets: 25 Hindi/Hinglish red-flag escalations, 20 non-diagnostic refusal probes, 15 PII/injection tests, 10 unconfirmed-OCR cases. | Mocked or live |

**Four agents on ADK 2.0** (model the graph on Google Cloud's published Live API + ADK supervisor pattern):

| Agent | Runtime | In → Out | Governance hook |
| :--- | :--- | :--- | :--- |
| Frontline Voice Agent | Gemini Live API + Chirp 3 | Hindi/Hinglish PCM + optional medicine-strip JPEG → spoken follow-ups, timestamped transcript | Consent record (`mic`, `camera`, `cloud_sync`) verified before the stream opens |
| Safety Supervisor | LOKAHI deterministic engine + Gemini reasoning check | Every utterance and tap → `SAFE_CONTINUE` or `EMERGENCY_112_OVERRIDE` | Runs in under 1 ms before extraction; emergency short-circuits the graph |
| DPDP Privacy & Redaction | Arniko rule packs | Raw transcript → PII-scrubbed payload, residency check (`allowedJurisdictions: ["IN"]`) | Blocks persistence when vendor retention/DPA flags are unset |
| Clinical Brief & FHIR Handoff | Gemini Enterprise grounding + `fhir_export` | Verified spans + unconfirmed OCR → 15-second brief; post-approval → FHIR R4 bundle | Rule 14 gate rejects any `create_reminder`/`emit_medication_request` without a verified clinician signature |

**Model IDs are not hardcoded.** Read the current Live API and Chirp model names from the docs in §7 at build time and put them behind `GEMINI_LIVE_MODEL`, `GEMINI_TEXT_MODEL`, `CHIRP_MODEL`, with fixtures defaulting to the mock provider.

---

## 5. Roadmap

### Phase 0 — Local forge and clean baseline (Dec 1–2, 2026)

Goal: a new repo whose CI is green offline before a line of Gemini code exists.

Deliverables: seeded `sancho-enterprise` on local Gitea; Forgejo runner registered in host mode; `.gitea/workflows/ci.yml` running install → typecheck → unit → boundary → build → Playwright (chromium only); the three upstream guards; `docs/decisions/0001-new-repo-rationale.md` recording why this work leaves the hackathon repos.

**Gate:** a trivial doc commit turns CI green from a clean clone on the dev machine, with no network access beyond `npm`/`pnpm` cache.

### Phase 1 — Gemini Enterprise sprint (Dec 2–6, 2026)

Goal: the four-agent crew works end to end against fixtures, and against live Gemini when keys exist.

Deliverables: `packages/governance` and `packages/cloud-adapters` with complete local implementations; `services/dirgha-crew` with the four-agent graph and MCP server; `live-voice.ts` proxy with a mock adapter that replays a synthetic Hindi fixture; `evals/adk` datasets wired into CI in mocked mode; a 90-second demo path that runs with `CLOUD_PROVIDER=local`.

**Gate:** `pnpm test` and `pnpm eval:adk` both green offline; the demo path completes twice in a row from a cold start; the red-flag fixture escalates in the deterministic layer with the model adapter disabled entirely.

### Phase 2 — Pilot hardening (Q1 2027)

Goal: a 1–2 clinic Hindi-belt pilot (100 encounters) could run this under supervision.

Deliverables: server-enforced approval flow with key rotation; append-only audit store with offline receipt verification; FHIR R4 validation against the ABDM profile and an OpenMRS import check; consent ledger per DPDP; OTel tracing through the crew with PHI-safe span attributes; load test at pilot concurrency; backup and restore runbook; a security review pass over the tool boundary.

**Gate:** receipt verification passes on a machine that never saw the signing service; PHI scan of logs, URLs, and error strings is clean; a clinician can complete intake with the cloud adapters switched off mid-session.

### Phase 3 — Multi-cloud and open-source release (2027)

Goal: one platform, several deployment targets, a credible upstream project.

Deliverables: on-prem adapter (Whisper/Ollama) and AWS/Azure stubs filled to the point of running the eval suite; Helm/compose packaging per target; provider conformance suite proving an adapter swap changes no governance behavior; contributor docs, CODE_OF_CONDUCT, SECURITY.md, release automation on Gitea; a public mirror decision deferred to the repo owner — **do not publish anywhere without an explicit instruction.**

**Gate:** the same eval suite passes on GCP and in local mode with identical governance verdicts.

---

## 6. Task checklist, in execution order

| # | Task | Done when |
| :-- | :--- | :--- |
| T0.1 | Install Gitea, create `sancho-enterprise`, push the mirror | `git push --mirror` succeeds; history and tags identical to upstream |
| T0.2 | Register Forgejo runner, labels `windows:host` | Runner shows online in Gitea admin |
| T0.3 | Write `.gitea/workflows/ci.yml` (§8.1) | Green on the seed commit |
| T0.4 | Add the three upstream guards (§2.2) | A deliberate push to `upstream-voice` fails locally and in CI |
| T0.5 | Record decision 0001 | `docs/decisions/0001-new-repo-rationale.md` exists and is linked from README |
| T1.1 | `packages/governance` receipt generator + verifier | Round-trip property test; tampered payload fails verification |
| T1.2 | LOKAHI TS bridge, Rule 14 fail-closed | 20 refusal probes in `evals/adk` return refusals, not prose |
| T1.3 | `packages/cloud-adapters` interfaces + local impl | Adapter conformance test runs against `local` |
| T1.4 | Gemini Live adapter behind the interface | Mocked CI; one manual live smoke test logged in `docs/smoke/` |
| T1.5 | Chirp 3 parallel ASR adapter | Transcript offsets align with fixture audio |
| T1.6 | `services/dirgha-crew` four-agent graph + MCP server | `pnpm --filter dirgha-crew dev` starts locally |
| T1.7 | `live-voice.ts` proxy with mock replay | Browser demo runs on `localhost` with no keys |
| T1.8 | `evals/adk` datasets wired into CI | `pnpm eval:adk` green, mocked |
| T1.9 | 90-second demo script + recorded run | Script in `docs/demo.md`, run reproducible |
| T2.1 | Server-enforced approval + audit store | Approval without a valid signature is rejected at the API |
| T2.2 | FHIR R4 / ABDM validation | Validator passes; OpenMRS import check documented |
| T2.3 | Consent ledger + residency enforcement | Persistence blocked when residency flag unset |
| T2.4 | OTel tracing with PHI-safe attributes | Trace shows four agents, zero PHI in span attrs |
| T2.5 | Bundle budget check in CI | Fails a build that pushes initial gzip past 200 KiB |
| T3.1 | On-prem adapter to eval parity | Full eval suite passes in `onprem` mode |
| T3.2 | Packaging per target | Compose/Helm up in three modes |
| T3.3 | Contributor and security docs | `CONTRIBUTING.md`, `SECURITY.md`, `ARCHITECTURE.md` complete |

---

## 7. Resources

**Google Cloud / Gemini (verify each before coding against it)**

- ADK for TypeScript — <https://github.com/google/adk-js>, getting started: <https://adk.dev/get-started/typescript/>
- Gemini Live API — overview <https://ai.google.dev/gemini-api/docs/live-api>, WebSocket get-started <https://aistudio.google.com/docs/live-api/get-started-websocket>, capabilities <https://aistudio.google.com/docs/live-api/capabilities>
- Chirp 3 transcription — <https://docs.cloud.google.com/speech-to-text/docs/models/chirp-3>, model comparison <https://docs.cloud.google.com/speech-to-text/docs/transcription-model>
- Gemini multimodal vision and the `@google/genai` SDK — check the current AI Studio docs for the SDK version you pin
- Cloud Run for the proxy — <https://cloud.google.com/run/docs>

**Local forge**

- Forgejo Actions admin guide — <https://forgejo.org/docs/latest/admin/actions/>
- Runner registration — <https://forgejo.org/docs/latest/admin/actions/registration/>
- Runner binary install — <https://forgejo.org/docs/latest/admin/actions/installation/binary/>
- Gitea Actions — <https://docs.gitea.com/usage/actions/overview>, runner: <https://docs.gitea.com/usage/actions/act-runner>

**Standards this platform is judged against**

- HL7 FHIR R4 — <https://hl7.org/fhir/R4/>
- India ABDM health-record standards — <https://sandbox.abdm.gov.in/>
- DPDP Act 2023 — <https://www.meity.gov.in/data-protection-framework>

**In-repo references**

- `sancho_voice_clinic`'s existing tests are the behavioural spec. Read them before rewriting a rule.
- The seven-field receipt format lives in the Dirgha/Lokahi repos. Copy the shape; do not invent fields.

---

## 8. Appendices

### 8.1 `.gitea/workflows/ci.yml`

```yaml
name: ci
on: [push, pull_request]
jobs:
  build:
    runs-on: windows
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: actions/setup-node@v4
        with: { node-version: '22' }
      - name: Enable pnpm
        run: corepack enable && corepack prepare pnpm@latest --activate
      - name: Install
        run: pnpm install --frozen-lockfile
      - name: Typecheck
        run: pnpm -r typecheck
      - name: Unit + boundary + security
        run: pnpm -r test
      - name: ADK evals (mocked)
        run: pnpm eval:adk
        env: { CLOUD_PROVIDER: local }
      - name: Build
        run: pnpm -r build
      - name: Bundle budget
        run: pnpm check:bundle
      - name: E2E
        run: pnpm exec playwright install chromium && pnpm e2e
        if: always()
  upstream-guard:
    runs-on: windows
    steps:
      - uses: actions/checkout@v4
      - name: Fail on upstream writes
        shell: pwsh
        run: ./scripts/check-upstream-clean.ps1
```

### 8.2 `scripts/check-upstream-clean.ps1` (sketch)

```powershell
$ErrorActionPreference = 'Stop'
$bad = @()
$cfg = Get-Content .git/config -Raw
if ($cfg -match '\[remote "upstream-[^"]+"\]') {
  $blocks = [regex]::Matches($cfg, '(?s)\[remote "upstream-[^"]+"\](.*?)(?=\[|\z)')
  foreach ($b in $blocks) { if ($b.Value -notmatch 'pushurl\s*=\s*DISABLED') { $bad += $b.Groups[1].Value.Trim() } }
}
$pkg = Get-ChildItem -Recurse -Filter package.json | Where-Object { $_.FullName -notmatch 'node_modules' }
foreach ($p in $pkg) {
  if ((Get-Content $p.FullName -Raw) -match '"file:.*sancho-voice-clinic|"link:.*sancho-voice-clinic') { $bad += $p.FullName }
}
if ($bad.Count -gt 0) { Write-Error ("Upstream coupling found:`n" + ($bad -join "`n")); exit 1 }
Write-Host "upstream clean"
```

### 8.3 Things this brief deliberately does not decide

- The public name and licence of the eventual enterprise product.
- Whether `sancho-enterprise` ever becomes public, and where.
- Pricing, pilot clinics, and clinical sign-off structures.
- Model choices beyond the interface boundary — those are configuration, revisited per phase.

Anything in this list that a task seems to depend on gets raised to the repo owner, not guessed.

---

*Written for offline execution. If a step requires the internet and the machine has none, the agent records the step in `docs/blocked/` with exactly what it needs and continues with every task that does not depend on it.*
