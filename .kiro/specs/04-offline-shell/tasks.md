# Implementation Plan: 04-offline-shell

Work package WP04. Read `design.md` and `requirements.md` first. Use the names in `design.md` exactly. Commit after each top-level task with the prefix `WP04 <n>:`, for example `WP04 1: add route table and PWA shell`. Never push. Every new dependency gets a row in `docs/licences.md` in the same commit. Use only libraries listed in tech-stack.md and FINAL-PLAN section 4. Do not start the dev server or `vite preview` by hand. Playwright starts and stops its own server. Do not add a router, Lucide, an icon font or `sonner`. Do not write health data to `localStorage`, `sessionStorage`, cookies or the Cache API.

- [x] 1. Route table, PWA shell and update gate
  - [x] 1.1 Add `apps/web/src/routing.ts` with `SCREEN_IDS`, `matchRoute`, `routePath` and `navigate` as in design.md. Update `App.tsx` to render the screen for each route. Intake and emergency screens come from spec 05, so render a placeholder for them.
  - [x] 1.2 Add the vite-plugin-pwa 2 `generateSW` config with `navigateFallbackDenylist: [/^\/v1\//]`, no runtime caching of `/v1`, and a precache list for the shell, the Devanagari, Tamil and Arabic script fonts, and prompt audio for languages whose `tts` review is `reviewed`. Add the `docs/licences.md` row. If the plugin fails with Vite 8, use Workbox directly and record the change in the report.
  - [x] 1.3 Add `apps/web/src/shell/recording.ts` and `apps/web/src/pwa/update.ts` (`createUpdateGate`). Register the service worker with `onNeedRefresh` wired to the gate.
  - [x]* 1.4 Property tests for Properties 13 and 14 (update gate and route matching).
  - _Requirements: 1.1, 1.3, 6.1, 6.2_

- [x] 2. Encrypted local store
  - [x] 2.1 Add `store/crypto.ts` (`createDataKey`, `seal`, `open`, `StoreError`) using Web Crypto AES-GCM with a non-extractable key and a fresh 12-byte IV per seal.
  - [x] 2.2 Add `store/db.ts` (`SanchoDb`, `DB_NAME`, row types) and `store/local.ts` (`createLocalStore`). Store the key as the `keys` row `"dek"`. Index only the plaintext columns listed in design.md.
  - [x] 2.3 Add `requestPersistence` in `store/persist.ts`.
  - [x] 2.4 Browser test in `tests/e2e/store.spec.ts`: save each record type, reload the page, and check that every record decrypts unchanged, including language and script metadata. Check that the key cannot be exported.
  - [x]* 2.5 Property tests for Properties 1 to 3 (round trip, tamper, non-extractable key) and Property 4 (storage whitelist, using a spy on the four storage APIs).
  - _Requirements: 3.1, 3.2, 3.3, 3.5_

- [x] 3. Quota handling
  - [x] 3.1 Add `createPendingWrites` in `store/local.ts` or `store/pending.ts`. Keep failed writes in memory. Flush on `visibilitychange`, on `online`, and every `PENDING_RETRY_MS` (30 s).
  - [x] 3.2 Show the plain-language phone-full message from catalog key `banner.quota`, using `StatusBanner` from spec 03.
  - [x] 3.3 Browser test: stub `IDBObjectStore.put` to throw `QuotaExceededError` once, then succeed. Check that the record is saved exactly once.
  - [x]* 3.4 Property test for Property 5.
  - _Requirements: 3.4_

- [x] 4. Consent gate and consent screen
  - [x] 4.1 Add `consent/consent.ts` (`CONSENT_KINDS`, `currentConsent`, `canOpenMicrophone`, `canSendToCloud`, `withdraw`). Use the `ConsentRecord` fields agreed in report Q2 and nothing else.
  - [x] 4.2 Add the consent screen in `apps/web/src/consent/ConsentScreen.tsx`. It shows the consent text in the selected language through `resolveString`, labels draft text, and records one `ConsentRecord` per kind with `textVersion`. It uses `BigChoice` for yes and no.
  - [x] 4.3 Declining microphone skips `getUserMedia` and routes to the button-only path. Declining cloud keeps the case with `local_only`.
  - [x]* 4.4 Property tests for Properties 6 (gate) and 16 (record contents).
  - _Requirements: 2.1, 2.2, 2.3, 2.4_

- [x] 5. Upload queue and offline banner
  - [x] 5.1 Add `queue/queue.ts` with `backoffDelayMs`, `classifyResponse`, and `createQueue` (`enqueue`, `runOnce`, `start`). Post to `apiPath("/v1/cases", {})` with a 15 s timeout. Send case JSON only, without media.
  - [x] 5.2 Enqueue on every case change while cloud consent is on. Set `queueState` to `sent` on 2xx and `rejected` on a non-retryable 4xx. Retry 408, 429, 5xx and network errors with backoff. Skip withdrawn consent: when cloud consent is off, make zero POSTs.
  - [x] 5.3 Show `StatusBanner` in the `offline` state with the catalog text for `banner.offline`. The English string must be "Saved on this phone. It will be sent when you are online."
  - [x]* 5.4 Property tests for Properties 7 (withdrawal stops uploads), 8 (backoff and order), 9 (idempotent posts), 11 (sent state) and 12 (banner text).
  - _Requirements: 2.5, 4.1, 4.2, 4.3, 4.4_

- [x] 6. Export and deletion
  - [x] 6.1 Add `export/zip.ts` (`buildZip`) and `export/export.ts` (`exportCaseFiles`), after the ZIP library is recorded in FINAL-PLAN section 4 (report Q5). If it is not recorded, stop this sub-task and report `partial`.
  - [x] 6.2 Add the export confirmation screen. Its download uses a Blob URL that contains no case data.
  - [x] 6.3 Add `delete/deleteAll.ts` (`deleteAllAppData`) and its confirmation screen. After deletion, route to `first_run`.
  - [x]* 6.4 Property test for Property 15 (one `case.json` per case, zero rows after delete).
  - _Requirements: 5.1, 5.2_

- [x] 7. Settings screen
  - [x] 7.1 Add `settings/SettingsScreen.tsx` at `/settings`. Sections: language (from the registry through `loadRegistry`), large text (`readLargeText` and `writeLargeText`), theme (`vc.theme`, pending report Q4), avatar on or off (`createAvatarSettings`), storage status (from `requestPersistence`), and delete.
  - [x] 7.2 Consent review and withdrawal: list each kind with its current state from `currentConsent`. Withdrawal calls `withdraw` and shows the new state at once.
  - [x] 7.3 Restore the last screen from `vc.lastScreen` on load. Store only a `ScreenId`, with no params.
  - _Requirements: 2.5, 3.5, 1.2_

- [x] 8. Offline and accessibility tests
  - [x] 8.1 Playwright, Chromium, 360 by 640, with 4x CPU throttling and slow 3G: load the app, go offline, reload, and check that the last screen renders and the saved cases are listed. Covers R1.2.
  - [x] 8.2 Check that the precache manifest includes the shell and the three script fonts, and that the initial route's JS and CSS exclude the Dexie and export modules. Covers R1.1 and the budget.
  - [x] 8.3 `@axe-core/playwright` on settings, consent, the cases list and first-run, with zero serious or critical violations.
  - _Requirements: 1.1, 1.2_

- [x] 9. Gates and report
  - [x] 9.1 Run `npm run gates` and fix failures that are caused by this WP.
  - [x] 9.2 Write `orchestration/reports/WP04.md` (60 lines or fewer). List every Q item in `orchestration/reports/S04.md` that is still open.
  - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3, 2.4, 2.5, 3.1, 3.2, 3.3, 3.4, 3.5, 4.1, 4.2, 4.3, 4.4, 5.1, 5.2, 6.1, 6.2_
