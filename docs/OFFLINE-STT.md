# Offline STT and speech packs

Sancho can transcribe speech on-device without sending audio to a provider,
but only when **both** a verified speech pack and an on-device runtime
adapter are installed. When either is missing the guarded provider reports
an honest failure (`model_unavailable` or `runtime_unavailable`); it never
falls back to a network provider or silently to English.

The manifest, download manager and guarded provider live in
`apps/web/src/models/speech-packs.ts` and
`apps/web/src/models/offline-stt.ts`. No model weights or runtime libraries
are bundled in this repository.

## Manifest

Each pack entry in `SPEECH_PACKS` records:

- `id` and `modelId` — local pack id and upstream model id.
- `languages` — BCP-47 language tags the pack actually supports.
- `sizeBytes` — maximum accepted download size.
- `sha256` — registered SHA-256 checksum of the archive.
- `licence`, `licenceUrl` — licence name and upstream licence URL.
- `provenance`, `sourceUrl` — provenance note and download URL.
- `runtime`, `review`, `weightsVerified` — runtime note, review state and
  whether the checksum has been registered from upstream.

`validateSpeechPackManifest` rejects malformed entries, missing
licence/provenance fields and duplicate ids. The shipped manifest contains
one English pack whose checksum is copied from the upstream release
`checksum.txt`; its review state is `unverified` (no clinical validation
claim). Other languages remain record-only until a verified pack is
registered for them.

## Download, verify, remove

`downloadSpeechPack(pack, { store, fetcher, maxBytes, signal, now })`:

1. Rejects missing licence/provenance or an invalid checksum **before**
   calling the fetcher.
2. Calls the injectable fetcher (tests pass offline fixture bytes; the
   default uses `fetch`).
3. Rejects HTTP errors, oversized responses (declared `content-length` or
   received bytes above the pack size / caller cap), empty payloads and
   checksum mismatches.
4. Writes bytes only after all checks pass, then records `installed`
   status with checksum, size and timestamp.

`verifySpeechPackBytes(pack, bytes)` is exported separately for callers that
already hold bytes. `removeSpeechPack(packId, { store })` deletes stored
bytes and resets the status to `not_installed`.

Storage is abstracted by `SpeechPackStore`. `createMemorySpeechPackStore()`
is used by tests. `createBrowserSpeechPackStore()` keeps small status records
in `localStorage` and verified model bytes in the Cache API; if the Cache API
is unavailable, byte writes fail closed instead of pretending the pack is
installed. `readVerifiedSpeechPackBytes` re-checks the stored checksum so
tampering after install also fails closed. `installedLanguageCoverage`
returns only languages from installed, checksum-verified packs.

## Guarded local STT provider

`createGuardedOfflineSttProvider({ pack, store, adapter, minConfidence })`
returns a provider with:

- `available: false` and `languages: []` when the pack is not installed
  (or its stored bytes no longer match the checksum) — transcription returns
  `model_unavailable`.
- `available: false` when the pack is installed but no local adapter/runtime
  is supplied — transcription returns `runtime_unavailable`.
- `available: true` when both are present; `transcribe` calls the injected
  `OfflineSttAdapter` and returns trimmed text, confidence, detected language,
  provider/model ids and local-only provenance.

Fail-closed transcription outcomes: `empty_audio`, `unsupported_language`
(no English fallback), `empty_transcript`, `low_confidence` (default
threshold `0.5`, configurable), `aborted`, and `failed` (adapter error or
out-of-range confidence). Audio is not logged and the provenance retention
note states it was processed on this device.

## Tests

```sh
cd apps/web
npx vitest run src/models/speech-packs.test.ts src/models/offline-stt.test.ts
```

The tests use offline fixture bytes and an injectable fetcher/adapter; they
assert checksum verification, tamper/oversize/missing-licence rejection,
remove cleanup, installed-only language coverage, low-confidence/empty
handling, honest unavailable states and that the global network is never
touched when an offline fetcher is injected.

## Remaining for full device validation

This slice does not include an on-device inference runtime and was not
device-smoke tested. Still open before claiming a complete offline STT
feature:

- Native/WebAssembly runtime adapter (for example an Apache-2.0 on-device
  ASR runtime) and VAD wiring behind the adapter interface.
- Android/PWA smoke on 2 GB and 4 GB devices in airplane mode: 20 utterances
  per locale with p50 latency, RTF, RAM and WER recorded.
- Permission-denied, storage-quota and cancel paths on device, plus
  screen-reader announcements for download/install/transcription status.
- Additional language packs (with checksums, licences and provenance) and
  clinical validation of transcripts; no WER or accuracy claim is made here.
