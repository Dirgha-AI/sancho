# Implementation Plan: 01-foundation

Work package WP01 (vc-chore). Read `design.md` first. Commit after each top-level task with the prefix `WP01 <task number>:`, for example `WP01 1: root workspace and pins`. A licence row goes in the same commit as the dependency it covers. Property sub-tasks marked `*` are optional. Run them when fast-check is installed.

- [x] 1. root workspace and pins
  - [x] 1.1 Create root `package.json` with `"private": true`, `"type": "module"`, `workspaces` set to `packages/core`, `apps/api` and `apps/web`, and `engines` set to node `>=24 <25` and npm `>=11`. Create `.npmrc` with `save-exact=true`. Create `tsconfig.base.json` with `strict`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax`.
    - _Requirements: 1.1, 1.4_
  - [x] 1.2 Install root devDependencies with `npm install -D --save-exact`: typescript 7.0.2, vitest 5.1.0, oxlint 1.94.0, fast-check 4.10.2 and @types/node at the newest 24.x. Run `npm install` and commit `package-lock.json`. Add no package that needs a GPU.
    - _Requirements: 1.2, 1.4, 1.6_
  - [x] 1.3 Create `docs/licences.md` with the table header from `design.md` and one row per root devDependency. Record each pin that is not in FINAL-PLAN section 4 in your report.
    - _Requirements: 3.1_

- [x] 2. `packages/core`
  - [x] 2.1 Create `packages/core/package.json`: name `@sancho/core`, `"type": "module"`, and `exports` with `source` before `default` (design D1). Create `tsconfig.json` with `composite`, `module` NodeNext and `customConditions: ["source"]`. Create `tsconfig.build.json` that emits `dist/`.
    - _Requirements: 1.1, 1.3_
  - [x] 2.2 Create `src/index.ts` exporting `CORE_PACKAGE_NAME`. Create `test/index.test.ts`. Add scripts `typecheck` (`tsc --noEmit -p tsconfig.json`), `test` (`vitest run`) and `build` (`tsc -p tsconfig.build.json`).
    - _Requirements: 1.1, 2.1_

- [x] 3. `apps/api`
  - [x] 3.1 Create `src/config.ts` with `loadConfig`, `ConfigError` and `loadDotEnv` as in `design.md`. Create `test/config.test.ts` with synthetic env objects only. Cover unset, empty and invalid values.
    - _Requirements: 4.1, 4.2_
  - [x] 3.2 Create `src/app.ts` (`createApp` with `GET /v1/health`) and `src/server.ts`. The server loads the root `.env` through `loadDotEnv`, listens on `127.0.0.1` and uses `API_PORT`. Create `test/health.test.ts` that calls `app.request('/v1/health')`.
    - _Requirements: 1.1, 5.1_
  - [x] 3.3 Create `apps/api/package.json` with `hono` 4.13.19 and `@hono/node-server` 2.1.9 as dependencies. Add scripts `typecheck`, `test` and `build` (`tsc -b tsconfig.build.json`). Create tsconfig files with a project reference to `packages/core`. Add licence rows and commit `WP01 3`.
    - _Requirements: 1.1, 1.4, 3.1_
  - [x]* 3.4 Write fast-check tests in `test/config.property.test.ts` for properties 1, 2 and 3.
    - _Requirements: 4.1, 4.2_

- [x] 4. `apps/web`
  - [x] 4.1 Create `apps/web/package.json` with `react` and `react-dom` 19.3.1 as dependencies. Add devDependencies `vite` 8.3.8, `@vitejs/plugin-react` 6.3.0, and `@types/react` and `@types/react-dom` at the newest 19.x. Create `tsconfig.json` with `moduleResolution` bundler, `jsx` react-jsx, `customConditions: ["source"]` and types `vite/client`. Add licence rows.
    - _Requirements: 1.1, 1.4, 3.1_
  - [x] 4.2 Create `index.html` (`<html lang="en" dir="ltr">`), `src/main.tsx` and `src/App.tsx`. `App` renders one `<h1>Sancho</h1>` inside `<main>`. Create `vite.config.ts` as in `design.md`: `chrome111` target, `manifest: true`, `API_` env loading, `source` condition, port 5173 with `strictPort`, and a `/v1` proxy.
    - _Requirements: 1.3, 1.5, 5.1_
  - [x] 4.3 Create `src/App.test.tsx` that renders `App` with `renderToStaticMarkup` and checks for the heading. Add scripts `typecheck`, `test` and `build` (`vite build`).
    - _Requirements: 2.1_
  - [x] 4.4 Run `npm run build -w apps/web` and confirm that `apps/web/dist/.vite/manifest.json` exists. If it does not, stop and report `blocked`, because `size.mjs` depends on it. Commit `WP01 4`.
    - _Requirements: 2.3_

- [x] 5. environment, ignore rules and lint
  - [x] 5.1 Create `.env.example` with exactly `DEMO_MODE=true`, `SARVAM_API_KEY=` and `API_PORT=8787`. Check `.gitignore` against R4.3. Change it only if a rule is missing. Create `.oxlintrc.json` that excludes `dist` and `node_modules`. Add the root `lint` script `oxlint .`.
    - _Requirements: 2.1, 4.1, 4.3_
  - [x] 5.2 Create `scripts/lib/boundaries.mjs` (`findBoundaryViolations`) and `scripts/test/boundaries.test.mjs`. The test scans the real `apps/web/src` and `apps/api/src` and expects zero violations.
    - _Requirements: 1.3_
  - [x]* 5.3 Write a fast-check test for property 7.
    - _Requirements: 1.3_

- [x] 6. gate scripts and root commands
  - [x] 6.1 Create `scripts/lib/gates.mjs` and `scripts/gates.mjs`. Create a root `vitest.config.mjs` that includes only `scripts/test/**/*.test.mjs`. Add root scripts `typecheck`, `lint`, `test`, `build` (core, then api, then web), `size`, `licences` and `gates`. Add a fake-runner test in `scripts/test/gates.test.mjs`.
    - _Requirements: 2.1, 2.2_
  - [x] 6.2 Create `scripts/lib/size.mjs` and `scripts/size.mjs`. The CLI reads `apps/web/dist/.vite/manifest.json`, prints gzip KiB for each initial-route file, and exits non-zero on a problem. Test with a synthetic manifest in `scripts/test/size.test.mjs`.
    - _Requirements: 2.3_
  - [x] 6.3 Create `scripts/lib/licences.mjs` and `scripts/licences.mjs`. The CLI reads `dependencies` and `devDependencies` from the root and each workspace, compares them with `docs/licences.md` and the installed packages, and checks exact pins. Test with synthetic input in `scripts/test/licences.test.mjs`.
    - _Requirements: 1.4, 3.2_
  - [x] 6.4 Create `scripts/e2e.mjs`. It prints that e2e tests start in spec 11 and exits 0.
    - _Requirements: 2.5_
  - [x]* 6.5 Write fast-check tests for properties 4, 5 and 6.
    - _Requirements: 2.2, 2.3, 3.2_
  - [x] 6.6 Run `npm run gates` and commit `WP01 6`.
    - _Requirements: 2.2_

- [x] 7. dev loop and README
  - [x] 7.1 Create `scripts/dev.mjs`. It builds the api once with `tsc -b`, then starts `tsc -b --watch`, `node --watch apps/api/dist/server.js` and `npm run dev -w apps/web`. It stops all children when one exits or on Ctrl+C.
    - _Requirements: 5.1_
  - [x] 7.2 Create `README.md` with a "Run locally" section. It lists `npm install`, `copy .env.example .env`, `npm run dev`, `npm run gates` and `npm run e2e`. Explain that `.env` is optional because demo mode is the default.
    - _Requirements: 5.2_
  - [x] 7.3 Commit `WP01 7`.

- [x] 8. verification
  - [x] 8.1 Run `npm ci`, then `npm run gates`, and record both results in the report. The orchestrator repeats this on a clean clone with the network off.
    - _Requirements: 1.2, 2.2, 2.4_
  - [x] 8.2 Do not run `npm run dev`; it never exits and would hang a headless run. Instead add `scripts/test/dev-proxy.test.mjs`, which checks that `vite.config.ts` proxies `/v1` to `API_PORT` and that `createApp().request('/v1/health')` returns 200. The orchestrator checks the live servers by hand.
    - _Requirements: 5.1_
  - [x] 8.3 Run `git check-ignore .env` and confirm it matches. Run `git check-ignore .kiro/specs` and confirm it prints nothing. Commit `WP01 8` only if files changed.
    - _Requirements: 4.3_
