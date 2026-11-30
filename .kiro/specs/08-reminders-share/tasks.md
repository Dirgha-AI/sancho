# Implementation Plan: 08-reminders-share

Work package WP08. Read `design.md` first. Property sub-tasks are mandatory for this spec. Commit after each top-level task with the message `WP08 <task number>: <summary>`, for example `WP08 2: add schedule model`. Never push. Do not run a dev server or a watcher. Gates: `npm run gates`, `npx vitest run apps/web/src/reminders`, `npx playwright test tests/e2e/reminders.spec.ts`. Add no new dependency. If one becomes necessary, stop and report it.

- [ ] 1. Preconditions and shared types
  - [ ] 1.1 Check on the branch that amendments A4 (`ApprovedInstruction.schedule` in core), S04-A4 (`adherence` and `tts` tables, `reminders` route), S04-A5 and S04-A6 are merged. Read the exact field names of `ApprovedInstructionSchema` and `ReminderSchema` from `packages/core`. If any amendment is missing, stop with status `blocked` and list it.
  - [x] 1.2 Create `apps/web/src/reminders/model/types.ts` with `AdherenceAction`, `AdherenceEvent`, `DueTime`, `DueState` and the constant `SNOOZE_MINUTES = 10`, as in design.md.
  - _Requirements: 2.1, 3.3_

- [ ] 2. Schedule and adherence model (pure)
  - [x] 2.1 Implement `dueTimesBetween` in `model/schedule.ts` in device local time. Only instants at or after `approvedAt` are included, and `durationDays: null` means no end.
  - [x] 2.2 Implement `dueState`, `missedDueTimes` and `nextDueTime`. A missed due time has no terminal event and no running snooze.
  - [x] 2.3 Implement `createAdherenceEvent` in `model/adherence.ts`. Only Snoozed events set `snoozedUntilISO`.
  - [ ]* 2.4 Property test for Property 1 (due times). Use fast-check, at least 200 runs, with generated dose times, durations and ranges, and fake local-time dates across a DST change.
  - [ ]* 2.5 Property test for Property 2 (missed times) with generated event sequences.
  - [ ]* 2.6 Property test for Property 4 (adherence events) with generated action sequences.
  - _Requirements: 2.1, 2.4, 3.3_

- [ ] 3. Source of reminders
  - [x] 3.1 Implement `createReminderFromApproval(input: unknown)` in `model/create.ts`. Parse with `ApprovedInstructionSchema`, then call `buildReminder`. Refuse anything that does not parse, with the reason `not_approved` and no field values.
  - [ ] 3.2 Property test for Property 3 (reminder text equals `buildReminder(...).text`, and the name, strength and instruction text appear verbatim).
  - [ ] 3.3 Property test for Property 5 (non-approved input is refused and writes nothing).
  - [ ] 3.4 Unit test that the `reminders/` folder exports no create or edit function for medicine, dose or schedule (R1.3).
  - _Requirements: 1.1, 1.2, 1.3_

- [ ] 4. Encrypted reminder store
  - [x] 4.1 Implement `createReminderStore(db, key)` in `reminders/store.ts` on the spec 04 tables `reminders`, `adherence` and `tts`, with `seal` and `open` on every encrypted column. Plaintext columns are IDs and timestamps only.
  - [ ] 4.2 Unit test the row mapping against an in-memory fake of the three tables that the test defines. Assert that no stored row contains a medicine or instruction string in plaintext. Real IndexedDB is covered in task 9.1.
  - _Requirements: 3.3, 4.1_

- [ ] 5. TTS cache
  - [x] 5.1 Implement `ttsKey`, `shouldRequestTts` and `fetchTtsOnce` in `model/tts.ts`. The request path is `apiPath("/v1/tts", {})`, the body carries `consentId` and `languageTag`, and the timeout is 15 s. Only the tier `full_voice` with a cloud consent record and no cached audio sends a request.
  - [ ] 5.2 Property test for Property 6 (at most one stored clip per key, and requests only when `shouldRequestTts` allows them, across generated tier, consent and cache states).
  - _Requirements: 4.1_

- [ ] 6. Runtime, call selection and notifications
  - [x] 6.1 Implement `createReminderRuntime` in `reminders/runtime.ts`. It checks every 15 s and on `visibilitychange`, uses the earliest unresolved due time, and calls `show` only when the screen is not `emergency`.
  - [x] 6.2 Implement `shouldNotify`, `requestNotificationOptIn` and `NOTIFICATION_BODY` in `reminders/notify.ts`. The permission prompt runs only from the opt-in control. The body never includes a medicine name.
  - [ ] 6.3 Property test for Property 8 (overlay shown only off the emergency screen, and never twice for one due time).
  - [ ] 6.4 Property test for Property 10 (notification rules and fixed body).
  - _Requirements: 2.2, 2.3_

- [ ] 7. Call overlay, audio port and reminder list
  - [x] 7.1 Implement `reminders/audioPort.ts`. It is the only file that imports the spec 05 player, and `chime` builds two tones with the Web Audio API and no asset.
  - [x] 7.2 Implement `CallOverlay.tsx`. It shows the text and the Taken, Snooze 10 minutes and Skip buttons, and renders `AvatarSlot` with `screen` set to the current screen and `state` set to speaking while audio plays. Each button stores one adherence event.
  - [x] 7.3 Implement `ReminderList.tsx` at route `reminders`, with Due, Upcoming and Missed sections, the honest-limit text, and the opt-in control.
  - [ ] 7.4 Property test for Property 7 (text always shown, choices always enabled, and playback or avatar failure leaves them usable).
  - [ ] 7.5 Render test: the call and list contain no medicine text in attributes, and the instruction text has the registry `lang` and `dir`.
  - _Requirements: 2.3, 2.4, 3.1, 3.2, 3.3, 3.4, 4.2_

- [ ] 8. Caregiver sharing
  - [x] 8.1 Implement `buildShareText` and `shareOrCopy` in `reminders/share.ts`. Pass only `{ text }` to `navigator.share`. An AbortError returns `cancelled`.
  - [x] 8.2 Implement `ShareConfirm.tsx`. It shows the exact `buildShareText` output and a single confirm button. After a copy, it says "Copied. Paste it into a message yourself."
  - [ ] 8.3 Property test for Property 9 (share text content, and no URL, `title`, case ID or transcript in the share call).
  - [x] 8.4 Property test for Property 11 (copy fallback when the Share API is missing).
  - [x] 8.5 Hygiene test: no `wa.me` or `api.whatsapp.com` string in `apps/web/src`.
  - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [ ] 9. Browser tests, gates and report
  - [ ] 9.1 Write `tests/e2e/reminders.spec.ts` with `page.clock` set to 08:00 local, the 360x640 viewport, 4x CPU and slow 3G. Cover: a due call appears and Taken writes one row; offline playback of cached audio; offline chime with text; no call on `/emergency`; share falls back to copy; axe reports no serious or critical violations on the call and list screens; the IndexedDB rows for `reminders`, `adherence` and `tts` hold no medicine text in plaintext. Use synthetic data only.
  - [x] 9.2 Run `npm run gates` and record the command and result for the report.
  - [x] 9.3 Write `orchestration/reports/WP08.md` (60 lines or fewer). Include the amendments that were missing, if any.
  - _Requirements: 2.2, 3.2, 3.4, 4.1, 4.2, 5.1_
