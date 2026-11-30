# Requirements Document

## Introduction

The submission package is everything Kiroween 2026 asks for, prepared locally so that Salik only has to review and publish: README, Kiro write-up, demo script, licence, and blog and social drafts. Nothing in this spec publishes anything. Rules come from `FINAL-PLAN.md` section 2.

## Glossary

- **Package**: the files this spec creates or checks.
- **Publish step**: creating the public GitHub repository, deploying the app, uploading the video or submitting on Devpost. Only Salik does these.

## Requirements

### Requirement 1: README

**User Story:** As a judge, I want to understand the project in two minutes, so that I can judge it fairly.

#### Acceptance Criteria

1. THE `README.md` SHALL cover the problem, who it is for, what works today, how to run it in demo mode, an architecture diagram, the safety boundaries and the known limitations.
2. THE `README.md` SHALL say that the project was started for Kiroween 2026 on or after 30 October 2026 and SHALL declare any pre-existing code (none is expected).

### Requirement 2: Kiro write-up

**User Story:** As a judge scoring Technological Implementation, I want to see how deeply Kiro was used, so that I can score it.

#### Acceptance Criteria

1. THE Package SHALL contain `docs/kiro-usage.md`, which answers each prompt the official page lists: Kiro surfaces used, custom agents, hooks, spec-driven development, steering, MCP, property-based testing and powers.
2. THE write-up SHALL include measured credits and minutes per agent model and per WP from `orchestration/TASKS.md`, and at least one example each of a hook blocking an action, a spec task being executed and a property test catching a defect, if one did.
3. THE write-up SHALL state honestly which Kiro features were not used and why.

### Requirement 3: Demo video plan

**User Story:** As Salik, I want a shot list that fits under three minutes, so that recording is quick.

#### Acceptance Criteria

1. THE Package SHALL contain `docs/demo-script.md`: a narration and shot list under 2 minutes 50 seconds that covers the Demo flow, the Kiro story and the problem statement.
2. THE demo script SHALL use only synthetic data and royalty-free or no music, and SHALL include English captions.

### Requirement 4: Licence and notices

**User Story:** As Salik, I want correct licensing, so that the repository is eligible and ready for commercial use.

#### Acceptance Criteria

1. THE repository SHALL contain a `LICENSE` file with the OSI licence Salik chooses (FINAL-PLAN.md section 10).
2. THE repository SHALL contain `THIRD_PARTY_NOTICES.md`, generated from `docs/licences.md`.

### Requirement 5: Eligibility checks

**User Story:** As Salik, I want a script that catches disqualifying mistakes, so that the submission is not rejected on a technicality.

#### Acceptance Criteria

1. THE repository SHALL provide `npm run submission-check`, which fails if `/.kiro` is missing or ignored by git, if there is no `LICENSE`, if any `.env` file is tracked, if a known key pattern appears in tracked files, or if the README lacks the required sections.
2. THE check SHALL print the remaining publish steps for Salik and SHALL NOT perform any of them.

### Requirement 6: Bonus prize drafts

**User Story:** As Salik, I want ready drafts, so that the bonus prizes cost little extra time.

#### Acceptance Criteria

1. THE Package SHALL contain `docs/blog-draft.md`, a build-log article that states it was written for Kiroween 2026.
2. THE Package SHALL contain `docs/social-draft.md`, a post that starts with `#KiroweenHackathon26` and says what Salik likes most about Kiro and how it changed the workflow, in his own voice for him to edit.
