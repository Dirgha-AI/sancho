# Requirements Document

## Introduction

Voice intake is the patient's guided, turn-based conversation: choose a language, answer red-flag questions first, then describe the problem by voice or buttons, and optionally photograph a printed medicine label. It must work for elderly and low-literacy users, never wait for a model before an emergency, and never fall back to English silently.

## Glossary

- **Intake**: the patient flow in `apps/web/src/intake`.
- **Question set**: the fixed, data-driven list of intake questions in `@sancho/core`.
- **Prompt audio**: pre-generated, reviewed audio for a question in a language, cached offline.

## Requirements

### Requirement 1: Language choice

**User Story:** As a patient, I want to pick my language by its own name and see what the app can do in it, so that I know what to expect.

#### Acceptance Criteria

1. THE Intake SHALL list languages from the Registry by native name with a `TierBadge`, with the demo languages first.
2. THE Intake SHALL offer "My language is not listed", which starts a `record_only` case with the tag the user chose or `und`.
3. THE Intake SHALL save the chosen language and the tier at capture time on the case.

### Requirement 2: Guided, turn-based questions

**User Story:** As an elderly patient, I want one question at a time, read aloud, so that I am never confused about when to speak.

#### Acceptance Criteria

1. THE Intake SHALL ask the red-flag questions first after consent, then chief complaint, duration, current medicines and allergies, in the order given by the Question set.
2. WHEN Prompt audio exists for the active language, THE Intake SHALL play it and show the text, and SHALL open the microphone only after playback ends or the user taps Speak.
3. THE Intake SHALL NOT listen while a prompt is playing.
4. EVERY yes-or-no question SHALL be answerable with `BigChoice`. "Not sure" SHALL be stored as `unsure`.
5. THE user SHALL be able to hear a question again, go back one question or stop at any time.

### Requirement 3: Recording

**User Story:** As a patient, I want to record, hear and redo my answer, so that I am happy with what the clinician hears.

#### Acceptance Criteria

1. THE Intake SHALL record with MediaRecorder using Opus in WebM, falling back to MP4/AAC where WebM is unsupported, for at most 60 seconds per answer, with a visible level meter and countdown.
2. WHEN a recording stops, THE Intake SHALL save it to the Store before showing any other screen.
3. THE user SHALL be able to play back and re-record an answer, and re-recording SHALL replace the earlier audio for that question.
4. IF microphone access fails, THEN THE Intake SHALL explain in plain language and continue on the button-only path.

### Requirement 4: Emergency path

**User Story:** As a patient with a red-flag symptom, I want to be sent to emergency help at once, so that I get care in time.

#### Acceptance Criteria

1. WHEN a red-flag question is answered "Yes", THE Intake SHALL show the emergency screen immediately, using only `@sancho/core` rules, without waiting for ASR, translation, TTS, the avatar or the network.
2. THE emergency screen SHALL show one large "Call 112" control linked to `tel:112`, a short reviewed message in the active language, and the reason; it SHALL hide the avatar.
3. WHEN a transcript later matches a reviewed red-flag phrase, THE Intake SHALL mark the case `triggered` and SHALL show the emergency screen at once whenever the app is open, as product-safety.md requires.
4. THE emergency path SHALL work offline.

### Requirement 5: Transcription and translation

**User Story:** As a patient, I want my own words kept, so that nothing is lost in translation.

#### Acceptance Criteria

1. WHEN online, with cloud consent, and the language tier is `transcribe_only` or better, THE Intake SHALL send each answer's audio to `/v1/asr` and store the original-language transcript with provider and model provenance.
2. WHEN the tier supports translation, THE Intake SHALL request an English translation and store it beside the original.
3. WHILE transcription is unavailable, THE Intake SHALL show the answer as "Saved. Waiting to be transcribed" and SHALL NOT substitute English or any other language.
4. IF transcription fails, THEN THE Intake SHALL keep the audio, mark the answer `failed` with a retry, and SHALL NOT block the rest of the flow.

### Requirement 6: Medicine label photo

**User Story:** As a patient, I want to show my current medicine, so that the clinician knows what I take.

#### Acceptance Criteria

1. WHEN camera consent is given, THE Intake SHALL let the user photograph a printed medicine label and save a compressed image (longest side 1600 px or less) to the Store.
2. WHEN online with cloud consent, THE Intake SHALL send the photo to `/v1/ocr` and store the results as `OcrCandidate` items labelled "Unconfirmed".
3. THE Intake SHALL NOT identify medicines by pill colour or shape.

### Requirement 7: Completion

**User Story:** As a patient, I want to know my case is safe, so that I can stop worrying about the app.

#### Acceptance Criteria

1. WHEN the last question is answered, THE Intake SHALL show a summary with exactly one status: "Saved on this phone", "Waiting for network" or "Sent to clinician".
2. THE summary SHALL list which answers are still waiting for transcription.
