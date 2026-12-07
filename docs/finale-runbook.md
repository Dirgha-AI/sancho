# Finale runbook - Scaler x Wispr Flow, 13 December 2026

**Event:** India Runs on Voice, Scaler School of Technology, Electronic City
Phase 1, Bengaluru. Check-in from 7:30 am, close 8:00 pm.
**Human gate:** RSVP due **9 December** (Salik submits; see
`mission-control/growth/.../SANCHO-FINALE-NOTE-AND-BLR-PLAN.md` for travel and
stay).

## Pre-flight (on the demo machine, before leaving)

1. `node scripts/finale-check.mjs` - must print **READY**.
2. `WISPRFLOW_API_KEY` set in the environment (never in the repo).
3. Typed fallback rehearsed: the consult textarea accepts a patient sentence
   with the microphone denied.
4. Backup video of the exact 75-second story is on the laptop **and** on a
   phone, playable offline.
5. "Not a medical device" notice and the synthetic-data label visible on
   every screen the demo shows.

## The 75-second story (rehearse ten times, timed)

| Time | Do | Say |
|---|---|---|
| 0-10s | Patient screen | "Sancho makes intake voice-first for people who cannot read or type." |
| 10-30s | Speak one Hindi/Hinglish request | the patient's own words |
| 30-40s | Show transcript + extracted fields | "Every fact links to what she said." |
| 40-50s | Say an urgent phrase | "Red flags escalate in-process, before any model call." |
| 50-60s | Show redaction | "Identifiers are removed before anything moves." |
| 60-70s | Clinician brief + approval | "A clinician signs; the model never prescribes." |
| 70-75s | Receipt verify (or tamper fail) | "The receipt verifies offline - and one changed byte fails." |

## Fallbacks, in order

1. Live voice fails -> typed input (same flow).
2. Provider fails -> fixture adapter (`DEMO_MODE`), stated aloud as a fixture.
3. The app fails -> the backup video, stated as a recording.

## What not to claim

No diagnosis, no prescription, no "clinician-ready", no Tamil or Arabic as
shipped (they are unreviewed draft packs), no live Sarvam/Gemini behavior as
shipped, no real patient data (the demo is synthetic).
