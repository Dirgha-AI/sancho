# Design: 04-offline-shell

## Overview

S04 builds the installable PWA shell in `apps/web`: the service worker and update prompt, the route table, the consent gate, the encrypted Dexie store, the upload queue, export, deletion and the settings screen. Its job is that no case a patient records is lost, online or offline. It does not run speech, translation, OCR or the avatar. Specs 05 and 09 attach to the shell through the contracts below.

Reused names (not redefined here):

- From `@sancho/core` (spec 02): `CaseRecord`, `CaseRecordSchema`, `ConsentRecord`, `ConsentRecordSchema`, `AuditEvent`, `Reminder`, `ReminderSchema`, `createCaseId`, `createConsentId`, `createAuditId`, `createUuidV4`, `apiPath`, `redact`, `loadRegistry`, `lookupLanguage`, `LanguageEntry`.
- From spec 03: `StatusBanner`, `BigChoice`, `TierBadge`, `resolveString`, `readLargeText`, `writeLargeText`, `applyTextSize`, `LARGE_TEXT_KEY`, `isDesignRoute`.
- From spec 06: `POST /v1/cases`, `GET /v1/cases/:id`, `ErrorBody`, and the `{ error: { code } }` envelope.
- From spec 09: `AVATAR_SETTING_KEY` and `createAvatarSettings`.

## Architecture

```mermaid
flowchart LR
  ROUTES[routing.ts route table] --> APP[App.tsx]
  SW[PWA service worker] --> APP
  APP --> CONS[consent gate]
  APP --> SET[SettingsScreen]
  CONS --> STORE[LocalStore on Dexie]
  STORE --> ENC[crypto.ts AES-GCM]
  STORE --> PEND[pending writes in memory]
  STORE --> Q[upload queue]
  Q -->|apiPath /v1/cases| API[spec 06 gateway]
  SET --> EXP[export/zip]
  SET --> DEL[deleteAllAppData]
  REC[recording flag] --> UPD[update gate]
  SPEC05[spec 05 Intake] -->|setRecordingActive| REC
```

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | `routing.ts` holds a typed path table and uses `history.pushState`. No router library. | Spec 03 D4 set the same rule. `react-router` is not in FINAL-PLAN section 4. |
| D2 | One AES-GCM-256 key, `extractable: false`, stored as a `CryptoKey` row in IndexedDB. Each `seal` uses a fresh random 12-byte IV. Index columns hold only opaque IDs, ISO timestamps and `queueState`. Payloads sit in `env`. | R3.1. Index columns carry no health text. |
| D3 | A failed write with a quota error goes to an in-memory map. The map flushes on `visibilitychange`, on `online`, and every 30 s. The banner shows `banner.quota`. | R3.4. Unsaved data is still lost on reload (report Q1). |
| D4 | Consent records are append-only. The latest record per kind wins. Withdrawal writes a new record with `granted: false`. | R2.5 with an audit trail. |
| D5 | When cloud consent is granted, the queue posts the case on every change. The POST is an idempotent upsert by case ID. | Spec 06 D2 needs the consent record on the server before any provider call. Report Q3. |
| D6 | `queueState` values: `local_only` (no cloud consent), `queued`, `sent`, `rejected` (a non-retryable 4xx, kept on the device and shown to the user). | Makes R4.4 and R2.4 checkable. |
| D7 | Backoff: `min(2000 * 2^(attempt-1), 300000)` ms, no jitter, reset on success. Retries also run on the `online` event. `navigator.onLine` is a hint only. | R4.2. Matches the requirement's numbers exactly. |
| D8 | The service worker uses vite-plugin-pwa 2 `generateSW` with `navigateFallbackDenylist: [/^\/v1\//]` and no runtime caching of `/v1`. It precaches the shell, the script fonts for Devanagari, Tamil and Arabic, and prompt audio for languages whose `tts` review is `reviewed`. If the plugin fails with Vite 8, use Workbox directly and record it. | R1.1, R3.2. Health data never enters the Cache API. |
| D9 | The update gate defers `needRefresh` while `isRecordingActive()` is true, then shows the prompt when recording stops. The page reloads only on the user's tap. | R1.3. |
| D10 | `localStorage` keeps only `vc.lastScreen` (a `ScreenId` with no params), `vc.lang`, the S03 large-text key, the S09 avatar key and `vc.theme`. | R1.2. FINAL-PLAN section 5 allows `localStorage` only for preferences with no health data (spec 04, R3.2). |
| D11 | Export builds ZIP files through `buildZip`. The library is open (Q5). | No ZIP library is in section 4. |
| D12 | Deletion closes the database, deletes it by name, deletes the app's caches, clears `vc.*` keys, then routes to `first_run`. | R5.2. The key goes with the database. |
| D13 | Queue uploads case JSON only. Audio and photos stay on the device. | Spec 06 has no media upload route (Q6). |
| D14 | Store tests run in Chromium through Playwright, against real IndexedDB. No fake-indexeddb package. | Not in the locked stack. |

## Components and Interfaces

```ts
// apps/web/src/routing.ts
export const SCREEN_IDS = ["first_run", "consent", "home", "intake", "emergency", "settings", "cases", "case"] as const;
export type ScreenId = (typeof SCREEN_IDS)[number];
export interface Route { readonly screen: ScreenId; readonly caseId?: string }
export function matchRoute(pathname: string): Route | null;
// "/" home, "/start" first_run, "/consent", "/intake", "/emergency", "/settings", "/cases",
// "/cases/<uuid v4>" case. Any other path, or a non-UUID id, returns null. Query strings are ignored.
export function routePath(route: Route): string; // throws on a non-UUID caseId
export function navigate(route: Route): void;    // pushState, then notifies the App
```

`EMERGENCY_SCREEN_ID` is exported by spec 05 with the value `"emergency"`. S04 only lists the ID. S04 renders no emergency screen.

```ts
// apps/web/src/consent/consent.ts
export const CONSENT_KINDS = ["microphone", "camera", "cloud_processing"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];
export interface ConsentState { readonly granted: Readonly<Record<ConsentKind, boolean>>; readonly cloudProvider: string | null; readonly textVersion: string | null }
export function currentConsent(records: readonly ConsentRecord[]): ConsentState; // latest per kind; none means false
export function canOpenMicrophone(s: ConsentState): boolean; // granted.microphone
export function canSendToCloud(s: ConsentState): boolean;    // granted.cloud_processing
export function withdraw(kind: ConsentKind, language: string, now: Date): ConsentRecord; // granted: false, new ID
```

Spec 05 calls `canOpenMicrophone` before any `getUserMedia`. It calls `canSendToCloud` before any provider call.

```ts
// apps/web/src/shell/recording.ts
export function setRecordingActive(active: boolean): void; // spec 05 calls this at start and stop
export function isRecordingActive(): boolean;
// apps/web/src/pwa/update.ts
export function createUpdateGate(isRecording: () => boolean, show: () => void): {
  onNeedRefresh(): void;      // shows now, or waits
  onRecordingStopped(): void; // shows a waiting prompt once
};
```

```ts
// apps/web/src/store/crypto.ts
export interface Envelope { readonly v: 1; readonly iv: Uint8Array; readonly ct: ArrayBuffer }
export class StoreError extends Error { constructor(readonly code: "quota" | "decrypt_failed" | "unavailable") { super(code); } }
export function createDataKey(subtle?: SubtleCrypto): Promise<CryptoKey>; // AES-GCM 256, extractable false
export function seal(key: CryptoKey, value: unknown): Promise<Envelope>;
export function open(key: CryptoKey, env: Envelope): Promise<unknown>; // throws StoreError("decrypt_failed"), no detail
```

```ts
// apps/web/src/store/db.ts
export const DB_NAME = "sancho";
export type QueueState = "local_only" | "queued" | "sent" | "rejected";
export interface CaseRow { readonly id: string; readonly createdAt: string; readonly queueState: QueueState; readonly env: Envelope }
export interface EnvRow { readonly id: string; readonly createdAt: string; readonly env: Envelope }
export interface MediaRow extends EnvRow { readonly caseId: string; readonly kind: "audio" | "photo"; readonly mime: string }
export class SanchoDb extends Dexie {
  // version(1): cases "id, createdAt, queueState"; consents "id, createdAt"; reminders "id, createdAt";
  // audit "id, createdAt"; media "id, caseId, createdAt"; keys "id"
}
```

```ts
// apps/web/src/store/local.ts
export interface CaseSummary { readonly id: string; readonly createdAt: string; readonly queueState: QueueState }
export interface LocalStore {
  saveCase(record: CaseRecord, queueState: QueueState): Promise<"saved" | "pending">; // "pending" on quota
  getCase(id: string): Promise<CaseRecord | undefined>;
  listCases(): Promise<readonly CaseSummary[]>; // createdAt ascending, then id
  setQueueState(id: string, state: QueueState): Promise<void>;
  saveConsent(record: ConsentRecord): Promise<void>;
  listConsents(): Promise<readonly ConsentRecord[]>;
  saveMedia(caseId: string, kind: "audio" | "photo", bytes: Uint8Array, mime: string): Promise<string>; // blob ID
  readMedia(caseId: string): Promise<readonly MediaRow[]>;
  deleteEverything(): Promise<void>;
}
export function createLocalStore(db: SanchoDb, key: CryptoKey): LocalStore;
export function createPendingWrites(store: LocalStore, retryMs?: 30000): {
  add(record: CaseRecord, state: QueueState): void;
  flush(): Promise<number>; // returns how many saved
  count(): number;
};
export function requestPersistence(manager?: StorageManager): Promise<"granted" | "denied" | "unsupported">;
```

```ts
// apps/web/src/queue/queue.ts
export const BACKOFF_BASE_MS = 2000;
export const BACKOFF_CAP_MS = 300000;
export function backoffDelayMs(attempt: number): number; // attempt >= 1
export type UploadOutcome = "sent" | "retry" | "rejected";
export function classifyResponse(status: number | "network" | "timeout"): UploadOutcome;
// 2xx sent; 408, 429, 5xx, network, timeout retry; other 4xx rejected.
export function createQueue(deps: {
  store: LocalStore;
  post: (path: string, body: unknown, signal: AbortSignal) => Promise<Response>; // fetch wrapper
  online: () => boolean;
  now: () => number;
}): {
  enqueue(record: CaseRecord): Promise<void>;   // called on every case change while cloud consent is on
  runOnce(): Promise<void>;                     // uploads in createdAt order, one at a time
  start(): () => void;                          // timers and online listener; returns stop()
};
```

The POST path is `apiPath("/v1/cases", {})`. The body is the case JSON, with media omitted. The timeout is 15 s.

```ts
// apps/web/src/export/zip.ts and export.ts
export interface ZipEntry { readonly name: string; readonly bytes: Uint8Array }
export function buildZip(entries: readonly ZipEntry[]): Uint8Array; // library decision: Q5
export function exportCaseFiles(store: LocalStore, caseId: string): Promise<readonly ZipEntry[]>;
// "case.json" plus "media/<blobId>.<ext>" for each stored audio or photo

// apps/web/src/delete/deleteAll.ts
export function deleteAllAppData(deps: {
  closeDb: () => void;
  deleteDb: (name: string) => Promise<void>;
  deleteCaches: () => Promise<void>; // only caches this app created
  clearPrefixKeys: (prefix: "vc.") => void;
  route: (r: Route) => void;         // routes to first_run
}): Promise<void>;
```

The settings screen (`apps/web/src/settings/SettingsScreen.tsx`) has five sections: language (from the registry), large text, theme (system, light or dark, stored in `vc.theme`), avatar on or off, consent review and withdrawal, storage status, and delete. Each section reads through the functions above and the S03 and S09 settings helpers.

## Data Models

- **Plaintext columns.** `id`, `createdAt`, `queueState`, `caseId`, `kind` and `mime`. None contain patient text, names or medicine data.
- **Encrypted columns.** `env` holds the whole `CaseRecord`, `ConsentRecord`, `Reminder`, `AuditEvent` or media bytes, as an `Envelope`.
- **Keys.** One row, `keys` table, `id: "dek"`, holds the non-extractable `CryptoKey`.
- **Local preferences.** `vc.lang`, `vc.lastScreen` (a `ScreenId`), `vc.theme`, the S03 large-text key and the S09 avatar key. None holds health data.
- **Consent texts.** `textVersion` is the catalog version of the consent text the patient saw. The text itself comes from spec 03 catalog keys `consent.*`.

## Correctness Properties

Property tests are optional for this spec (`- [ ]*`).

**Property 1.** For any JSON-serialisable case value and any key from `createDataKey`, `open(key, await seal(key, v))` deep-equals `v`, and the ciphertext contains no plaintext substring. _Validates: Requirements 3.1, 3.3_
**Property 2.** For any envelope whose ciphertext has one flipped byte, `open` rejects with `StoreError("decrypt_failed")`. _Validates: Requirements 3.1_
**Property 3.** For any key produced by `createDataKey`, `exportKey` rejects. _Validates: Requirements 3.1_
**Property 4.** For any saved record and any sequence of writes, no value containing a synthetic health marker is written to `localStorage`, `sessionStorage`, `document.cookie` or the Cache API. _Validates: Requirements 3.2_
**Property 5.** For any number of quota failures followed by one success, the record is persisted once and removed from the pending map only after that success. _Validates: Requirements 3.4_
**Property 6.** For any consent state where `microphone` is false, `getUserMedia` is called zero times. For any state where `cloud_processing` is false, no request to `/v1/` carries case content. _Validates: Requirements 2.3, 2.4_
**Property 7.** For any withdrawal of a kind, `currentConsent` reports that kind as false, and the queue issues zero POSTs while cloud consent is false. _Validates: Requirements 2.5_
**Property 8.** For any attempt `n >= 1`, `backoffDelayMs(n)` equals `min(2000 * 2^(n-1), 300000)`, and uploads follow `createdAt` order. _Validates: Requirements 4.2_
**Property 9.** For any case enqueued `k` times, every POST goes to `/v1/cases` with body `id` equal to the case ID, and the local store holds one record. _Validates: Requirements 4.1_
**Property 10.** For any queue and summary state, closing and reopening the store returns identical summaries and queue states. _Validates: Requirements 3.3, 4.2_
**Property 11.** For any 2xx response, the case becomes `sent` and receives no further POST. _Validates: Requirements 4.4_
**Property 12.** For any offline state, the banner shows the catalog text for `banner.offline`, which in English is exactly "Saved on this phone. It will be sent when you are online." _Validates: Requirements 4.3_
**Property 13.** For any sequence of update events in which `isRecording()` is true, `show` is never called. After recording stops, `show` is called exactly once. _Validates: Requirements 1.3_
**Property 14.** For any pathname, `matchRoute` returns null unless it is in the table, and any case route with a non-UUID-v4 ID returns null. `routePath` never returns a string containing `?`. _Validates: Requirements 6.1, 6.2_
**Property 15.** For any set of cases, `exportCaseFiles` returns exactly one `case.json`, and `deleteAllAppData` leaves zero rows and no database. _Validates: Requirements 5.1, 5.2_
**Property 16.** For any recorded consent, the record holds language, timestamp, `textVersion`, one boolean per kind and `cloudProvider` when cloud is granted. _Validates: Requirements 2.2_
**Property 17.** For any build output, the precache manifest includes the app shell and the three script font files, and the initial route's JS and CSS exclude the Dexie and export modules. _Validates: Requirements 1.1_

## Error Handling

- **Quota.** `StoreError("quota")` moves the write to the pending map. The banner says the phone is full. Retry runs every 30 s and on focus or `online`.
- **Decrypt failure.** The record is shown as unreadable with "This saved case could not be opened." It is not deleted automatically.
- **Upload.** `classifyResponse` decides: `retry` keeps the case in the queue with the next backoff; `rejected` sets `queueState: "rejected"` and keeps the case on the device. Error bodies are not stored or shown.
- **Persistence denied.** Settings shows "Not guaranteed" and nothing else changes.
- **Service worker failure.** The app loads online; the offline banner stays off. The failure is shown in settings.
- **Logs.** No shell module writes case content to `console`. Errors carry codes only.

## Testing Strategy

- **Vitest, node (`apps/web`).** Routing, consent, backoff, `classifyResponse`, `buildZip`, the update gate, `createPendingWrites` with a fake store, and `seal`/`open` (Web Crypto exists in Node 24). Property tests 1, 2, 3, 5 to 9, 11, 13, 14 and 16 run here.
- **Playwright, Chromium (`tests/e2e/shell.spec.ts`), against `vite preview`.** Covers IndexedDB and the store (Properties 4, 10, 15), offline reload (`context.setOffline(true)`, R1.2), the quota path (via a `page.addInitScript` stub), the upload queue against a `page.route` stub for `/v1/cases`, the update prompt with a recording flag set, deletion, and export downloads. Test data is synthetic.
- **Budget.** `npm run size` keeps the initial route at or below 200 KB gzip (JS and CSS). The Dexie and export modules load through `import()` from settings and the consent flow.
- **Accessibility.** `@axe-core/playwright` runs on settings, consent, the cases list and first-run, with zero serious or critical violations.
- **Gate.** `npm run gates`. The Playwright job joins the gates in WP11 (see report Q7).
