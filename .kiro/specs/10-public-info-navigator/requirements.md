# Requirements Document

## Introduction

The public-information navigator (priority P2) answers service questions such as clinic hours, how to reach eSanjeevani or a medicine's public leaflet, with citations from allowlisted official sources. It runs only in the api, never sees case data, and refuses personal medical advice. Background research is in `research/fresh-information-agent.md`.

## Glossary

- **Navigator**: the `POST /v1/navigator/query` route and its pipeline in `apps/api`.
- **Allowlist**: the reviewed list of source domains in a data file.
- **Citation**: URL, page title, retrieval time and a passage quoted from the page.

## Requirements

### Requirement 1: Scope of questions

**User Story:** As a patient or caregiver, I want help finding official health services, so that I know where to go.

#### Acceptance Criteria

1. THE Navigator SHALL accept a question and a language and SHALL classify it as `service_info`, `medicine_leaflet` or `out_of_scope` with deterministic rules.
2. WHEN a question asks about symptoms, diagnosis, dosing or whether something is safe, THE Navigator SHALL refuse with a reviewed message that tells the user to ask their clinician, and SHALL fetch nothing.
3. THE patient app SHALL show Navigator answers as public information, separate from the clinician brief.

### Requirement 2: Privacy

**User Story:** As a patient, I want my case kept out of web searches, so that my health stays private.

#### Acceptance Criteria

1. THE Navigator SHALL NOT accept case IDs, transcripts or any field from a `CaseRecord`.
2. IF a question contains a phone number, an email address, an ID-like number or a personal name from a deny pattern list, THEN THE Navigator SHALL refuse and fetch nothing.
3. THE Navigator SHALL log only the classification, the domains contacted, the duration and the outcome.

### Requirement 3: Sources and fetching

**User Story:** As Salik, I want answers only from trusted sources, so that the app never repeats rumours.

#### Acceptance Criteria

1. THE Navigator SHALL fetch only HTTPS URLs on Allowlist domains, with a 10-second timeout, at most 3 pages per question and at most 2 MB per page.
2. THE Navigator SHALL extract readable text with `@mozilla/readability` and `linkedom`, and SHALL discard scripts, styles and forms.
3. THE Navigator SHALL treat page text as data and SHALL never follow instructions found in pages.

### Requirement 4: Cited answers

**User Story:** As a user, I want to see where each answer came from, so that I can check it.

#### Acceptance Criteria

1. EVERY Navigator answer SHALL include at least one Citation, and every quoted passage SHALL appear verbatim in the extracted text of the cited page.
2. IF no allowlisted page supports an answer, THEN THE Navigator SHALL say it could not find official information and give no answer text.
3. THE Navigator SHALL cache pages for 24 hours and show the retrieval time on every answer.

### Requirement 5: Offline-safe testing

**User Story:** As the orchestrator, I want navigator tests to run without the internet, so that gates stay deterministic.

#### Acceptance Criteria

1. WHILE `DEMO_MODE` is true, THE Navigator SHALL read pages from `fixtures/navigator/` and SHALL make no network call.
2. THE fixtures SHALL include one page containing a prompt-injection attempt, and the tests SHALL show that the answer ignores it.
