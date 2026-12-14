# Release signing (cosign) — operator runbook

Status: **cosign documented, not yet wired; GitHub build provenance
wired (X18).** No cosign signing key, keyless cosign identity, or cosign
signature exists for Sancho release artifacts today, and nothing in this
repository fabricates one. The tag-triggered release workflow
(`.github/workflows/release.yml`, queue item X18) builds the release
tarball, generates the CycloneDX SBOM, writes `SHA256SUMS`, and attaches
*GitHub build-provenance attestations*
(`actions/attest-build-provenance`) for those files — provenance, not a
cosign signature. The Gates workflow also publishes an *unsigned*
CycloneDX SBOM artifact (`sbom.cyclonedx.json`, queue item X8). Until the
owner provisions a cosign identity (below) and a cosign signing step
lands, artifacts must be described as cosign-unsigned.

## Choose one identity model

1. **Keyless (preferred for GitHub Actions):** OIDC identity from the CI
   workload. Requires `id-token: write` permission on the signing job and
   Sigstore Fulcio/Rekor reachability at release time. No private key exists
   to leak or rotate; the certificate identity is the workflow ref.
2. **Key-based (air-gapped/self-hosted builders):** a cosign key pair whose
   private key lives only in the builder's secret store (CI secret or
   hardware-backed vault) — never in this repo, never in a commit, never on
   the live host. Anyone holding it can sign as the project, so treat
   compromise as a release-identity compromise: rotate and re-sign.

## Key-based setup (only if keyless is not viable)

```sh
cosign generate-key-pair   # writes cosign.key (SECRET) + cosign.pub
```

- Store `cosign.key` in the CI secret store only (e.g. `COSIGN_PRIVATE_KEY`)
  plus its password secret; commit nothing. Lose the password/secret pair
  and signatures can no longer be produced with that identity.
- Distribute `cosign.pub` through a trusted channel (release notes + repo
  docs) so verifiers can pin it independently of the artifact host.

## Signing artifacts (when a release job exists)

Sign by digest, never by mutable tag:

```sh
# Container image (once an image is published):
cosign sign --yes ghcr.io/dirgha-ai/sancho@sha256:<digest>

# Files (SBOM, SHA256SUMS, archives):
cosign sign-blob --yes --output-signature sbom.cyclonedx.json.sig sbom.cyclonedx.json
sha256sum sbom.cyclonedx.json SHA256SUMS > SHA256SUMS.signed-input   # sign the list, not bystanders
cosign sign-blob --yes --output-signature SHA256SUMS.sig SHA256SUMS
```

## Verifying

```sh
# Key-based:
cosign verify-blob --key cosign.pub --signature sbom.cyclonedx.json.sig sbom.cyclonedx.json

# Keyless (pin the exact workflow identity of the release job):
cosign verify-blob \
  --certificate-identity-regexp 'https://github.com/Dirgha-AI/sancho/.github/workflows/release\.yml@refs/tags/v.*' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --signature sbom.cyclonedx.json.sig sbom.cyclonedx.json

cosign verify ghcr.io/dirgha-ai/sancho@sha256:<digest>   # keyless/image form
```

A verification failure means the artifact does not match the pinned
identity — stop the rollout, do not fall back to unsigned trust.

## Wiring checklist (owner-gated, not done by X8)

- [ ] Pick keyless vs key-based and record the identity in this file.
- [x] Add a release workflow (tags `v*`) that builds, generates the SBOM,
      checksums, and attaches GitHub build-provenance attestations
      (`.github/workflows/release.yml`, X18).
- [ ] Add cosign signing by digest/blob as above to that workflow, and
      attach `.sig`/certificate material to the GitHub Release.
- [ ] Publish the verifier command (exact identity regexp or pinned public
      key) in the release notes.
- [ ] Drill: sign a throwaway blob in CI, verify it offline, revoke/rotate
      the identity once on a test artifact before the first real release.

Until the cosign boxes are checked, treat every Sancho artifact as
cosign-unsigned (tag-built release artifacts additionally carry GitHub
build-provenance attestations, verifiable with `gh attestation verify`).
