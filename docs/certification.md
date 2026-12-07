# Deployment certification (TwinSight → Sancho)

A certificate binds **one exact provider/model configuration** to **one
passing TwinSight gate report**. It attests only that binding — never
clinical efficacy, and never anything beyond the measured subset
(synthetic vs live-benchmark is carried in the gate verdict and must stay
labelled wherever the certificate is shown).

## Flow

```
TwinSight (private Dirgha repo)                Sancho (this repo)
─────────────────────────────                  ──────────────────
twinsight gate …        ── gate.json ─┐
provider config.json    ──────────────┼─► twinsight certify
                                      │     --gate … --config … --out cert.json
                                      │     [--sign-key issuer.pem]
                                      └──────────────┬───────────────────┘
                                                     │ certificate.json
                                                     ▼
                              node scripts/verify-certificate.mjs
                                --cert cert.json --config config.json
                                --pubkey issuer-public.pem
                                                     │
                                            release gate: no tag
                                            without a valid, unexpired
                                            certificate for the shipped
                                            configuration
```

## Contract

- Schema: `certification/certificate.schema.json` (version 1:
  `product`, `gate{schema,status,run,dataset{digest},counts,tolerance}`,
  `configHash`, `issuedAt`, `expiresAt`, `signatures[]`).
- `configHash` is SHA-256 over the canonical JSON of the configuration
  object. Canonicalization is shared byte-for-byte between the Python
  issuer and the JS verifier: sorted keys, no whitespace, UTF-8. Keep
  certified config values ASCII strings/ints/bools so both
  implementations agree on every input.
- The signing payload is the canonical JSON of the certificate without
  the `signatures` field. Algorithm: Ed25519. Issuer private key custody
  is a Dirgha operations responsibility (never in this repo, never in a
  client deployment); the public key is published with the certificate.
- Unsigned certificates (`--allow-unsigned` on the verifier) are for
  local/testing only and must never satisfy a release gate.

## Commands

Issuer (TwinSight repo):

```bash
python -m twinsight certify \
  --gate reports/demo/gate.json \
  --config path/to/provider-config.json \
  --out certificate.json \
  --sign-key path/to/issuer-private.pem \
  --key-id dirgha-cert-2026-01 \
  --expires-days 365
```

Refuses non-passing verdicts (exit 1) and writes nothing.

Verifier (this repo):

```bash
node scripts/verify-certificate.mjs --self-test   # synthetic pass/tamper/expiry cases
node scripts/verify-certificate.mjs \
  --cert certificate.json --config provider-config.json \
  --pubkey issuer-public.pem
# exit 0 = VALID, 1 = INVALID (reasons printed), 2 = usage/IO error
```

## Re-certification triggers

Re-issue (new TwinSight gate run + new certificate) whenever any of
these change: ASR/OCR/chat provider or model id, provider routing/
fallback order, language-pack review status, intake pathway
configuration digest, or dataset/baseline major version. Certificates
expire (`expiresAt`); expired = invalid at the release gate.

## Status and next steps

- Verifier + schema + issuer implemented and self-tested (synthetic).
- TODO post-freeze: wire `verify-certificate.mjs --self-test` into CI;
  publish issuer public key under `certification/` with the first real
  certificate; add certificate check to the release-tag workflow.
