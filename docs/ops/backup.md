# Backup, verify, restore (sovereign ops subset)

Scripts: `scripts/ops/backup.mjs`, `scripts/ops/verify.mjs`,
`scripts/ops/restore.mjs`, shared helpers in `scripts/ops/lib.mjs`.
Tests: `node --test scripts/ops/ops.test.mjs` (synthetic fixtures in temp
dirs only).

## Plaintext restriction — read first

These scripts copy database and artifact bytes verbatim. There is no
backup-encryption wrapper in this subset, so every backup and restore here is
**plaintext**. Use only for synthetic/demo data, or with the operator's
accepted risk recorded. Each manifest and restore receipt therefore
records `plaintext: true` and `encryption: "none"`. Stop writers (or
checkpoint the WAL) before backing up a live SQLite database; a `-wal`/`-shm`
presence warning is printed when those companions are copied. The live-host
shell backup (`deploy/backup/sancho-backup.sh`, next section) is separate:
since X17 it optionally age-encrypts its archive when
`SANCHO_BACKUP_AGE_RECIPIENT` is set.

## Live host backup (systemd timer, R4)

On the live host (`sancho.dirgha.ai`, systemd unit `sancho`), the case
store is durable SQLite in the service state directory
(`/var/lib/sancho/sancho.db`, `StateDirectory=sancho`, mode 0700), the
audit ledger is a JSON file in the same directory
(`SANCHO_AUDIT_LEDGER_PATH=/var/lib/sancho/audit-ledger.json`), and the
memory store remains only for local demo deployments. Flipping
`DEMO_MODE` to false is a separate owner step — the live-flip trio below
(X15) — none of which R4 invents.

`sancho-backup.timer` runs `deploy/backup/sancho-backup.sh` daily
(installed at `/usr/local/lib/sancho/sancho-backup.sh`). Each run writes
one timestamped directory under `/root/backups/sancho/` (root 0700,
contents 0600) and prunes timestamp directories older than 30 days:

- `data/sancho.db` — a consistent online copy via `sqlite3 .backup`
  (handles WAL/concurrent writers; the `-wal`/`-shm` pair is never
  byte-copied), integrity-checked (`PRAGMA integrity_check` = `ok`)
  before the backup is installed;
- `data/audit-ledger.json`, `data/deletion-requests.json` — copied when
  present (both writers use temp-file + rename) and JSON-validated;
- `config/env/sancho.env` (0600), `config/systemd/` (the `sancho` unit
  and this backup's own unit/timer), `config/caddy/` (`Caddyfile` +
  the `61-sancho.conf` site block), `config/automation/` (the host
  queue file with its automation-definitions appendix and the heartbeat
  log, each when present — X20; absent on sovereign hosts is recorded
  in `BACKUP-META.txt` as `automation_queue: absent`, never fatal);
- `BACKUP-META.txt` and `SHA256SUMS` — names and digests only, never
  file contents or env values.

The directory is built hidden and renamed into place only after every
check passes; a failed run exits non-zero and leaves no partial backup.

### Encrypted backups with age (X17)

When `SANCHO_BACKUP_AGE_RECIPIENT` is set on the backup service to an age
X25519 **public** key (`age1...`, 62 chars), the same tree — including its
inner `SHA256SUMS` and `BACKUP-META.txt` — is tarred, gzipped, and
encrypted with `age -r <recipient>`. The published timestamp directory
then holds only:

- `sancho-backup.tar.gz.age` — the encrypted archive;
- `SHA256SUMS` — the digest of the `.age` file only (verify before decrypting);
- `BACKUP-META.txt` — format/recipient-configured note only, never contents or keys.

The plaintext tree and the intermediate tar are removed before anything is
published. Encrypted mode fails closed: a set recipient with no `age`
binary on `PATH`, a malformed public key, or a failed `age` run exits
non-zero and publishes nothing (no plaintext fallback, no partial backup).

When the recipient is unset or blank, the backup stays **plaintext** (the
layout above) and every run prints a loud
`WARNING: SANCHO_BACKUP_AGE_RECIPIENT unset - backup is PLAINTEXT ...`
line to the service log. Plaintext backups include the live env file:
keep them on this host under `/root/backups/sancho/`, never commit or
share them.

Generating the keypair and setting the recipient (operator step):

```sh
# OFF this host (operator workstation / password manager): the private
# identity is never needed -- and must never be placed -- on the backup
# host; only the public key goes into the service environment.
age-keygen -o <identity-file-off-host>
grep "public key:" <identity-file-off-host>   # the age1... recipient

# On this host: install age (apt-get install age, or equivalent), then a
# systemd drop-in for the backup service only, e.g.
#   /etc/systemd/system/sancho-backup.service.d/age-recipient.conf
#     [Service]
#     Environment=SANCHO_BACKUP_AGE_RECIPIENT=age1...
systemctl daemon-reload
systemctl start sancho-backup.service   # journal must show "encrypted: age"
```

Decrypting for a restore (on a trusted machine holding the identity —
never required on the backup host):

```sh
cd <encrypted-backup-dir>
sha256sum -c SHA256SUMS        # outer digest of the .age file
mkdir -p restore-tree
age -d -i <identity-file-off-host> sancho-backup.tar.gz.age \
  | tar -xzf - -C restore-tree
(cd restore-tree && sha256sum -c SHA256SUMS)   # inner digests, plaintext tree
```

Below, `<backup>` means the plaintext tree: for an encrypted backup it is
the decrypted `restore-tree`; for a plaintext backup it is the timestamp
directory itself.

Restore drill (also the real restore path):

```sh
systemctl stop sancho
install -o sancho -g sancho -m 0600 <backup>/data/sancho.db /var/lib/sancho/sancho.db
# when present in the backup:
install -o sancho -g sancho -m 0600 <backup>/data/audit-ledger.json /var/lib/sancho/audit-ledger.json
install -o sancho -g sancho -m 0600 <backup>/data/deletion-requests.json /var/lib/sancho/deletion-requests.json
# Tombstone replay BEFORE serving (X13): a snapshot taken before a purge would
# otherwise resurrect the case. Replays every certificate in the restored
# register into the restored SQLite store; run as the service user so WAL
# sidecars stay sancho-owned. Prints counts only.
cd /root/sancho-final
runuser -u sancho -- node --input-type=module -e '
import { SqliteCaseStore } from "./apps/api/dist/store/sqlite-case-store.js";
import { JsonFileDeletionRequestStore } from "./apps/api/dist/store/deletion-store.js";
import { applyTombstonesOnRestore } from "./apps/api/dist/store/deletion-replay.js";
import { pathToFileURL } from "node:url";
const store = new SqliteCaseStore("/var/lib/sancho/sancho.db");
const register = new JsonFileDeletionRequestStore(pathToFileURL("/var/lib/sancho/deletion-requests.json"));
const certificates = [];
for (const org of await store.organizationIds()) certificates.push(...await register.listCertificates(org));
const summary = await applyTombstonesOnRestore(store, certificates);
console.log(`tombstone replay: replayed=${summary.replayedCount} ignored=${summary.ignoredCount}`);
store.close();
'
install -o root -g sancho -m 0640 <backup>/config/env/sancho.env /etc/sancho/sancho.env
install -m 0644 <backup>/config/systemd/sancho.service /etc/systemd/system/sancho.service
systemctl daemon-reload && systemctl start sancho
curl -s http://127.0.0.1:4000/v1/health
# and the public bundle sha must match the built dist (queue guardrail 5)
```

To drill without touching the live service, copy `<backup>/data/` to a
temp directory and boot the built API against the copy on a spare port
(`CASE_STORE=sqlite SQLITE_PATH=<temp>/sancho.db DATA_DIR=<temp>
SANCHO_AUDIT_LEDGER_PATH=<temp>/audit-ledger.json API_PORT=4899`), then
check `/v1/health` and `/v1/cases` before discarding the copy.

## Live-flip trio (receipt pinning, X15)

`DEMO_MODE=false` is only honest when all three trust anchors are pinned
by the operator; the server boots without them in some cases, but the
corresponding capability refuses fail-closed until they are set:

1. **Auth** — `AUTH_JWT_SECRET` set, or OIDC configured
   (`OIDC_ISSUER_URL`/`OIDC_JWKS_JSON`; see `docs/ARCHITECTURE.md` §8).
   Live mode without either refuses to boot.
2. **Clinician approvals** — `CLINICIAN_TRUSTED_KEYS` pinned to the
   clinicians' Ed25519 public keys. Blank keeps booting with a loud
   warning, but live approvals themselves are refused (R3).
3. **Receipts** — an Ed25519 receipt key pair, pinned on both sides:
   - server signing: `RECEIPT_SIGNING_PRIVATE_KEY_PEM` (generate with
     `npm run gen-receipt-key -- --write <file>`; writes a 0600 file only
     on that explicit flag and never prints the key; back the file up
     with the env, never commit it);
   - server verification pin: `RECEIPT_PINNED_PUBLIC_KEY_PEM` (the public
     half; blank defaults to the signing key's public half). With
     neither set, live mode logs a loud boot warning and the case stores
     refuse approval receipts — embedded-key receipts are not accepted
     as clinic-issued in live mode;
   - web verification pin: `VITE_RECEIPT_PUBLIC_KEY_PEM` at **build**
     time (same public key; Docker `builder-prod` build arg, passed by
     the sovereign compose file). A live web build without it refuses
     every proof on `/receipt` (`pinned_key_required`).

Extract the public half from the generated 0600 file with
`openssl pkey -in <file> -pubout -outform PEM` — public output, safe to
pin in env and build args. The private key is never printed by the
generator and must stay out of git, logs, and this repo alongside the
backed-up env file (which the daily backup already carries at 0600).

Embedded-key (TOFU) verification survives **only in demo builds**, where
the `/receipt` page visibly labels it ("Demo check: this proof carries
its own key… It does not prove the clinic issued it."). A pin, once
configured, always wins — demo included. Rotation: generate a new pair,
rebuild the web with the new public pin, then move the server env;
receipts under the old key stop verifying as pinned once the web pin
moves, so rotate deliberately.

## Configuration (non-secret env only)

CLI flags win, then env, then a safe default. No secret-named env var is read
by these scripts, and env values are never printed (errors name variables
only).

| Purpose | CLI flag | Env var | Default |
|---|---|---|---|
| Source database | `--db` | `SANCHO_BACKUP_DB` | — (required) |
| Source artifacts dir | `--artifacts` | `SANCHO_BACKUP_ARTIFACTS` | none |
| Backup parent dir | `--out` | `SANCHO_BACKUP_DIR` | `<repo>/backups/` |
| Plaintext acknowledgement | — | `SANCHO_BACKUP_ALLOW_PLAINTEXT=1` | unset = refuse |

The default backup directory is git-ignored (`backups/`). Backup folders and
restore receipts are operator artifacts and must never be committed.

## Usage

```sh
# Plan only: validates sources, writes nothing, needs no acknowledgement.
node scripts/ops/backup.mjs --db <case.db> --dry-run

# Real backup (atomic: temp folder next to the target, renamed into place;
# refuses an existing target). Requires the plaintext acknowledgement.
SANCHO_BACKUP_ALLOW_PLAINTEXT=1 \
  node scripts/ops/backup.mjs --db <case.db> [--artifacts <dir>] [--out <dir>] [--name <folder>]

# Verify (read-only; exit 1 on any size/hash mismatch, extra file, or bad totals).
node scripts/ops/verify.mjs <backup-dir>

# Restore (verifies first, then copies into an empty/absent target only,
# re-hashes every file, and writes a receipt with the manifest digest).
SANCHO_BACKUP_ALLOW_PLAINTEXT=1 \
  node scripts/ops/restore.mjs --backup <backup-dir> --target <empty-dir> [--receipt <file>]
```

All three accept `--dry-run` (verify is read-only either way). Manifest and
receipt source/target fields are basenames only, so artifacts carry no
absolute workstation paths.

## Fail-closed behaviour

- Real backup/restore without `SANCHO_BACKUP_ALLOW_PLAINTEXT=1` exit 1 before
  writing anything (the output directory is not created).
- Backup refuses a missing source, a non-regular source, symlinks anywhere in
  the artifact tree, and an existing target.
- Restore refuses a backup that fails verification, a non-empty or
  non-directory target, and an existing receipt.
- Verify exits 1 on missing/size/hash mismatches, extra files, duplicate
  manifest entries, and inconsistent totals.

## Deletion evidence and tombstone replay

Script: `scripts/ops/deletion-evidence.mjs` (shared helpers in
`scripts/ops/lib.mjs`). It **never deletes anything**: the caller deletes,
this script hashes and reports. That split is the contract — a deletion with
no pre-delete tombstone has no evidence, and a tombstone with no post-check
proves nothing about what actually went away.

### Evidence cycle

```sh
# 1. BEFORE deleting: hash every file below the target and write a
#    digest-sealed manifest (refuses to overwrite an existing one).
node scripts/ops/deletion-evidence.mjs tombstone \
  --target <file-or-dir> --reason <code-or-text> --out <tombstone.json> [--by <actor-ref>]

# 2. The caller deletes the target (store-level erasure is the caller's job).

# 3. AFTER deleting: verify the manifest digest and report survivors,
#    unexpected files, and missing (deleted) entries. PASS only when the
#    digest is valid and nothing survived or appeared; exit 1 otherwise.
node scripts/ops/deletion-evidence.mjs post --tombstone <tombstone.json> [--out <report.json>]
```

Both modes accept `--dry-run`: `tombstone` validates and hashes but writes
nothing; `post` inspects and prints the report but writes no report file.
Env fallbacks (CLI wins, path vars only, values never printed):
`--target` ← `SANCHO_DELETION_TARGET`, `--tombstone` ←
`SANCHO_DELETION_TOMBSTONE`, `--out` ← `SANCHO_DELETION_OUT`.

Artifacts carry **basename-only paths**: the manifest records the target as
a basename (entries stay manifest-relative) and the report records the
tombstone and target as basenames, so retained evidence contains no absolute
workstation paths. Consequently `post` resolves its target from an explicit
`post --target`, then `SANCHO_DELETION_TARGET`, then the tombstone file's
directory plus the recorded basename — pass `--target` whenever the
tombstone is stored away from the target. No username or hostname is
recorded (`--by` defaults to `unspecified`). `--reason` and `--by` are
recorded verbatim in the manifest and report: use reason codes and
non-identifying actor references, never case content or raw subject
identifiers.

Fail-closed behaviour: an empty/missing reason, a missing or unsupported
(supports regular files and directories; symlinks are rejected) target, an
existing output, and a malformed tombstone all exit 1 before writing. A
tampered tombstone (digest mismatch), a type mismatch, any surviving file,
or any unexpected file is a `FAIL` report with exit 1; `missing` entries are
the intended deletions, not a failure.

### What the evidence proves — and what it does not

The tombstone digest is an unkeyed SHA-256 over the canonical manifest body
(`canonicalJson` in `lib.mjs`; key order does not matter). It proves the
manifest was not altered after writing only as far as anyone holding the
manifest could not also recompute it — treat a tombstone as tamper-evident
evidence to be stored separately from the target, not as an authenticated
certificate. The signed deletion certificate in the deletion-SLA design
(digest-only register entry: deletion id, case-id digest, timestamps,
actor reference, manifest digest, policy version, signature once a signing
key is pinned) is a separate, future artifact; this script is its per-file
evidence input, not the certificate itself, and it implements no deletion
queue, SLA clock, or signing. Retention numbers in that design (e.g. purge
within 72h, case-bearing backups expiring within 30d) are owner-set
proposals pending legal review — not compliance claims, and not enforced by
this script.

### Tombstone-replay contract on restore

A backup taken before a deletion resurrects the deleted data unless the
deletion is replayed after restore. `restore.mjs` does **not** replay
automatically; the operator procedure is part of the restore contract:

1. Retain tombstones and PASS reports (or a register built from them)
   **separately** from case-bearing backups, under the evidence-retention
   lifecycle — evidence that expires with the case dumps cannot replay
   them. Evidence holds digests and metadata only, so retaining it does not
   resurrect payloads.
2. After restoring a snapshot, before serving reads, replay every deletion
   that cannot be proven complete *before* the snapshot was taken (use the
   PASS report time / register shred time when available; a bare tombstone
   `createdAt` is a pre-delete time, so when in doubt, replay). Re-applying
   the deletion in the restored store is a store-level operation owned by
   the caller/application — this script only establishes which files the
   deletion covered.
3. Verify the restored backup with `verify.mjs`, adjusting expected counts
   only by the enumerated replayed deletions. Serving data restored without
   replay must fail the restore drill, never pass it silently.
4. Case-bearing backups expire by lifecycle (design default ≤30d,
   owner-set); immutable snapshots are never edited in place — replay plus
   expiry, not backup rewriting, is the mechanism. Deleting a case never
   deletes its evidence.
5. Honest limit: deletions performed before a tombstone existed (legacy
   hard deletes with no evidence) cannot be replayed. Backups predating
   this contract must be declared non-replayable in the runbook rather than
   silently trusted.

## Postgres drill (pg-drill)

Scripts: `scripts/ops/pg-drill.sh` (disposable-container lifecycle),
`scripts/ops/seed-synthetic.mjs` (synthetic seed), and
`scripts/ops/verify-synthetic.mjs` (post-restore probes), with pure helpers
in `scripts/ops/lib.mjs`. Synthetic data only — never run against a live
stack. The drill proves, on a throwaway loopback Postgres:

1. schema applies through the operator path (`psql -f
   apps/api/src/store/postgres-schema.sql` as the owner; the app role never
   runs DDL at boot);
2. a restricted `NOSUPERUSER NOBYPASSRLS` role keeps tenant data isolated
   under RLS (probe below), including after dump/restore;
3. synthetic cases + consents seed through the built store (org A: grant +
   withdrawal; org B: a pre-ledger legacy grant with no events), payloads
   envelope-encrypted at rest;
4. `pg_dump -Fc` → drop/recreate the drill database → `pg_restore`, then
   verification: cases decrypt under their own tenant only, the raw column
   carries no synthetic marker, and the probes below pass.

The case schema ships FORCE ROW LEVEL SECURITY tenant-isolation policies
keyed on the unified `app.tenant_id` GUC (the same GUC the deletion
register and the probes below use; X14) on every case table, with child
tables joined through `cases`. Tenant discovery before a GUC is asserted
runs through the schema's `sancho_case_*` SECURITY DEFINER lookup
functions (metadata only — organisation, subject binding, tombstone stub,
organisation list — never case payloads), EXECUTE-granted only to the
restricted app role. Apply the schema as the owner (superuser/BYPASSRLS,
like the sovereign init scripts) atomically with the matching code; an
existing volume needs the re-apply (idempotent) plus those EXECUTE grants.

### Probes (read-only, PASS/FAIL lines, exit 1 on any failure)

- **RLS isolation probe** — as the restricted role with the *other* tenant
  in `app.tenant_id`, `cases` and `consent_events` for the seeded org
  return 0 rows, while the owning tenant returns rows. A probe error (for
  example a missing `consent_events` table on a pre-ledger schema) is a
  FAIL, never a skip.
- **Consent-ledger same-transaction check** — the store appends each
  consent's ledger event inside the same transaction as the consent
  record, so the two histories cannot diverge by a crash. The probe checks
  that outcome read-only: org A's chain verifies (genesis-linked, every
  hash recomputes), org A's events match case A's stored consents by
  granted/withdrawn counts, org B's empty (pre-ledger) chain verifies as
  genesis-only, and the consent fold denies A's withdrawn grant while
  failing closed for B (no events yet → `consent_required`).
- **Receipt chain verify** — linkage + hash recompute over a chain file
  (`SANCHO_PG_DRILL_RECEIPTS`, else `receipts.json` in the drill workdir,
  written by the seed as two linked synthetic receipts): first receipt
  links to genesis, each `prev_receipt_hash` equals its predecessor's
  `hash`, every hash recomputes over the canonical payload. **Signatures
  are not checked** — no receipt key is pinned in this subset — so this
  proves chain integrity of the supplied file, not receipt authenticity.
  The drill expects the seeded chain, so an empty chain file fails this
  probe even though the pure helper verifies an empty chain as
  genesis-only. Dry-runs print the probe ids and the SQL the live probes
  issue (single source: `PG_DRILL_PROBE_SQL` / `PG_DRILL_PROBES` in
  `lib.mjs`; tenant values are bound parameters, never interpolated).

Chain checks use the pure helpers in `lib.mjs` (structure + digests over
canonical JSON). Schema validation of events/receipts stays with the
application core when its built dist is available; the helpers never throw
on malformed input, they report invalid.

### Running it

```sh
# Dry-run (default): validates config and prints the plan. Writes nothing,
# starts no container, contacts no database.
bash scripts/ops/pg-drill.sh
node scripts/ops/verify-synthetic.mjs --dry-run   # needs SANCHO_PG_DRILL_DIR set

# Live drill (disposable container only; refuses without the acknowledgement
# and operator-supplied disposable passwords — there are no password defaults):
SANCHO_PG_DRILL_ALLOW_LIVE=1 \
SANCHO_PG_DRILL_PASSWORD=<disposable> SANCHO_PG_DRILL_APP_PASSWORD=<disposable> \
  bash scripts/ops/pg-drill.sh --live
```

Non-secret config (CLI/env only, values never printed beyond the drill's
own non-secret names): `SANCHO_PG_DRILL_DB` (must contain `test`),
`SANCHO_PG_DRILL_PORT`, `SANCHO_PG_DRILL_CONTAINER`, `SANCHO_PG_DRILL_USER`,
`SANCHO_PG_DRILL_APP_ROLE`, `SANCHO_PG_DRILL_DIR` (workdir; artifacts are
`seed.json` / `receipts.json` / `backup.dump` inside it, basenames only in
output), `SANCHO_PG_DRILL_SEED`, `SANCHO_PG_DRILL_RECEIPTS`,
`SANCHO_PG_DRILL_KEEP=1` (keep container + workdir for debugging), and the
live gate `SANCHO_PG_DRILL_ALLOW_LIVE=1`. A live run needs connection URLs
(`SANCHO_DATABASE_URL` for the owner, `SANCHO_DRILL_APP_URL` for the
restricted role — read directly by the seed/verify scripts, never printed),
a dev KMS key file, the built `apps/api` dist, and the `pg` driver.

Fail-closed behaviour: a database name without `test`, unsafe identifiers,
a non-numeric port, a live run without `SANCHO_PG_DRILL_ALLOW_LIVE=1` or
without both disposable passwords, missing env/seed/dist/driver, and any
probe FAIL all exit 1 before (or without) mutating anything beyond the
drill's own disposable container, which the trap removes on exit.

### Honest limits of this port

- This subset was ported and dry-run-tested only: **no live drill run** has
  been executed against it (no containers were started for the port). The
  live path needs the operator schema apply, the built api/core dist, and the
  `pg` driver (now an apps/api dependency), and fails closed until those are
  present.
- On today's public schema there is no `consent_events` table (the ledger
  has not landed), so the ledger and RLS `consent_events` probes fail
  closed there by design — that is the drill correctly refusing, not a pass.
- The synthetic seed receipts prove verifier mechanics only; they are
  unsigned drill fixtures, not issued receipts.
- A restore that loses ACLs fails the restricted-role probes loudly; treat
  any cross-tenant row under the restricted role as a drill failure, never
  a pass.

## KMS rotation drill (kms-rotation-drill)

Script: `scripts/ops/kms-rotation-drill.mjs`, with pure config/plan helpers
(`loadKmsDrillConfig`, `validateKmsDrillConfig`, `kmsDrillPlan`,
`KMS_DRILL_PROBES`) in `scripts/ops/lib.mjs`. Synthetic-only and disposable:
no real key file is read by default and no payload besides a synthetic
marker is ever encrypted. The drill proves the dev file-KMS **envelope
contract** through the built provider interface (`DevKmsKeyProvider` +
`CmekManager` from `apps/api/dist/crypto` — the interface a managed KMS
implements):

1. **Envelope round-trip** — a synthetic payload encrypts under throwaway
   key A; the envelope names A's key fingerprint, the synthetic marker does
   not appear in the envelope, and decrypt returns the payload.
2. **Retired key is decrypt-only** — after rotating to key B as primary with
   A listed in `SANCHO_DEV_KMS_RETIRED_KEY_FILES`, the key-A envelope still
   decrypts, while encrypting under the retired key A is refused.
3. **New writes under the new primary** — envelopes written after rotation
   name key B, and the key-A envelope is unchanged (rotation rewrites no
   existing row).
4. **Wrong-key refusal** — with key B only (A not listed as retired), the
   key-A envelope fails closed (the read throws, the envelope is unchanged)
   while key-B envelopes still read.
5. **Boot probe failure mode** — provider construction fails closed when
   the key-file env var is unset, the named file is missing, or it does not
   hold exactly 32 bytes. There is no plaintext fallback.

### Running it

```sh
# Dry-run (default): validates config and prints the probe plan. Writes
# nothing, generates no keys, loads no dist.
node scripts/ops/kms-rotation-drill.mjs
node scripts/ops/kms-rotation-drill.mjs --dry-run

# Live drill (throwaway keys in an OS temp dir, removed on exit unless
# --keep; only the dir basename is printed with --keep):
SANCHO_KMS_DRILL_ALLOW_LIVE=1 \
  node scripts/ops/kms-rotation-drill.mjs --live [--keep]
```

Non-secret config: `SANCHO_KMS_DRILL_ALLOW_LIVE=1` (the live gate),
`SANCHO_DEV_KMS_KEY_FILE` / `SANCHO_DEV_KMS_RETIRED_KEY_FILES` (path names
for the boot-probe cases only in this port — the live drill generates its
own throwaway keys and passes them through the legacy spellings), and
`NODE_ENV`. Printed key ids are public fingerprints (truncated SHA-256
of the key), never key material; env values are never printed beyond the
production comparison below.

Fail-closed behaviour: a live run without `SANCHO_KMS_DRILL_ALLOW_LIVE=1`,
specifying both `--live` and `--dry-run`, an unknown argument, a missing
built dist, and any probe FAIL all exit 1. Under `NODE_ENV=production` the
drill is refused in **both** modes: a drill must not run against a
production host. That refusal is the drill's own guard, not the
provider's — since X16 the same local key-file provider
(`SANCHO_KMS_KEY_FILE`, 0600, exactly 32 bytes) is the production path
for `SANCHO_CMEK_ENABLED=true` in the sovereign server, while
managed-cloud providers remain embedder seams.

### Honest limits

- The provider landed at X16 (`LocalKmsKeyProvider` in
  `apps/api/src/crypto/local-kms-provider.ts`, with
  `DevKmsKeyProvider` kept as the compatibility alias this drill loads),
  so the live drill now runs against the built dist. AAD-bound
  tenant+case encryption exists at the manager/codec layer
  (`CmekManager` AAD options + `PhiCodec`, unit-tested including
  cross-tenant refusal); this drill still proves only the
  provider/manager envelope contract, not store-at-rest wiring, because
  the built-in case stores do not yet route records through the codec.
- The managed-provider contract (remote KMS, key revocation semantics,
  region pinning) is not implemented here: embedders implement
  `KmsKeyProvider` (+ optional `canDecryptDataKey`) and wire it via
  `AppDeps.kms` / `AppDeps.cmek`. The probes use the file-backed
  provider.

## Sovereign rehearsal (skeleton)

Script: `scripts/ops/sovereign-rehearsal.sh`. This is a **skeleton**: one
command that orchestrates the host-side checks already in this subset and
prints PASS/FAIL per stage. The full end-to-end rehearsal from the port
plan (optional item, E5-T3 decision: schema as owner → boot as app role →
synthetic grant/withdraw over HTTP → restart survival → unauthenticated
401 / cross-tenant denied) is **not** implemented here, and this script
itself never starts a container in any mode.

Stages, in order, each reported as one `PASS`/`FAIL` line (failed stages
print their captured output indented; a failure never aborts later stages):

1. **compose-config** — `docker compose -f docker-compose.sovereign.yml
   config -q`. The rendered config is captured and **discarded** on success
   (never printed); on failure only compose's var-naming error shows. The
   stage supplies no secrets: the required env (`POSTGRES_PASSWORD`,
   `POSTGRES_APP_PASSWORD`, `AUTH_JWT_SECRET`, `WEB_ORIGIN`) must already
   be set by the operator/CI, so a bare checkout honestly FAILs here. If
   docker compose is unavailable on the host the stage SKIPs with that
   reason rather than guessing. There is no separate live form — config
   render only, never `up`.
2. **pg-drill** — dry-run form (`bash scripts/ops/pg-drill.sh --dry-run`),
   or in live mode delegated to `pg-drill.sh --live`, which manages its own
   disposable container under its own gate
   (`SANCHO_PG_DRILL_ALLOW_LIVE=1` + disposable passwords).
3. **backup** — `backup.mjs --dry-run` against `--db`
   (`SANCHO_BACKUP_DB`, optional `--artifacts` from
   `SANCHO_BACKUP_ARTIFACTS`); in live mode delegated without `--dry-run`
   under backup.mjs's own plaintext gate.
4. **deletion-evidence** — `tombstone --dry-run` against
   `SANCHO_DELETION_TARGET` (out = `SANCHO_DELETION_OUT`, else a temp path
   that is never created); in live mode the tombstone really writes and
   therefore requires `SANCHO_DELETION_OUT` explicitly.

```sh
# Dry-run (default): runs the four stages above in dry/config form, writes
# no stage artifacts, starts nothing.
bash scripts/ops/sovereign-rehearsal.sh

# Live orchestration (refuses without the gate, before any stage runs):
SANCHO_REHEARSAL_ALLOW_LIVE=1 bash scripts/ops/sovereign-rehearsal.sh --live
```

In dry mode the three live-capable stages are additionally reported as
`SKIP <stage>-live` with the reason (live requires `--live` and
`SANCHO_REHEARSAL_ALLOW_LIVE=1`). Missing stage inputs are FAILs naming the
variable to set (`SANCHO_BACKUP_DB`, `SANCHO_DELETION_TARGET`, live-mode
`SANCHO_DELETION_OUT`) — a skip is never used to hide a missing input, and
SKIP (docker absent, or live stages in dry mode) is counted separately in
the summary. Exit 0 only when no stage FAILed; the summary line
(`rehearsal: N passed, N failed, N skipped (mode=...)`) is the verdict.

### Honest limits of this port

- Skeleton only: none of the full-rehearsal proofs (HTTP grant/withdraw,
  restart survival, 401/cross-tenant negatives, schema-as-owner boot) are
  implemented or claimed. Green here means "the four host-side dry/config
  stages passed", nothing more.
- Live mode delegates to each stage's own live command and gates; those
  paths were exercised in this port only up to their fail-closed refusals
  (no live stage, container, backup, or tombstone write was run for the
  port). A gated live pg-drill still needs the operator schema apply, built
  dist, and the `pg` driver.
- The compose stage is only as strong as the operator/CI environment: it
  renders the sovereign file, it does not prove the image builds or boots
  (the `pg` driver and RLS schema gaps from the compose header still
  apply).

## Inference mock profile (T7.7, opt-in only)

`docker-compose.sovereign.yml` carries one profile-gated service,
`sancho-inference-mock` (`python:3.11-slim`, inline HTTP server, published
on loopback `127.0.0.1:8000` only, on the `sancho-internal` network). It
answers every `POST` with the fixed labelled reply
`MOCK transcription (sancho-inference-mock): no real ASR was performed`
and performs **no transcription** — wiring tests only, never a stand-in
for a real ASR endpoint or for production traffic.

The canonical profile name is `mock-inference`; `mock` is accepted as a
short alias for the same service. Neither profile is on by default:

```sh
# Default sovereign render: exactly two services (postgres + API).
docker compose -f docker-compose.sovereign.yml config --services

# With the mock: three services, config render only (starts nothing).
docker compose -f docker-compose.sovereign.yml --profile mock-inference config -q
docker compose -f docker-compose.sovereign.yml --profile mock config -q
```

Starting the mock does not by itself point the API at it. The sovereign
defaults never reference the mock: `WHISPER_API_URL` is blank and
`PROVIDER_MODE` falls back to `sarvam` (the config live-mode default).
To wire the mock in, the operator must explicitly set all of:

- `PROVIDER_MODE=whisper`
- `WHISPER_API_URL=http://sancho-inference-mock:8000/v1/audio/transcriptions`
- a non-blank `WHISPER_API_KEY` in the local operator env (the whisper
  lane is configured only when key and URL are both non-blank; the mock
  ignores the key — never commit a real value for this)

together with `--profile mock-inference` (or `--profile mock`) on the
compose command. Pointing `WHISPER_API_URL` at a real operator-run
OpenAI-compatible ASR endpoint uses the same two env vars without the
profile. `scripts/check-config-env.mjs` guards the no-mock-default rule
(`PROVIDER_MODE` sarvam fallback, blank whisper URL by default, mock
loopback + `MOCK` label in the compose text).

There is deliberately **no KMS-mock service**: key management on this
base is the dev-file/managed provider concern (`SANCHO_CMEK_ENABLED` and
the KMS drill above), not a container to fake. This port was validated
with compose config renders only — no container was started, so mock
HTTP behaviour (fixed reply, content type) is asserted from the compose
text/render, not from a live request.
