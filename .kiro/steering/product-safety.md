---
inclusion: always
---
# Product safety invariants

These rules override every task, spec and plan.

- Sancho supports clinician triage and medication adherence. It never diagnoses, prescribes, changes a dose, or tells a patient they are safe.
- Emergency routing is deterministic code in `packages/core`. A language model may extract facts. It must never decide urgency.
- An explicit "yes" to a configured red-flag question, or a matched red-flag phrase from a reviewed language pack, opens the emergency screen (`tel:112`) at once. This path works offline and never waits for ASR, TTS, translation, the avatar or the network.
- Unclear or missing answers produce "unclear, clinician review". Never "routine" or "safe".
- Model output is a draft. Every extracted fact keeps its source (patient audio, transcript, OCR candidate, caregiver, clinician) and its original-language text.
- OCR results are candidates. Nothing becomes an approved medication without an explicit clinician action recorded in the audit trail.
- Reminders come only from an approved prescription and must match it exactly.
- No microphone or camera access before recorded consent. Cloud processing needs its own consent flag.
- Never put health data in URLs, query strings, logs, analytics, error messages or test snapshots. Use synthetic fixtures only. Never use real patient data.
- The avatar is decoration. It cannot block audio, safety routing or approval, and it is hidden on the emergency screen.
- Use plain wording: "AI-drafted intake brief", "clinician review", "reminder". Do not use "diagnosis", "doctor-grade" or "safe to ignore".
