# Design: 01-foundation

## Overview

S01 creates the empty monorepo that every later spec builds in. It sets up npm workspaces, exact dependency pins, the gate commands, the licence register, environment rules and the local dev loop. It has no product behaviour. Its runtime content is one `GET /v1/health` route, one exported constant from `@sancho/core`, and an app shell with one heading. S01 depends on no other spec.

Inputs: `requirements.md` (R1 to R5), `FINAL-PLAN.md` section 4, `.kiro/steering/tech-stack.md`, and the WP01 allowed paths in `orchestration/TASKS.md`.

## Architecture

```mermaid
flowchart LR
  subgraph Root[Repository root]
    CFG[package.json, .npmrc, tsconfig.base.json, .oxlintrc.json]
    SCR[scripts: gates, size, licences, boundaries, dev, e2e]
  end
  WEB[apps/web: React 19.3 app built by Vite 8]
  API[apps/api: Hono on Node 24, loopback only]
  CORE[packages/core: @sancho/core]
  LIC[docs/licences.md]
  WEB -- imports --> CORE
  API -- imports --> CORE
  WEB -- dev proxy /v1 --> API
  SCR -- checks --> WEB
  SCR -- checks --> API
  SCR -- checks --> CORE
  SCR -- reads --> LIC
```

`npm run gates` runs six steps in order: typecheck, lint, test, build, size, licences. It stops at the first failing step.

## Key Decisions

| # | Decision | Reason |
|---|---|---|
| D1 | `packages/core` `exports` lists a `source` condition (`./src/index.ts`) before `default` (`./dist/index.js`). `apps/web` and `apps/api` set `customConditions: ["source"]` in tsconfig. Vite and Vitest set `resolve.conditions: ["source"]`. | Typecheck, lint and tests run before any build, so the gates pass in order on a clean clone. Node at runtime in `apps/api` loads `dist`. |
| D2 | `scripts/gates.mjs` spawns the six steps itself, not through a shell `&&` chain. | The order and first-failure rule can be tested with a fake runner (property 4). |
| D3 | `scripts/dev.mjs` starts `tsc -b apps/api/tsconfig.build.json --watch`, `node --watch apps/api/dist/server.js` and the web dev server. | No `concurrently` package, which is not in the locked stack. |
| D4 | Scripts are plain `.mjs` files with JSDoc types and use only `node:` built-ins. | No extra dependency and no build step. Works in cmd and PowerShell. |
| D5 | Vite sets `build.target: "chrome111"`. | `tech-stack.md` sets the browser floor. R1 does not state it (see the S01 report). |
| D6 | The api listens on `127.0.0.1` only. | Fixture and health endpoints must not be reachable from the local network. |
| D7 | `DEMO_MODE` reads as `false` only when the trimmed, lower-cased value is `false`. Any other value, including unset, means demo. | Fails toward fixtures (R4.2). |
| D8 | `.npmrc` sets `save-exact=true`. | R1.4 requires exact pins. |
| D9 | "KB" in R2.3 means KiB (1024 bytes). Gzip uses level 9. | The requirement does not define the unit. |

## Pins

| Package | Version | Location | Source |
|---|---|---|---|
| typescript | 7.0.2 | root devDependencies | FINAL-PLAN section 4 |
| vitest | 5.1.0 | root devDependencies | section 4 |
| fast-check | 4.10.2 | root devDependencies | section 4 (used by property sub-tasks) |
| oxlint | 1.94.0 | root devDependencies | section 4 |
| @types/node | newest 24.x | root devDependencies | not in section 4 (see report) |
| react, react-dom | 19.3.1 | apps/web dependencies | section 4 lists react only. react-dom is assumed to match. |
| @types/react, @types/react-dom | newest 19.x | apps/web devDependencies | not in section 4 (see report) |
| vite | 8.3.8 | apps/web devDependencies | section 4 |
| @vitejs/plugin-react | 6.3.0 | apps/web devDependencies | section 4 |
| hono | 4.13.19 | apps/api dependencies | section 4 |
| @hono/node-server | 2.1.9 | apps/api dependencies | section 4 |

Not installed in S01: zod, Dexie, Tailwind, shadcn, Playwright, axe, headaudio and vite-plugin-pwa. Their specs add them.

## Components and Interfaces

### Root scripts and gate libraries (`scripts/`)

```ts
// scripts/lib/gates.mjs
export interface GateStep {
  readonly name: "typecheck" | "lint" | "test" | "build" | "size" | "licences";
  readonly command: "npm";
  readonly args: readonly ["run", string];
}
export const GATE_STEPS: readonly GateStep[]; // the six steps, in order
export function runGates(
  steps: readonly GateStep[],
  run: (step: GateStep) => Promise<number>, // resolves to the child exit code
): Promise<{ exitCode: number; failedStep?: string }>;

// scripts/lib/size.mjs
export const INITIAL_ROUTE_LIMIT_BYTES = 200 * 1024;
export const AVATAR_CHUNK_LIMIT_BYTES = 30 * 1024;
export interface ViteManifestEntry {
  readonly file: string; readonly name?: string; readonly isEntry?: boolean;
  readonly css?: readonly string[]; readonly imports?: readonly string[];
}
// Entry "index.html" plus its transitive imports and CSS. Returns output file paths.
export function initialRouteFiles(manifest: Readonly<Record<string, ViteManifestEntry>>): string[];
export function gzipBytes(data: Uint8Array): number; // zlib.gzipSync, level 9
export function evaluateSizes(input: {
  initial: readonly { file: string; gzip: number }[];
  avatar: readonly { file: string; gzip: number }[];
}): string[]; // problem lines; empty means pass

// scripts/lib/licences.mjs
export interface LicenceRow { name: string; version: string; licence: string; purpose: string }
export interface DirectDep {
  name: string; spec: string; workspace: string;
  installedVersion?: string; installedLicence?: string;
}
export function parseRegister(markdown: string): LicenceRow[];
export function classifyLicence(licence: string): { allowed: boolean; reason?: string };
// Also reports any non-exact spec (R1.4).
export function evaluateLicences(deps: readonly DirectDep[], rows: readonly LicenceRow[]): string[];

// scripts/lib/boundaries.mjs
export function findBoundaryViolations(
  files: readonly { path: string; source: string }[],
): string[]; // relative imports that leave the file's own app directory (R1.3)
```

Root `package.json` scripts: `typecheck` runs `npm run typecheck --workspaces --if-present`. `lint` runs `oxlint .`. `test` runs the workspace tests, then `vitest run` with a root config that includes only `scripts/test/**/*.test.mjs`. `build` runs core, then api, then web, in that order. `size`, `licences`, `gates`, `dev` and `e2e` run their `scripts/*.mjs` files.

### `packages/core`

```ts
// src/index.ts
export const CORE_PACKAGE_NAME = "@sancho/core" as const;
```
`package.json`: `name`, `"type": "module"`, and `exports` as in D1. `tsconfig.json` uses `composite`, `module: NodeNext` and `customConditions: ["source"]`. `tsconfig.build.json` emits `dist/`.

### `apps/api`

```ts
// src/config.ts
export interface ApiConfig {
  readonly demoMode: boolean;
  readonly apiPort: number;
  readonly sarvamKeyPresent: boolean; // the key value is never stored in config
}
export class ConfigError extends Error {} // message names the variable, never its value
// API_PORT unset gives 8787. Otherwise it must be a canonical decimal integer 1 to 65535.
// SARVAM_API_KEY sets sarvamKeyPresent only when non-empty after trimming.
export function loadConfig(env: Readonly<Record<string, string | undefined>>): ApiConfig;
// Loads a .env file when it exists. Uses process.loadEnvFile, which does not override existing variables.
export function loadDotEnv(file: URL): void;

// src/app.ts
import type { Hono } from "hono";
export function createApp(config: Pick<ApiConfig, "demoMode">): Hono;
// GET /v1/health -> 200 { "status": "ok", "demoMode": boolean }

// src/server.ts (runs from dist/server.js)
// loadDotEnv(root .env); loadConfig(process.env);
// serve({ fetch: createApp(config).fetch, hostname: "127.0.0.1", port: config.apiPort });
// Prints one startup line with the port and demo mode. On ConfigError, prints the message and exits 1.
```

### `apps/web`

```ts
// vite.config.ts
export function proxyTarget(apiPort: number): string; // `http://127.0.0.1:${apiPort}`
// defineConfig: react plugin; envDir and loadEnv(mode, repoRoot, "API_") read API_PORT only;
// resolve.conditions ["source"]; server.port 5173 with strictPort;
// proxy "/v1" to proxyTarget(port); build.target "chrome111"; build.manifest true.
```
`index.html` sets `<html lang="en" dir="ltr">`. `src/main.tsx` mounts `<App />` into `#root` with `createRoot`. `src/App.tsx` exports `App()`, which renders one `<h1>Sancho</h1>` inside `<main>`.

### Data models

- `ApiConfig`: the object above. It contains no secret values.
- `LicenceRow`: one row per name and exact version in `docs/licences.md`. The table header is `| Name | Version | Licence | Purpose |`.
- `DirectDep`: built from the `dependencies` and `devDependencies` of the root and each workspace `package.json`. Its licence comes from the installed package's `license` field.
- `GateStep`: the six entries of `GATE_STEPS`.
- Size inputs: gzip byte counts per output file. Limits are 307200 bytes (initial route) and 30720 bytes (avatar chunk).

## Correctness Properties

Each property runs as a fast-check test in an optional sub-task.

**Property 1.** For any DEMO_MODE value, including unset, `loadConfig` returns `demoMode: false` only when the trimmed, lower-cased value equals `false`. _Validates: Requirements 4.2_
**Property 2.** For any string given as API_PORT, `loadConfig` accepts it only when it is a canonical decimal integer from 1 to 65535. Otherwise it throws `ConfigError`. When API_PORT is unset, `apiPort` is 8787. _Validates: Requirements 4.1_
**Property 3.** For any SARVAM_API_KEY value, the object returned by `loadConfig` contains no string equal to that value. It exposes only the boolean `sarvamKeyPresent`. _Validates: Requirements 4.1_
**Property 4.** For any sequence of step outcomes, `runGates` runs the steps in `GATE_STEPS` order, stops after the first failing step, and returns a non-zero exit code exactly when a step failed. _Validates: Requirements 2.2_
**Property 5.** For any list of gzip sizes, `evaluateSizes` reports an initial-route problem exactly when the total exceeds 200 KiB. For any avatar chunk, it reports a problem exactly when that chunk's gzip size exceeds 30 KiB. _Validates: Requirements 2.3_
**Property 6.** For any licence string that contains GPL, LGPL, AGPL, SSPL or "non-commercial" (case-insensitive), `classifyLicence` rejects it. For any direct dependency whose name is absent from the parsed register, `evaluateLicences` reports a problem. _Validates: Requirements 3.2_
**Property 7.** For any relative import specifier in a file under `apps/web/src` or `apps/api/src`, `findBoundaryViolations` reports it exactly when the resolved path leaves that app's directory. _Validates: Requirements 1.3_
## Error Handling

- **Config:** `ConfigError` messages name the variable, for example "API_PORT must be an integer from 1 to 65535". They never echo the value. `server.ts` prints the message and exits 1.
- **Gates:** each failing step prints its name and exit code. Child tool output passes through unchanged. The scripts never print environment values.
- **Size:** a missing `dist/.vite/manifest.json` fails with "run npm run build first". A missing `index.html` entry fails the same way.
- **Licences:** a direct dependency that is not installed fails with "run npm install". A missing or unrecognised `license` field fails. It never passes by default. Each missing row, version mismatch, blocked licence and non-exact pin produces one line naming the package.
- **Dev:** if any child exits non-zero, `dev.mjs` stops the others and exits non-zero. Ctrl+C stops all children. On Windows, `child.kill()` may leave a Vite process running. This is a known risk, not fixed in S01.
- **Logs:** the api logs one startup line only. It never logs request bodies, headers or environment values.

## Testing Strategy

- **Workspace Vitest (`npm test --workspaces`):** core checks the constant. Api tests `loadConfig` with synthetic env objects and calls `GET /v1/health` through `app.request`. Web renders `App` with `react-dom/server` and checks `index.html` for `lang` and `dir`.
- **Root Vitest (`scripts/test/`):** gate runner order with a fake runner. Size checks with a synthetic manifest and synthetic gzip sizes. Licence parsing, classification and checks with synthetic package objects. The boundary check scans the real `apps/web/src` and `apps/api/src` and expects zero violations.
- **Property tests:** fast-check sub-tasks for properties 1 to 7.
- **Gate run:** `npm run gates` on a clean clone on Windows with Node 24.12.0 and npm 11.6.2. Run `npm install` with the network on, then `npm run gates` with the network off.
- **Dev check:** `npm run dev`, then `GET /v1/health` on port 5173 (through the proxy) and on port 8787 (direct). Both bodies must match.
- **No e2e in S01.** `npm run e2e` is a placeholder that exits 0.
- **Fixtures:** none needed. S01 uses no patient data.
