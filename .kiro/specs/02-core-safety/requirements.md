# Requirements Document

## Introduction

`packages/core` holds the logic that must never be wrong: the language registry, the case data model, deterministic red-flag rules, routing, the clinician brief, approved instructions and redaction. It is pure TypeScript with no network, DOM or storage access, so web and api share exactly the same behaviour. It follows `.kiro/steering/product-safety.md` and `.kiro/steering/global-language.md`.

## Glossary

- **Core**: the `@sancho/core` package.
- **Registry**: the language data file plus its loader.
- **Tier**: one of `full_voice`, `voice_no_tts`, `transcribe_only`, `record_only`, `text_only`, `unsupported`.
- **Red-flag pack**: per-language data with red-flag questions and phrases, each with a review status.
- **Brief**: the clinician-facing summary compiled from a case.

## Requirements

### Requirement 1: Language registry

**User Story:** As a patient who speaks any language, I want the app to know what it can and cannot do in my language, so that it never pretends.

#### Acceptance Criteria

1. THE Core SHALL load the Registry from a JSON data file and validate it with zod. Each entry has `bcp47`, `iso6393`, `script` (ISO 15924), `dir` (`ltr` or `rtl`), `nativeName`, `englishName`, `tier` and review flags for `consent`, `redFlags`, `medicineInstructions` and `tts`, each `reviewed`, `machine_draft` or `missing`.
2. THE Registry SHALL include at least `hi`, `hi-Latn` (Hinglish), `ta`, `en`, `ar`, `fr` and `es`.
3. WHEN a caller looks up a tag that is not in the Registry, THE Core SHALL return an entry with tier `record_only` and the original tag, and SHALL NOT throw or return English.
4. WHEN a tag differs from a Registry entry only in case or uses `_` instead of `-`, THE Core SHALL normalise it to canonical BCP-47 and SHALL fall back from a region subtag to the base language.
5. THE Core SHALL NOT declare a TypeScript union type of language codes.

### Requirement 2: Case data model

**User Story:** As a clinician, I want every fact to show where it came from, so that I can trust or correct it.

#### Acceptance Criteria

1. THE Core SHALL export zod schemas and inferred types for `CaseRecord`, `ReportedFact`, `ConsentRecord`, `OcrCandidate`, `Brief`, `Prescription`, `ApprovedInstruction`, `Reminder` and `AuditEvent`. `CaseRecord` contains at least the fields in `plan.md` section 6.
2. EVERY `ReportedFact` SHALL carry `source`, `confirmed` and `language`, and SHALL carry `originalText` when its source is patient audio, patient text, caregiver or OCR.
3. THE schemas SHALL be strict (unknown keys rejected), and for any valid value `parse(JSON.parse(JSON.stringify(value)))` SHALL deep-equal the value.
4. THE Core SHALL generate case, consent and audit IDs as random UUID v4 strings that contain no patient data.
5. EVERY `ReportedFact` SHALL carry a `reviewStatus` of `drafted`, `confirmed`, `edited` or `rejected`. An edited fact SHALL keep its original `value` and hold the clinician's value in `clinicianValue`. (Amendment A1, 18 November 2026, from S07.)
6. EVERY `ReportedFact` from patient audio or a transcript SHALL carry an `evidenceRef` with the answer ID, the audio blob ID when present, and the transcript span as start, end and text. (Amendment A2.)
7. AN `AuditEvent` for a fact change SHALL hold the previous and new values. These are health data: they stay in the encrypted Store or the case store and SHALL pass through `redact` before any log. (Amendment A3.)

### Requirement 3: Red-flag rules

**User Story:** As a patient in danger, I want the app to send me to emergency help at once, so that no model, network or menu delays me.

#### Acceptance Criteria

1. THE Core SHALL load red-flag packs as data. Each question has an ID, text per language and a review status. Each phrase list is per language with a review status.
2. WHEN any red-flag question has the explicit answer `yes`, THE Core SHALL return `triggered`, with the question IDs as evidence.
3. WHEN a transcript contains a phrase from a reviewed red-flag pack for the transcript's language, THE Core SHALL return `triggered`, with the matched text and its character offsets as evidence.
4. WHEN every red-flag question has the explicit answer `no` and no reviewed phrase matched, THE Core SHALL return `negative_by_explicit_answer`.
5. WHEN any answer is missing, `unsure` or unparseable, or the language's red-flag pack is not reviewed, and nothing has triggered, THE Core SHALL return `unclear`.
6. THE red-flag functions SHALL be pure and synchronous, and SHALL never perform I/O.
7. THE Core SHALL compare phrases after Unicode NFC normalisation and case folding, and SHALL match only whole words in scripts that separate words with spaces.

### Requirement 4: Routing

**User Story:** As a clinician, I want routing to escalate or ask for review and never to reassure, so that no patient is told they are safe by software.

#### Acceptance Criteria

1. WHEN the red-flag state is `triggered`, THE Core SHALL return the action `emergency` with the dial target `tel:112` and the evidence.
2. WHEN the red-flag state is `unclear` or `not_screened`, THE Core SHALL return `clinician_review_unclear`.
3. WHEN the red-flag state is `negative_by_explicit_answer`, THE Core SHALL return `clinician_review`.
4. THE routing output type SHALL contain no value that means routine, safe or no action needed.

### Requirement 5: Brief compiler

**User Story:** As a clinician, I want a short brief that separates what the patient said from what anyone inferred, so that I make the decisions.

#### Acceptance Criteria

1. THE Core SHALL compile a `Brief` from a `CaseRecord` with these sections: reported facts (each linked to its source), clinician-entered observations, evidence (audio ID, original transcript, English transcript, OCR candidates labelled unconfirmed), unknowns (required intake keys with no fact) and red-flag state with evidence.
2. THE `Brief` SHALL NOT contain assessment, diagnosis or plan sections, and SHALL label every model-produced item "AI-drafted".
3. FOR every fact shown with an English translation, THE `Brief` SHALL keep the original-language text beside it, and SHALL keep numbers, drug names and strengths exactly as written in the source.

### Requirement 6: Approved instructions and reminder text

**User Story:** As a patient, I want my reminder to say exactly what my clinician approved, so that software never changes my medicine.

#### Acceptance Criteria

1. THE Core SHALL create an `ApprovedInstruction` only from a `Prescription` that has a clinician ID, an approval timestamp, medicine name, strength, dose, frequency, duration or "until review", and instruction text in the patient's language.
2. IF any required field is missing or empty, THEN THE Core SHALL refuse to create the `ApprovedInstruction` and return the list of missing fields.
3. THE Core SHALL generate reminder text that contains the approved patient-language instruction and the medicine name and strength exactly as approved, with no added words other than a fixed, reviewed greeting per language.
4. A `Prescription` SHALL carry a structured `schedule`: `timesOfDay` (1 to 6 local times as HH:MM), `startDate` (ISO date) and either `durationDays` (1 to 365) or `untilReview: true`. The Core SHALL export `dueTimes(schedule, from, to, timeZone)`, which returns every due time in that window. (Amendment A4, 18 November 2026, from S08.)

### Requirement 7: Redaction and URLs

**User Story:** As Salik, I want health data kept out of logs and URLs, so that a log file or a shared link never leaks a patient's case.

#### Acceptance Criteria

1. THE Core SHALL export `redact(value)`, which returns a copy where transcripts, audio and photo references, medicine fields, names, phone numbers and free text are replaced with `[redacted]`.
2. THE Core SHALL export `apiPath(route, params)`, which builds URLs only from the route templates in spec 06 requirement 1.1 and `/v1/navigator/query`, with UUID path parameters. It SHALL allow a query string only on `GET /v1/cases` (`status` from the case-status enum and `cursor` as a UUID), and SHALL throw for any other parameter value.
