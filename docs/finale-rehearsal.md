# Finale rehearsal and run-of-show — Scaler × Wispr Flow, 13 December 2026

**Event:** India Runs on Voice, Scaler School of Technology, Electronic City
Phase 1, Bengaluru. Check-in from 07:30, close 20:00 (`docs/finale-runbook.md`).
**Code freeze:** 10 December 2026, 18:00 (rule in §5).
**Gate:** `node scripts/finale-check.mjs` must print READY. Status given for
8 December: 7/7 PASS. READY covers the offline fixture path only; it does not
cover the live microphone, venue network, production key, device matrix, or
the backup video (`scripts/finale-check.mjs` header, `docs/finale-qa.md` Q15).
**Inputs (read-only for this document):** `docs/finale-runbook.md`,
`docs/finale-qa.md`.

This document is a plan and a scoring template. It is not evidence that any
rehearsal, drill, or check listed here has already happened. Items marked
TODO-owner are for a human to do and tick off.

Backup video master file, verified on 8 December by shell (`Test-Path`,
file size, `ffprobe` duration):

- Path: `D:\Programs\Capy\workspace\video\sancho\sancho-demo-rebuild-2026-12-06.mp4`
- Exists: yes. Size: 7.43 MB. Duration: 183.4 s (3 min 3.4 s).
- Note: the master file is 183.4 s, longer than the 75-second story in the
  runbook. On 11 December, check where playback should start so the fallback
  fits the demo slot. That start point is a TODO, not decided here.

## 1. Run-of-show timeline, 8–13 December

Storyboard targets are the runbook's 75-second beats: 0–10 s patient screen,
10–30 s spoken Hindi/Hinglish request, 30–40 s transcript + extracted fields,
40–50 s chest-pain "yes" structured answer, 50–60 s brief with per-fact
source quotes, 60–70 s clinician approval, 70–75 s receipt verify.

Fallback order at every stage (runbook): live voice → typed input (same
flow) → fixture adapter (`DEMO_MODE`), stated aloud as a fixture → backup
video, stated as a recording.

### Today, 8 December — lock and first hardware test

- Lock storyboard v1: the seven beats and targets above. No beat wording
  changes after this lock except through §5.
- Demo-phone microphone test: grant/deny behaviour, distance from speaker,
  room noise. Log the result in the stall log (§2) with the actual device
  used. This test is a TODO-owner item until logged.
- Confirm the backup video master path above. Copies on laptop and phone are
  separate TODO items (§4); the master file existing does not verify the
  copies.
- Record the 8 December gate status (7/7 PASS) in the rehearsal log, with
  the command used: `node scripts/finale-check.mjs`.

### 9 December — full timed rehearsals, out loud

- Run three full timed rehearsals (§2 protocol) on the presenter machine
  and presenter network, out loud, start to finish. Reading silently does
  not count as a rehearsal run.
- Rehearse the typed fallback with the microphone denied (runbook
  pre-flight item 3).
- Hostile-question drill: run the §3 judge-interrupt drill using questions
  from `docs/finale-qa.md` (mainly Q1, Q2, Q6, Q9, Q15, Q17). Answer, point
  to the evidence, then return to the beat that was interrupted.
- Human gate from the runbook: RSVP due 9 December (Salik submits).

### 10 December — last functional window, Spark checkpoint, freeze at 18:00

- Daytime is the last window for functional changes. Any change made in
  this window must be followed by `node scripts/finale-check.mjs` printing
  READY and one full timed rehearsal before the freeze.
- Spark checkpoint slot (place it in this daytime window, before 18:00):
  1 virtual run, API 36 virtual device, instrumentation only, no results
  bucket on Spark (per the workers2 Spark plan summary). Record where the
  checkpoint output lives in the rehearsal log; do not store results in a
  Spark bucket.
- **18:00 — code freeze starts.** Exact rule in §5: after 18:00, no
  functional changes. Docs, rehearsal notes, and fixture labels only.

### 11–12 December — dress rehearsals on a venue-like setup

- Setup for every dress rehearsal: projector or large display, airplane
  mode on the demo phone, notifications off, browser/app zoom at 150%.
- Run the §3 failure drills at least once each across the two days.
- 11 December: confirm the backup-video start point (see header note) and
  test playback offline from laptop and from phone.
- 12 December: final pre-flight on the demo machine —
  `node scripts/finale-check.mjs` prints READY; `WISPRFLOW_API_KEY` set in
  the environment, never in the repo, if the live mode is the planned mode;
  typed fallback works with microphone denied; "Not a medical device"
  notice and synthetic-data label visible on every screen shown; backup
  video playable offline on laptop and phone; all §4 items ticked.

### 13 December — event day, Bengaluru

- 07:30 check-in.
- Hardware test window, before the demo slot: projector connection with the
  venue adapter/cable, zoom 150%, airplane mode on, notifications off,
  microphone test in the room, backup video played offline once from the
  laptop and confirm the phone copy is present and playable.
- Demo slot protocol: timekeeper starts the stopwatch at the first spoken
  word and calls each beat boundary (10/30/40/50/60/70/75 s). Presenter
  uses the fallback order above and states each fallback aloud. Driver
  changes nothing on stage except on the presenter's signal. Stop at the
  slot end given by the organisers, even mid-beat. Questions after the demo
  use `docs/finale-qa.md`: jury-ready answer first, evidence second, stop
  at the guardrail line.

## 2. Timed rehearsal protocol

### Roles

| Role | Owns | Does not do |
|---|---|---|
| Presenter | Narration out loud, recovery lines (§3) | Operate the device during a scored run |
| Driver | Device/app actions, on the presenter's signal | Speak over the presenter |
| Timekeeper | Stopwatch, beat calls, scoring sheet, stall log | Fix problems mid-run |

In a scored run the three roles are three separate jobs. If people are
short, the timekeeper role is the one that must not be dropped.

### How to run one rehearsal

1. Reset to the starting screen/case. Check the "Not a medical device"
   notice and the synthetic-data label are visible before starting.
2. Venue-like settings from §1 (airplane mode, notifications off, zoom
   150%) for dress rehearsals; presenter machine/network for 9 December
   runs.
3. Timekeeper starts the stopwatch at the presenter's first word. Driver
   acts on beats. Presenter speaks every line out loud, including recovery
   lines when a drill is triggered.
4. Do not stop mid-run to fix a problem, except for safety. Log it and
   continue with the fallback order.
5. Timekeeper calls each beat boundary and records actual times.
6. Debrief after the run: stalls, fallback transition times, drill results.
   Only then change anything, and only within §5.

### Pass criteria

- Story completes inside the 75-second storyboard window and inside the
  demo slot given by the organisers.
- Zero stalls. A stall is logged when more than 3 seconds pass with no
  narration and no action.
- Every fallback transition takes less than 5 seconds from trigger to the
  recovery line being spoken and the flow continuing.
- Notices and synthetic-data label visible on every screen shown.

### Scoring sheet (copy this table per run)

Run number: ___  Date/time: ___  Roles: Presenter ___ Driver ___ Timekeeper ___

| Beat | Target | Actual | Delta (s) | Stall? (Y/N) | Notes |
|---|---|---|---|---|---|
| 0–10 s Patient screen | 10 s | | | | |
| 10–30 s Spoken request | 30 s | | | | |
| 30–40 s Transcript + fields | 40 s | | | | |
| 40–50 s Chest-pain "yes" | 50 s | | | | |
| 50–60 s Brief + source quotes | 60 s | | | | |
| 60–70 s Clinician approval | 70 s | | | | |
| 70–75 s Receipt verify | 75 s | | | | |
| Total story | ≤75 s | | | | |

| Stall / drill log | Time in run | Beat | What happened | Recovery line used | Recovery time (s) | Pass/Fail |
|---|---|---|---|---|---|---|
| 1 | | | | | | |
| 2 | | | | | | |
| 3 | | | | | | |

## 3. Failure drills

Run each drill at least once on 11–12 December. Trigger the failure on
purpose during rehearsal; do not wait for it to happen. Max recovery time
is measured from trigger to the recovery line spoken and the flow
continuing.

| # | Drill | Trigger (simulate) | Recovery line (say aloud) | Max recovery |
|---|---|---|---|---|
| D1 | Mic permission denied | Deny microphone permission on the demo phone; start the 10–30 s beat | "Microphone is denied, so I will type the same sentence and continue the same flow." | <5 s to typed input; no stall >3 s |
| D2 | WisprFlow provider/key failure | Remove `WISPRFLOW_API_KEY` from the environment, or use a wrong key on a test machine, before the run | "The live provider is not configured, so the next step uses the labelled fixture adapter." | <5 s to state and switch to `DEMO_MODE` fixture |
| D3 | Wi-Fi dead | Airplane mode on, Wi-Fi off, for the whole run (this is the planned setup, not an accident) | "This step uses no network. Airplane mode is the planned setup, and I will continue offline." | <5 s; run continues with no network call |
| D4 | App crash / WebView blank | Kill the app or blank the WebView during a beat | "The app view is blank, so I will switch to the backup recording and label it as a recording." | <5 s to start backup video |
| D5 | Judge interrupts with hostile question | Timekeeper interrupts at a beat boundary with a question from `docs/finale-qa.md` (see below) | "I will answer that from the evidence, then return to the demo." Then answer, point to evidence, resume | <10 s to acknowledge and park; returns to the interrupted beat |
| D6 | Power/cable failure | Unplug display cable or laptop power during a dress rehearsal | "The display connection has failed, so I will continue from the backup video on this device, played offline." | <5 s to backup video on laptop or phone; presenter keeps speaking during the switch |

D5 question pointers (`docs/finale-qa.md`): Q1 medical device/diagnosis,
Q2 spoken "chest pain" phrase, Q6 offline vs cloud, Q9 ASR error rate,
Q15 provider/key failure on the day, Q17 Android readiness. Use the
jury-ready answer first and the guardrail line ("Do not claim") as the stop
point.

D6 paths: master file is
`D:\Programs\Capy\workspace\video\sancho\sancho-demo-rebuild-2026-12-06.mp4`
(verified 8 December, §4). The copies on the presenter laptop and on the
phone, playable offline, are TODO-owner items until played back in
rehearsal. The master file alone does not prove either copy exists.

## 4. Equipment and asset checklist

Status key: **verified-present** = checked for this document, path given.
**TODO-owner** = a human must obtain/test it and tick it off. Counts: 4
verified-present, 8 TODO-owner.

| # | Item | Status | Path / note |
|---|---|---|---|
| 1 | Backup video master file | verified-present | `D:\Programs\Capy\workspace\video\sancho\sancho-demo-rebuild-2026-12-06.mp4` — exists, 7.43 MB, 183.4 s, checked 8 December |
| 2 | `docs/finale-runbook.md` (75-second story, fallbacks) | verified-present | `D:\Programs\Capy\workspace\worktrees\sancho-enterprise-voice\docs\finale-runbook.md` |
| 3 | `docs/finale-qa.md` (hostile Q&A pack, 24 questions) | verified-present | `D:\Programs\Capy\workspace\worktrees\sancho-enterprise-voice\docs\finale-qa.md` |
| 4 | Finale gate script | verified-present | `D:\Programs\Capy\workspace\worktrees\sancho-enterprise-voice\scripts\finale-check.mjs` — file present; 7/7 PASS on 8 December is the given status, re-run 12 December is item 12 in §1 |
| 5 | Demo phone: charged, airplane-mode ready, microphone tested | TODO-owner | Human: charge, settings, mic test logged 8 December |
| 6 | Presenter laptop: charged, rehearsal machine | TODO-owner | Human: same machine used on 9 December and 13 December |
| 7 | HDMI/USB-C adapter and display cable, tested on a projector/display | TODO-owner | Human: test in the 13 December hardware window at the latest |
| 8 | Backup video copy on laptop, playable offline | TODO-owner | Human: copy from item 1, play offline, log it |
| 9 | Backup video copy on phone, playable offline | TODO-owner | Human: copy from item 1, play offline with airplane mode on, log it |
| 10 | Evidence sheet printouts / QR | TODO-owner | Human: print and carry; no printout verified for this document |
| 11 | Chargers/power bank for phone and laptop | TODO-owner | Human: pack and confirm venue power access on 13 December |
| 12 | Water and printed notes (runbook, this file, scoring sheets) | TODO-owner | Human: print before 12 December dress rehearsal |

## 5. Freeze rules, 10–13 December

Exact freeze rule: **from 18:00 on 10 December, no functional changes.**
After 18:00 on 10 December, the only permitted changes are docs,
rehearsal notes, and fixture labels. A change that alters behaviour,
configuration, or data values is a functional change, whatever file it is
in.

### May change, 10–13 December

- Docs: runbook, rehearsal file, evidence sheet text, printed notes.
- Rehearsal artefacts: scoring sheets, stall logs, drill results.
- Data fixture labels: label/disclaimer text only (for example the
  synthetic-data label). No fixture values that change what the demo does.

### Must not change, 10–13 December

- Code: application, adapter, or script logic.
- Dependencies: package additions, removals, or version changes.
- Model configuration: packs, provider mode, keys handling, thresholds.
- Fixture data values, prompt text, or notice wording in code.

If a breaking defect is found after the freeze, the fix is not made on
stage. The fallback order in §1 is the response. Any exception requires an
explicit human decision, a re-run of `node scripts/finale-check.mjs`
printing READY, and one full timed rehearsal before the demo.

### Spark checkpoint placement

- Slot: 10 December daytime, before the 18:00 freeze.
- Size: 1 virtual run.
- Device: API 36 virtual.
- Mode: instrumentation.
- Results: no results bucket on Spark (workers2 Spark plan summary).
  Record the checkpoint location in the rehearsal log.
