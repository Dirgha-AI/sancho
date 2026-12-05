# ABDM correction — from sancho-abdm-research (audited 2026-12-05)

Source: `workspace/research/sancho-abdm/ABDM-SPEC.md` (1,437 validator checks PASS).

Two corrections to anything written before today in Sancho docs:

1. **Milestone ladder is M1–M4 (+ P1–P4 for PHR apps), not M1–M3.**
   M1 identity → M2 HIP (share records) → M3 HIU (fetch with consent) → M4 registry.
   M2 cannot be tested without an HFR facility ID, which needs a person holding an
   HPR role 2/3 facility-manager ID. Plan clinic onboarding around that human step.

2. **Our receipt must not touch the consent artefact.**
   The artefact is the patient's permission and carries its own signature.
   The Dirgha receipt records the clinic-side action taken *under* it, bound by
   artefact id + digest only. Never re-sign, re-wrap, or co-sign the artefact.

Honest unknowns (do not estimate): sandbox/testing/WASA/certification fees,
whether India-only hosting is required, the legal vehicle for a non-Indian
entity. ABDM callback-token verification keys are not published — no product
may claim cryptographic callback verification from public material today.

Proposed integration: `@nirmitee/abdm-sdk-node` v1.0.0 (MIT) behind an adapter;
the two named Fidelius implementations declare no licence — do not copy them;
implement Fidelius from the published scheme with test vectors.
