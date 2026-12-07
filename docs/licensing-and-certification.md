# Licensing & certification structure (decision draft)

Status: **proposal for maintainer adoption — not a published price list.**
Prices below are negotiation anchors to validate with design partners,
not quotes.

## Current state

- Code released so far is **Apache-2.0** (`LICENSE`). Anyone may use,
  modify, and sell products built on it, keeping licence/NOTICE intact.
- The Sancho name/logo are **not** granted by the code licence
  (`NOTICE` reserves trademarks).
- No contributor licence agreement exists yet — see `CLA.md` (draft).
- TwinSight (the evaluation/certification harness) is being kept as a
  **separate, private Dirgha component**; the public competition repo
  remains the open artefact. See the architecture decision in project
  history: Dirgha-owned, Sancho-consumed.

## Principles

1. **Core stays Apache-2.0.** Code already released under Apache-2.0 is
   never retroactively relicensed. Adoption, F-Droid distribution, and
   auditability depend on this.
2. **Monetise trust and operations, not code.** Payment buys evidence,
   updates, support, and operation — things a licence copy cannot give.
3. **No silent capability claims.** Every paid tier is defined by what is
   verified and supported, with the same honest-scope labelling the
   product already uses (synthetic vs live, subset named, n stated).

## Proposed tiers

| Tier | Who it is for | Includes | Commercial shape (proposal) |
|---|---|---|---|
| **Community self-hosted (Apache-2.0)** | Individual clinics, developers, evaluators | Full source, offline demo, Docker appliance, community support | $0. No "Sancho Certified" mark. No SLA. |
| **Certified deployment** | Clinic chains / programmes running their own deployment | Everything in Community, plus: TwinSight certificate for their exact provider/model configuration, re-certification on model change, security-update channel, named support | Annual licence per organisation (facility bands); pilot pricing to be validated |
| **Managed Sancho Cloud** | Clinics that want operation handled | Hosted API + store (India region), upgrades, backups, monitoring, certification included | Per facility/month; volume tiers |
| **On-prem enterprise** | Government programmes, large chains, air-gapped sites | Same binaries on customer/LAN infrastructure, offline-first, certification + SLA + security patches | Per facility/year + implementation services |
| **Implementation partners** | Agencies / clinic-IT firms delivering Sancho to clients | Partner training + certification for implementers, deal registration, technical enablement | Partner fee; revenue share on certifications they deliver |

## What certification actually is

A TwinSight gate run against the customer's exact provider/model
configuration produces a signed certificate containing: dataset digests,
suite/baseline versions, model config hash, measured results with subset
and n labelled (synthetic vs live-benchmark), and expiry/re-cert triggers
(model swap, provider change, major suite update). Verification reuses
the existing receipt-verifier pattern (public verifier page; no account
needed). Only deployments holding a current certificate may use the
"Sancho Certified" mark in procurement material.

## Self-hosted vs managed vs on-prem

- **Self-hosted:** customer runs Docker/Cloud Run on their infra. Maximum
  data control; they operate upgrades (certification/update channel
  optional). Default lead offer — matches the offline-first architecture.
- **Managed cloud:** Dirgha operates it; fastest time-to-value; data
  residency in-region under a data-processing agreement.
- **On-prem:** air-gapped/LAN installs for programmes that cannot use
  external cloud; premium licence + services. Offline-first design makes
  this a configuration choice, not a separate codebase.

## Legal next steps (in order)

1. Adopt `CLA.md` (counsel review recommended) so future modules can be
   offered under additional commercial terms without re-contacting
   contributors.
2. Confirm trademark posture for "Sancho" / "Sancho Certified" in India
   (filing check) before using the mark commercially.
3. Publish standard data-processing / DPDP responsibility templates for
   managed and on-prem tiers (counsel review).
4. Validate pricing anchors with ≥2 design-partner pilots before
   publishing a price list.

## What we deliberately do not sell

- Patient data, analytics on patient data, or derived patient datasets.
- "Clinician-ready" or diagnostic claims: Sancho remains an intake and
  record tool; certification attests *deployment and model evidence*,
  never clinical efficacy.
- Exclusivity on the Apache-2.0 core: anyone may always self-host the
  community build without paying us. The paid layers compete on trust,
  currency, and operations.
