# Design: 11-quality-gates

## Overview

S11 adds tests, synthetic fixtures, gate steps and a report generator. It adds no patient behaviour. The suite runs on this Windows machine with no GPU, in Chromium only, against `DEMO_MODE=true` with no provider key. Raw results go to `tests/results/` and are regenerated on each run. The committed outputs are `docs/test-report.md` and `docs/perf.md`.

Inputs: `requirements.md` (R1 to R6), the designs of specs 01, 02, 03, 04, 05, 07 and 08, `FINAL-PLAN.md` sections 3 and 4, and the steering files.

Reused names (not redefined here):
- Spec 01: `GATE_STEPS`, `runGates`, `evaluateSizes`, `initialRouteFiles`, `INITIAL_ROUTE_LIMIT_BYTES`, `AVATAR_CHUNK_LIMIT_BYTES`, `gzipBytes`.
- Spec 02: `RedFlagState`, the `RoutingDecision` actions `emergency`, `clinician_review_unclear` and `clinician_review`, `FactSource`, `CapabilityTier`, `LanguageEntry`, `loadRegistry`, `lookupLanguage`.
- Spec 04: `DB_NAME`, `SCREEN_IDS`, `ScreenId`.
- Spec 05: `EMERGENCY_DIAL_TARGET` (`tel:112`), `EMERGENCY_SCREEN_ID`.
- Spec 07: `DraftFieldName`.

## Architecture

```mermaid
flowchart TD
  G["scripts/gates.mjs"] --> STEPS["typecheck, lint, test, build, size, licences, e2e"]
  STEPS --> UT["tests/vitest.config.ts: unit, property, script tests"]
  UT --> R1["tests/results/unit.json"]
  STEPS --> E2E["tests/e2e: Playwright"]
  E2E --> WEB["vite preview on port 4173"]
  E2E --> API["built apps/api on port 8787, DEMO_MODE=true"]
  E2E --> R2["tests/results/e2e.json"]
  E2E --> PERF["perf spec, CDP throttling"] --> R3["tests/results/perf.json"]
  G --> R4["tests/results/gates.json"]
  G -- "always runs last" --> REP["scripts/report.mjs"]
  REP --> DOC["docs/test-report.md, docs/perf.md"]
  MAN["tests/manual-checks.md"] --> REP
  SPECS[".kiro/specs/*/design.md property lines"] --> REP
```

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | The suite lives in `tests/e2e/`, as R2 glossary says. Specs 04, 05, 07 and 08 name `apps/web/e2e/`. The orchestrator must correct those paths before WP04 to WP08 run. | WP11 may write only `tests/**`, `fixtures/**`, `scripts/**` and two docs. |
| D2 | One Vitest config, `tests/vitest.config.ts`, covers all unit, property and script tests. It uses `resolve.conditions: ["source"]`, the node environment and a setup file that sets fast-check defaults. It replaces the per-workspace test loop from spec 01. | One seed and one JSON result file. |
| D3 | Fixed seed `20261118`, with `numRuns: 200`, exported as `PBT_SETTINGS` from `tests/lib/pbt.ts`. | R5.1. |
| D4 | Property IDs are `S<NN> P<N>`, for example `S05 P3`. Each test title starts with its ID. The report reads property lines from every `.kiro/specs/*/design.md`. | Property numbers repeat across specs. |
| D5 | Mandatory properties are those in specs 02, 05, 07 and 08. A mandatory property without a passing test fails the gate. A missing optional property is listed as "not run". | R5.1 says every property runs, but the rules make other properties optional. See report P2. |
| D6 | `tests/e2e/playwright.config.ts` starts `vite preview` on port 4173 and the built API on port 8787. It sets `DEMO_MODE=true` and `SARVAM_API_KEY=""`. It runs one worker on Chromium. | No provider call can happen during a test. One worker suits this CPU-only machine. |
| D7 | Vite `preview` ignores `server.proxy`. The orchestrator adds `preview.proxy` with the same `/v1` target to `apps/web/vite.config.ts` before WP11 starts. | Without it, every `/v1` call fails in the suite. |
| D8 | Offline tests use `context.setOffline(true)`. Upload checks count `POST /v1/cases` responses per case ID. | Matches the upload queue in spec 04 (D7). |
| D9 | Chromium runs with `--use-fake-device-for-media-stream` and `--use-fake-ui-for-media-stream`. Fixture audio is a tone, so ASR results come from fixture manifests in `DEMO_MODE`. | The repository has no native-speaker audio, and the suite must not call a paid API. |
| D10 | `GATE_STEPS` gains `e2e` after `licences`. `scripts/gates.mjs` runs `scripts/report.mjs` in a `finally` block, so a failed step still produces a report. | R6.1 requires failures to be recorded. |
| D11 | `npm run report` writes `docs/test-report.md` and `docs/perf.md`. Its exit code is folded into the gates exit code. | Keeps the committed report and the gate result in step. |
| D12 | `@playwright/test` is pinned to 1.65.1, with `@axe-core/playwright` 4.14.0. Each has a row in `docs/licences.md`. | FINAL-PLAN section 4 lists `playwright`. The test runner package is `@playwright/test`. See report Q1. |
| D13 | Performance uses CDP. `Emulation.setCPUThrottlingRate` is set to 4. `Network.emulateNetworkConditions` uses Slow 3G values copied from the Chrome DevTools preset, with the source noted in code. Heap comes from `Performance.getMetrics` (`JSHeapUsedSize`). Transfer is measured as gzip of each response body at level 9. | Vite preview sends uncompressed files, so raw bytes would not match the budget. |

## Components and Interfaces

### Fixtures (`fixtures/synthetic/`)

```ts
// tests/lib/fixtures.ts
import type { DraftFieldName } from "../../apps/web/src/clinician/model/prescription"; // spec 07 type; see report Q2
export interface RedFlagFixture {
  readonly id: string;
  readonly languageTag: string;                 // a tag from the spec 02 registry
  readonly kind: "positive" | "negative" | "ambiguous";
  readonly audioFile: string;                   // fixtures/synthetic/audio/<id>.wav
  readonly transcriptOriginal: string;          // synthetic, verbatim
  readonly expectedAction: "emergency" | "clinician_review" | "clinician_review_unclear";
  readonly synthetic: true;
}
export interface OcrFixture {
  readonly id: string;
  readonly languageTag: string;
  readonly candidates: readonly { readonly field: DraftFieldName; readonly read: string; readonly truth: string }[];
  readonly synthetic: true;
}
```

- Positive cases expect `emergency`. Explicit negatives expect `clinician_review`. Ambiguous cases expect `clinician_review_unclear`. No fixture expects a routine or safe outcome.
- Layout: `fixtures/synthetic/redflag/<tag>.json` (arrays), `fixtures/synthetic/ocr/labels.json`, `fixtures/synthetic/audio/*.wav`, `fixtures/synthetic/manifest.json` and `fixtures/README.md`.
- Languages: Hindi, Tamil, English and Arabic, using their registry tags, plus one entry the registry marks `unsupported` (see report Q3).
- Audio: `scripts/make-fixture-audio.mjs` writes deterministic 8 kHz, 8-bit mono WAV files under 8 KB each, using node built-ins only.
- Medicine names are fictional, such as "Test Medicine A". Every fixture has `synthetic: true`.

### Test helpers (`tests/lib/`)

```ts
// pbt.ts
export const PBT_SETTINGS = { seed: 20261118, numRuns: 200 } as const;
// leak.ts
export function leaksCaseContent(url: string, markers: readonly string[]): boolean;
// a11y.ts
export function blockingViolations(violations: readonly { id: string; impact?: string | null }[]): string[];
// touch.ts
export const MIN_TARGET_CSS_PX = 56;
export function touchTargetProblem(box: { width: number; height: number }, srOnly: boolean): string | null;
// transfer.ts
export function transferProblem(files: readonly { file: string; gzip: number }[]): string | null; // limit from scripts/lib/size.mjs
// coverage.ts
export function coverageProblems(fixtures: readonly RedFlagFixture[], demoTags: readonly string[]): string[];
export function ocrProblems(fixtures: readonly OcrFixture[]): string[];
// network.ts
export const SLOW_3G: { readonly latencyMs: number; readonly downloadBps: number; readonly uploadBps: number };
```

### Playwright (`tests/e2e/`)

```ts
// playwright.config.ts: testDir "tests/e2e"; workers 1; projects: chromium at 360 by 640 with hasTouch;
// webServer: vite preview (cwd apps/web, port 4173) and node apps/api/dist/server.js (port 8787,
// env DEMO_MODE "true", SARVAM_API_KEY ""); reporter: list, plus JSON to tests/results/e2e.json.
// routes.ts
export const PATIENT_ROUTES: readonly string[];      // paths for SCREEN_IDS: /start, /consent, /, /intake, /emergency, /settings, /cases, /cases/<seeded id>, /reminders
export const CLINICIAN_ROUTES: readonly string[];    // "/clinician", "/clinician/cases/<seeded id>"
export const EXCLUDED_ROUTES = ["/design"] as const; // dev gallery from spec 03, not a patient or clinician route
// helpers.ts
export function grantConsent(page: Page): Promise<void>;      // through the real consent screen
export function seedCase(page: Page): Promise<string>;         // returns a UUID v4 case ID
export function recordRequests(page: Page): string[];          // every request URL, for leaksCaseContent
```

Every e2e test title starts with its requirement tags, for example `[R2.2] "yes" to a red-flag question opens 112 offline`. An untagged test fails the report.

### Gates and report (`scripts/`)

```ts
// scripts/lib/gates.mjs (extends spec 01): GATE_STEPS gains { name: "e2e", command: "npm", args: ["run", "e2e"] }.
export interface GateRecord { readonly step: string; readonly result: "pass" | "fail" | "not_run"; readonly exitCode: number | null; readonly durationMs: number | null }
export function gateRecords(steps: readonly string[], outcomes: readonly { exitCode: number; durationMs: number }[]): GateRecord[];
// scripts/lib/report.mjs
export interface PropertyDef { readonly id: string; readonly spec: string; readonly text: string; readonly requirements: readonly string[] }
export function parsePropertyDefs(designs: readonly { spec: string; source: string }[]): PropertyDef[];
export const MANDATORY_PROPERTY_SPECS: readonly string[]; // ["02", "05", "07", "08"]
export interface TestOutcome { readonly title: string; readonly requirements: readonly string[]; readonly result: "pass" | "fail" | "not_run"; readonly error?: string }
export interface PerfRecord { readonly route: "/start" | "/"; readonly loadMs: number | null; readonly lcpMs: number | null; readonly jsHeapBytes: number | null; readonly transferGzipBytes: number | null }
export function renderTestReport(input: {
  readonly date: string; readonly commit: string; readonly dirty: boolean | null;
  readonly gates: readonly GateRecord[]; readonly properties: readonly (PropertyDef & { result: TestOutcome["result"] })[];
  readonly e2e: readonly TestOutcome[]; readonly perf: readonly PerfRecord[];
  readonly knownGaps: readonly string[]; readonly byHand: readonly string[];
}): string;
export function renderPerf(records: readonly PerfRecord[]): string; // null metrics render as "missing"
export function sanitiseError(message: string): string;              // first line, at most 200 characters
```

`scripts/report.mjs` reads `tests/results/*.json`, the design files and `tests/manual-checks.md`. It records the commit with `git rev-parse --short HEAD` and `git status --porcelain`. Git failures record `unknown`. It exits 1 when a mandatory property is not run or failed, or when a gate failed.

## Data Models

- **`tests/results/gates.json`**: `{ startedAt, commit, dirty, gates: GateRecord[] }`.
- **`tests/results/unit.json`**: Vitest JSON. Test titles starting with `S<NN> P<N>` map to properties.
- **`tests/results/e2e.json`**: Playwright JSON. Requirement tags come from the title.
- **`tests/results/perf.json`**: `PerfRecord[]` for `/start` and `/`.
- **`tests/manual-checks.md`**: two hand-kept lists, `## Known gaps` and `## Checked by hand`. Each item is one line.
- **`docs/test-report.md` sections, in order**: date (UTC), commit and dirty flag; gates table; properties table (ID, requirements, result); end-to-end and accessibility table; performance (link to `docs/perf.md`); failures (test title and sanitised error); known gaps; checked by hand.

## Correctness Properties

**Property 1.** For any property definitions parsed from design files and any subset of recorded outcomes, `renderTestReport` lists each property ID once with its requirement IDs, and a property without an outcome appears as "not run", never as passed. _Validates: Requirements 5.2, 6.1_
**Property 2.** For any sequence of step outcomes, `gateRecords` records every step up to and including the first failure, marks each later step `not_run`, and the report result is fail exactly when a step failed or a mandatory property did not pass. _Validates: Requirements 6.1, 6.2_
**Property 3.** For any list of axe violations, `blockingViolations` returns exactly the rule IDs whose impact is `serious` or `critical`. _Validates: Requirements 3.1_
**Property 4.** For any visible, non-exempt interactive element with width and height in CSS pixels, `touchTargetProblem` returns a problem exactly when the width or height is below 56. _Validates: Requirements 3.2_
**Property 5.** For any list of initial-route gzip sizes, `transferProblem` reports a problem exactly when the total exceeds 307200 bytes. _Validates: Requirements 4.2_
**Property 6.** For any request URL and set of case markers, `leaksCaseContent` returns true exactly when the URL has a query string or contains a marker. _Validates: Requirements 2.5_
**Property 7.** For any red-flag fixture set, `coverageProblems` is empty exactly when each kind has at least 10 fixtures and each demo language has at least 2 fixtures of each kind. _Validates: Requirements 1.2_
**Property 8.** For any OCR fixture set, `ocrProblems` is empty exactly when there are at least 5 fixtures and each has at least one candidate whose read text differs from its truth. _Validates: Requirements 1.3_
**Property 9.** For any performance record with an unmeasured metric, `renderPerf` shows that metric as "missing" and never as 0. _Validates: Requirements 4.1_

## Error Handling

- **Missing result file**: the step is recorded `not_run`. The report says "not run" and never "pass".
- **Server start failure**: the e2e step fails with Playwright's message. No test falls back to a live provider.
- **Errors in tests**: messages use fixture IDs and catalog keys only. `sanitiseError` keeps the first line and at most 200 characters.
- **Fixture validation**: a failing fixture is reported by ID, with no transcript text.
- **Perf metric unavailable**: the metric is `null` and shows as "missing". Load time and LCP are recorded, not asserted, because R4.1 asks for records only. Only the transfer budget fails a test.
- **Git unavailable**: commit and dirty flag show `unknown`.
- **Report write failure**: `scripts/report.mjs` exits 1 and names the file.

## Testing Strategy

- **Unit and script tests** (`tests/lib/*.test.ts`, `scripts/test/*.test.mjs`): run through `tests/vitest.config.ts`. The fixture validator and renderers have unit tests with synthetic data.
- **Property tests** (`tests/**/*.property.test.ts`): Properties 1 to 9 as optional sub-tasks, with `PBT_SETTINGS`.
- **Playwright** (`tests/e2e/`), Chromium only, against built output:
  - `demo-flow.spec.ts` covers the 11 demo steps from `plan.md` (the demo script, items 1 to 11). Item 12, the Kiro evidence, is not a product step and has no test.
  - `offline.spec.ts` covers the offline reload and the single upload.
  - `accessibility.spec.ts` runs axe on every `PATIENT_ROUTES` and `CLINICIAN_ROUTES` entry, and checks the 56 by 56 px targets.
  - `rtl.spec.ts` covers Arabic: `dir="rtl"`, `lang="ar"`, computed direction, and the URL leak check.
  - `perf.spec.ts` covers `/start` with 4x CPU throttling, performance-entry recording and build-manifest transfer assertions; it does not claim a slow-3G run.
- **Demo step mapping**: 1 registry and tier badge (specs 02, 03). 2 consent before the microphone (spec 04, 05). 3 offline recording saved (spec 05, 04). 4 cloud send only after consent (spec 05, 06). 5 original and English shown together (spec 05). 6 OCR candidates shown as unconfirmed (spec 05). 7 AI-drafted intake brief with unknowns (spec 07). 8 red-flag fixture opens the 112 screen (spec 05). 9 approval, then reminder (specs 07, 08). 10 share after confirmation (spec 08). 11 offline reload keeps the case (spec 04).
- **Known limits, recorded in the report**: no real speech recognition, no Chrome 111 device test, no physical Android/WebView/native-plugin run, and no native-speaker check. The Capacitor debug APK is locally built; that is not a device result. Each limit is listed under known gaps or checked by hand.
- **Commands**: `npm test`, `npm run e2e`, `npm run report`, and `npm run gates`. The final gate run is done with network access off, after the browser is installed.
