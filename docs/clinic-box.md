# Clinic box

A Sancho install for one government primary health centre: one laptop, intermittent power, no reliable internet. The box prepares a self-contained directory with a SQLite store, per-clinician signing keys, signed receipts and dated backups. It needs no cloud account and no signup.

This is a deployment floor, not a clinical product. It does not add telemedicine, ABDM or new clinical features.

## What you need

- Node.js 22 or newer.
- About 1 GB free on the disk that holds the box. The box refuses to start below `CLINIC_MIN_FREE_BYTES` (default `1000000000`).
- 4 GB RAM. The default runtime is the deterministic local one; it does not load a model into RAM.
- A LAN or phone hotspot so the clinician device can reach the box. No internet is required after the first build.

The first install runs `npm ci` and builds the API and web app. That one step needs the repository and its pinned dependencies. After it, the box runs offline.

## Install

Linux or macOS:

```bash
./scripts/clinic-box.sh install
```

Windows PowerShell:

```powershell
./scripts/clinic-box.ps1 install
```

The default box is `.clinic/`. Choose another directory with `--dir <path>` (or `-Dir <path>`). The script prints:

- the box directory,
- the health URL on the box,
- the URL for the clinician device on the same LAN,
- an ASCII QR code for that URL,
- a one-time password for the first clinician account, unless you supplied one.

`./scripts/clinic-box.sh start` starts an already-prepared box without rebuilding. `status` prints the health response. `doctor` checks the disk, the store integrity, the accounts and every receipt signature.

### Options

| Option | Meaning |
|---|---|
| `--dir DIR` | Box directory. Default `.clinic/`. |
| `--no-start` | Prepare the box but do not run the server. |
| `--skip-build` | Use the existing `node_modules` and `dist`. For repeat installs and tests. |
| `--connected` | Keep outbound network enabled. Default is air-gapped. |
| `--admin-id ID` | First clinician account ID. Default `clinician-1`. |
| `--admin-name NAME` | First clinician display name. |
| `--admin-password PW` | First clinician password. Otherwise a one-time password is printed once. |

Environment equivalents: `CLINIC_DIR`, `CLINIC_ADMIN_ID`, `CLINIC_ADMIN_NAME`, `CLINIC_ADMIN_PASSWORD`, `API_PORT`, `HOST`, `CLINIC_MIN_FREE_BYTES`, `CLINIC_ORG_ID`.

## Air-gapped mode

`AIR_GAPPED=1` is the default on a box. It installs an application-layer guard before the API starts:

- Every outbound TCP socket to a public host is refused with a named error.
- Every `fetch` to a public host is refused before DNS.
- Loopback (`127.0.0.0/8`, `::1`) and private LAN ranges (`10/8`, `172.16/12`, `192.168/16`, link-local, IPv6 ULA) stay reachable, so the clinician device can use the box and a LAN model server can be used.
- The `/v1/health` response carries `clinic.airGapped: true` and `clinic.network: "air-gapped"`.

Set `AIR_GAPPED=0` only when you deliberately want the box to reach a cloud provider. The guard is at the application layer, inside this Node process. It is not a firewall, and it does not stop another program on the same laptop from using the network. For a hard boundary, also remove the default route at the operating-system level.

The gateway binds `HOST=0.0.0.0` so the clinician device on the LAN can reach it. Use the box only on a trusted clinic LAN or hotspot, and turn on the laptop firewall so the port is not exposed beyond that LAN.

### Local runtime choice

The box defaults to `PROVIDER_MODE=demo`: deterministic scripted chat, pre-recorded prompts and browser speech synthesis. Nothing leaves the process.

To use a model runtime on the same LAN, set `PROVIDER_MODE=whisper` and `WHISPER_API_URL=http://<private-lan-ip>:<port>/v1/audio/transcriptions` in the box `.env`. Air-gapped mode permits private addresses and refuses public ones, so a cloud endpoint fails with a named error rather than silently sending patient audio. The repository does not bundle model weights.

## Clinician identity

- Each clinician has one local account and one Ed25519 signing key in `<box>/accounts/<id>.key` (mode `0600`).
- `POST /v1/clinic/login` with the account ID and password returns a 12-hour bearer token. Passwords are stored as scrypt hashes.
- Approval in clinic mode requires that token. There is no shared demo admin and no unsigned approval path.
- If the account's key file is missing or does not match its public key, approval fails with `503 clinic_key_missing` and nothing is written.
- Every approval writes a signed receipt under `<box>/receipts/`: Ed25519 over canonical JSON binding the case ID, prescription ID, clinician ID, approval time and a SHA-256 of the prescription.

Add a clinician on the box:

```bash
node apps/api/dist/clinic/cli.js account add --dir .clinic --id dr-rao --name "Dr Rao"
node apps/api/dist/clinic/cli.js account list --dir .clinic
```

The password is read from `CLINIC_ACCOUNT_PASSWORD`; if it is unset, a one-time password is printed.

## Backup, verify, restore

```bash
./scripts/clinic-backup.sh                  # dated archive in <box>/backups/
./scripts/clinic-backup.sh verify FILE      # check without changing the box
./scripts/clinic-backup.sh restore FILE     # asks for RESTORE, then replaces the box
```

The archive is a gzip JSON bundle containing:

- a consistent SQLite snapshot taken with `VACUUM INTO`,
- the SHA-256 of the database bytes,
- the clinician account records and their private signing keys,
- every signed receipt.

A restore checks, before replacing any file:

1. the bundle format and the database SHA-256,
2. every receipt's Ed25519 signature against the backed-up public key,
3. every receipt against the prescription it names in the database snapshot,
4. the snapshot's `PRAGMA integrity_check`,
5. that every account's private key derives its stored public key.

A tampered receipt, a changed prescription or a changed database byte refuses the restore. The old files are moved aside with a `.pre-restore-<timestamp>` suffix, never deleted.

A refusal is machine-readable (M8): the CLI prints `<code>: <message>` — for example
`clinic_backup_database_tampered: the backup database does not match its SHA-256` — and exits
non-zero. Add `--json` to `backup`, `verify` or `restore` and the same refusal arrives on stdout as
`{"ok":false,"error":{"code","message"}}`. Success output is unchanged.

The archive (format 2) covers both stores: `<box>/data/sancho.db` and the durable FHIR store at
`<box>/data/fhir.db` added in M8. Each is snapshotted with SQLite's own `VACUUM INTO`, so a live WAL
file is never copied by hand, and the FHIR snapshot is integrity-checked and record-counted before
the archive is written. A tampered `fhir.db` inside an archive refuses as
`clinic_backup_fhir_database_tampered`, a corrupt one as `clinic_backup_fhir_database_corrupt`, and
a version-1 archive (which predates the FHIR store) as `clinic_backup_version_unsupported` — a
restore never rewrites a box short of its FHIR records. `doctor` prints
`fhir database integrity: <verdict>` and `fhir records: <count>` for the same file.

The archive contains private keys. Keep it on an encrypted drive and take a second copy off the box.

## Device reality

- **SQLite in WAL mode** with `synchronous = FULL` and `busy_timeout`. Each mutation is one transaction.
- **Integrity check on boot.** The box runs `PRAGMA integrity_check` and refuses to serve with `clinic_store_corrupt` when it is not `ok`.
- **Low disk refuses to start.** The message is `clinic_low_disk: <free> bytes free at <dir>; at least <threshold> required`.
- **Power cut.** A killed writer can lose its uncommitted transaction, but the store reopens, passes the integrity check and accepts new writes. The test suite kills a writer with `SIGKILL` during an open transaction and asserts this.
- **4 GB RAM.** The API, SQLite and the deterministic runtime fit; the web app is served as static files. Do not enable a large local model on a 4 GB box.

## Honest limits

- No telemedicine, ABDM/ABHA/HPR, pharmacy, labs or payments. This milestone is the deployment floor.
- Not a medical device. No clinical validation, CDSCO approval, CE marking or HIPAA claim.
- All fixture and demo data is synthetic. The box does not encrypt the SQLite file at rest; it relies on disk permissions and full-disk encryption if the clinic enables it.
- Air-gapped mode is an application-layer guard, not an OS firewall.
- The Windows script is the twin of the shell script; the automated install test runs the shell path on Linux.
