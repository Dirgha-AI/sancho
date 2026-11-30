# Requirements Document

## Introduction

The foundation gives every later spec the same workspace, commands and quality gates. It is an npm-workspaces monorepo that runs on Windows with Node 24 and npm 11, follows `.kiro/steering/tech-stack.md`, and needs no network after `npm install`.

## Glossary

- **Workspace**: the repository root and its npm workspaces `apps/web`, `apps/api` and `packages/core`.
- **Gates**: the commands that must pass before a work package can merge.

## Requirements

### Requirement 1: Workspace layout

**User Story:** As a worker agent, I want one predictable layout, so that every task knows where code belongs.

#### Acceptance Criteria

1. THE Workspace SHALL be an npm-workspaces monorepo containing `apps/web` (React 19.3, Vite 8), `apps/api` (Hono on Node 24) and `packages/core` (a TypeScript library named `@sancho/core`), all with TypeScript `strict` enabled.
2. WHEN `npm install` runs on a clean clone on Windows with Node 24 and npm 11, THE Workspace SHALL install without errors.
3. THE `apps/web` and `apps/api` packages SHALL import shared code only as `@sancho/core`, never through relative paths into another package.
4. THE Workspace SHALL pin exact dependency versions from `FINAL-PLAN.md` section 4 and commit `package-lock.json`.
5. THE web build SHALL target Chrome and Android WebView 111 or later.
6. THE Workspace SHALL NOT add any dependency that needs a GPU.

### Requirement 2: Quality gates

**User Story:** As the orchestrator, I want one command that proves a branch is healthy, so that I can verify work without trusting reports.

#### Acceptance Criteria

1. THE Workspace SHALL provide `npm run typecheck`, `npm run lint` (oxlint), `npm test` (Vitest in every workspace), `npm run build`, `npm run size` and `npm run licences`.
2. THE Workspace SHALL provide `npm run gates`, which runs typecheck, lint, test, build, size and licences in that order and exits non-zero at the first failure.
3. WHEN `npm run size` runs, THE Workspace SHALL print the gzip size of the initial route's JavaScript and CSS and exit non-zero if it exceeds 200 KB, or if any chunk whose name contains `avatar` exceeds 30 KB.
4. THE Gates SHALL pass with the network disabled after `npm install`.
5. THE Workspace SHALL provide `npm run e2e` as a placeholder that exits 0 until spec 11 adds Playwright tests.

### Requirement 3: Licence register

**User Story:** As Salik, I want every dependency's licence recorded, so that the product can be commercialised.

#### Acceptance Criteria

1. THE Workspace SHALL contain `docs/licences.md` with one row per direct dependency: name, exact version, licence and purpose.
2. WHEN `npm run licences` runs, THE Workspace SHALL exit non-zero if a direct dependency of any workspace is missing from `docs/licences.md`, or if its licence is GPL, AGPL, SSPL or non-commercial.

### Requirement 4: Configuration and secrets

**User Story:** As Salik, I want keys kept out of the repository, so that publishing it later is safe.

#### Acceptance Criteria

1. THE Workspace SHALL contain `.env.example` with `DEMO_MODE=true`, an empty `SARVAM_API_KEY=` and `API_PORT=8787`, and no real values.
2. IF `DEMO_MODE` is unset, THEN THE api SHALL behave as if `DEMO_MODE=true`.
3. THE `.gitignore` SHALL exclude `.env` files, build output and `apps/api/.data/`, and SHALL NOT exclude `.kiro/`.

### Requirement 5: Developer experience

**User Story:** As a worker agent or judge, I want to run the app with one command, so that setup costs no time.

#### Acceptance Criteria

1. WHEN `npm run dev` runs, THE Workspace SHALL start the web dev server and the api together, and the web server SHALL proxy `/v1/*` to the api.
2. THE `README.md` SHALL contain a "Run locally" section with the exact install, dev, gates and e2e commands.
