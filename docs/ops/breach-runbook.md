# Personal-data breach response runbook (stub)

> **Status: stub for owner and legal completion.** This is not legal advice and
> does not claim compliance with DPDP, HIPAA or any other regime. Timelines,
> recipients and regulator contacts below must be confirmed by the owner/legal
> reviewer against the applicable law and contracts before go-live.

Related: [privacy and compliance pack](../COMPLIANCE.md).

## 1. Roles to assign (owner item)

| Role | Responsibility | Owner-assigned person |
|---|---|---|
| Incident lead | Declares an incident, runs the log, coordinates decisions | `[OWNER-SET]` |
| Privacy / DPO owner | Assesses personal-data impact and notification duties | `[OWNER-SET]` |
| Clinical safety owner | Assesses patient-safety impact and clinical communication | `[OWNER-SET]` |
| Engineering on-call | Contains the issue, preserves evidence, fixes root cause | `[OWNER-SET]` |
| Communications / legal | Approves external wording and regulator filings | `[OWNER-SET]` |

## 2. Detection and intake

1. Record the report time, reporter and a short description **without patient
   identifiers** in the incident log.
2. Classify the initial signal: suspected unauthorised access, lost device,
   misdirected message/export, provider incident, key/secret exposure, or
   availability event.
3. Open an incident id and start a timeline. Keep PHI out of chat, issue
   trackers and structured logs; use the privacy-safe logger allowlist.

## 3. Triage and containment (first hour target — owner to confirm)

1. Confirm whether personal data or credentials may be involved and which
   systems/tenants are affected.
2. Contain: revoke exposed credentials or sessions, disable affected
   integrations, isolate the device/account, and preserve logs and audit
   records. Do not delete evidence.
3. Preserve integrity evidence: hash-chained audit ledger entries, signed
   receipts, deletion register entries and deployment logs.
4. Notify the incident lead and privacy/DPO owner. Escalate to the clinical
   safety owner if patient care may be affected.

## 4. Assessment

1. Determine data categories, approximate number of data principals, likely
   harm and whether the data was encrypted or otherwise unreadable.
2. Check contractual duties (provider DPAs, BAAs where applicable) and
   applicable statutory duties (for example DPDP breach notification and HIPAA
   breach notification where applicable).
3. Record the decision and rationale, including a decision **not** to notify.

## 5. Notification (owner/legal to fill exact recipients and timelines)

| Audience | Decision owner | Deadline / trigger (owner/legal to confirm) | Status |
|---|---|---|---|
| Data principals affected | Privacy / DPO owner | `[OWNER-SET]` | `[ ]` |
| Data Protection Board / regulator | Privacy / DPO owner | `[OWNER-SET]` | `[ ]` |
| Covered entity / business associate contact | Incident lead | `[OWNER-SET]` | `[ ]` |
| Clinic leadership and clinical safety | Incident lead | `[OWNER-SET]` | `[ ]` |

Notification drafts must be reviewed by legal before sending and must not
include unnecessary patient data.

## 6. Recovery and closure

1. Apply the fix, rotate keys/secrets, and verify with targeted tests.
2. Confirm monitoring is clean and no residual exposure remains.
3. Complete the incident record with decisions, evidence references and
   corrective actions; store it according to clinic policy.

## 7. Post-incident review

- Root cause and contributing factors.
- Whether detection, containment and notification met the clinic's targets.
- Test and documentation updates, including notice/runbook version changes.
- Tabletop exercise date and attendees (owner item).
