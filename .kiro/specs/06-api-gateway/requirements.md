# Requirements Document

## Introduction

The api gateway is a small Hono service that hides speech, translation, OCR and extraction providers behind interfaces, stores synthetic demo cases, and enforces consent, privacy and provenance on every call. `DEMO_MODE` returns deterministic fixtures so tests, demos and judges never need keys or a network.

## Glossary

- **Gateway**: the Hono app in `apps/api`.
- **Provider**: an implementation of a provider interface, for example Sarvam or the demo fixtures.
- **Provenance**: provider, model, language, consent ID, timestamp and retention note for one provider call.

## Requirements

### Requirement 1: Routes

**User Story:** As the web app, I want one stable api, so that providers can change without UI changes.

#### Acceptance Criteria

1. THE Gateway SHALL expose `POST /v1/asr`, `POST /v1/translate`, `POST /v1/tts`, `POST /v1/ocr`, `POST /v1/extract`, `POST /v1/lid`, `POST /v1/cases`, `GET /v1/cases/:id`, `GET /v1/cases` (review queue), `POST /v1/cases/:id/approve` and `GET /v1/health`.
2. THE Gateway SHALL validate every request and response body with the zod schemas from `@sancho/core` and SHALL return a typed error body for invalid input.
3. THE Gateway SHALL accept case content only in request bodies. Path parameters SHALL be UUIDs, and query parameters SHALL be limited to `status` and `cursor`.

### Requirement 2: Demo mode

**User Story:** As a judge or worker agent, I want the full flow to run without keys, so that the demo always works.

#### Acceptance Criteria

1. WHILE `DEMO_MODE` is true or unset, THE Gateway SHALL answer every provider route from fixtures in `fixtures/`, chosen deterministically from the request's fixture ID or a SHA-256 hash of the audio or image, and SHALL make no outbound network call.
2. THE fixtures SHALL be synthetic and SHALL include Hindi, Hinglish, Tamil, English and Arabic examples, one red-flag phrase example and one OCR misread example.
3. THE `/v1/health` response SHALL report whether demo mode is on.

### Requirement 3: Providers

**User Story:** As Salik, I want to swap providers per language without touching the app, so that the product can go global.

#### Acceptance Criteria

1. THE Gateway SHALL define `AsrProvider`, `TranslateProvider`, `TtsProvider`, `OcrProvider`, `ExtractProvider` and `LidProvider` interfaces and choose a provider per language from a routing table.
2. WHEN `DEMO_MODE` is false and `SARVAM_API_KEY` is set, THE Gateway SHALL use Sarvam adapters (Saaras v4 for ASR and translation, Bulbul v4 Flash for TTS, Sarvam Vision for OCR, Sarvam 105B for extraction) for supported languages.
3. EVERY provider call SHALL time out after 15 seconds and map failures to typed codes: `timeout`, `unsupported_language`, `provider_error` or `rate_limited`.
4. WHEN no provider supports a language, THE Gateway SHALL return `unsupported_language` and SHALL NOT route the audio to a provider for another language.
5. IF `DEMO_MODE` is false and no provider key is configured, THEN THE Gateway SHALL answer provider routes with status 503 and code `provider_unconfigured`, and `/v1/health` SHALL report it.

### Requirement 4: Extraction contract

**User Story:** As a clinician, I want extracted facts tied to the patient's words, so that invented facts never reach me.

#### Acceptance Criteria

1. THE `/v1/extract` route SHALL return `ReportedFact` candidates, each with the source transcript span it came from.
2. IF a candidate's span is not found verbatim in the transcript, THEN THE Gateway SHALL drop the candidate and count it in the response metadata.
3. THE Gateway SHALL ignore any urgency, diagnosis or triage field returned by a model, and SHALL never set a red-flag state from model output.

### Requirement 5: Privacy and provenance

**User Story:** As a patient, I want my data handled with care, so that it is not leaked or reused.

#### Acceptance Criteria

1. THE Gateway SHALL log only route, status, duration, provider, model, language and consent flags, through a logger that applies `redact` from `@sancho/core`.
2. THE Gateway SHALL reject bodies above 10 MB for audio and 5 MB for images with status 413.
3. EVERY provider response SHALL include Provenance, and THE Gateway SHALL store it on the case.
4. IF a provider route is called without a consent ID whose cloud-processing answer is yes, THEN THE Gateway SHALL return 403 and call no provider.
5. THE Gateway SHALL allow CORS only from the configured web origin and SHALL rate-limit each client to 60 provider calls per minute.

### Requirement 6: Case storage

**User Story:** As a clinician, I want submitted cases to wait for me, so that I can review them in order.

#### Acceptance Criteria

1. THE Gateway SHALL store cases behind a `CaseStore` interface, with a JSON-file implementation under `apps/api/.data/` and an in-memory implementation for tests and hosted demos.
2. WHEN the same case ID is posted twice, THE Gateway SHALL treat the second post as an update and SHALL NOT create a duplicate.
3. THE `POST /v1/cases/:id/approve` route SHALL create the `ApprovedInstruction` only through `@sancho/core` and SHALL record an `AuditEvent`.
4. THE Gateway SHALL provide `DELETE /v1/cases/:id`, which removes the case and its provenance from the `CaseStore`. (Added 18 November 2026, from S04.)
