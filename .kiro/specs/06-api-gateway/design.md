# Design: 06-api-gateway

## Overview

The gateway is the Hono service in `apps/api`. It exposes eleven routes under `/v1`, hides six provider interfaces behind a language-capability router, stores cases behind a `CaseStore` interface, and enforces consent, size limits, rate limits, provenance and extraction rules on every call. In `DEMO_MODE` (the default) every provider route answers from synthetic fixtures in `fixtures/api/`, selected deterministically, and makes no outbound call.

Depends on S01 (`loadConfig`, `ApiConfig`, `createApp`, `ConfigError`, `loadDotEnv`, `server.ts`, the `127.0.0.1` listener, the `API_PORT` default 8787) and S02 (`CaseRecordSchema`, `ReportedFactSchema`, `ConsentRecordSchema`, `PrescriptionSchema`, `ApprovedInstructionSchema`, `AuditEventSchema`, `createApprovedInstruction`, `createUuidV4`, `createAuditId`, `loadRegistry`, `lookupLanguage`, `redact`, `FactSource`, `CapabilityTier`).

## Architecture

```mermaid
flowchart LR
  WEB[apps/web via /v1 proxy] --> MW[CORS, body limit, rate limit]
  MW --> R[Routes: health, providers, cases]
  R --> CG[Consent gate]
  CG --> STORE[CaseStore]
  CG --> RT[Language router by capability tier]
  RT --> DEMO[Demo fixture providers]
  RT --> SARV[Sarvam adapters, 15 s timeout]
  R --> EX[Extract span check]
  R --> LOG[Logger, redact]
  STORE --> JSON[JsonFileCaseStore, apps/api/.data]
  STORE --> MEM[MemoryCaseStore]
```

Request flow for a provider route: CORS, then body-size check, then rate limit, then zod request check, then consent gate, then router, then provider with timeout, then extraction span check (extract only), then provenance, then response zod check, then log line.

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | Route request and response schemas live in `packages/core/src/api-contracts.ts`, exported from the package index. | R1.2 requires `@sancho/core` schemas. WP06 cannot write `packages/core` today, so the orchestrator must add that path (see report). |
| D2 | A provider call needs a `consentId` that matches a `ConsentRecord` with `kind: "cloud_processing"` and `granted: true` on a stored case. Missing or unmatched IDs return 403. The rule applies in demo mode too. | R5.4 is enforced even when no provider is called, so tests exercise it. Consent records arrive only inside posted cases. |
| D3 | `server.ts` reads `SARVAM_API_KEY` from `process.env` and passes it to the provider factory. `ApiConfig` keeps only `sarvamKeyPresent`. | S01 forbids storing the key in config. The Sarvam adapter still needs the value to send an auth header. |
| D4 | Provider bodies are JSON. Audio and images are base64 strings (`audioBase64`, `imageBase64`). Text inputs are strings. | One content type, one body limit per route. No multipart parser is needed. |
| D5 | Fixture choice: if the body has `fixtureId`, use it. Otherwise use `SHA-256(bytes or text)` as the index into the sorted fixture list for that route. | Same input, same output, with no randomness (R2.1). |
| D6 | Language routing uses the registry `tier`: `asr` needs `full_voice`, `voice_no_tts`, or `transcribe_only`; `tts`, `translate` need `full_voice`; `ocr`, `extract`, `lid` need any tier except `unsupported`. The same table applies in demo and live modes. | Languages are data (global-language rule). Demo must show the same refusals as live mode. |
| D7 | Errors use one envelope `{ error: { code, message, fields? } }`. `message` is a fixed string per code. `fields` lists zod paths only. | No input values in error messages (product-safety rule). |
| D8 | Case updates are append-only for `prescriptions` and `auditEvents`. A post that removes or changes an approved prescription returns 409. | An approval must not vanish by re-posting a case. |
| D9 | Rate limiting keys on the socket address from `@hono/node-server/conninfo`. The limit is 60 provider calls per 60 s sliding window. | No auth exists (real auth is out of scope). On loopback this is one shared bucket. |
| D10 | Provider 429 maps to our `rate_limited` (429). Client-side excess also returns `rate_limited`. | One code, one retry meaning. |
| D11 | No new dependencies. Hono's built-in `cors` middleware and the `@hono/node-server` conninfo helper are used. SHA-256 comes from `node:crypto`. JSON persistence uses `node:fs`. | Avoids a licence row per dependency and stays inside the locked stack. |

## Components and Interfaces

### Error and log contracts (`packages/core/src/api-contracts.ts`, `apps/api/src/errors.ts`)

```ts
export const ErrorCode = z.enum([
  "invalid_request", "not_found", "conflict", "consent_required", "payload_too_large",
  "unsupported_language", "incomplete_approval", "rate_limited", "timeout",
  "provider_error", "provider_unconfigured",
]);
export const ErrorBody = z.object({ error: z.object({
  code: ErrorCode, message: z.string(), fields: z.array(z.string()).optional() }).strict() }).strict();
// Status: invalid_request 400, consent_required 403, not_found 404, conflict 409,
// payload_too_large 413, unsupported_language 422, incomplete_approval 422, rate_limited 429,
// provider_error 502, timeout 504, provider_unconfigured 503.
export class ApiError extends Error {
  constructor(readonly code: z.infer<typeof ErrorCode>, readonly fields?: readonly string[]) { super(code); }
}
export function statusFor(code: z.infer<typeof ErrorCode>): number;
```

```ts
// apps/api/src/logger.ts
export interface LogLine {
  route: string; status: number; durationMs: number; provider?: string; model?: string;
  language?: string; consentFlags?: Readonly<Record<string, boolean>>;
}
export function createLogger(sink: (line: string) => void): { log(entry: LogLine): void };
// log() passes the entry through redact() from @sancho/core, then writes JSON. It never receives bodies or headers.
```

### Provider contracts (`apps/api/src/providers/types.ts`)

```ts
export interface ProviderMeta { readonly provider: string; readonly model: string }
export interface ProviderCall { readonly languageTag: string; readonly consentId: string; readonly signal: AbortSignal }
export interface AsrProvider { transcribe(c: ProviderCall & { audio: Uint8Array; fixtureId?: string }): Promise<ProviderMeta & { transcript: string }> }
export interface TranslateProvider { translate(c: ProviderCall & { text: string; targetTag: string; fixtureId?: string }): Promise<ProviderMeta & { text: string }> }
export interface TtsProvider { speak(c: ProviderCall & { text: string; fixtureId?: string }): Promise<ProviderMeta & { audioBase64: string }> }
export interface OcrProvider { read(c: ProviderCall & { image: Uint8Array; fixtureId?: string }): Promise<ProviderMeta & { candidates: readonly string[] }> }
export interface ExtractProvider { extract(c: ProviderCall & { transcript: string; fixtureId?: string }): Promise<ProviderMeta & { candidates: readonly RawCandidate[] }> }
export interface LidProvider { identify(c: ProviderCall & { audio: Uint8Array; fixtureId?: string }): Promise<ProviderMeta & { languageTag: string }> }
export interface RawCandidate { key: string; value: string; span: string; source: FactSource }

// apps/api/src/providers/router.ts
export type Route = "asr" | "translate" | "tts" | "ocr" | "extract" | "lid";
export function supportsRoute(route: Route, tier: CapabilityTier): boolean; // table in D6
export function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>, ms?: 15000): Promise<T>;
// Rejects with ApiError("timeout") after ms. Maps other errors: 429 -> rate_limited, others -> provider_error.
```

### Provider selection (`apps/api/src/providers/factory.ts`)

```ts
export interface ProviderSet { asr: AsrProvider; translate: TranslateProvider; tts: TtsProvider; ocr: OcrProvider; extract: ExtractProvider; lid: LidProvider }
export function createProviders(input: {
  demoMode: boolean; sarvamKey?: string; registry: readonly LanguageEntry[]; fetch?: typeof fetch;
}): { providers: ProviderSet; configured: boolean };
// demoMode: fixture providers. Live with a non-empty key: Sarvam adapters. Live without a key:
// route handlers return provider_unconfigured (503), and health reports configured: false.
```

The Sarvam adapters (`providers/sarvam.ts`) map Saaras v4 to ASR and translate, Bulbul v4 Flash to TTS, Sarvam Vision to OCR, and Sarvam 105B to extract. The endpoint paths and field names are unverified. See the report.

### Demo fixtures (`apps/api/src/providers/demo.ts`, data in `fixtures/api/<route>/*.json`)

```ts
export function pickFixture<T extends { id: string }>(fixtures: readonly T[], input: { fixtureId?: string; bytes?: Uint8Array; text?: string }): T;
// fixtureId match wins; else index = parseInt(sha256hex.slice(0, 8), 16) % fixtures.length on the sorted list.
export function createDemoProviders(fixtures: DemoFixtures): ProviderSet;
export function loadFixtures(root: URL): DemoFixtures; // zod-validated at startup; fails with a generic message
```

### Extraction (`apps/api/src/extract.ts`)

```ts
export interface ExtractResult { facts: readonly ReportedFact[]; meta: { received: number; dropped: number } }
export function toReportedFacts(input: { transcript: string; language: string; candidates: readonly RawCandidate[]; newId: () => string }): ExtractResult;
// Keeps a candidate only when span is a verbatim substring of transcript. Sets originalText = span,
// confirmed = false. Ignores any other key on the raw object. Never sets red-flag state.
```

### Consent and limits (`apps/api/src/middleware/`)

```ts
export function readBoundedJson(c: Context, maxBytes: number): Promise<unknown>; // 413 when over; reads the stream once
export const LIMITS = { audioBytes: 10 * 1024 * 1024, imageBytes: 5 * 1024 * 1024, jsonBytes: 1024 * 1024 } as const;
export function requireCloudConsent(store: CaseStore): MiddlewareHandler; // 403 consent_required
export function createRateLimiter(perMinute: 60, now?: () => number): (clientKey: string) => boolean;
```

Each route states its limit: ASR, TTS, OCR and LID use `audioBytes` or `imageBytes`. Text routes and case routes use `jsonBytes`. Base64 inflation counts, because the limit applies to HTTP body bytes.

### Case storage (`apps/api/src/store/`)

```ts
export interface CaseStore {
  get(id: string): Promise<CaseRecord | undefined>;
  list(filter: { status?: ClinicianStatus; cursor?: string; limit: 20 }): Promise<{ items: readonly CaseRecord[]; nextCursor?: string }>;
  upsert(record: CaseRecord): Promise<{ created: boolean }>; // enforces D8, throws ApiError("conflict")
  appendAudit(id: string, event: AuditEvent): Promise<void>;
  hasCloudConsent(consentId: string): Promise<boolean>;
}
export class MemoryCaseStore implements CaseStore {}
export class JsonFileCaseStore implements CaseStore { constructor(file: URL) {} }
// JSON file: write to a temp file, then rename. Calls run one at a time through a promise queue.
// list() sorts by createdAtISO descending, then id. The cursor is the last returned id.
```

### Routes (`apps/api/src/routes/`)

- `GET /v1/health` returns `{ status: "ok", demoMode, providers: { configured } }`. This extends S01's body with an added `providers` field, so S01's health test must be updated.
- `POST /v1/asr`, `/v1/translate`, `/v1/tts`, `/v1/ocr`, `/v1/extract`, `/v1/lid` take a request schema with `consentId` and `languageTag`, and return `{ result, provenance }`. The provenance object is `{ provider, model, language, consentId, timestamp, retentionNote }`.
- `POST /v1/cases` upserts a `CaseRecord` (body parsed with `CaseRecordSchema`) and returns 201 or 200.
- `GET /v1/cases/:id` and `GET /v1/cases?status=&cursor=` return records or a page `{ items, nextCursor }`.
- `POST /v1/cases/:id/approve` takes `{ clinicianId, prescription }`, calls `createApprovedInstruction`, appends an `AuditEvent` through `appendAudit`, and returns the instruction. Missing fields return 422 `incomplete_approval` with `fields`.

## Data Models

- `Provenance`: `{ provider, model, language, consentId, timestamp (ISO), retentionNote }`. Stored on the case under `provenance` as an array. Requires a `ProvenanceSchema` from S02 (see report).
- `RawCandidate`: model output. The gateway turns it into `ReportedFact` and never copies other fields.
- `ErrorBody`: shown above. Holds no input values.
- `CaseRecord`, `ConsentRecord`, `ReportedFact`, `Prescription`, `ApprovedInstruction`, `AuditEvent`: owned by S02. The gateway imports them and does not redefine them.
- Fixtures: `fixtures/api/<route>/<id>.json` with `id`, `languageTag`, `transcript` or `text`, and expected candidates. Every fixture is synthetic. The set covers Hindi, Hinglish, Tamil, English and Arabic, one red-flag phrase, and one OCR misread.

## Correctness Properties

**Property 1.** For any provider route body and any repetition count, two calls return identical bodies, and `fetch` is called zero times in demo mode. _Validates: Requirements 2.1_
**Property 2.** For any file in `fixtures/api/`, the file parses against its schema, and the set covers Hindi, Hinglish, Tamil, English, Arabic, one red-flag phrase and one OCR misread. _Validates: Requirements 2.2_
**Property 3.** For any body that fails its route schema, the response is 400 `invalid_request` with `fields` as paths only, and no provider or store method is called. _Validates: Requirements 1.2_
**Property 4.** For any path ID that is not a UUID, and any query key other than `status` and `cursor`, the response is 400 and the store is not called. _Validates: Requirements 1.3_
**Property 5.** For any language tag and route, the selected provider is a Sarvam adapter only when demo mode is off and a key is set, and the route is supported by the tier in D6. Otherwise a fixture provider is selected, or the call fails with `unsupported_language`. _Validates: Requirements 3.1, 3.2, 3.4_
**Property 6.** For any provider promise that never settles, `withTimeout` rejects with `timeout` at 15000 ms. For any thrown error, it rejects with `rate_limited` on 429 and `provider_error` otherwise. _Validates: Requirements 3.3_
**Property 7.** For any language with no supporting provider, the response is 422 `unsupported_language`, and no other provider is called. _Validates: Requirements 3.4_
**Property 8.** For any provider route, with demo mode off and no key, the route returns 503 `provider_unconfigured`, and health reports `configured: false`. _Validates: Requirements 3.5, 2.3_
**Property 9.** For any transcript and candidate list, every returned fact has a `span` that is a verbatim substring of the transcript, and `meta.dropped` equals the number of removed candidates. _Validates: Requirements 4.1, 4.2_
**Property 10.** For any model output that includes `urgency`, `diagnosis`, `triage` or `redFlag` keys, the response contains none of them, and the red-flag state on the case is unchanged. _Validates: Requirements 4.3_
**Property 11.** For any request with synthetic marker strings in its body, headers and fields, every log line contains only `LogLine` keys and none of the markers. _Validates: Requirements 5.1_
**Property 12.** For any body larger than its route limit, the response is 413 and no provider is called. Limits are 10 MiB for audio, 5 MiB for images, and 1 MiB for JSON. _Validates: Requirements 5.2_
**Property 13.** For any successful provider call, the response carries a provenance object with all six fields, and when the body names a case, the stored case has that provenance entry. _Validates: Requirements 5.3_
**Property 14.** For any provider route call whose `consentId` does not match a granted `cloud_processing` consent on a stored case, the response is 403 `consent_required`, and no provider is called. _Validates: Requirements 5.4_
**Property 15.** For any origin other than the configured one, no `Access-Control-Allow-Origin` header is sent. For the 61st provider call within a 60 s window, the response is 429 `rate_limited`. _Validates: Requirements 5.5_
**Property 16.** For any sequence of store operations, `MemoryCaseStore` and `JsonFileCaseStore` return equal results. _Validates: Requirements 6.1_
**Property 17.** For any case posted twice with the same ID, the store holds one record, and the second post replaces editable fields without removing a prescription or audit event. A post that removes one returns 409. _Validates: Requirements 6.2_
**Property 18.** For any approval request, an `ApprovedInstruction` is created only through `createApprovedInstruction`, and an `AuditEvent` is appended once per success. An incomplete prescription returns 422 with its missing fields and appends nothing. _Validates: Requirements 6.3_

## Error Handling

- Invalid input: 400 `invalid_request` with zod paths in `fields`. No values.
- Oversize: 413 `payload_too_large`, detected before parsing.
- Consent: 403 `consent_required`, before any provider.
- Routing: 422 `unsupported_language`. The router never picks a provider for another language.
- Provider: 504 `timeout`, 429 `rate_limited`, 502 `provider_error`, 503 `provider_unconfigured`. Messages are fixed strings.
- Store: 404 `not_found`, 409 `conflict`. A corrupt JSON file fails startup with "case store file is unreadable", without its contents.
- Unexpected exceptions: 500 with a fixed body. The handler does not log the error object, so request content cannot leak through a stack trace.

## Testing Strategy

Vitest in `apps/api/test/`, using `app.request` with synthetic env objects, `fetch` stubs and fake timers. Route tests cover every endpoint once in demo mode. Fast-check properties 1 to 18 are optional sub-tasks. Fixtures are synthetic and used only in tests. No test calls the network: a guard test fails if `fetch` runs in demo mode. Snapshot tests are forbidden for case or fixture data. Commands used: `npm run typecheck -w apps/api`, `npm test -w apps/api`, `npm run gates`. The app is never started as a server in a task.

