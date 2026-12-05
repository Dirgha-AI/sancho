# Repository plan

Status: 5 December 2026. Today this is one private monorepo. The split below is the target shape, not a set of repos that exist. Creating any public repository or changing visibility needs Salik's explicit approval — `factory/POLICY.md` and the captain brief both forbid it on the captain's initiative.

## 1. Target layout

| Repository | Contains | Licence | Audience |
| :--- | :--- | :--- | :--- |
| **`sancho`** | API, core contracts, red-flag engine, governance client, receipt verifier, deploy manifests for one site | Apache-2.0 | clinics, integrators, auditors |
| **`sancho-apps`** | patient PWA, clinician console, admin/ops console, i18n catalogs, Android shell | Apache-2.0 | clinics, designers, translators |
| **`sancho-fhir`** | FHIR R4 profiles, bundle builder, OpenMRS/Bahmni/Medplum adapters, validator harness, ABDM mapping | Apache-2.0 | EMR vendors, health-system IT |
| **`sancho-telehealth`** | LiveKit deployment, agent, speech service, Pipecat telephony lane, recording-consent flow | Apache-2.0 | telehealth operators |
| **`sancho-cloud`** (private) | fleet control, ABDM credential brokerage, billing, entitlements, SRE tooling | proprietary | us only |
| **`sancho-certification`** (public) | conformance suite, certification criteria, reference results | Apache-2.0 | anyone who wants to verify a claim |

Do not create five repos on day one. A monorepo is correct while the boundary is still moving. Split when a repo has an external consumer who would otherwise vendor it: `sancho-fhir` first (EMR partners), `sancho-telehealth` second (telehealth operators). Splitting early costs CI and versioning for no adoption.

## 2. What is open, what stays private

**Open by default:** everything needed to run one clinic offline, verify a receipt, export FHIR, and audit what happened. That is the product promise and the reason a hospital's legal team says yes.

**Private, and never on the critical path:**
- managed multi-site operations and fleet telemetry;
- ABDM credential brokerage and gateway operations (credentials are not code);
- billing, subscriptions and entitlement enforcement;
- security operations, on-call runbooks, incident post-mortems containing customer detail;
- customer data, contracts, DPAs, penetration-test reports;
- certification programme operations and auditor tooling.

**Never private:** the receipt verifier, the conformance suite, the red-flag rules, or the safety invariants. A safety control behind a paywall is a liability, not a moat.

## 3. How Dirgha is consumed, not forked

Sancho depends on Dirgha at a versioned boundary:

| Surface | How Sancho uses it | Rule |
| :--- | :--- | :--- |
| Policy evaluation | HTTP/JSON call at the tool boundary | pin the Dirgha version; a policy change is a reviewed upgrade |
| Receipt format | `packages/governance` implements the published seven-field receipt and verifier | when Dirgha ships a client package, adopt it and delete the local crypto code |
| Ledger | append decision digests, never clinical content | verify the ledger head independently |
| Host execution | sandboxed tool calls where a tool needs isolation | no Sancho-specific fork of the runner |

No fork, no vendored copy, no private patch. If Dirgha lacks something, the answer is an upstream issue or an adapter in Sancho — not a divergent copy. `packages/governance` is the one place where this rule is currently bent: it reimplements the receipt format because no published TypeScript client existed at the time. That is a tracked debt, not a permanent choice. Record the Dirgha commit or release in `NOTICE`.

## 4. Release and supply chain

Every public repo follows `factory/DOCS-STANDARD.md`:

- **Exact pins and a lockfile.** `npm ci`, `--ignore-scripts`, no postinstall by default.
- **SBOM per release.** `npm sbom --package-lock-only`, CycloneDX, attached to the release.
- **Checksums and provenance.** Signed artifacts where the registry supports it.
- **CVE gate.** OSV/Trivy blocks high and critical before merge; an exception is recorded, never ignored.
- **Digest-pinned images.** LiveKit, Postgres, Redis and the app image by `@sha256:`, never `latest`.
- **`NOTICE` and `THIRD_PARTY_NOTICES.md`** updated in the same change that adds a dependency. `npm run licences` and `npm run notices` are the enforcement.
- **No generated media, no keys, no patient data** in git history. Fixtures are synthetic and labelled.

Versioning: SemVer, tag equals package version. A release note is derived from `CHANGELOG.md`; a version never appears in marketing copy. The release checklist in `RELEASING.md` blocks a tag on a red gate.

## 5. Branch policy

| Branch | Purpose | Who writes |
| :--- | :--- | :--- |
| `sancho/main` | the captain's integration line | captain, one writer at a time |
| `feat/*` | one milestone or one worker | one worker per worktree |
| `release/*` | cut and verified, never developed on | release owner |

One writer per worktree is not etiquette; it is how two agents avoid overwriting each other. A worker that finds its worktree occupied creates a new worktree from the same commit rather than editing in place. The O36 finale work is the current example: `sancho/main` was cut from its base commit and the finale line stays untouched.

## 6. What must be true before a repo goes public

1. `LICENSE` and `NOTICE` present; no dependency without a register row.
2. `README.md` free of versions, test counts and customer claims (link to GitHub Releases instead).
3. `SECURITY.md` with a private disclosure route.
4. No secrets, no real patient data, no generated media in history — checked with a secret scanner, not by eye.
5. CI green on a clean clone, not only on a developer machine.
6. The public tree runs with no `.env` and no keys.
7. Salik's explicit approval, recorded as a gate, for this specific repository.

Items 1–6 are engineering. Item 7 is not, and no agent may skip it.
