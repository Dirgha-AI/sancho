# Requirements Document

## Introduction

Reminders turn an approved prescription into an incoming-call-style spoken reminder in the patient's language. Caregiver sharing sends a short text summary only after explicit confirmation. A pure PWA cannot ring when the app is closed, so the product states plainly what works.

## Glossary

- **Reminders**: the scheduling, reminder screen and adherence log in `apps/web/src/reminders`.
- **Adherence event**: a record of Taken, Snoozed or Skipped for one due time.

## Requirements

### Requirement 1: Source of reminders

**User Story:** As a patient, I want reminders only for medicines my clinician approved, so that the app never adds or changes a medicine.

#### Acceptance Criteria

1. THE Reminders SHALL create a reminder only from an `ApprovedInstruction`.
2. THE reminder text SHALL equal the output of the reminder text generator in `@sancho/core` for that instruction.
3. THE Reminders SHALL offer no way to create or edit a reminder's medicine, dose or schedule on the patient side.

### Requirement 2: Scheduling and honest limits

**User Story:** As a patient, I want to know when reminders will reach me, so that I am not let down.

#### Acceptance Criteria

1. THE Reminders SHALL compute due times from the instruction's frequency and duration in the device's time zone.
2. WHILE the app is open, THE Reminders SHALL show the reminder screen at each due time.
3. WHEN the patient opts in, THE Reminders SHALL request notification permission and use notifications for due times, and SHALL explain that reminders may not ring if the phone closes the app.
4. WHEN the app opens after missed due times, THE Reminders SHALL list them as missed and SHALL NOT tell the patient to take a double dose.

### Requirement 3: Reminder screen

**User Story:** As an elderly patient, I want the reminder to feel like a friendly call, so that I notice it and understand it.

#### Acceptance Criteria

1. THE reminder screen SHALL look like an incoming call, with the Tier 0 mascot, the medicine name and strength, and the approved instruction text.
2. WHEN cached TTS audio exists for the instruction, THE reminder screen SHALL play it; otherwise it SHALL play a chime and show the text.
3. THE reminder screen SHALL offer Taken, Snooze 10 minutes and Skip, and SHALL store an Adherence event for each choice.
4. THE reminder screen SHALL keep working if the avatar fails to load.

### Requirement 4: TTS caching

**User Story:** As a patient offline, I want my reminder to speak anyway, so that I do not need a network every day.

#### Acceptance Criteria

1. WHEN an instruction is approved and the language tier is `full_voice`, THE web app SHALL request TTS audio once from `/v1/tts` and store it encrypted in the Store.
2. WHILE offline, THE reminder screen SHALL play the stored audio.

### Requirement 5: Caregiver sharing

**User Story:** As a patient, I want to tell a family member about my medicine, so that they can help me.

#### Acceptance Criteria

1. THE web app SHALL show the exact text to be shared on a confirmation screen before sharing.
2. WHEN the patient confirms, THE web app SHALL call `navigator.share` with that text and no URL, or, where `navigator.share` is unavailable, copy the text to the clipboard and say so.
3. THE web app SHALL NOT build `wa.me`, `api.whatsapp.com` or any other URL that contains health data.
4. THE shared text SHALL contain only the medicine name, strength, instruction and the next due time, with no transcript, diagnosis words or case ID.
