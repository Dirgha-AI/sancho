# Privacy, consent and compliance pack (DPDP + HIPAA safeguard mapping)

> **Status: engineering draft for legal review, not legal advice and not a
> certification.** The legal-review checklist at the end is an owner item.
> Nothing in this repository claims DPDP compliance, HIPAA compliance, or SOC 2 compliance, and no ISO 27001 certification or any other certification or audit outcome.

This document describes the SA6 surface: a standalone DPDP-style notice,
consent history and export, the decline/withdraw/expiry matrix, the retention
policy surface, and a HIPAA safeguard mapping with a breach runbook stub.
The notice is bundled in the web app and works offline at `/privacy`.

## 1. Standalone notice

The notice lives in [`apps/web/src/consent/notice.ts`](../apps/web/src/consent/notice.ts)
and renders at `/privacy` via
[`PrivacyNoticeView.tsx`](../apps/web/src/consent/PrivacyNoticeView.tsx).

- **Version:** `dpdp-notice-v1`, effective date `2026-12-19`. A consent record's
  `textVersion` carries the notice version current when the choice was made.
- **Snapshot:** `createNoticeSnapshot()` freezes the notice version, effective
  date, requested/shown language, content and capture time, and stores a
  BLAKE3 digest over the canonical snapshot. `verifyNoticeSnapshot()` recomputes
  the digest; a tampered saved copy is rejected by `readStoredNoticeSnapshot()`.
  The latest snapshot is kept locally under `vc.notice.snapshot.v1`.
- **Offline:** the notice content is imported statically. The notice screen
  performs no network fetch, so it stays readable offline (subject to the PWA
  shell already being cached by the service worker).
- **Itemised data and purposes:** each data category lists the purposes it is
  used for and, where applicable, the retention class. Purposes are care
  delivery, safety checks, clinic-computer processing, appointments and
  reminders, signed records/audit, and optional research.
- **Rights:** access/copy, correction, erasure, withdrawal, grievance and
  nomination. Each right names where to act on it.
- **Withdrawal:** turning a permission off uses the same one tap as turning it
  on, on the Permissions screen and in the notice's "Withdraw permission"
  section. Withdrawal records the time, language and notice version and stops
  future cloud processing; it does not undo processing already done.
- **Grievance and DPO:** the notice shows the Data Protection Officer and
  Grievance Officer role, a `mailto:` contact link, a response target and an
  explicit owner-set placeholder label. The placeholder address
  (`privacy@sancho.example`) must be replaced by the owner before go-live.
- **Eighth Schedule languages:** all 22 languages in the Eighth Schedule are
  offered in the notice language picker. Only the English engineering draft
  exists today; selecting another language shows the English draft and says
  plainly that a reviewed translation is pending. Machine-drafted translations
  are not presented as reviewed legal text.
- **Children and guardians:** the notice states that a parent, guardian or
  legally authorised person should consent for a child or a person who cannot
  decide, and that verifiable guardian consent and the minor-to-adult handover
  are subject to owner/legal review.

## 2. Consent history, export and status matrix

[`apps/web/src/consent/history.ts`](../apps/web/src/consent/history.ts)
implements the fail-closed status matrix and export:

| Stored record state | Status | Usable |
|---|---|---|
| granted, inside window | `granted` | yes |
| granted then declined | `declined` | no |
| `withdrawnAtISO` present (even before that instant) | `withdrawn` | no |
| `at >= expiresAtISO` | `expired` | no |
| `recordedAtISO > at` | `not_yet_granted` | no |
| malformed record, timestamp, or wrong kind | `invalid` | no |

- `consentMatrix()` evaluates every declared capability at one instant; the
  latest record per capability wins.
- `consentHistory()` returns every stored record chronologically with its
  evaluated status.
- `buildConsentHistoryExport()` / `serializeConsentHistoryExport()` export only
  allowlisted permission metadata plus the current notice snapshot. Extra
  properties attached to a consent row (for example a name, phone number or
  transcript) are dropped. Malformed rows are omitted rather than exported.
- Consent audit lines in
  [`consentAudit.ts`](../apps/web/src/consent/consentAudit.ts) project a fixed
  allowlist (event, kind, granted, language, notice version, time) and never
  carry transcripts or identifiers. The API structured logger likewise drops
  any non-allowlisted field; see the logger tests.

## 3. Retention policy surface

The `/privacy` notice renders the retention table from
[`retentionPolicy.ts`](../apps/web/src/consent/retention/retentionPolicy.ts)
(`retention-v1-proposed`). Windows are owner-set proposals, not legal promises:

| Data class | Proposed window | Purpose | Legal-basis label |
|---|---|---|---|
| intake text | 365 days | care delivery | consent |
| transcript | 365 days | care delivery | consent |
| audio | 30 days | care delivery | consent |
| evidence map | 365 days | safety review | care relationship |
| receipt | 2555 days | audit | legal obligation |

The clinic owner and legal reviewer must confirm every window against the
clinic's policy and applicable law before go-live.

## 4. HIPAA safeguard mapping

This is a mapping aid for a clinic or covered entity assessing Sancho under the
current HIPAA Security Rule text (2013). Proposed rule changes are not relied
on here. Status is honest about what the repository ships versus what the
deploying clinic must configure and evidence.

| HIPAA safeguard area | Sancho mechanism / evidence | Status and gap |
|---|---|---|
| Administrative — security management process, risk analysis | Synthetic-data test suite, fail-closed consent/guardrail tests, documented known limits in this file and `docs/TESTING.md` | **Partial:** clinic must run and sign its own risk analysis; no certification claim |
| Administrative — workforce training and sanctions | Role model and role-gated surfaces (`TenantRole`, regulator/developer gating) | **Owner item:** clinic policy, training records and sanctions are outside the app |
| Administrative — contingency plan, backup, disaster recovery | Backup/restore and deletion-continuity docs in `docs/ops/backup.md`; optional age-encrypted backups | **Partial:** clinic must set keys, test restore and record results |
| Administrative — evaluation | Regression gates, tamper-evident audit ledger tests, signed receipt verifier | **Partial:** periodic independent evaluation is an owner item |
| Physical — device and workstation controls | Encrypted local store on device, shared-device handover work tracked separately, `allowBackup=false` in Android manifest | **Partial:** physical device custody, screen locks and clinic workstation policy are owner items |
| Physical — device and media disposal | Delete-all on device, server deletion register with tombstones and certificates | **Partial:** clinic must evidence disposal of backups and exported media |
| Technical — access control | OIDC/JWKS or HS256 auth, seven roles, subject binding, consent checks before cloud calls | **Partial:** live identity provider, MFA/step-up and session expiry are separate open work |
| Technical — audit controls | Per-tenant hash-chained audit ledger, event-sourced case ledger, signed approval receipts | **Partial:** durable WORM/Postgres audit storage is open work; clinic must retain and review logs |
| Technical — integrity | Ed25519 signed receipts with offline verifier, hash-chained audit entries, sealed on-device store | **Shipped in prototype form:** keys must be provisioned and pinned by the owner |
| Technical — person or entity authentication | OIDC/JWKS and JWT middleware, demo-mode separation | **Partial:** live IdP configuration is an owner item |
| Technical — transmission security | TLS terminated by the deployment; no cleartext traffic on Android; CSP and security headers | **Owner item:** clinic must provision certificates, enforce TLS and verify provider transport |
| Technical — encryption at rest (addressable) | Sealed local store; CMEK primitive with local key-file provider; optional age-encrypted backups | **Partial:** live CMEK/KMS wiring and key custody are owner items; SQLite/live store posture must be verified |
| Organizational — business associate agreements | No BAA is signed or bundled by this repository | **Owner item:** covered entities and their providers must execute BAAs; provider DPAs/cloud consent are owner items |
| Policies and procedures — documentation and retention | This document, the notice snapshot versioning, retention policy table and deletion register | **Owner item:** clinic must adopt, review and retain its own policies |

## 5. Breach response

The operational stub is in
[`docs/ops/breach-runbook.md`](ops/breach-runbook.md). It covers detection,
triage, containment, assessment, notification decisions and post-incident
review. Notification duties and timelines depend on the applicable law and
contracts and must be confirmed by the owner/legal reviewer.

## 6. Legal-review checklist (owner item — not completed)

- [ ] Legal review of the standalone notice wording, itemised data/purposes and
      rights descriptions.
- [ ] Replace the placeholder DPO/grievance name, e-mail and address with the
      registered contact; confirm the response target.
- [ ] Review the Eighth Schedule language list and commission reviewed
      translations (legal and native-language review); remove the English
      fallback claim only when reviewed copy exists.
- [ ] Confirm retention windows and legal-basis labels in the retention policy
      and notice.
- [ ] Confirm the breach notification matrix, timelines and regulator contacts.
- [ ] Confirm children's/guardian consent process and minor-to-adult handover.
- [ ] Confirm whether a Consent Manager integration is required for the
      deployment and, if so, complete that separate work.
- [ ] Confirm cloud provider DPAs, cross-border transfer posture and explicit
      cloud consent wording.
- [ ] Execute business associate agreements (BAA) where HIPAA applies.
- [ ] Review accessibility of the notice (screen reader, keyboard, 200% zoom,
      reduced motion, RTL/Indic rendering).
- [ ] Approve this document as the clinic's policy evidence; no certification
      claim is made until an independent assessment says so.
