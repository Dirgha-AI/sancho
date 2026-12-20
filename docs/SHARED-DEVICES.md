# Shared devices and patient handover

Sancho supports shared phones used by several patients in a clinic or
community setting. The goal is simple: when one patient hands the phone to the
next, the next patient must not see any of the previous patient's records.

## What ships in this slice

### Device profile and session lock (web)

- `apps/web/src/shared-device/session.ts` stores a small device profile and
  session record in local storage (`sancho.sharedDevice.v1`). It contains only
  a phone label, generated ids, lock timeout, epoch and an opaque hashed subject
  reference — no clinical content and no raw patient name.
- Patient codes entered in the UI are hashed (`subjectRefForCode`) before they
  are used as subject ids, database names or audit references.
- **Lock** clears the active subject, advances the session epoch and fails
  closed: `openLocalStore()` throws while a shared-device session is locked
  instead of falling back to the legacy single-device database.
- **Handover** is only allowed from a locked session. It creates a fresh
  session id and epoch for the next subject and leaves the previous subject's
  records in their own partition.
- `SharedDeviceGate` replaces every route with the lock/handover screen while a
  shared-device session is locked. The lock screen never renders the previous
  subject or their data.

### Per-subject local isolation (web)

- Each subject gets a separate encrypted Dexie database name derived from the
  hashed subject reference (`subjectDbName`). The existing sealed store, upload
  queue, chat threads and native vault calls operate inside that subject's
  database.
- `createSubjectScopedStore` adds a fail-closed session/subject guard around
  any `LocalStore` implementation for callers that share one store instance.
- **Export for a subject** (`exportSubjectEntries`) produces a ZIP with only
  the active subject's cases, media and consent records and appends a
  `subject_access` local audit entry.
- **Delete-all for a subject** (`wipeSubjectData`) clears only that subject's
  store, removes its partition key from the device profile and appends a
  `subject_wiped` local audit entry. Other subjects' stores are untouched.
- **Offline capture** works the same way: a case saved and queued while offline
  belongs to the active subject's store/queue. After lock and handover, the
  next subject's queue is a different store, so the previous subject's queued
  upload is never sent under the new session.

### Caregiver proxy and minor consent flags

- `CaregiverProxyConsent` requires both `explicitConsent: true` and
  `grantedBySubject: true`, plus matching caregiver/subject ids, and rejects
  revoked or expired consents.
- `MinorConsent` requires `explicitConsent`, `guardianConsent` and
  `minorAssent` flags while the subject is under 18. At the 18th birthday
  boundary guardian access ends (`adult_self_only`).
- The shared-phone screen exposes these as explicit checkboxes and records
  `caregiver_proxy_consent` / `minor_guardian_consent` local audit entries.
- The API stores the same records per verified tenant + subject at
  `POST /v1/me/proxy-consent` and lists only the caller's own records at
  `GET /v1/me/proxy-consent`. Requests with missing/false explicit flags are
  refused with `invalid_request`.

### API subject binding, export, wipe and audit

Live mode (`DEMO_MODE=false`) binds every case and consent to the verified JWT
`sub`:

- `GET /v1/cases/:id`, FHIR export, delete and upsert fail closed with the same
  `not_found` for another subject's case; a mismatch also emits a PHI-free
  `subject_access_denied` platform/ledger event.
- `GET /v1/me/export` returns only cases bound to the caller's subject and
  emits `subject_access` (`case_count`, `exported: true`).
- `DELETE /v1/me/data` purges only the caller's subject cases through the
  deletion register/purge worker (legal holds fail closed with `conflict`) and
  emits `subject_wipe` (`case_count`, `started: true`).
- `POST /v1/device/lock` and `POST /v1/device/handover` record `device_lock`
  and `device_handover` ledger entries. Handover requires explicit
  `locked: true` and `previousSubjectCleared: true` flags.
- All of these rows go through the per-tenant hash-chained audit ledger and
  carry only structural metadata (numbers/booleans), never transcripts, names
  or raw subject identifiers in metadata.

## Verification

Targeted tests cover:

- `packages/core/test/shared-device.test.ts` — session lock/handover state
  machine, record filtering, proxy/minor consent gates, audit builder.
- `apps/api/test/shared-device.test.ts` — live-mode subject binding negative
  cases, export/wipe isolation, lock/handover ledger entries, proxy/minor
  consent API, PHI-free ledger scan.
- `apps/web/src/shared-device/shared-device.test.ts` — A → lock → B handover
  with no data/upload bleed, offline queue isolation, local hash-chained audit,
  per-subject export/wipe, PHI scan.
- `apps/web/src/shared-device/SharedDeviceScreen.test.tsx` — lock/setup/unlocked
  screens, accessibility labels and 56px targets, no previous-subject content.

## Remaining / not claimed

- No Android physical-device or emulator smoke has been run for this slice
  (shared phone lock screen, handover, app lock/biometric prompt). That
  remains a device-verification item.
- No native biometric/app-lock binding is implemented; the session lock is an
  application-level lock with an optional auto-lock timeout helper.
- Local shared-device audit entries are stored in browser local storage as a
  hash chain; they are device-local, not a replacement for the server ledger.
- The web UI does not yet call the API device/handover endpoints with a live
  session token; the server endpoints and web local flow are tested
  independently.
- No multi-device sync or conflict resolution is claimed.
