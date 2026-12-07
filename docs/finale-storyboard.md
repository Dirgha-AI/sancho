# Finale storyboard — Sancho: 3-minute core, 5-minute extended

Written from `docs/finale-runbook.md`, `docs/finale-qa.md`,
`docs/model-provenance.md`, and `scripts/demo-offline.mjs` only. Demo data is
synthetic and labelled synthetic on screen. Rehearse aloud with a timer and cut
connective words when over time — do not cut the truth qualifiers (fixture or
live mode, structured answer, `machine_draft` / `unclear`, synthetic label).

## 1. One-sentence pitch (first line spoken)

> "Sancho is a voice-first intake tool that turns what a patient says into a brief a clinician reviews, with a receipt that verifies offline."

## Mode decision — state it aloud before the demo beat

Core timing below assumes the default fixture path: stated fixture adapter
(`DEMO_MODE`), synthetic transcripts, zero network calls. In
`scripts/demo-offline.mjs` any fetch attempt throws and the run fails unless
network attempts remain 0.

Live WisprFlow is a substitution for the ASR step only, and only if the key
(server environment, never the repo), microphone, network, and consent path
were verified in rehearsal on the demo setup. Replacement lines are given
under the core table. If live transcription is used, airplane mode is turned
on only after the transcript returns, for the receipt-verification beat; it
is not proof that live transcription was offline. No model weights are
bundled (`docs/model-provenance.md`).

## 2. Timed storyboard — 3-minute core pitch and demo

| Time | On-screen visual | Presenter action | Exact spoken line |
|---|---|---|---|
| 0:00–0:06 | One huge line: the pitch sentence above. Small labels visible: "Synthetic Demo" and "Not a medical device". | Stand by the phone mirror. Do not advance a slide deck. | "Sancho is a voice-first intake tool that turns what a patient says into a brief a clinician reviews, with a receipt that verifies offline." |
| 0:06–0:15 | Huge type: "842M Indic-language internet users; about 1 in 5 uses voice commands" with source label "IAMAI-Kantar ICUBE 2024". Footer: "Antara Foundation CHW study: frontline workers adopt tools only when intuitive, local-language, and offline-capable; shared or outdated devices are common." | Point once at the source label, then move to the patient screen. This row contains the single before/after contrast line; do not repeat the contrast later. | "The track's case: an elderly woman describing symptoms at a rural health centre. On paper, intake is written field by field; here, she speaks." |
| 0:15–0:25 | Phone fullscreen mirror only. Consent and patient intake screen. "Synthetic Demo" label visible. Offline banner visible in fixture mode. | Narrate the synthetic case only: an ASHA worker with a shared phone at a rural health centre. Speak, or type if the microphone is denied, the rehearsed Hindi/Hinglish sentence. | "Mode first: this is the stated fixture adapter — synthetic data, zero network calls. [Patient, rehearsed verbatim in Hindi/Hinglish: insert the exact sentence in rehearsal.]" |
| 0:25–0:33 | Transcript large on screen, in the patient's words, with its language tag if shown. | Zoom the transcript. Read back only the words shown. Never narrate an intended sentence over a different transcript. | "That is the transcript, in her words. I will use only what is on screen." |
| 0:33–0:47 | Structured question panel. Chest-pain answer control highlighted. | Set the breathing answer to "no" and the structured chest-pain answer to explicit "yes", matching the offline demo answers. Do not rely on a spoken phrase as the trigger. | "I am answering the structured chest-pain question: yes. A spoken phrase alone returns unclear on the shipped machine_draft pack, so I am not relying on it." |
| 0:47–0:57 | Emergency escalation state for this case. No extraction or brief panel for this case. | Stop this case. Point at the escalation state, then pause. | "The explicit yes escalates in-process, before extraction or drafting. This case stops here: no brief and no receipt from this case." |
| 0:57–1:05 | Clear reset banner: "Second synthetic case — routine". Then the routine transcript. | Name the case switch out loud. Speak or type the rehearsed routine Hindi/Hinglish sentence. | "Second synthetic case, routine. The emergency case does not continue to a brief; we reset on purpose. [Patient, rehearsed verbatim routine sentence.]" |
| 1:05–1:13 | Routine structured answers shown as "no" and "no". Screen state shown as `unclear`, routed to clinician review. | Set both routine structured answers. Do not say "safe" or "clear". | "For this routine case the structured answers are no and no. The shipped pack still returns unclear, not safe, and routes it to clinician review." |
| 1:13–1:25 | Clinician brief. Each fact shown with the patient's own words beside it as its source quote. | Zoom one fact and its quote, then pull back to the whole brief. | "Every fact in the brief keeps her exact words beside it as the source quote." |
| 1:25–1:33 | Clinician review and approve screen for the routine case, then the issued receipt. | Tap approve in the clinician role for this synthetic case. Name the server as the receipt issuer; do not call the approval a clinician cryptographic signature. | "The clinician approves here; the server issues the signed receipt." |
| 1:33–1:45 | Receipt verifier. Airplane-mode icon visible. Pre-opened tampered copy ready behind the verifier. | Turn airplane mode on. Verify the genuine receipt, then switch one field in the verifier copy and show verification fail. Complete this tap sequence in rehearsal; if it cannot finish by 1:45, use the backup-video cue and state it is a recording. | "Now airplane mode on: the receipt verifies offline, and tampering fails verification." |
| 1:45–2:00 | Tech screen, huge type, three lines only: "Screen before drafting" / "Source quote per fact" / "Clinician approves; server issues receipt". No slide deck during the demo; this screen appears after it. | Step away from the phone mirror. Keep the receipt result visible small in a corner if available. | "Technically: the deterministic screen runs in-process before extraction or drafting. The brief is a draft with source quotes; the clinician approves, and the server issues the signed receipt." |
| 2:00–2:15 | Huge type: "machine_draft → unclear → clinician review" and "No bundled model weights". | Point at `unclear` once. Do not add accuracy numbers. | "The shipped packs are machine_draft, so unclear goes to clinician review, never to safe. Redaction of structured identifiers is in the server and crew pipeline, not this offline beat. No model weights are bundled." |
| 2:15–2:30 | Phone receipt screen again, with "Not a medical device" and synthetic-data label visible. | Hold the phone mirror steady. State the scope limit plainly. | "What you saw ran in fixture mode, with synthetic data. It is not a medical device, it does not diagnose or prescribe, and a clinician makes the decision." |
| 2:30–2:45 | QR code alone, large enough to scan from the back row. | Hold the QR still. Do not click away from it. | "Scan the QR for the repository and evidence sheet, run the finale check, and tell us what fails." |
| 2:45–3:00 | QR code remains. One huge closing line under it, identical to section 6. | Stop after the line. Do not improvise extra closing claims. | "She spoke. We kept her words, checked the structured red-flag answer first, and left the decision with the clinician." |

Notes on the core table:

1. Patient sentences: before the event, insert the actor's exact rehearsed
   Hindi/Hinglish sentences for the emergency and routine cases in place of
   the bracketed cues. In fixture mode, confirm the fixture transcript shown
   matches the words read back; in live mode, confirm the live transcript
   does. If it does not, restart the beat or use the typed pathway — never
   read the intended sentence as if it were the transcript.
2. Live-mode replacements (only if key, microphone, network, and consent path
   were verified in rehearsal): at 0:15 replace the mode sentence with
   "Mode first: live WisprFlow through our configured server, verified in rehearsal. Audio goes to that provider for transcription."
   Airplane mode stays off until the transcript returns. At 2:15 replace the
   first sentence with
   "What you saw used live transcription through our configured server, then offline receipt verification."
3. The named reset at 0:57 is required. `scripts/demo-offline.mjs` uses two
   cases: the emergency case stops with no extraction, brief, or receipt, and
   a second routine case carries the brief, approval, and receipt. Do not
   present them as one patient flowing from emergency to brief.
4. There is no redaction beat in this offline path. Do not add one, and do
   not say identifiers are removed before anything moves.

## 3. Five-minute extended variant — extra two minutes, core unchanged

Keep 0:00–2:15 exactly as above. Insert the two beats below at 2:15–4:15 in
place of the core close, then run the core 45-second close at 4:15–5:00
(2:15–2:30 scope line, 2:30–2:45 QR line, 2:45–3:00 closing line, shifted).
The demo is not slowed; the extra time sits after the tech beat.

| Time | Beat | On-screen visual and action | Exact spoken line |
|---|---|---|---|
| 2:15–2:25 | Medicine-strip photo read, introduction | Synthetic medicine-strip photo, labelled synthetic. State the path limits before showing any text. | "Extended beat, provider-configured path only: this photo read is not in demo-offline.mjs." |
| 2:25–2:50 | Unconfirmed candidates | Candidate strings appear unconfirmed. Point at the word "unconfirmed". Give no OCR accuracy number. | "The provider returns visible label strings as unconfirmed candidates. I am not quoting an OCR accuracy; none has been collected in this repository." |
| 2:50–3:15 | Clinician confirmation | Clinician review screen for the candidates. Perform only the confirmation step rehearsed for this build; if that path was not verified in rehearsal, skip this whole beat instead (see fallbacks). | "Nothing here is confirmed by the model. The clinician checks the candidate before it is used." |
| 3:15–3:35 | TwinSight certification evidence, honest-unknown beat | Evidence heading only: "Certification evidence?" No certificate image. | "On TwinSight certification: I looked for a certificate, certifying body, date, and scope in this repository and found none." |
| 3:35–4:00 | TwinSight scope pointer | Pointer to `docs/finale-qa.md` Q23 and the "not a medical device" scope line. | "So I will not claim TwinSight certification or regulatory clearance. If a certificate exists outside the repo, it has to be in the room as a document before we assert it." |
| 4:00–4:15 | TwinSight close of beat | Hold the scope pointer still. Invite checking, briefly. | "The repository position is narrower: intake and records, not a medical device, clinician review." |
| 4:15–5:00 | Core close, shifted | Same visuals and lines as the core rows at 2:15, 2:30, and 2:45. | Same exact lines as the core close rows. |

## 4. Visual and delivery rules

- Phone fullscreen mirror for the whole demo: mirror the phone fullscreen,
  hide the desktop, and zoom until transcript and source-quote text are
  readable from the back row. One screen at a time; no split view except the
  pre-planned receipt-verifier step.
- No slide deck during the demo. Slides are limited to the hook stat screen
  before 0:15 and the tech and QR screens after 1:45. Huge type only.
- Notifications off before the demo: Do Not Disturb or Focus mode, messaging
  and email banners off, unrelated tabs and apps closed. In fixture mode,
  airplane mode is on before 0:15. In live mode, airplane mode is turned on
  only at 1:33, after the transcript has returned.
- Synthetic-data label and "Not a medical device" notice visible on every
  demo screen. Check this by eye, screen by screen, before the event; do not
  treat the finale gate as proof of on-screen visibility.
- Mode decided and recorded before leaving: fixture by default; live only if
  the server-side key, microphone, network, and consent path were verified in
  rehearsal. `node scripts/finale-check.mjs` must print READY, and the typed
  fallback must have been rehearsed with the microphone denied. READY covers
  the offline fixture path; it does not prove the live microphone, venue
  network, production key, device matrix, or backup video.
- Backup video on the laptop and on a phone, playable offline. Cue points,
  findable by on-screen beat in this order: (1) patient screen with synthetic
  label, (2) transcript, (3) structured "yes" escalation and case stop,
  (4) reset to routine case and brief source quotes, (5) clinician approval
  and receipt, (6) offline verify and tamper fail.
- Rehearse the full timing aloud with a timer, including the 1:33 tamper tap
  sequence and the reset at 0:57. If a beat runs long, shorten transitions,
  never the mode, structured-answer, `unclear`, or clinician-approval lines.

## 5. Fallback branches per beat

Fallback order follows the runbook: typed input, then stated fixture adapter,
then backup video stated as a recording.

| Beat | If this fails | Branch | Say exactly |
|---|---|---|---|
| 0:15 microphone denied or no transcript | Microphone unavailable | Typed pathway, same flow | "Microphone denied, so we use the typed pathway — same flow." |
| 0:15–0:33 live provider down, key absent, or live path not verified | Provider unavailable | Stated fixture adapter (`DEMO_MODE`) | "Provider is not available, so we switch to the stated fixture adapter. These transcripts are fixtures." |
| 0:33–0:47 only a spoken phrase, no structured answer | Phrase returns `unclear` on the shipped pack | Show `unclear` to clinician review; use the explicit structured "yes" as the separate demo action | "That phrase alone returns unclear on this pack. The demo escalation uses the explicit structured yes." |
| Any demo beat: app fails | App crash or frozen screen | Backup video on laptop, then phone; jump to the cue point for the current beat | "The app has failed, so we switch to the backup video. This is a recording." |
| 1:33 genuine receipt does not verify on stage | Verification failure on stage | Stop; do not claim a pass. Switch to the backup-video receipt cue or end the demo segment. | "That verification failed on stage, so I will not claim it passes. Switching to the backup recording at the receipt cue." |
| Extended 2:15–3:15 photo-read path not verified | Configured provider path not rehearsed | Skip the beat entirely and move to the TwinSight beat and close early | "Skipping the photo-read beat: that configured path was not verified in rehearsal." |

## 6. Closing line and call to action

**Closing line, word for word:**

"She spoke. We kept her words, checked the structured red-flag answer first, and left the decision with the clinician."

**CTA spoken line, word for word:**

"Scan the QR for the repository and evidence sheet, run the finale check, and tell us what fails."

**On-screen CTA:** QR code to the repository and evidence sheet.
TODO-qr: insert the QR image and test-scan it before the event. A placeholder
box marked TODO-qr is for rehearsal copies only and must not be shown to the
jury as a working code.

## Presenter notes — not spoken

- Structured "yes" only: escalation is scripted from the explicit structured
  chest-pain answer. Spoken phrases alone return `unclear` on the shipped
  `machine_draft` packs and go to clinician review. Never script a
  phrase-triggered emergency as shipped behaviour.
- No redaction beat exists in the offline path. Structured-identifier
  redaction (Aadhaar, PAN, phone, e-mail) is a server/crew-pipeline step;
  free-text names and addresses are out of that pack's scope.
- Approval wording: the clinician approves; the server issues the signed
  receipt. Do not say "clinician signs" as a cryptographic claim for this
  demo, and do not quote the script's "one byte changed" printout — the
  stage wording is "tampering fails verification".
- Do not quote any "reviewed pack" line for Hindi or English from summary
  tables; the shipped data packs are `machine_draft` throughout.
- TwinSight: no certificate, body, date, or scope is evidenced in this
  repository (`docs/finale-qa.md` Q23). The extended beat states that plainly
  unless a certificate document is added to the evidence before the event.
- No OCR accuracy, ASR accuracy, or clinical sensitivity/specificity number
  is collected in this repository. Do not fill those gaps on stage.
