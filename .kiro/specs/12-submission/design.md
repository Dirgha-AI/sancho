# Design: 12-submission

## Overview

S12 builds the Kiroween 2026 submission package: `README.md`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, the Kiro write-up, the demo script, a blog draft and a social draft. It also adds `npm run submission-check`, a read-only eligibility check that prints the publish steps for Salik and performs none of them. S12 publishes nothing, deploys nothing and adds no runtime code to the app.

S12 depends on every earlier spec. It reads the names and paths those specs export: `scripts/lib/licences.mjs` (`parseRegister`, `LicenceRow`, from S01), the `@sancho/core` API (S02), and the gate and quality documents (S11). S11's design does not exist yet, so the S11 names below come from `orchestration/TASKS.md` and the S11 report questions. See `orchestration/reports/S12.md`.

Inputs: `requirements.md` (R1 to R6), `FINAL-PLAN.md` sections 2, 8 and 10, `docs/licences.md`, the S01 and S02 designs, and `orchestration/TASKS.md` for cost figures.

## Architecture

```mermaid
flowchart LR
  REG[docs/licences.md] --> NOTICES[scripts/notices.mjs]
  NOTICES --> TPN[THIRD_PARTY_NOTICES.md]
  BOARD[orchestration/TASKS.md ledger] --> KU[docs/kiro-usage.md]
  KIRO[.kiro: specs, steering, agents, hooks] --> KU
  QA[docs/test-report.md, docs/perf.md from S11] --> README[README.md]
  SRC[apps and packages, from S01 to S11] --> README
  DRAFTS[demo-script.md, blog-draft.md, social-draft.md]
  CHECK[scripts/submission-check.mjs] -- read-only git and fs --> GIT[(git index, .gitignore)]
  CHECK --> README
  CHECK --> LICENSE[LICENSE]
  CHECK --> OUT[stdout: problems and publish steps]
```

`npm run gates` does not run the submission check. The check is a separate command, so a pending licence choice does not turn the six gates red.

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | `submission-check` reads git with `execFile("git", [...fixed args])`, never a shell. It makes no network call and writes no file. | R5.2: performs no publish step. Fixed arguments keep it safe to run on any clone. |
| D2 | The check is separate from `npm run gates`. | The licence is pending. Gates run on every WP and must stay green. |
| D3 | Secret findings print the file path and the rule ID only, never the matched text. | Health and key data never reach logs (product-safety). |
| D4 | Test fixtures build fake keys at run time (`"AKIA" + "X".repeat(16)`). They never appear as literals. | Otherwise the check flags its own tests. |
| D5 | `THIRD_PARTY_NOTICES.md` is generated from `docs/licences.md` by `scripts/notices.mjs`, with rows sorted by name then version. | R4.2. Same input gives the same bytes, so the output can be diffed. |
| D6 | Write-up cost figures come only from the `TASKS.md` ledger. The orchestrator session cost is labelled as an estimate. | R2.2 asks for measured numbers. The orchestrator line is a guess (FINAL-PLAN section 6). |
| D7 | Write-up evidence cites `orchestration/reports/*.md` and committed test names. It does not cite `orchestration/logs/`. | Logs are git-ignored, so judges cannot open them. |
| D8 | Blog and social drafts state Salik's opinions as bracketed slots, with one suggested line drawn from the evidence. | R6.2 asks for "what Salik likes most". The worker cannot know that. |
| D9 | The demo uses `DEMO_MODE`, synthetic fixtures and a shown emergency screen. It never dials `112`. | Product-safety rules and no real data on camera. |
| D10 | The README's pre-existing-code declaration is "none" only after the start date check passes (first commit on or after 30 October 2026). | R1.2. The check is a `git log` command in the task list. |

## Components and Interfaces

### `scripts/lib/submission.mjs` (pure, no I/O)

```js
/** @typedef {{ path: string; text: string }} TextFile */
export const PUBLISH_STEPS = [ /* fixed list, see below */ ];
export const README_SECTIONS = [
  { name: "problem", pattern: /problem/i },
  { name: "who it is for", pattern: /who (it is|this is) for|audience/i },
  { name: "what works today", pattern: /what works/i },
  { name: "demo mode", pattern: /demo mode/i },
  { name: "architecture", pattern: /architecture/i },
  { name: "safety boundaries", pattern: /safety/i },
  { name: "known limitations", pattern: /known limitations/i },
  { name: "Kiroween 2026 origin", pattern: /kiroween 2026/i },
];
export const SECRET_RULES = [ /* { id, pattern } */ ];
// ids: private-key-block, aws-access-key-id, github-token, key-assignment (SARVAM_API_KEY=..., API_KEY: "..." with 16+ value chars)
/** @returns {string[]} paths that are .env files other than .env.example */
export function findTrackedEnvFiles(trackedPaths) {}
/** @returns {{ path: string; rule: string }[]} never includes matched text */
export function findSecretHits(files) {}
/** Headings only (lines starting with #). @returns {string[]} names of missing sections */
export function checkReadme(markdown) {}
/** @returns {{ problems: string[]; publishSteps: readonly string[] }} */
export function evaluateSubmission(input: {
  kiroExists: boolean; kiroIgnored: boolean; licenceExists: boolean;
  trackedPaths: string[]; textFiles: TextFile[]; readme: string | undefined;
}) {}
```

`evaluateSubmission` returns one problem line per failure. Each line names the rule (for example `missing LICENSE`, `.kiro is git-ignored`, `tracked env file: <path>`, `secret rule <id> in <path>`, `README missing section: <name>`).

Publish steps, printed on every run, in this order:
1. Choose and confirm the licence (FINAL-PLAN section 10, item 3), if it is not in `LICENSE` yet.
2. Create the public GitHub repository and push. Salik only.
3. Deploy the app to the hosting chosen in D8 of FINAL-PLAN and record the URL.
4. Upload the demo video to YouTube (under 3 minutes).
5. Confirm the rules on the Devpost page.
6. Submit on Devpost before 4 December 2026, 14:00 PT.

### `scripts/submission-check.mjs` (I/O shell)

Reads `git ls-files -z`, `git check-ignore -q .kiro` (exit 0 means ignored, 1 means not ignored; 128 is a git error and becomes a problem), reads each tracked text file (skips files with a NUL byte), and reads `README.md`. Prints the problems and the publish steps, then exits 0 when there are no problems and 1 otherwise.

### `scripts/lib/notices.mjs` and `scripts/notices.mjs`

```js
import type { LicenceRow } from "./licences.mjs";
/** Deterministic Markdown. Header says it is generated from docs/licences.md. */
export function renderNotices(rows: readonly LicenceRow[]): string;
```
`scripts/notices.mjs` reads `docs/licences.md`, calls `parseRegister`, and writes `THIRD_PARTY_NOTICES.md`. With `--check`, it exits 1 when the file differs from the output.

### Package and docs changes (no runtime code)

- Root `package.json` scripts: `"submission-check": "node scripts/submission-check.mjs"` and `"notices": "node scripts/notices.mjs"`. This file is outside WP12's allowed paths (see report).
- `README.md`: sections for each name in `README_SECTIONS`, plus the setup steps for demo mode (`npm install`, `npm run dev`, `DEMO_MODE` default true, `.env.example` for keys, no real keys).
- `LICENSE`: the licence Salik chooses. S12 does not pick one.
- `docs/kiro-usage.md`: one heading for each R2.1 topic (surfaces, custom agents, hooks, spec-driven development, steering, MCP, property-based testing, powers), then the measured cost tables, the evidence list, and the features not used with reasons.
- `docs/demo-script.md`: a shot list with a time budget of 165 seconds (under the 170-second limit in R3.1). Segments: hook 15 s, problem 20 s, consent 15 s, intake in Hindi/Hinglish 40 s, red-flag emergency screen 20 s, clinician brief and approval 30 s, reminder 10 s, Kiro story 10 s, close 5 s. Each shot has narration, an English caption and the on-screen state.
- `docs/blog-draft.md`: a build-log article. The second paragraph says it was written for Kiroween 2026.
- `docs/social-draft.md`: the first line is `#KiroweenHackathon26`. Bracketed slots mark Salik's opinions. The file has a draft note below a separator, after the post text.

## Data Models

- `TextFile`: `{ path: string (repo-relative, forward slashes); text: string }`. Read from tracked files only.
- `SubmissionInputs`: the object in `evaluateSubmission`. It holds booleans and lists only. It never holds file contents other than the README and text files it scans.
- Cost table row (write-up): `{ id, model, credits, minutes }` from the `TASKS.md` ledger. Each per-model total is the sum of its rows.
- `LicenceRow`: from S01 (`name`, `version`, `licence`, `purpose`).

## Correctness Properties

**Property 1.** For any list of tracked paths, `findTrackedEnvFiles` returns exactly the paths whose basename is `.env` or starts with `.env.`, excluding `.env.example`. _Validates: Requirements 5.1_
**Property 2.** For any text file containing a match for a `SECRET_RULES` pattern, `findSecretHits` reports that file and rule ID, and no returned value contains any substring of the matched text. For any text with no match, it reports nothing. _Validates: Requirements 5.1_
**Property 3.** For any README text, `checkReadme` returns exactly the `README_SECTIONS` names with no matching heading, and ignores the same keywords found only in body text. _Validates: Requirements 1.1, 5.1_
**Property 4.** For any `SubmissionInputs`, `evaluateSubmission` returns no problem only when `.kiro` exists and is not ignored, `LICENSE` exists, no env file is tracked, no secret rule matches, and the README has every section. _Validates: Requirements 5.1_
**Property 5.** For any `SubmissionInputs`, `evaluateSubmission` returns `publishSteps` equal to `PUBLISH_STEPS`, and makes no call to child processes, network, or file writes (spies confirm). _Validates: Requirements 5.2_
**Property 6.** For any `LicenceRow` array, `renderNotices` lists each row once, sorted by name then version, and two calls with the same input return identical strings. _Validates: Requirements 4.2_

## Error Handling

- Git missing or not a repository: `submission-check` prints `git repository not found` and exits 1. It does not guess the state.
- `git check-ignore` exit 128: one problem line, `could not check .kiro ignore status`.
- Tracked file missing on disk: one problem line naming the path. It is not skipped silently.
- `docs/licences.md` missing or unparseable: `notices` prints the error and exits 1. It writes nothing.
- Problem lines never include matched secret text or file contents.

## Testing Strategy

- **Vitest, root `scripts/test/`:** unit tests for `submission.mjs` and `notices.mjs` with synthetic inputs. Fixtures for secrets are built at run time (D4).
- **Property tests:** fast-check sub-tasks for properties 1 to 6 (optional, `- [ ]*`).
- **Integration:** `npm run submission-check` on the real repo. Expected result before the licence exists: exit 1 with `missing LICENSE` as the only problem, and the six publish steps printed.
- **Notices:** `npm run notices -- --check` exits 0 after generation.
- **Writing checks:** a grep over `docs/` and `README.md` for `doctor-grade`, `safe to ignore` and the phrases "is safe" and "diagnoses you" must return no hits. Matches of "diagnos" in "never diagnoses" disclaimers are allowed.
- **Demo rehearsal:** Salik runs the demo script once on `DEMO_MODE=true` with synthetic data. The rehearsal is manual and is not a gate.
- **No new gates:** `npm run gates` is unchanged by this spec.
