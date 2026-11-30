# Implementation tasks: 12-submission

Read `design.md` first. Commit locally after each top-level task with the prefix `WP12 <n>:`, for example `WP12 1: add eligibility check`. Never push, add remotes or publish. Use only Node built-ins, Vitest, fast-check and the packages already pinned in the repo. Do not run a dev server or a watcher.

Allowed paths for this WP: `README.md`, `docs/**`, `scripts/**`, `THIRD_PARTY_NOTICES.md`. Two files need an orchestrator decision first. The root `package.json` (script entries only) is needed by tasks 1.3 and 2.1. `LICENSE` is needed by task 3. If either path is not allowed when you reach the task, stop and report `partial` for that task.

- [x] 1. Eligibility check
  - [x] 1.1 Create `scripts/lib/submission.mjs` with `PUBLISH_STEPS`, `README_SECTIONS`, `SECRET_RULES`, `findTrackedEnvFiles`, `findSecretHits`, `checkReadme` and `evaluateSubmission` exactly as in design.md. Use no I/O in this module. Secret findings return the file path and rule ID only.
    _Requirements: 5.1, 5.2_
  - [ ]* 1.2 Add `scripts/test/submission.property.test.mjs` with fast-check properties 1 to 5. Build every fake key at run time, as design decision D4 says. Use only synthetic text. (Focused unit coverage added instead; fast-check subtask not completed.)
    _Requirements: 1.1, 5.1, 5.2_
  - [x] 1.3 Create `scripts/submission-check.mjs`. It reads `git ls-files -z`, runs `git check-ignore -q .kiro` through `execFile` with fixed arguments, reads tracked text files (skip files with a NUL byte) and reads `README.md`. It prints problems, then the publish steps, and exits 0 only when there are no problems. Add `"submission-check": "node scripts/submission-check.mjs"` to root `package.json`. Do not run any `git` write command.
    _Requirements: 5.1, 5.2_
  - [x] 1.4 Commit with `WP12 1: add eligibility check`.

- [x] 2. Third-party notices
  - [x] 2.1 Create `scripts/lib/notices.mjs` (`renderNotices`) and `scripts/notices.mjs`. The script reads `docs/licences.md` through `parseRegister` from `scripts/lib/licences.mjs`, writes `THIRD_PARTY_NOTICES.md`, and supports `--check`. Add `"notices": "node scripts/notices.mjs"` to root `package.json`. Generate the file once.
    _Requirements: 4.2_
  - [ ]* 2.2 Add `scripts/test/notices.property.test.mjs` with property 6. (Focused unit coverage added instead; fast-check subtask not completed.)
    _Requirements: 4.2_
  - [x] 2.3 Commit with `WP12 2: generate third-party notices`.

- [ ] 3. Licence file (blocked until Salik chooses)
  - [x] 3.1 Read FINAL-PLAN.md section 10, item 3. The choice remains open, so no `LICENSE` was written. Added `docs/licence-decision.md` as the local owner decision note.
    _Requirements: 4.1_
  - [ ] 3.2 Commit with `WP12 3: add licence` (blocked until owner choice).

- [x] 4. README
  - [x] 4.1 Read the existing `README.md` and replace it. It covers the required judge-facing sections, demo-mode setup and Mermaid architecture without real keys or patient data.
    _Requirements: 1.1_
  - [x] 4.2 Checked `git log --reverse --format=%aI`: first commit is 2026-11-18, after 2026-10-30. README declares no pre-existing code.
    _Requirements: 1.2_
  - [x] 4.3 Commit with `WP12 4: rewrite README`.

- [x] 5. Kiro write-up
  - [x] 5.1 Write `docs/kiro-usage.md` with the required Kiro topics and only existing files.
    _Requirements: 2.1, 2.3_
  - [x] 5.2 Add cost tables from the `TASKS.md` ledger and cite reports/test names. State explicitly where hook-block and property-test-catch evidence was not recorded.
    _Requirements: 2.2_
  - [x] 5.3 Commit with `WP12 5: write Kiro usage`.

- [x] 6. Demo script
  - [x] 6.1 Write `docs/demo-script.md`: a 165-second synthetic-data shot list with narration, English captions, emergency screen and no `112` call.
    _Requirements: 3.1, 3.2_
  - [x] 6.2 Commit with `WP12 6: write demo script`.

- [x] 7. Blog and social drafts
  - [x] 7.1 Write `docs/blog-draft.md` as a build-log article. The second paragraph states that it was written for Kiroween 2026 and avoids prohibited claims.
    _Requirements: 6.1_
  - [x] 7.2 Write `docs/social-draft.md` with the required first line, editable opinion slots and evidence-based suggested line.
    _Requirements: 6.2_
  - [x] 7.3 Commit with `WP12 7: write blog and social drafts`.

- [x] 8. Verification
  - [x] 8.1 `npm run notices -- --check` passed. `npm run submission-check` exited 1 with only `missing LICENSE` and printed all six publish steps. `npm run gates` passed.
    _Requirements: 5.1, 5.2, 4.2_
  - [x] 8.2 Search of `README.md` and `docs/` found no `doctor-grade`, `safe to ignore`, `is safe` or `diagnoses you` hits.
    _Requirements: 1.1, 6.1, 6.2_
  - [x] 8.3 Recorded results in `orchestration/reports/WP12.md`.
    _Requirements: 5.1_
  - [x] 8.4 Commit with `WP12 8: verify submission package`.
