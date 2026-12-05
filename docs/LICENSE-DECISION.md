# Licence decision

Status: **accepted for the core, with the certification mark deferred**, 5 December 2026. Salik approved the Apache-2.0 core on the wire the same day: "Apache is fine, we'll make certification mark filing and so on when funding comes." The repository therefore stays Apache-2.0; the certification mark and its filing wait for funding, and the criteria below remain the plan.

## Decision

**Keep the core Apache-2.0. Publish an open-core product whose single-clinic edition is genuinely complete. Protect the business with a trademark and a certification mark, not with a licence restriction.**

Three parts, one decision:

1. **`sancho`, `sancho-apps`, `sancho-fhir`, `sancho-telehealth` are Apache-2.0.** A clinic can run, audit, modify and redistribute the software without asking us.
2. **A private control plane** carries what only we can operate: managed ABDM credential brokerage, multi-site fleet management, billing, security operations, and the certification programme. It is optional for a single clinic.
3. **A certification mark, "Sancho Certified"**, with published criteria and a public conformance suite. The mark is the quality promise; the copyright licence is not.

## Why Apache-2.0

The buyer is a hospital, a district health programme or an NGO. Their procurement process asks three questions: can we audit it, can we run it after you disappear, and can we combine it with what we already run. Apache-2.0 answers all three. It is also compatible with the ecosystem we must integrate: OpenMRS and Bahmni are MPL-2.0, OpenSRP is Apache-2.0, DHIS2 is BSD-3-Clause, and the FHIR tooling is Apache-2.0.

Apache-2.0 also carries an explicit patent grant, which matters more in medical software than in most categories: a patent ambush after a hospital has deployed is a catastrophic outcome for them and for us.

## The resale objection, answered honestly

Yes: Apache-2.0 lets a competitor take the code, host it, and sell it. That is not a loophole; it is the definition of an open-source licence, and every alternative that closes it stops being open source.

The question is not "can they copy the code" but "what can they not copy". They cannot copy:

- **The certification mark.** A reseller can ship the code; it cannot claim "Sancho Certified" without passing the published suite and the audit. Trademark law is enforceable in a way that a field-of-use restriction is not.
- **Clinical evidence and phrase-pack sign-off.** A competitor's fork with an unreviewed Hindi red-flag pack is a liability, and the mark makes that visible.
- **Operated trust.** ABDM entity registration, DPAs, incident response, a support rota and an insurance policy are operations, not files.
- **The brand and the reference deployments.** In healthcare, "who else runs this" is the purchase criterion.

A competitor that resells uncertified code competes on price against a product whose entire pitch is provability. That is a fight they lose in the second meeting, when the compliance officer asks for the audit.

## Alternatives considered

| Option | Why it is tempting | Why we reject it |
| :--- | :--- | :--- |
| **BSL / SSPL / "source-available"** | stops a hyperscaler reselling | not OSI-approved; banned by `factory/POLICY.md`; hospital legal teams treat it as proprietary with extra steps |
| **AGPL-3.0 core** | forces a network reseller to publish changes | hospital IT rejects AGPL on sight; it also blocks distribution inside appliances and some partner stacks; the differentiator is not the code |
| **AGPL + commercial dual licence** | the classic infra-company model | the buyer is conservative and the value is certification, not licence relief; dual licensing adds sales friction for a benefit few clinics will pay for |
| **Field-of-use restriction** ("not for commercial EHR vendors") | directly targets the reseller fear | violates the Open Source Definition (no discrimination against fields of endeavour); unenforceable in practice; instantly disqualifies us from public procurement that requires an OSI licence |
| **Closed core, open SDK** | maximum control | kills the auditability promise, the university/lab collaboration, and the grant narrative; also invites a fork of the SDK into a competing core |
| **Delayed open source** (open after N years) | revenue head start | same procurement problem as BSL; the clock is a distraction |

## The open-core boundary, and the test for it

The boundary must pass one test: **a single clinic with no commercial relationship with us can run the complete clinical workflow offline, verify every receipt, and leave with its data.** If that is false, the open product is a demo and the community will fork it.

| Open (Apache-2.0) | Private (proprietary) |
| :--- | :--- |
| PWA, clinician console, admin console | managed multi-site fleet control |
| API, core contracts, red-flag engine | hosted ABDM credential brokerage and gateway operations |
| governance client, receipt verifier | billing, subscriptions, entitlement service |
| FHIR profiles, adapters, import tests | security operations, on-call, incident response |
| offline store and sync engine | certification programme operations and audit tooling |
| deployment manifests for a single site | customer data of any kind |

Rules that keep the boundary honest:

- The private plane may not hold a capability the open product needs to be safe. Safety is never the upsell.
- No open file may import a private package. CI enforces the dependency direction.
- A feature that starts private and becomes essential moves open; the reverse is a breach of trust.

## Trademark and certification

- **Word mark and logo:** "Sancho" and the Sancho mark, owned by the company. Forks must rename (already required by `factory/POLICY.md` §"Branding and forks"). Nominal, descriptive use ("a fork of Sancho") is permitted.
- **Certification mark:** "Sancho Certified". Published criteria, at minimum:
  1. red-flag routing is deterministic and passes the published phrase-pack suite;
  2. a patient-facing instruction cannot be produced without a server-verified clinician approval;
  3. every approval emits a receipt that verifies offline with the published verifier;
  4. no PHI in URLs, logs or error strings, checked by the published test;
  5. a documented retention and erasure path, exercised in the audit.
- **Conformance suite:** open source, runnable without our service. A certification nobody can self-test is a paywall, not a standard.
- **Fee and audit:** annual, scoped, and priced for a clinic, not only for an enterprise. The mark is only worth something if a small clinic can afford to earn it.

## Contribution and compatibility

- **Inbound licence:** Apache-2.0, inbound = outbound. Use a DCO sign-off, not a broad CLA that permits proprietary relicensing. The promise "your contribution stays open" is worth more than the optionality a CLA buys.
- **Dependency compatibility:** Apache-2.0 core may include MIT/BSD/ISC and MPL-2.0 files with file-level disclosure. No GPL/AGPL in shipped code. Cal.com stays an unmodified hosted service under a DPA; it is never vendored.
- **Security reports:** private disclosure, coordinated fix, credit. A public issue tracker is not the place for a patient-safety defect.

## What would change this decision

- An acquisition or a contract that requires a proprietary licence for a specific module. Answer: license that module separately, do not relicense the core.
- A regulator or public buyer requiring source escrow. Answer: escrow the source; do not change the licence.
- A partner whose own licence is GPL-incompatible. Answer: integrate over a process boundary; do not relicense.
- Evidence that a reseller is using the code to make false safety claims. Answer: enforce the mark and publish the conformance results; do not close the source after the fact. A retroactive licence change destroys the trust that made adoption possible.

## Consequences

This decision costs us the ability to stop a competitor from copying the code, and buys us the only distribution a clinical product can have: a hospital's legal team saying yes. It commits us to funding certification and operations, because those are now the moat. And it commits us to keeping the single-clinic product complete, which is the discipline that prevents open-core from becoming open-washing.

Record the decision here when taken:

- Decided by: Salik Shah (founder)
- Date: 2026-12-05
- Scope: Apache-2.0 core confirmed. Certification-mark filing (application, conformance-suite publication and audit process) is deferred until funding is secured; until then no deployment may be marketed as "Sancho Certified", and no certification claim of any kind may be made. Inbound contributions under DCO, inbound = outbound, per the recommendation above.
