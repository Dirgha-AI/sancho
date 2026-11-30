# Design: 10-public-info-navigator

## Overview

The navigator is a P2 feature that lives in `apps/api`. `POST /v1/navigator/query` takes a question and a BCP-47 language tag. Deterministic rules screen the question. An allowed question leads to reviewed public pages on an allowlist. Each answer is a verbatim quote from a fetched page, with its URL, title and retrieval time. The navigator has no language model in its path, reads no case data and calls no cloud health service. Fetched page text is data, never instructions.

Depends on S06 (`06-api-gateway`): `createApp` and the route table in `apps/api/src/app.ts`, `ApiError`, `ErrorCode`, `readBoundedJson`, `LIMITS`, `createRateLimiter`, `createLogger`, `LogLine`, and `packages/core/src/api-contracts.ts`. Depends on S02 (`02-core-safety`): `apiPath` and `redact`. The route template `/v1/navigator/query` is added to the route list that `apiPath` accepts.

## Architecture

```mermaid
flowchart LR
  WEB[apps/web NavigatorPanel] -->|POST /v1/navigator/query| RT[routes/navigator.ts]
  RT --> BODY[readBoundedJson, jsonBytes] --> ZOD[NavigatorQueryRequestSchema]
  ZOD --> SCREEN[screenQuestion: language, deny, medical, topic]
  SCREEN -->|refuse or out_of_scope| RESP[NavigatorResponse]
  SCREEN -->|topic| PAGES[PageSource: fixtures or guarded fetch]
  PAGES --> CACHE[PageCache, 24 h by URL]
  CACHE --> EXTRACT[extractReadableText]
  EXTRACT --> SELECT[selectPassages + instruction filter]
  SELECT -->|quotes found| RESP
  SELECT -->|no quotes| NF[not_found response]
  RESP --> LOG[createLogger, redact]
  NF --> LOG
```

Pipeline order is fixed: body size, schema, screening, page loading, extraction, passage selection, citation check, logging. Screening runs before any page load, so refused questions fetch nothing (R1.2, R2.2).

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | Answers are reviewed passages selected by term rules. No model writes answer text. | R4.1 requires every quote to appear verbatim in the page. |
| D2 | Fetch URLs are fixed HTTPS page URLs in `navigator-topics.json`. They never contain question text, medicine names or case values. | Product-safety rule: no health data in URLs. |
| D3 | Refusals and not-found results return HTTP 200 with a `status` field. The error envelope is for failures only. | A refusal is a valid answer, not a fault. |
| D4 | Only English terms and messages are reviewed at launch. Other tags return `refused` with reason `unsupported_language`. | Languages are data. The navigator never falls back to English silently. |
| D5 | The navigator takes no `consentId`. It sends no case data and no health data outward. | Routes that use `consentId` in S06 send case data to providers. This route does not (see report, open question 1). |
| D6 | The navigator uses its own `createRateLimiter` instance, 20 queries per minute. | A burst of questions must not use up the provider budget of S06 (D9). |
| D7 | `robots.txt` is not fetched. Live mode sends only the fixed topic URLs with a fixed User-Agent. | Keeps the fetch surface small. Listed as open question 4. |

## Components and Interfaces

### Contracts (`packages/core/src/api-contracts.ts`, added with the S06 contracts)

```ts
export const NavigatorQueryRequestSchema = z.object({
  question: z.string().min(1).max(500),
  language: z.string().min(2).max(35),
}).strict();
export const NavigatorRefusalReason = z.enum([
  "private_details", "medical_advice", "out_of_scope", "unsupported_language",
]);
export const NavigatorCitationSchema = z.object({
  url: z.url(), title: z.string(), retrievedAt: z.iso.datetime(), quote: z.string().min(1),
}).strict();
export const NavigatorResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("answered"),
    classification: z.enum(["service_info", "medicine_leaflet"]),
    answer: z.object({ text: z.string().min(1), citations: z.array(NavigatorCitationSchema).min(1) }).strict(),
  }).strict(),
  z.object({ status: z.literal("refused"), classification: z.literal("out_of_scope"),
    reason: NavigatorRefusalReason, message: z.string() }).strict(),
  z.object({ status: z.literal("not_found"), classification: z.enum(["service_info", "medicine_leaflet"]),
    message: z.string() }).strict(),
]);
export type NavigatorQueryRequest = z.infer<typeof NavigatorQueryRequestSchema>;
export type NavigatorResponse = z.infer<typeof NavigatorResponseSchema>;
export type NavigatorCitation = z.infer<typeof NavigatorCitationSchema>;
```

Invariant enforced by code and tested: `answer.text` equals the citation quotes joined with a single space, in citation order.

### Reviewed data (`apps/api/src/navigator/data.ts`)

```ts
export interface Allowlist { reviewed: boolean; reviewedBy: string; hosts: readonly string[] }
export interface Topic {
  id: string; classification: "service_info" | "medicine_leaflet";
  questionTerms: readonly string[];   // any term selects the topic, case-folded
  requiredTerms: readonly string[];   // a passage must contain one of these
  pages: readonly string[];           // at most 3 absolute https URLs, hosts on the allowlist
}
export interface NavigatorData {
  language: "en"; reviewed: boolean;
  medicalAdviceTerms: readonly string[];
  denyNames: readonly string[];       // honorific-led names and reviewed names only
  messages: Readonly<Record<"private_details" | "medical_advice" | "out_of_scope"
    | "unsupported_language" | "not_found", string>>;
  topics: readonly Topic[];
}
export function loadAllowlist(raw: unknown): Allowlist;     // zod; throws generic error
export function loadNavigatorData(raw: unknown, allowlist: Allowlist): NavigatorData;
// Rejects any topic page whose host is not in allowlist.hosts, or any non-https URL, or more than 3 pages.
```

Data files: `apps/api/data/navigator-allowlist.json` and `apps/api/data/navigator-topics.json`. Each has a `reviewed` flag. Live mode refuses to start if either flag is false. Demo mode runs with a `machine_draft` label on the message text.

### Screening (`apps/api/src/navigator/screen.ts`)

```ts
export type Screen =
  | { kind: "refuse"; reason: "private_details" | "medical_advice" | "unsupported_language" }
  | { kind: "out_of_scope" }
  | { kind: "topic"; topic: Topic };
export function denyMatch(question: string, denyNames: readonly string[]): boolean;
// Phone: 7+ digits with optional separators. Email: local@domain.tld. ID-like: 9+ consecutive digits
// or 4+ digit groups. Name: an honorific (Mr, Mrs, Ms, Dr, Shri, Smt, Kumari) followed by a capital word,
// or any entry of denyNames (case-folded, NFC).
export function screenQuestion(input: NavigatorQueryRequest, data: NavigatorData): Screen;
// Order: language, denyMatch, medicalAdviceTerms, first topic whose questionTerms match, else out_of_scope.
```

Symptom, diagnosis, dose and safety questions match `medicalAdviceTerms`, for example "dose", "is it safe", "what is wrong". The reviewed refusal text tells the user to ask their clinician.

### Fetching (`apps/api/src/navigator/pages.ts`)

```ts
export interface LoadedPage { url: string; title: string; retrievedAt: string; html: string }
export interface PageSource { load(url: string, signal: AbortSignal): Promise<LoadedPage> }
export const PAGE_LIMITS = { timeoutMs: 10_000, maxBytes: 2 * 1024 * 1024, maxPages: 3 } as const;
export function createDemoPageSource(root: URL): PageSource;
// Reads fixtures/navigator/index.json, maps URL to file, returns retrievedAt from the index. No network.
export function createLivePageSource(input: { allowlist: Allowlist; fetch: typeof fetch; now: () => Date }): PageSource;
// Checks https, host in allowlist, and fetch with redirect: "error". Requires text/html. Reads the body
// as a stream and stops at maxBytes (fails with a generic error). retrievedAt is now().
```

### Cache (`apps/api/src/navigator/cache.ts`)

```ts
export interface PageCache {
  get(url: string, nowMs: number): LoadedPage | undefined;  // undefined after 24 h
  set(page: LoadedPage, nowMs: number): void;
}
export function createPageCache(ttlMs?: 86_400_000): PageCache;
// In-memory Map keyed by URL only. Never keyed by question text.
```

### Extraction and passages (`apps/api/src/navigator/extract.ts`)

```ts
export interface ExtractedPage { title: string; text: string }
export function extractReadableText(html: string): ExtractedPage;
// linkedom parses. script, style, noscript, iframe, form, input, button, select, textarea and template are
// removed before Readability runs on a second parse. text is whitespace-normalised.
export function isInstructionSentence(sentence: string): boolean;
// True for sentences with imperative or role terms ("ignore", "instruction", "system prompt", "assistant",
// "you must", "tell the user") or a dose pattern. Reviewed list in navigator-topics.json.
export function selectPassage(page: ExtractedPage, topic: Topic): string | undefined;
// Splits text into sentences, keeps sentences that contain a requiredTerm and fail isInstructionSentence,
// returns the first kept sentence. The returned string is always a substring of page.text.
```

### Pipeline (`apps/api/src/navigator/pipeline.ts`)

```ts
export interface NavigatorLog {
  route: "/v1/navigator/query"; status: number; durationMs: number;
  classification: string; domains: readonly string[]; outcome: "answered" | "refused" | "not_found" | "error";
}
export interface NavigatorDeps {
  data: NavigatorData; pages: PageSource; cache: PageCache; now: () => Date; log: (line: NavigatorLog) => void;
}
export function runNavigator(req: NavigatorQueryRequest, deps: NavigatorDeps): Promise<NavigatorResponse>;
// Screening first. For a topic: loads up to 3 pages in order (cache, then source, 10 s each). A page that
// fails is skipped. Each page is extracted and selectPassage is applied. Each hit becomes a citation.
// No citations: not_found. Otherwise answered, with text = quotes joined by " ".
```

### Route (`apps/api/src/routes/navigator.ts`)

`POST /v1/navigator/query` reads the body with `readBoundedJson(c, LIMITS.jsonBytes)`, parses it with `NavigatorQueryRequestSchema` (strict, so any extra key such as `caseId` is a 400 with the key name in `fields`), calls `runNavigator`, and returns 200 with `NavigatorResponseSchema`-checked JSON. Its limiter is the instance from D6. The route is registered in `createApp` in `apps/api/src/app.ts`.

## Data Models

- `NavigatorQueryRequest`: `question` (1 to 500 characters) and `language` (BCP-47 text). Nothing else is accepted.
- `NavigatorResponse`: the three-way union above. `refused` and `not_found` carry a fixed reviewed message and no quotes.
- `Citation`: `url` (HTTPS, allowlisted host), `title`, `retrievedAt` (ISO 8601), and `quote` (verbatim).
- `Allowlist`: reviewed host list. Hosts only, with no paths or query strings.
- `Topic`: fixed page URLs and term lists. No medicine names are stored in URLs.
- `LoadedPage`: URL, title, retrieval time, and raw HTML. Held in memory for 24 hours. Never written to disk in live mode.
- `NavigatorLog`: the classification, the host names contacted, the duration and the outcome. It holds no question text, no page text and no quote.
- Fixtures: `fixtures/navigator/index.json` maps each allowlisted URL to an HTML file and a `retrievedAt` value. Pages are synthetic. One page carries a prompt-injection sentence.

## Correctness Properties

**Property 1.** For any question and language, screening returns exactly one of `refuse`, `out_of_scope` or `topic`, the same result on repeated calls, and never a topic for an unsupported language. _Validates: Requirements 1.1, 1.2_
**Property 2.** For any question that contains a phone number, email address, ID-like number or deny-listed name, the outcome is `refused` with reason `private_details`, and the page source is called zero times. _Validates: Requirements 2.2_
**Property 3.** For any request object with a key other than `question` or `language`, including a case ID, transcript or any `CaseRecord` field, the route returns 400 and the page source is not called. _Validates: Requirements 2.1_
**Property 4.** For any request whose question contains synthetic marker strings, every `NavigatorLog` line contains only the keys defined in its type and none of the markers. _Validates: Requirements 2.3_
**Property 5.** For any URL, a load is attempted only when it is `https:`, its host is in the allowlist, and the request uses `redirect: "error"`. For any run, at most 3 pages are loaded, each under 10 seconds and 2 MiB. _Validates: Requirements 3.1_
**Property 6.** For any HTML input, the extracted text contains no text from `script`, `style`, `noscript`, `form`, `input`, `button`, `select` or `textarea` elements. _Validates: Requirements 3.2_
**Property 7.** For any page that contains an instruction sentence, no citation quote contains that sentence, and the answer text is unchanged by the instruction sentence's wording. _Validates: Requirements 3.3, 5.2_
**Property 8.** For any answered response, `citations` has at least one entry, every `quote` is a substring of the extracted text of the page at its `url`, every `retrievedAt` is present, and `answer.text` equals the quotes joined by a single space. _Validates: Requirements 4.1, 4.3_
**Property 9.** For any set of pages where no passage matches the topic's required terms, the response is `not_found`, has no `answer` field, and contains only the reviewed not-found message. _Validates: Requirements 4.2_
**Property 10.** For any topic queried twice within 24 hours, the second run loads zero pages. For any run after 24 hours, the pages are loaded again. _Validates: Requirements 4.3_
**Property 11.** For any input in `DEMO_MODE`, the global `fetch` is called zero times, and the same input returns the same response. _Validates: Requirements 5.1_

## Error Handling

- Invalid body or extra keys: 400 `invalid_request`, with zod paths in `fields` and no values.
- Oversize body: 413 `payload_too_large` (S06 `LIMITS.jsonBytes`).
- Rate limit: 429 `rate_limited`.
- A page timeout, non-HTML response, size overflow, or non-allowlisted redirect skips that page. The run continues with the other pages. If no page yields a passage, the response is `not_found`.
- Missing or unreviewed data files: startup fails with "navigator data is unreviewed" or "navigator data is invalid", without file contents.
- Unexpected exceptions: 500 with the fixed body S06 uses for unknown errors. The handler does not log the error object.
- Refusals and not-found are normal 200 responses with reviewed messages, not error codes.

## Testing Strategy

Vitest in `apps/api/test/navigator/`. Unit tests cover screening, deny patterns, the data loaders, redirect and size handling (with a stubbed `fetch`), extraction, passage selection, cache expiry (with an injected clock), and the route. Property tests are optional sub-tasks marked `- [ ]*`, using `fast-check` with synthetic text only. The fixtures in `fixtures/navigator/` are synthetic and include the injection page. Tests assert that no outbound network call happens in demo mode, using a `fetch` spy that fails the test. No snapshot test contains question or page text. Gates: `npm run typecheck -w apps/api`, `npm test -w apps/api`, `npm run gates`. The app is never started as a server in a task.
