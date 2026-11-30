# Design: 08-reminders-share

## Overview

Spec 08 adds two patient features in `apps/web/src/reminders/`. Reminders come only from an `ApprovedInstruction`. They appear as a call-style screen while the app is open, and they play cached TTS audio when it exists. Caregiver sharing sends a fixed text summary after the patient confirms it.

Pure logic lives in `reminders/model/` with no React, DOM or network imports, so Vitest runs it in node. Storage uses the spec 04 Dexie database and its `seal` and `open` functions. Playback goes through one port file that binds to the spec 05 shared player. The avatar is spec 09's `AvatarSlot`.

Reused names, not redefined here:

- From `@sancho/core` (spec 02): `ApprovedInstruction`, `ApprovedInstructionSchema`, `Reminder`, `ReminderSchema`, `buildReminder`, `apiPath`, `redact`, `createUuidV4`, `CapabilityTier`, `lookupLanguage`, `LanguageEntry`, `ConsentRecord`.
- From spec 04: `SanchoDb`, `EnvRow`, `Envelope`, `seal`, `open`, `createPendingWrites`, `ScreenId`, `Route`, `navigate`, `currentConsent`, `canSendToCloud`.
- From spec 06: `POST /v1/tts`, whose body carries `consentId` and `languageTag`.
- From spec 09: `AvatarSlot`, `AvatarSlotProps`, `EMERGENCY_SCREEN_ID`.
- From spec 05: `apps/web/src/audio/player.ts`. Its exports are not yet designed, so `audioPort.ts` is the only file that imports it (report Q2).

## Architecture

```mermaid
flowchart LR
  APPROVE[Spec 07 approveCase] -->|ApprovedInstruction| CREATE[createReminderFromApproval]
  CREATE --> STORE[ReminderStore on Dexie]
  CREATE --> TTS[fetchTtsOnce]
  TTS -->|POST /v1/tts with consentId| API[Spec 06 gateway]
  TTS --> STORE
  RT[createReminderRuntime: 15 s tick and visibility] --> SCHED[schedule.ts pure functions]
  RT -->|due and not emergency| CALL[CallOverlay]
  RT -->|due and page hidden| NOTE[notify.ts showNotification]
  CALL --> PORT[audioPort: spec 05 player or chime]
  CALL --> SLOT[Spec 09 AvatarSlot]
  CALL -->|Taken, Snooze, Skip| STORE
  LIST[ReminderList at /reminders] --> SCHED
  LIST --> SHARE[ShareConfirm] --> SHAREFN[shareOrCopy]
```

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | Due times are computed, not stored. `dueTimesBetween` reads `schedule.doseTimes` and `schedule.durationDays` and works in device local time. This needs amendment A4 (below). | Spec 02 stores `frequency` as free text, which cannot produce exact due times (R2.1). |
| D2 | Adherence events go to a new Dexie table `adherence`, and cached TTS audio goes to a new table `tts`. Both come from amendment S04-A4. | An AuditEvent is scoped to a case and has no snooze field. Spec 04 exports every `media` row as patient evidence, so TTS audio must not sit there. |
| D3 | The approved instruction and its `Reminder` share one encrypted `reminders` row (spec 04 table, `id` = instruction ID). | No extra table is needed for the instruction. |
| D4 | Notifications show the fixed text "Medicine reminder. Open Sancho." with no medicine name, because lock screens show notification text. Notifications fire only from a page that is hidden but running. A pure PWA has no push server, so reminders cannot ring when the app is closed (R2.3). The `notificationclick` handler is added through amendment S04-A5. | Limits health data on the lock screen and states the honest limit. |
| D5 | The call overlay never mounts on the emergency screen. A call dismissed there stays pending until it becomes missed. | The emergency screen must stay unobstructed (spec 05 R4). |
| D6 | Missed doses are listed, never recorded automatically, and are never shown as "take now". The list tells the patient to ask the clinician about a missed dose. | R2.4 forbids double-dose advice, and an automatic event would invent a patient action. |
| D7 | `/v1/tts` is called only when the tier is `full_voice`, a cloud consent record exists, and the audio is not cached. A failed request is retried on the next `online` event. Once cached, the app never requests again. | The gateway requires `consentId` (spec 06 R3). Product safety requires its own cloud consent. |
| D8 | Sharing calls `navigator.share({ text })` with no `url` and no `title`. Without the Share API it copies the text and says "Copied". | R5.2 and R5.3. |
| D9 | Due times start at the approval instant. Earlier doses on the approval day are not generated, so approval does not create missed doses. | Avoids false "missed" entries on the first day. |
| D10 | Snooze is 10 minutes, with no cap on the number of snoozes. Each snooze writes one event. | R3.3 requires one event per choice. |

Amendments needed before WP08 starts. The orchestrator decides them and records them in FINAL-PLAN.md. WP08 never edits these specs or `packages/core`.

- **A4 (spec 02 and spec 07 form):** `ApprovedInstruction.schedule: { doseTimes: string[]; durationDays: number | null }`. `doseTimes` holds 1 to 6 unique "HH:mm" local times, sorted. `durationDays: null` means "until review". The clinician form (spec 07 R4.1) gets matching inputs.
- **S04-A4 (spec 04):** Dexie `version(2)` adds `adherence` ("id, instructionId, createdAt") and `tts` ("id, createdAt"). `SCREEN_IDS` gains `reminders`, and `/reminders` maps to it.
- **S04-A5 (spec 04):** the service worker adds `importScripts` for `reminder-sw.js` with a `notificationclick` handler that focuses or opens `/reminders`.
- **S04-A6 (spec 04):** `App` mounts `ReminderHost` after first paint, through a lazy import.
- **S07 hook:** the "Approve and create reminder" action calls `createReminderFromApproval` after `approveCase` succeeds (report Q4).

## Components and Interfaces

```ts
// reminders/model/types.ts
export type AdherenceAction = "taken" | "snoozed" | "skipped";
export interface AdherenceEvent {
  readonly id: string; readonly instructionId: string; readonly dueAtISO: string;
  readonly action: AdherenceAction; readonly recordedAtISO: string; readonly snoozedUntilISO: string | null;
}
export interface DueTime { readonly instructionId: string; readonly dueAtISO: string }
export type DueState = "upcoming" | "due" | "snoozed" | "resolved" | "missed";

// reminders/model/schedule.ts (pure)
export const SNOOZE_MINUTES = 10;
export function dueTimesBetween(instruction: ApprovedInstruction, fromMs: number, toMs: number): DueTime[];
// Local calendar days from the approval date, one instant per doseTime, only instants >= approvedAt and within [fromMs, toMs].
export function dueState(instruction: ApprovedInstruction, dueAtISO: string, events: readonly AdherenceEvent[], nowMs: number): DueState;
// resolved: latest terminal event (taken or skipped). snoozed: latest event is snoozed with snoozedUntilISO > now.
// due: dueAt <= now. upcoming: dueAt > now. missed: dueAt < now, unresolved, not snoozed.
export function missedDueTimes(instruction: ApprovedInstruction, events: readonly AdherenceEvent[], nowMs: number): DueTime[];
export function nextDueTime(instruction: ApprovedInstruction, events: readonly AdherenceEvent[], nowMs: number): DueTime | null;

// reminders/model/adherence.ts (pure)
export function createAdherenceEvent(
  input: { readonly instructionId: string; readonly dueAtISO: string; readonly action: AdherenceAction; readonly nowMs: number },
  newId: () => string,
): AdherenceEvent; // snoozedUntilISO = nowMs + SNOOZE_MINUTES only for "snoozed", otherwise null

// reminders/model/create.ts
export type CreateReminderResult =
  | { readonly ok: true; readonly instruction: ApprovedInstruction; readonly reminder: Reminder }
  | { readonly ok: false; readonly reason: "not_approved" };
export function createReminderFromApproval(input: unknown): CreateReminderResult;
// Parses with ApprovedInstructionSchema, then calls buildReminder. Unparsed input is refused and nothing is returned.

// reminders/model/tts.ts
export function ttsKey(instructionId: string, languageTag: string): string;
export function shouldRequestTts(input: {
  readonly tier: CapabilityTier; readonly cloudConsentId: string | null; readonly cached: boolean;
}): boolean; // tier === "full_voice" && cloudConsentId !== null && !cached
export function fetchTtsOnce(deps: {
  readonly store: ReminderStore; readonly post: (path: string, body: unknown, signal: AbortSignal) => Promise<Response>;
  readonly instruction: ApprovedInstruction; readonly tier: CapabilityTier; readonly cloudConsentId: string | null;
}): Promise<"cached" | "skipped" | "failed">; // path is apiPath("/v1/tts", {}); timeout 15 s

// reminders/store.ts
export interface ReminderStore {
  listInstructions(): Promise<readonly { instruction: ApprovedInstruction; reminder: Reminder }[]>;
  saveInstruction(instruction: ApprovedInstruction, reminder: Reminder): Promise<void>;
  listEvents(instructionId: string): Promise<readonly AdherenceEvent[]>;
  saveEvent(event: AdherenceEvent): Promise<void>;
  getTts(key: string): Promise<{ bytes: Uint8Array; mime: string } | undefined>;
  putTts(key: string, bytes: Uint8Array, mime: string): Promise<void>;
}
export function createReminderStore(db: SanchoDb, key: CryptoKey): ReminderStore; // seal/open on every row

// reminders/runtime.ts
export interface DueCall {
  readonly instruction: ApprovedInstruction; readonly dueAtISO: string;
  readonly text: string; readonly audio: { bytes: Uint8Array; mime: string } | null;
}
export function createReminderRuntime(deps: {
  readonly store: ReminderStore; readonly now: () => number; readonly screen: () => ScreenId;
  readonly pageVisible: () => boolean; readonly show: (call: DueCall) => void;
  readonly notify: (dueAtISO: string) => void; readonly intervalMs?: number; // default 15000
}): { start(): () => void; check(): Promise<void> };
// check() picks the earliest due, unresolved, unsnoozed time. It calls show when screen() !== "emergency"
// and pageVisible(). Otherwise it calls notify when the page is hidden and notifications are opted in.

// reminders/notify.ts
export const NOTIFICATION_BODY = "Medicine reminder. Open Sancho.";
export function shouldNotify(input: { optedIn: boolean; permission: "default" | "granted" | "denied"; pageVisible: boolean }): boolean;
export function requestNotificationOptIn(deps: { requestPermission: () => Promise<"default" | "granted" | "denied"> }):
  Promise<"granted" | "denied" | "unsupported">; // called only from the opt-in button

// reminders/audioPort.ts (the only file that imports spec 05 player)
export interface AudioPort {
  play(clip: { bytes: Uint8Array; mime: string }): Promise<"played" | "failed">;
  readonly element: HTMLAudioElement | null;
}
export function chime(makeContext?: () => AudioContext): Promise<"played" | "failed">; // two sine tones, 0.3 s each, no asset

// reminders/share.ts
export interface ShareInput {
  readonly medicineName: string; readonly strength: string; readonly instructionText: string;
  readonly reviewed: boolean; readonly nextDueLocal: string | null; // "YYYY-MM-DD HH:mm"
}
export function buildShareText(input: ShareInput): string;
// Fixed English labels; medicine name, strength and instruction text verbatim. Adds
// "Machine draft, not reviewed by a clinician" when reviewed is false. Adds "Next dose" only when nextDueLocal is set.
export function shareOrCopy(text: string, deps?: {
  share?: (data: { text: string }) => Promise<void>; copy?: (text: string) => Promise<void>;
}): Promise<"shared" | "copied" | "cancelled" | "failed">;
// Defaults read navigator.share and navigator.clipboard. An AbortError from share returns "cancelled".
```

Screens: `ReminderList` (route `reminders`) with sections Due, Upcoming, Missed, the opt-in control with the honest-limit text (`reminders.limits`), and one Share button per instruction. `ShareConfirm` shows the exact `buildShareText` output and one confirm button. `CallOverlay` shows "Incoming call" style header, `AvatarSlot` (`state` "speaking" while playing, else "idle"; `audio` from `AudioPort.element`), the medicine name and strength, the approved instruction text with its `lang` and `dir`, a visible "AI-drafted, not reviewed" label when the instruction language is not reviewed, and three buttons: Taken, Snooze 10 minutes, Skip. All UI strings are catalog keys from spec 03 read with `resolveString`.

## Data Models

- `ApprovedInstruction` (core, amendment A4 adds `schedule`). Its `id` is the instruction ID. `approvedAt` is the approval instant.
- `Reminder` (core): `text` is the value shown on the call screen and in the share step's source.
- `AdherenceEvent`: stored encrypted in `adherence`. The row's plaintext columns are `id`, `instructionId` and `createdAt`.
- TTS cache row: encrypted in `tts`, keyed by `ttsKey`. Plaintext columns are `id` and `createdAt` only.
- Due times and dose states are not stored. They are derived from the instruction and its events.
- `redact` removes medicine fields, transcript text and instruction text from logs and errors (spec 02 R7).

## Correctness Properties

**Property 1.** For any approved instruction and any range of milliseconds, `dueTimesBetween` returns exactly one instant for each `doseTimes` entry on each local calendar day from the approval date, keeps only instants at or after `approvedAt` and inside the range, and stops after `durationDays` days when that value is not null. _Validates: Requirements 2.1_
**Property 2.** For any instruction, event list and `now`, `missedDueTimes` returns exactly the due times before `now` that have no terminal event and no snooze still running. _Validates: Requirements 2.4_
**Property 3.** For any approved instruction, the text shown on the call screen equals `buildReminder(instruction).text` character for character, and the medicine name, strength and instruction text each appear verbatim in it. _Validates: Requirements 1.2, 3.1_
**Property 4.** For any sequence of Taken, Snoozed and Skipped actions, `createAdherenceEvent` returns one event per action with the given `dueAtISO`, and `snoozedUntilISO` is set only for Snoozed events. _Validates: Requirements 3.3_
**Property 5.** For any input that does not parse as `ApprovedInstruction`, `createReminderFromApproval` returns `not_approved` and creates nothing. _Validates: Requirements 1.1_
**Property 6.** For any tier, cloud consent state and cache state, `fetchTtsOnce` posts to `/v1/tts` at most once per successful key, and posts only when `shouldRequestTts` is true. _Validates: Requirements 4.1_
**Property 7.** For any call, when cached audio is absent or playback fails, the call shows the text and a chime is attempted, and the three choices stay enabled whether or not the avatar and the audio succeed. _Validates: Requirements 3.2, 3.4, 4.2_
**Property 8.** For any `screen` and page visibility, the call overlay is shown only when `screen` is not `"emergency"`, and a due time is not shown twice in one session. _Validates: Requirements 2.2_
**Property 9.** For any `ShareInput`, `buildShareText` contains the medicine name, strength and instruction text verbatim, and no URL, case ID or transcript field. Its output equals the text passed to `navigator.share`, with no `url` or `title` key present. _Validates: Requirements 5.1, 5.2, 5.3, 5.4_
**Property 10.** For any notification state, `shouldNotify` is false unless the patient opted in, the permission is `granted`, and the page is hidden. The notification body is always `NOTIFICATION_BODY`. _Validates: Requirements 2.3_
**Property 11.** For any share environment without `navigator.share`, `shareOrCopy` writes the same text to the clipboard and returns `copied`. _Validates: Requirements 5.2_

## Error Handling

- **Not approved.** `createReminderFromApproval` returns `not_approved` with no field values. The caller shows "This medicine is not approved yet."
- **TTS failure.** `fetchTtsOnce` returns `failed` and changes nothing. The call uses the chime and text. The next `online` event retries. Errors carry the code only, never the text.
- **Storage quota.** Reminder and event writes go through `createPendingWrites` from spec 04. The call still records the choice on screen and says "Saved on this phone, not yet confirmed" until the write lands.
- **Audio port failure.** `play` returns `failed`, and the call keeps its text and buttons (R3.4).
- **Notification denied or unsupported.** The in-app list still works, and the screen says that alerts are off.
- **Share cancelled.** Nothing is stored and no message appears.
- **Clock jumps.** `dueState` is computed from wall-clock time on every check, so a clock change moves items into missed without a stored event.
- **Logs and errors.** No reminder module logs. Errors and notifications carry no medicine, instruction or name text.

## Testing Strategy

- **Vitest, node (`apps/web`):** `schedule.ts`, `adherence.ts`, `create.ts`, `tts.ts`, `share.ts`, `notify.ts` and `runtime.ts` with injected clocks and fakes. Properties 1 to 11 run here as mandatory sub-tasks with fast-check, at least 200 runs each, and synthetic data only (UUID v4 and names such as "Test Medicine A").
- **Vitest, render:** `react-dom/server` renders `CallOverlay` and `ReminderList`. Tests check the three choices, `lang` and `dir` on instruction text, the honest-limit text, and that no medicine text appears in attribute values.
- **Import and text hygiene:** a test scans `apps/web/src` for `wa.me`, `api.whatsapp.com`, and for `@met4citizen/headaudio`, `lucide` or `sonner`, expecting zero matches. Another test checks that `reminders/` exports no `create` or `edit` function for medicine, dose or schedule (R1.3).
- **Playwright, Chromium (`tests/e2e/reminders.spec.ts`):** runs against `vite preview` with `page.clock` (due time at 08:00 local), 360x640 viewport, 4x CPU and slow 3G. Checks: a due call appears and Taken writes one adherence row; offline with cached audio plays the cached clip; offline without cache shows the chime path and text; the call never appears on `/emergency`; share falls back to copy when `navigator.share` is removed; `@axe-core/playwright` reports zero serious or critical violations on the call and list screens.
- **Budget:** the reminder runtime and list load through lazy imports. `npm run size` keeps the initial route at or below 200 KB gzip.
- **Gates:** `npm run gates`. No new dependency, so `docs/licences.md` is unchanged.
