# Demo script

Six-minute stage script for the `https://sancho.dirgha.ai` demo build
(synthetic data only). Strings below are the exact on-screen strings at
v0.2.2. Honest labels stay attached: scripted/demo voice where applicable,
research brief is a labelled replay, no clinical-validation claim.
Every screen shows the R1 top strip `Demo data — synthetic, not real
patient data` in this demo build; if it is missing, you are not on
a demo build.

**Stage rules:** never tap `Call 112`; never reload mid-approval; if a live
beat fails, narrate the labelled replay instead of debugging on stage.

| # | Route | On screen | Say / do |
| :--- | :--- | :--- | :--- |
| 0 | `/` | `Your care, in your words` · CTA `Consult Sancho` → `/intake`; chips `Watch Kamla demo` → `/demo-v5`, `Research demo` → `/research`; footer `Emergency 112` | Orient. |
| 1 | `/intake` (= `/voice`, `/chat`, lazy `ChatPage`) | Header `New health chat`; placeholder `Speak or type…`; thinking `Sancho is thinking…`; pane `What you shared`; disclaimer `Guidance only — call emergency services for urgent symptoms.` | Type/speak one concern, show send. Do **not** use retired guided strings (`Question 1 of 7`, `Start questions`) — that UI is unrouted. Starter chips send their label as the first message. Red-flag phrases (e.g. chest pain, trouble breathing) get the demo 112 reply text. |
| 2 | `/emergency` | Eyebrow `Offline Emergency Safety`; `Emergency help`; `This answer may need urgent attention. Please seek emergency help now.`; link `Call 112` (`href="tel:112"`); `Back to start` → `/chat` | **Never tap Call 112.** Show the link, then Back. |
| 3 | `/clinician` | `Clinician inbox`; pill `Emergency 1`; card `Asha demo`; mirror `Approve reminder tomorrow morning for Asha demo`; buttons `Approve` → `I have read it` → `Confirm` → `Confirmed` | Two-step mirror approval in place (URL stays `/clinician`). Alt case page `/clinician/cases/10000000-0000-4000-8000-000000000001`: `Approve and create reminder` → dialog `Confirm reminder` / `Confirm approval` → `Approved. Reminder created from the clinician-approved instruction.` Demo approval is client-side; the gateway signature path is separate (see README). |
| 4 | `/research` | `Personal research plan`; button `Play guided demo`; Step 1 state OFF: `Research sharing is OFF. The guard blocks the research brief.` + guard `refuse`, `Research brief blocked by the guard`; Step 3 label `REPLAY - recorded synthetic example`, footer `Research synthesis - non-diagnostic, requires clinician verification` + `diagnostic: false · prescription: false · clinicalAuthority: false · synthetic: true`; Step 4 `Step 4 — Evidence board` → `Board not available for this replay fixture`; `Hear the summary` | Show OFF/refusal first, then one-tap `Play guided demo` (consent ON, persisted for this tab session only — fresh tab starts OFF). Point at REPLAY label + invented papers (`synthetic-t2d-001`). |
| 5 | `/receipt` | `Verify a signed approval`; pill `Receipt check`; verdict `Verified — Signature checked. This record has not been changed.`; collapsed `Clinician? Open verifier tools` → `Tamper with a field` → `Not verified — Signature does not match. This record may have been changed. Please ask the clinic.` → `Restore the receipt` | Verify → tamper → restore. Default receipt is the bundled demo one; `?caseId=` loads a case receipt. |
| 6 | `/family` (then `/share`) | `Family`; `Each person has their own private record. Adding someone here does not share your records with them.` (empty state: `No family members yet. Add a person below.`) · `/share`: `Sharing`; `You are not sharing with anyone right now.` | Read-only beat; don't add real people. |
| 7 | `/developer` | Denied by default: `Not available` — `This page is not available. Safety checks for your care stay in your care app.` | Say: role-gated stub (patient role). Do not promise the test-only developer shell live. |
| opt | `/demo-v5` | `Kamla Devi` scripted EN/HI lines (routes detail: `A scripted synthetic voice demo — not live AI.`) | Fixed-text walkthrough; no microphone, no live model. |

## Fallback ladder

1. Any live beat fails → narrate the recorded mobile demo as a labelled
   replay (filenames/SHA-256 in the presenter's preflight sheet, kept
   outside this repo).
2. "Show the swarm/research" deep-dive → labelled recorded replay only;
   there is no live swarm service in this build.
3. Clinician-surface questions → labelled synthetic replay.
4. Patient-experience/Hinglish questions → labelled simulated-voice replay.

## Never say

- "Live swarm", "live research agent", "live ASR understood me" (voice in
  demo is scripted/tap-mirror unless a real provider key is configured).
- "Server-enforced approval in the UI demo" — demo approval is client-side.
- Any clinical accuracy, certification, or compliance claim.
