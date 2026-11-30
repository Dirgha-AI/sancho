# Requirements Document

## Introduction

The offline shell is the installable PWA that guarantees evidence capture without a network: consent, encrypted local storage, an upload queue, export and deletion. Speech recognition, translation and OCR are not guaranteed offline; the shell's job is that nothing a patient records is lost (see `plan.md` section 5).

## Glossary

- **Shell**: the PWA in `apps/web`: service worker, routes, consent and storage.
- **Store**: the Dexie database plus its encryption layer.
- **Queue**: the persistent list of cases waiting to upload.

## Requirements

### Requirement 1: Installable and offline

**User Story:** As a rural patient with patchy coverage, I want the app to open without a network, so that I can still record my problem.

#### Acceptance Criteria

1. THE Shell SHALL be an installable PWA (web manifest and service worker via vite-plugin-pwa) that precaches the app shell, the fonts for the demo scripts and the cached prompt audio for reviewed demo languages.
2. WHEN the device is offline and the user reloads, THE Shell SHALL render the last-used screen and every locally saved case.
3. WHEN a new version is available, THE Shell SHALL offer an update prompt and SHALL NOT reload while a recording is in progress.

### Requirement 2: Consent

**User Story:** As a patient, I want to choose what the app may use, so that nothing is recorded or sent without my agreement.

#### Acceptance Criteria

1. THE Shell SHALL show the consent screen in the selected language before any microphone, camera or cloud use. Text without a reviewed translation is labelled as a draft (spec 03, requirement 4.5).
2. THE Shell SHALL record a `ConsentRecord` with language, timestamp, consent text version, and separate yes or no answers for microphone, camera and cloud processing, plus the named cloud provider.
3. IF the user declines microphone consent, THEN THE Shell SHALL NOT call `getUserMedia` and SHALL offer the button-only path.
4. IF the user declines cloud processing, THEN THE Shell SHALL keep the case on the device and SHALL NOT send audio, photos or text to any server.
5. THE user SHALL be able to review and withdraw each consent from settings, and withdrawal SHALL stop future uploads.

### Requirement 3: Encrypted local store

**User Story:** As a patient sharing a phone with family, I want my health records protected on the device, so that other apps cannot read them.

#### Acceptance Criteria

1. THE Store SHALL keep cases, audio, photos, consents, reminders and audit events in IndexedDB through Dexie, with each payload encrypted using AES-GCM and a non-extractable Web Crypto key stored as a `CryptoKey`.
2. THE Shell SHALL NOT write health data to `localStorage`, `sessionStorage`, cookies or the Cache API.
3. WHEN the page reloads, THE Store SHALL decrypt and return every saved record unchanged, including language and script metadata.
4. IF a write fails with a quota error, THEN THE Shell SHALL keep the data in memory, tell the user in plain language that the phone is full, and retry after space is freed.
5. THE Shell SHALL request persistent storage when the browser supports it and SHALL show the result in settings.

### Requirement 4: Upload queue

**User Story:** As a patient, I want my case to reach the clinician by itself when the network returns, so that I do not have to retry.

#### Acceptance Criteria

1. WHEN a case is complete and cloud consent is given, THE Queue SHALL add the case with an idempotency key equal to the case ID.
2. WHILE the device is online, THE Queue SHALL upload cases in creation order with exponential backoff from 2 seconds up to 5 minutes, and SHALL survive reloads.
3. WHILE the device is offline, THE Shell SHALL show the banner "Saved on this phone. It will be sent when you are online." in the active language.
4. WHEN an upload succeeds, THE Shell SHALL mark the case as sent and show the sent state.

### Requirement 5: Export and deletion

**User Story:** As a patient, I want to take my data with me or erase it, so that I stay in control.

#### Acceptance Criteria

1. THE Shell SHALL export a case as a ZIP file with JSON and its audio and photos, after a confirmation screen.
2. THE Shell SHALL delete all app data, including the database, the encryption key and cached case media, after a confirmation screen, and SHALL then show the first-run screen.

### Requirement 6: Routes without health data

**User Story:** As Salik, I want URLs to carry no health data, so that history, logs and shared links leak nothing.

#### Acceptance Criteria

1. THE Shell SHALL use only route paths with opaque UUIDs and no query strings that contain case content.
2. THE Shell SHALL build every api URL with `apiPath` from `@sancho/core`.
