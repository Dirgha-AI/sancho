# Developer quickstart

Run Sancho locally, prove the offline flow, then wire your own server and
providers. Everything here uses synthetic demo data only — no real patient
data, no API keys required for the default path.

## Prerequisites

- Node.js ≥ 22 and npm ≥ 10 (repo `engines` in root `package.json`)
- Docker (optional, for the single-container appliance or local services)

## 1. Prove the offline flow first (no servers, no keys)

```bash
npm ci
npm run demo:offline          # builds packages + web, runs the full intake->receipt flow with zero network calls
node scripts/finale-check.mjs # 7-check readiness gate (offline demo, provider tests, web build, notices)
```

If both pass, the deterministic core works on your machine. This is the
same gate the finale demo depends on.

## 2. Run the whole app in Docker (one command)

```bash
docker compose up --build
# open http://localhost:4000
curl http://localhost:4000/v1/health        # { status, demoMode, providers }
curl http://localhost:4000/v1/openapi.json  # API contract (OpenAPI 3.1)
```

The compose service (`docker-compose.yml`) builds web + API into one
container, defaults to `DEMO_MODE=true` with an in-memory case store, and
needs no keys. Optional env pass-throughs: `OPENROUTER_API_KEY`,
`GEMINI_API_KEY` (chat only; unset = deterministic local replies).

## 3. Local development (API + web watch mode)

```bash
npm run dev   # builds the API once, then watches API + web (see scripts/dev.mjs)
```

The web dev server defaults to `http://127.0.0.1:5173`. When the web app
and API run on different origins, point the web build at your API with
`VITE_API_BASE_URL` (an `http(s)` origin, optionally with a path prefix;
unset = same-origin/relative and honest offline failure states — see
`apps/web/src/net/api-url.ts`).

## 4. API surface

- `GET /v1/openapi.json` — the implemented contract (paths, errors). Bodies
  are validated against `@sancho/core` zod schemas; identifiers in paths
  are UUIDv4 only and health data never travels in URLs.
- `GET /v1/health`, `GET /v1/capabilities` — liveness and per-language
  provider capabilities (check this before assuming a provider works).
- Cases: `POST/GET /v1/cases`, `GET/DELETE /v1/cases/{id}`,
  `POST /v1/cases/{id}/approve` (issues the signed receipt),
  `GET /v1/cases/{id}/receipt`, `GET /v1/cases/{id}/fhir`.
- Providers (consent-gated, server-side keys only): `POST /v1/asr`,
  `/v1/lid`, `/v1/translate`, `/v1/tts`, `/v1/ocr`, `/v1/extract`, `/v1/chat`.
- Voice: `GET /v1/voice/status`, `POST /v1/voice/session` (tap mode when
  LiveKit is unconfigured). Crew: `POST /v1/crew/run` (reports
  `provider_unconfigured` without a sidecar URL). SCIM 2.0 under
  `/v1/scim/v2` and `/scim/v2`.

Known gaps, stated plainly: the core templates
`/v1/cases/:id/consultation` and `/v1/navigator/query` are referenced by
the web client but **not implemented server-side yet** (they 404 and are
absent from the OpenAPI document on purpose).

## 5. Configuration that matters

| Variable | Where | Purpose |
|---|---|---|
| `DEMO_MODE` | server | Synthetic fixtures only; never for real patients |
| `CASE_STORE` | server | `memory` (default), `json`/`file`, `sqlite`; `postgres` needs an embedder-supplied pool and fails closed without one |
| `VITE_API_BASE_URL` | web build | API origin for split deployments; unset = same-origin |
| `CLINICIAN_TRUSTED_KEYS` | server | JSON array of Ed25519 public keys pinning who may approve (Rule 14) |
| `RECEIPT_SIGNING_PRIVATE_KEY_PEM` | server | Pins receipt signing identity; unset = ephemeral per-process key |
| Provider keys (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `WISPRFLOW_API_KEY`, …) | **server env only** | Never bake into the web bundle or the Android app |

## 6. Android

See `docs/android-build.md` for the pinned toolchain (JDK 21, SDK 36),
`cap sync` flow, opt-in signing via git-ignored `key.properties`, and the
simulation tiers (Robolectric per-push on Gitea; KVM emulator dispatch on
GitHub Actions). No model weights are bundled — see
`docs/model-provenance.md`.

## 7. Verify like we do

```bash
npm run typecheck && npm run lint && npm test
npm run build && npm run size && npm run licences && npm run security-audit
python -m pytest services/dirgha-crew/tests -q && python evals/adk/run.py  # Python 3.12+ venv
```

Licence shape (what you may build/sell on this codebase, and what the paid
certification layer adds) is documented in
`docs/licensing-and-certification.md`.
