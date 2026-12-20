# Sovereign (air-gapped) deployment

How to run Sancho with no outbound network access, and how the repository
proves the deployment surface stays offline. This is the operator guide for
the sovereign compose subset; backup/restore details live in
[ops/backup.md](ops/backup.md).

## What is pinned

Every image the deployment references is pinned to an explicit tag (never
`latest`). `node scripts/ops/airgap-check.mjs` fails if an image is
unpinned, if a new image appears that is not in this table, or if the
sovereign compose file gains an external network dependency.

| Image | Used by | Pin |
|---|---|---|
| `postgres:16-alpine` | `sancho-postgres` | tag |
| `node:24-bookworm-slim` | API/web Dockerfile (build + runtime) | tag |
| `python:3.11-slim` | `sancho-inference-mock` (opt-in mock profile only) | tag |
| `python:3.12-slim` | crew sidecar Dockerfile | tag |

The `sancho` API/web image is **built from this tree**, not pulled. On an
air-gapped host it is imported prebuilt (below) as `sancho-api:local`, the
name the air-gap override sets.

## Air-gapped deployment

`deploy/airgap/docker-compose.airgap.yml` is an override that sets
`pull_policy: never` on every service, so compose never contacts a registry.

### 1. On a connected host: export the transfer bundle

```sh
docker pull postgres:16-alpine
docker pull node:24-bookworm-slim
docker build --target runtime-prod -t sancho-api:local .
docker save postgres:16-alpine node:24-bookworm-slim sancho-api:local \
  | gzip > sancho-airgap-images.tar.gz
# checksum it before transfer
sha256sum sancho-airgap-images.tar.gz > sancho-airgap-images.tar.gz.sha256
```

`node:24-bookworm-slim` is only needed if you build on the air-gapped host;
it is included so `docker build` can run offline against the loaded image.

### 2. On the air-gapped host: import and start

```sh
sha256sum -c sancho-airgap-images.tar.gz.sha256
gunzip -c sancho-airgap-images.tar.gz | docker load

git archive <freeze-ref> | tar -x -C /opt/sancho   # or copy the checkout
cd /opt/sancho
cp .env.sovereign.example .env
# set POSTGRES_PASSWORD, POSTGRES_APP_PASSWORD, AUTH_JWT_SECRET, WEB_ORIGIN
# (compose fails closed until they are set)

docker compose \
  -f docker-compose.sovereign.yml \
  -f deploy/airgap/docker-compose.airgap.yml \
  up -d
```

Do **not** pass `--build` on the air-gapped host: the Dockerfile's `npm ci`
needs a registry. Build on the connected host, import, and let the override
run `sancho-api:local`.

The inference mock profile stays opt-in and is never pointed at by default
(`PROVIDER_MODE` falls back to `sarvam`, `WHISPER_API_URL` is blank). No
provider key has a non-blank default: with the sovereign env example every
provider is unavailable, so the API runs its deterministic local paths.

## Offline environment

`.env.sovereign.example` is the reference configuration:

- every provider credential (`*_API_KEY`, `*_API_TOKEN`, `WHISPER_API_URL`,
  signing keys, Postgres passwords) is blank;
- `DEMO_MODE=false`;
- there is no telemetry, analytics or crash-reporting variable at all.

`node scripts/ops/airgap-check.mjs` enforces all three, plus these static
guarantees:

- sovereign compose ports bind `127.0.0.1` only, services attach only to the
  declared `sancho-internal` bridge network, and there is no host
  networking, privileged container or `extra_hosts`;
- every `http(s)` URL in an active compose line points at `localhost` or a
  service declared in the same file;
- no analytics/telemetry SDK marker (posthog, segment, sentry, gtag, ...)
  appears in shipped app source, `apps/web/index.html`, the compose files or
  the sovereign env example.

## Zero telemetry

Telemetry in this codebase means **local operational logging** through the
privacy-safe event contract (`packages/core/src/observability.ts`): the host
application supplies the sink; there is no network sink, no analytics SDK,
and `apps/web/index.html` loads no external scripts or fonts. Health data is
not allowed into events (the security audit checks the logger's field set).
Air-gapped operation therefore loses no functionality beyond whatever the
local log sink does.

## Verification commands

```sh
node scripts/ops/airgap-check.mjs          # pinned images, local-only compose, zero telemetry
node scripts/ops/claims-check.mjs          # docs truth: no unsupported medical/regulatory/GxP claims
node scripts/ops/evidence-pack.mjs --check # evidence manifest matches the tree
node scripts/ops/sovereign-drill.mjs       # backup -> restore -> integrity, deletion, tamper refusal

# Render the merged air-gap compose without starting anything
POSTGRES_PASSWORD=x POSTGRES_APP_PASSWORD=y AUTH_JWT_SECRET=<32+ chars> \
WEB_ORIGIN=http://localhost:4000 \
  docker compose -f docker-compose.sovereign.yml \
    -f deploy/airgap/docker-compose.airgap.yml config -q
```

## Backup / restore / deletion drill

`node scripts/ops/sovereign-drill.mjs` runs the whole operator drill on a
synthetic fixture in a throwaway directory and prints one `PASS`/`FAIL` line
per stage:

1. **backup** — `scripts/ops/backup.mjs` seals the fixture case DB and
   artifacts into a manifest with per-file SHA-256 digests;
2. **verify** — `scripts/ops/verify.mjs` recomputes every digest;
3. **restore** — `scripts/ops/restore.mjs` restores into an empty target and
   writes a receipt carrying the manifest digest;
4. **integrity** — every restored file hash-matches its source; a SQLite
   fixture also passes `PRAGMA integrity_check` and keeps its row;
5. **deletion** — `scripts/ops/deletion-evidence.mjs` tombstones the subject
   data, the data is deleted, and the post-deletion report is `PASS`. The
   pre-delete report is a negative control that must `FAIL` (survivors
   detected), so a green post-report means the deletion check can fail.
6. **tamper** — one byte is changed in a copy of the backup: verification
   exits 1 and restore refuses to write anything.

Options: `--fixture <dir>` (bring your own `case.db` + `artifacts/`),
`--work <dir>`, `--out <receipt.json>`, `--json`, `--keep`. The receipt
records basenames and digests, never absolute paths.

For a real host: stop the service, restore the DB and sidecars, replay the
deletion tombstones **before serving**, then start and check `/v1/health`
(the full procedure is in [ops/backup.md](ops/backup.md)).

## Evidence pack and claims

- `node scripts/ops/evidence-pack.mjs --write` regenerates
  `evidence/manifest.json`: a deterministic SHA-256 manifest of the test
  suites, public docs, deployment manifests and sovereign scripts, sealed
  by an entries digest. `--check` fails on any missing, changed or extra
  evidence file.
- `node scripts/ops/claims-check.mjs` scans public markdown for medical,
  regulatory, compliance, GxP, accuracy and guarantee claims. A line is
  excused only by an explicit in-place negation ("not a medical device",
  "no compliance claim"). Planted claims are covered by
  `scripts/test/sovereign-freeze.test.mjs`.

## Honest limits

- The compose checks are **static** (text parsing plus, optionally,
  `docker compose config`); no container is started by the tests. A real
  air-gapped boot remains an operator acceptance step.
- The drill runs on synthetic fixtures only. It proves the scripts'
  round-trip, deletion and tamper-refusal behaviour, not production data
  recovery or legal deletion certification.
- The tamper evidence is an unkeyed SHA-256 manifest: it detects accidental
  or naive modification, not an attacker who can recompute the manifest.
  Age-encrypted host backups (docs/ops/backup.md) add confidentiality, not a
  signature.
- Full sovereign boot on Postgres, and a live Postgres drill, are not run
  in this environment (see docs/TESTING.md and docs/ops/backup.md).
