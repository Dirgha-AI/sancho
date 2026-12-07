# Model provenance

What model weights Sancho ships, downloads, or merely describes — stated
plainly so nobody mistakes a registry entry for a bundled model.

## Current state (verified against `apps/web/src/models/registry.ts`)

- **No model weights are bundled in the app or the repository.** The web
  registry (`MODEL_PACKS`) is metadata only: “No model weights are bundled
  or downloaded by this registry.”
- The single registered pack is `whisper-webgpu-tiny-guarded`:
  - Languages: `en`, `hi`, `ta`, `ar`; capability `transcribe_only`.
  - Listed size: 750,000,000 bytes — **unverified** (`weightsVerified: false`,
    review status `unverified`).
  - Licence note in the registry: “MIT for the application; model weights
    require separate verification.” The referenced upstream is
    `https://github.com/whisper-web-online/whisper-web`; that project's
    licence does **not** by itself clear any weights it may point at.
  - Runtime: “Optional WebGPU/WebAssembly runtime; model weights are not
    included”, behind the `VITE_LOCAL_ASR` feature flag.
- Therefore: **do not cite Sancho as having a bundled or verified on-device
  ASR model.** On-device without a pack, the app records audio and uses the
  tap/deterministic pathways; transcription happens only through a
  configured provider (local pack once one is verified, or a consented
  cloud provider via the API server).

## Rules for adding a pack

A pack may be listed as downloaded/bundled only when all of these are recorded
here and in the registry entry: exact weights source and licence (with the
licence text checked, not inferred), file size and checksum, runtime and
per-language accuracy evidence (dataset named), and `weightsVerified: true`
set by whoever ran that verification. Until then its status stays
`unverified`, as the Whisper entry above.

See also `THIRD_PARTY_NOTICES.md` and `docs/licences.md`.
