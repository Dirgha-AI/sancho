# Requirements Document

## Introduction

The clinician review screens turn an AI-drafted intake into a clinician decision. A clinician sees the evidence beside every drafted fact, corrects it, and writes and approves a structured prescription. Approval is the only path to a reminder, and every change is audited.

## Glossary

- **Review_App**: the `/clinician` routes in `apps/web`.
- **Demo clinician**: a fixed, synthetic clinician profile clearly labelled "Demo".

## Requirements

### Requirement 1: Review queue

**User Story:** As a clinician, I want the most urgent cases first, so that I spend my time where it matters.

#### Acceptance Criteria

1. THE Review_App SHALL list cases with status `needs_review`, showing language, red-flag state, age of the case and the number of unknowns.
2. THE Review_App SHALL sort `triggered` cases first, then `unclear`, then the rest, each group oldest first.
3. THE queue SHALL work from the Gateway when online and from local cases on the same device in demo mode.

### Requirement 2: Evidence-linked brief

**User Story:** As a clinician, I want to hear and read what the patient actually said, so that I can check every drafted fact.

#### Acceptance Criteria

1. THE Review_App SHALL show the `Brief` from `@sancho/core`, headed "AI-drafted intake brief".
2. EVERY drafted fact SHALL show a source chip (audio, transcript, photo, caregiver or clinician). Selecting the chip SHALL play the matching audio answer or highlight the transcript span.
3. THE Review_App SHALL show the original transcript and its English translation side by side, with `lang` and `dir` set for each.
4. THE Review_App SHALL show OCR candidates with the label "Unconfirmed, from photo" next to the source image.
5. THE Review_App SHALL list unknowns and the red-flag state with its evidence.
6. THE Review_App SHALL NOT show the words "diagnosis", "safe" or "routine" in any generated text.

### Requirement 3: Correcting facts

**User Story:** As a clinician, I want to confirm, edit or reject drafted facts, so that the record becomes mine.

#### Acceptance Criteria

1. THE clinician SHALL be able to confirm, edit or reject each fact, and the fact SHALL then show "Confirmed by clinician" or "Rejected".
2. EVERY change SHALL create an `AuditEvent` with clinician ID, timestamp, fact key, previous value and new value.
3. THE Review_App SHALL never delete original evidence when a fact changes.

### Requirement 4: Structured prescription

**User Story:** As a clinician, I want a structured prescription form, so that the reminder can be exact.

#### Acceptance Criteria

1. THE Review_App SHALL provide a form for medicine name, strength, dose, frequency, duration or "until review", and instruction text in the patient's language, plus the structured schedule from spec 02 amendment A4, entered with presets (once, twice or three times a day) that the clinician can edit.
2. WHEN the clinician copies an OCR candidate into the form, THE Review_App SHALL mark each copied field "From photo, not yet confirmed" until the clinician confirms that field.
3. THE Review_App SHALL show the reviewed status of the instruction text's language and require an explicit acknowledgement before approving a language whose medicine instructions are not reviewed.

### Requirement 5: Approval

**User Story:** As a clinician, I want approval to be deliberate, so that no reminder is created by accident.

#### Acceptance Criteria

1. THE "Approve and create reminder" action SHALL be enabled only when every required field is filled and every copied field is confirmed.
2. WHEN the clinician selects it, THE Review_App SHALL show a confirmation dialog with the exact reminder text from `@sancho/core`, and SHALL approve only after a second explicit action.
3. WHEN approved, THE Review_App SHALL create the `ApprovedInstruction` through the Gateway or core, record an `AuditEvent` and set the case to `approved`.
4. THE Review_App SHALL have no code path that approves without these two clinician actions.

### Requirement 6: Demo identity

**User Story:** As a judge, I want to try the clinician side without an account, so that the demo is easy to follow.

#### Acceptance Criteria

1. THE Review_App SHALL sign in automatically as the Demo clinician in demo mode, and SHALL show a "Demo clinician" label on every screen.
2. THE Review_App SHALL NOT store real names, registration numbers or contact details.
