# Freeze and handoff

Freeze state for the Sancho sovereign-deployment sprint (SA14). A freeze is
a labelled point in the tree, not the end of maintenance: security fixes and
restore drills still apply.

## State note

| Field | Value |
|---|---|
| Product | Sancho (`Dirgha-AI/sancho`), Apache-2.0 |
| Version | 0.2.2 (`package.json`) |
| Branch | `feat/sa14-sovereign-freeze` |
| Base | `f4aaea9` (sancho main) |
| Frozen on | 2026-12-19 |
| Freeze owner | Dirgha AI maintainers |
| Suggested tag | annotated `sancho-freeze-2026-12-19` on the SA14 commit |
| Evidence manifest | `evidence/manifest.json` |

The tag is created by the owner at handoff (`git tag -a sancho-freeze-2026-12-19
-m "SA14 sovereign deployment evidence freeze"`) and is not pushed by this
branch. The commit itself is the frozen state; the tag is a durable name for
it.

## Frozen surfaces

- **Deployment contract:** `docker-compose.sovereign.yml`,
  `deploy/airgap/docker-compose.airgap.yml`, `.env.sovereign.example`,
  `Dockerfile`. Pinned images and the offline env default are validated by
  `scripts/ops/airgap-check.mjs`.
- **Operator drill:** `scripts/ops/backup.mjs`, `verify.mjs`, `restore.mjs`,
  `deletion-evidence.mjs`, `sovereign-drill.mjs`.
- **Evidence tooling:** `scripts/ops/evidence-pack.mjs`,
  `scripts/ops/claims-check.mjs`, `scripts/test/sovereign-freeze.test.mjs`.
- **Documentation:** `docs/SOVEREIGN-DEPLOYMENT.md`, `docs/ops/backup.md`,
  this file.
- **Data contracts:** backup manifest, restore receipt, tombstone and
  deletion report schemas (`scripts/ops/lib.mjs`). Changing one is a
  breaking change and requires a new drill run.

## Freeze checklist

- [x] Air-gapped compose validated: pinned images, loopback-only ports,
      local bridge network only, `pull_policy: never` override, no telemetry
      endpoints (`node scripts/ops/airgap-check.mjs`).
- [x] Backup -> restore round-trip on a fixture DB with hash equality and
      SQLite integrity check (`node scripts/ops/sovereign-drill.mjs`).
- [x] Deletion drill: tombstone -> delete -> `PASS`, with a failing
      pre-delete negative control.
- [x] Tampered backup fails verification and restore refuses it.
- [x] Zero telemetry: no analytics SDK or external script in shipped source,
      HTML, compose or env example; operational logging stays local with a
      host-supplied sink.
- [x] Docs/claims check green (`node scripts/ops/claims-check.mjs`); no
      medical, regulatory, compliance or GxP claim is asserted.
- [x] Evidence manifest generated and checked
      (`node scripts/ops/evidence-pack.mjs --check`).
- [x] Targeted tests and typecheck recorded in the SA14 report / CHANGELOG.
- [x] Signed-off commit (`git commit -s`), not pushed.

## What is frozen vs what remains

Frozen: the sovereign compose/env contract, the drill scripts and their
schemas, and the evidence manifest at this commit.

Remaining (honest limits, not regressions):

- **No live air-gapped boot in CI.** The compose file is rendered and parsed;
  a real air-gapped host boot is an operator acceptance step
  (docs/SOVEREIGN-DEPLOYMENT.md).
- **No live Postgres drill.** `scripts/ops/pg-drill.sh --live` needs a
  disposable Postgres, the built dist and the `pg` driver; it was not run
  here.
- **Tamper evidence is unkeyed.** The SHA-256 manifest detects modification,
  not a forger who recomputes it; signed deletion certificates remain a
  future artifact.
- **Backups are plaintext unless** `SANCHO_BACKUP_AGE_RECIPIENT` is set on
  the host (`deploy/backup/sancho-backup.sh`).

## Handoff

1. Read `docs/SOVEREIGN-DEPLOYMENT.md` for the deployment and drill.
2. Read `docs/ops/backup.md` before touching a real backup or restore.
3. Verify the frozen state before deploying:
   `node scripts/ops/airgap-check.mjs && node scripts/ops/claims-check.mjs &&
   node scripts/ops/evidence-pack.mjs --check &&
   node scripts/ops/sovereign-drill.mjs`.
4. To resume development, branch from the freeze tag; never rewrite frozen
   evidence in place. Regenerate `evidence/manifest.json` in the new branch
   instead.
