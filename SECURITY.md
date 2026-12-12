# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities **privately**. Do not open a public
issue, pull request, or discussion for a security problem.

- Preferred: GitHub private vulnerability reporting for this repository,
  if enabled.
- Otherwise: email **[OWNER-EMAIL]**.

> Maintainer note (remove before publishing once resolved): replace
> `[OWNER-EMAIL]` with a monitored disclosure address, and delete or keep
> the private-reporting bullet according to whether that feature is enabled.

In your report, please include:

- what the problem is and where it lives (file, route, component, or commit);
- steps to reproduce — using **synthetic data only**;
- the impact you believe it has.

Never include real credentials, real personal or health information, or data
from a real person in a security report. If your reproduction accidentally
involved such material, say so in general terms and stop there.

## Scope

In scope:

- Code shipped in this repository, and vulnerabilities in how it handles
  input, authentication, authorisation, or stored data.
- A **real** credential, token, or signing key exposed in this repository or
  its history. Treat anything once published as compromised: rotate first,
  then report.

Out of scope / by design:

- **Demo keys are synthetic.** Keys, tokens, and accounts used by the demo
  and test fixtures are fake placeholders created for demonstration. Their
  exposure is expected and is not a vulnerability.
- Reports against third-party services, dependencies with no path to
  exploitable impact in this code, or pure style/hardening opinions with no
  demonstrated exploit path. (Dependency vulnerabilities that do affect this
  code are welcome.)
- Social engineering of the maintainer, and physical attacks.

## Supported versions

This project is pre-1.0. There is a single supported line:

| Version | Supported for security fixes |
|---|---|
| Latest release on `main` (pre-1.0) | Yes — fixes land here |
| Older pre-1.0 tags and prereleases | No — upgrade to the latest |
| Unmerged branches, forks, and local modifications | No |

Once a 1.0 release exists, this table will be updated to state which major
versions receive fixes.

## How reports are handled

- Maintenance is solo and best-effort; there is **no published response-time
  SLA**. Reports are acknowledged and triaged as quickly as maintainer time
  allows, and security fixes are prioritised over feature work.
- Please give the maintainer a reasonable opportunity to publish a fix
  before disclosing details publicly, and do not use access gained through a
  vulnerability to reach anything beyond what your reproduction needs.
- If a report is valid, the fix ships in the latest line above, with credit
  to the reporter in the changelog/release notes if they wish.
