# Pilot rehearsal — one clinic day, in a container, 2026-12-05

Milestone: `sancho-M7-pilot-rehearsal`. Workdir `sancho-captain-M1`, branch `sancho/main`.

This is the first run of a whole clinic day across every layer that already shipped: clinic-box
install and boot (M2/M2b), language packs and the deterministic screen (M3), telemedicine ports
(M4), the pilot pack (M5) and the FHIR store port (M6). The brief said the pilot LOI promises a
day; this document is what the day actually did, timed and asserted, including where it does not
hold.

Nothing here is clinical evidence. All patients, utterances, fingerprints and keys are synthetic.
No live ASR, SFU or model provider was called; the call provider is the in-core fake and the FHIR
store is the in-core in-memory implementation.

**M8 note (2026-12-05).** `sancho-M8-rehearsal-fixes` closes the three code findings F2, F3 and F4
below and reran this day on the final tree. The M7 table and numbers stay as the record of the M7
run; the rerun's changed steps and the finding→commit→evidence mapping are in "M8 rerun" and
"Findings closed in M8". The human blockers are unchanged.

## How the run was made

- Merge `sancho/clinic-box` into `sancho/main` first (commit `c7581a4`, separate from this work).
  Conflicts were semantic in `apps/api/src/{app,server}.ts` and `apps/api/src/routes/cases.ts`:
  the Ed25519 signature gate (`trustedClinicianKeys`) and the clinic runtime now coexist. Both
  paths are kept: clinic mode selects the local clinician key, then the same approval gate and
  receipt commit apply. No logic was dropped to make the merge apply.
- `scripts/clinic-day-rehearsal.sh` is the committed runner. It is the deep replacement for the
  shallow health-only smoke at `scripts/clinic-box-container-smoke.sh:25`, and it uses the M2b
  method for the offline npm cache and the low-disk boot refusal.
- `scripts/clinic-day-rehearsal.mjs` drives the day and asserts each step. It writes
  `clinic-day.json`, `clinic-day.tsv` and `day.log` to the work output directory. Any failed
  assertion stops the day and exits non-zero.
- Run command on `dirgha-server` (clean container, no gateway, 4 GiB cap, no swap):

  ```bash
  CLINIC_REHEARSAL_WORK=/root/sancho-m7/container \
  CLINIC_REHEARSAL_NPM_CACHE=/root/.npm \
    bash scripts/clinic-day-rehearsal.sh
  ```

  The container is `node:24-bookworm-slim`, `--network sancho-rehearsal-internal` (a Docker
  `--internal` network: an interface, a private address, no gateway and no external route) and
  `--memory=4g --memory-swap=4g`. `npm ci --offline` runs from the primed npm cache; nothing is
  fetched after the container starts.

## Step table

Recorded run `2026-12-05T09:08:22Z` from a clone of the committed tree; the day itself took 3.426 s, and the whole container run (offline `npm ci`, build, install and day) took 54 s wall time.

| Step | Result | Seconds | Evidence line |
| :--- | :--- | ---: | :--- |
| 1 boot: install, doctor, LAN URL + QR, health | PASS | 0.882 | `airGapped=true \| integrity=ok \| store=sqlite \| receipts=0 \| lanInterface=present \| address=http://10.0.9.2:4077 \| qr=printed` |
| 2a Hindi chest pain escalates before any brief | PASS | 0.019 | `source=fixture-asr hi (pack hi-Deva machine_draft) + tap q_chest_pain=yes \| state=triggered \| action=emergency \| brief=not_compiled` |
| 2b Hinglish fever brief, source quotes, pack state | PASS | 0.025 | `facts=2 \| quotes="teen din se bukhaar hai"; "sar dard" \| pack=hi-Latn \| review_state=machine_draft \| unknowns=temperature \| pack_in_brief_schema=no (recorded gap)` |
| 2c Tamil fails closed, tap fallback offered | PASS | 0.001 | `state=unclear \| action=clinician_review_unclear \| tap_fallback=offered (ta question text present) \| tap_yes=emergency \| brief=not_compiled` |
| 3 clinician signature, separate-process verification | PASS | 0.489 | `clinician=dr-rehearsal \| receipt=dr-rehearsal \| separate_process=valid \| tampered=refused (receipt signature does not verify) \| case_status=approved` |
| 4 FHIR search, derivedFrom, consent, pack state | PASS | 0.016 | `search=Communication,Consent,DocumentReference,Encounter,Flag,Observation,Patient \| observations=2 \| derivedFrom=resolved \| consent=id+digest only \| pack_state_tag=machine_draft \| versions=1` |
| 5 call consent gate and call-path screening | PASS | 0.056 | `with_consent=recording \| provider_recording_starts=1 \| without_consent=not_recorded \| provider_starts_without_consent=0 \| production_pack=clinician_review_unclear \| harness_reviewed_pack=emergency \| call_chain=valid` |
| 6 backup, tamper, restore, doctor, low disk | PASS | 1.378 | `verify=valid \| tampered_verify=the backup database does not match its SHA-256 \| tampered_restore=refused, wrote nothing \| restore=ok \| doctor=receipts: 1 (valid signatures: 1) \| low_disk_method=threshold \| low_disk=clinic_low_disk` |
| 7 network audit and memory footprint | PASS | 0.543 | `interfaces=lo,eth0 \| raw_egress=unreachable \| guard=air_gap_blocked example.com \| airGapped=true \| network=air-gapped \| peak=1460.4MiB limit=4096MiB \| egress_attempts=0` |

What each step proves, in one line:

1. The box installs from the repository with no network, prints its LAN address and QR, refuses
   nothing at doctor time, and `/v1/health` reports `airGapped:true`, `databaseIntegrity:ok` and a
   SQLite store.
2. The three fixture patients follow the states the layers define. Hindi chest pain with an
   explicit tap answer reaches `emergency` through the deterministic screen and the code returns
   before any brief is compiled. The Hinglish fever case compiles a brief whose facts keep their
   source quotes and `AI-drafted` label, and its unanswered required key appears in `unknowns`.
   Tamil has no reviewed pack, so it fails closed to `clinician_review_unclear`; the bundled pack
   does carry Tamil question text, so the tap fallback is offered and a tap `yes` still escalates.
3. Approval requires the local clinician session and the account's own Ed25519 key, writes a
   receipt, and a separate `node` invocation verifies it. A one-byte signature change is refused
   with `receipt signature does not verify`.
4. The M6 port maps the approved case to FHIR resources: search by patient returns the Encounter,
   both Observations, the source-quote DocumentReference and the Consent; each Observation's
   `derivedFrom` resolves to the DocumentReference and its content decodes to the original
   transcript; the Consent carries the artefact id and digest as extensions and no artefact
   content; a machine-draft pack leaves `urn:sancho:pack-review-state` = `machine_draft` on every
   spoken-intake Observation; the receipt is a Binary of id + digest with no `data` element.
5. With a consent artefact bound, the provider is asked to record exactly once; without one, the
   session stays `not_recorded`, the refusal event is visible, and the provider is never asked.
   The production pack still returns `clinician_review_unclear` for the call segment; a
   harness-only reviewed pack (synthetic reviewer, never persisted, bundled packs untouched) makes
   the same segment escalate, proving the pipe. The call event chain verifies.
6. Backup verifies. A tampered database byte is refused at verify and at restore, and the box is
   byte-identical afterwards (database SHA-256 and receipt count unchanged, no `.pre-restore`
   files). A good restore succeeds and doctor reports one valid signature.
7. The container has no external route, a raw socket to `1.1.1.1:443` is unreachable, and the
   in-app guard refuses `https://example.com` by name (`air_gap_blocked`). The whole day ran in a
   container capped at 4 GiB with no swap, with a cgroup peak of 1460 MiB.

## M8 rerun (final tree, 2026-12-05)

Same runner and same command as above, from a fresh clone of the tree at `7f30cb6` (M7 + the three
fixes). All nine step assertions pass; the day took 3.981 s and the container peaked at 1386.1 MiB
against the 4 GiB cap. Two steps now assert more, because the fixes changed the surface:

| Step | Result | Seconds | Evidence line (M8) |
| :--- | :--- | ---: | :--- |
| 4 records: FHIR search, derivedFrom, consent, pack id, restart | PASS | 0.239 | `search=Communication,Consent,DocumentReference,Encounter,Flag,Observation,Patient \| observations=2 \| derivedFrom=resolved \| consent=id+digest only \| pack_state_tag=machine_draft \| pack_id_tag=hi-Latn \| persistence=reopen+separate-process (8 records, 1 versions) \| versions=1` |
| 6 evening: backup, tampered restore refused, good restore, doctor | PASS | 1.528 | `backup=/box/backups/sancho-backup-20261205-100214.json.gz \| verify=valid \| tampered_code=clinic_backup_database_tampered \| tampered_verify=clinic_backup_database_tampered: the backup database does not match its SHA-256 \| tampered_restore=refused, wrote nothing \| restore=ok \| doctor=receipts: 1 (valid signatures: 1) \| low_disk_method=threshold \| low_disk=clinic_low_disk` |

Steps 1, 2a–2c, 3, 5 and 7 reproduce their M7 evidence unchanged (boot 0.975 s, call 0.052 s,
network audit 0.549 s; `raw_egress=unreachable`, `airGapped=true`).

Step 4 now writes through the box's durable SQLite store at `<box>/data/fhir.db`, asserts the
Observation carries `urn:sancho:pack-id = hi-Latn` beside `machine_draft`, then closes the store and
reopens the same file **from a separate `node` process**: 8 records, the Encounter's single version
and the pack tag are all still there. That is a store restart, not yet an API-process restart (see
"What this does not prove").

## Failures found in the layers

| # | Finding | Where | Class |
| :-- | :--- | :--- | :--- |
| F1 | A case and its brief carry no language-pack identity or review state. The rehearsal can show them only from the in-process manifest; a stored case cannot answer "which pack produced this?". | `packages/core/src/case/schemas.ts:248-269` (CaseRecord has `languageDetected`/`languagesSpoken`, no pack id), `packages/core/src/brief/brief.ts:50-63` (BriefSchema has no pack field) | code |
| F2 | `FhirWriteContext.packId` is accepted but never written. `stampWriteContext` stamps only the session id and the pack review state, and `metaTags` writes only the mapping version and the review state, so the FHIR store keeps `machine_draft` but not the pack it came from. | `packages/core/src/fhir/port.ts:36-44` (field), `packages/core/src/fhir/port.ts:167-198` (never read), `packages/core/src/fhir/mapping.ts:92-99` | code |
| F3 | The FHIR store is durable only in memory. The port's in-memory implementation is what the day used; the HTTP adapter has an injected transport and no live server, and the M6 deployment decision is still unexecuted. The day proves mapping, search and provenance, not records across a box restart. | `packages/core/src/fhir/memory-store.ts:26`, `apps/api/src/providers/fhir-store.ts:14-28`, `docs/fhir-store-decision.md` | code / decision |
| F4 | A tampered backup is refused with prose, not its machine code. `runCli` prints `error.message`, so the operator sees "the backup database does not match its SHA-256" and not `clinic_backup_database_tampered`. The refusal itself is correct and wrote nothing. | `apps/api/src/clinic/cli.ts:210-216`, `apps/api/src/clinic/backup.ts:127-143` (`clinic_backup_database_tampered`) | code (low) |
| F5 | Spoken Hindi cannot escalate on its own. The bundled Hindi pack is `machine_draft`, so the phrase alone yields `unclear`; the day's Hindi emergency came from the explicit tap answer. This is the M3 design, not a new defect, but it is the reason a spoken-only patient cannot reach the emergency screen in Hindi today. | `packages/core/src/redflags/evaluate.ts:62-71`, `packages/core/src/language/packs.ts:330-348` | human (sign-off), already tracked as H2 |

## Findings closed in M8 (2026-12-05)

`sancho-M8-rehearsal-fixes` closes the code findings below on `sancho/main`. Each row names the
commit, the test that fails without the fix and the rehearsal evidence that shows it inside the day.

| Finding | Fix | Test evidence (run on `dirgha-server`) |
| :--- | :--- | :--- |
| F2 — `FhirWriteContext.packId` accepted but never written | `be3d1ad` — `urn:sancho:pack-id` stamped by `stampWriteContext` and by the mapping for spoken-intake facts; no pack id invented when the context has none | `packages/core/test/fhir-store.test.ts`: "stamps the exact pack id on a rehearsal-shaped written Observation", "invents no pack id when the write context carries none", "stamps the language-pack id next to the review state on spoken-intake facts"; day step 4 `pack_id_tag=hi-Latn` |
| F3 — FHIR records durable only in memory | `211021b` — `SqliteFhirStore` behind the same port on `node:sqlite`; create/update version history, port search filters shared with the in-memory store, `store_corrupt` refusal; `createFhirStoreFromEnv` selects it only when no HTTP server is configured | `apps/api/test/sqlite-fhir-store.test.ts`: close → reopen → search and history intact, corrupt file refuses, selection; day step 4 `persistence=reopen+separate-process (8 records, 1 versions)` |
| F4 — tampered restore refused with prose, not its code | `a184294` — CLI prints `<code>: <message>` and exits non-zero, `--json` emits `{"ok":false,"error":{code,message}}`, success output unchanged | `apps/api/test/clinic-cli.test.ts` (spawned process): tampered restore exits non-zero with `clinic_backup_database_tampered`, database hash unchanged; good restore/verify exit 0; day step 6 `tampered_code=clinic_backup_database_tampered` |
| Rerun — the day proves the fixes end to end | `7f30cb6` — runner extended in step 4 and step 6 | 9/9 steps PASS in a fresh air-gapped container, 3.981 s, peak 1386.1 MiB |

**F1 is not closed by M8.** The stored *case* and *brief* still carry no language-pack identity or
review state; the FHIR meta now does. A clinician can see the pack id on the FHIR Observation but a
case read from the case store still cannot answer "which pack produced this?" — that needs the pack
sidecar or case field F1 describes, and is the first item in the code blockers below.

Integrate-first note (POLICY.md): these fixes wire the existing M3/M6 components and point the
existing port at `node:sqlite` (Node's stdlib SQLite, already the box's case-store engine). No npm
dependency was added; the lockfile and NOTICE are unchanged. Medplum and HAPI FHIR (Apache-2.0)
remain the hosted-server candidates — building a FHIR server is still out of scope.

Harness limitations, named so they are not counted as layer failures:

- The M2b tmpfs low-disk method could not run inside the container: `mount -t tmpfs` is denied
  without `CAP_SYS_ADMIN`. The run used the same preflight path with
  `CLINIC_MIN_FREE_BYTES=9007199254740991`, which refuses with `clinic_low_disk`
  (`apps/api/src/clinic/preflight.ts:29-38`). The host-mode iteration on `dirgha-server` mounted a
  4 MiB tmpfs and produced the same refusal.
- With `--network none` the container has only `lo`, so the printed address was `127.0.0.1` and
  no LAN interface existed. The recorded run uses a Docker `--internal` network (no gateway, no
  external route) so the LAN/QR path is exercised and prints `http://10.0.9.2:4077`. A real box
  prints its host LAN address.
- The rehearsal's harness-only reviewed pack is created in memory by `reviewPack` with a synthetic
  reviewer. It is labelled as such in the transcript; `bundledLanguagePacks` is asserted to stay
  `machine_draft`.

## Remaining pilot blockers

### Code (ours to fix before a pilot)

1. **Pack provenance in the record (F1) — closed by M9.** `5ecb1bf` puts `packId` and
   `packReviewState` on every fact (explicit null when no pack produced it, `tap` for a button
   answer) and through the brief, so a case read from the store answers "which pack produced this?".
2. **Durable FHIR records (F3) — closed for the box; the hosted decision is still open (human).**
   `211021b` added the SQLite store; `3d41d21` puts `fhir.db` in the archive with named tamper
   refusals and a tested restore; `cba4156` opens it on the boot path and serves it over the API, and
   the rehearsal now kills and restarts the API process. What remains is the hosting decision
   (item 1 under Human): Medplum or HAPI, replacement of the fetch skeleton with the chosen SDK, and
   a live-server round trip.
3. **Machine-readable refusal in the backup CLI (F4) — closed.** Refusals print
   `<code>: <message>` and `--json` emits the same refusal structurally; runbook wording is now
   literally true.
4. **Wire the day into a repeatable gate.** Still open. The script is committed and green, but it is
   not part of `npm run gates` because it needs Docker and a primed npm cache. Decide whether CI
   runs it nightly on `dirgha-server` or by hand before a pilot, and record the decision.

### Human (Salik / clinician / legal)

1. **Hindi and Hinglish pack sign-off (M3 H2).** Without a named clinician review, spoken
   phrases fail closed and only taps escalate. The recall harness and consent rules already pass;
   what is missing is the signature.
2. **Tamil pack.** There is no Tamil language pack, only Tamil question text for the tap fallback.
   Spoken Tamil is honestly unsupported.
3. **4 GB hardware claim.** The container fit is now measured (peak 1460 MiB with install, build
   and the whole day under a 4 GiB/no-swap cap), but a real 4 GB laptop also runs the OS, a
   browser and the clinician's device. The physical-box test is still owed; it is not claimed
   here.
4. **Pilot day itself.** LOI/SOW (M5), the observing clinician, and the decision on what the
   clinician is allowed to do with an unreviewed instruction remain human gates.
5. **ABHA/ABDM identity.** The FHIR Patient carries an empty ABHA identifier by design; linking a
   real ABHA number is outside this milestone and remains a legal/identity decision.

## Gates on the M7 tree

Run on `dirgha-server` from a fresh clone of the milestone commit, `npm ci` from the primed cache:

| Gate | Result |
| :--- | :--- |
| `npm run typecheck` | pass |
| `npm test` | 112 files, 775 tests pass (core 224, governance 31, cloud-adapters 13, api 241, web 206, root 60) |
| `npm run gates` | typecheck, lint, test, build, size, licences, notices, security-audit pass |
| `npm run e2e` | 51 Playwright tests pass |

M6 baseline was 755 tests + 51 e2e; the difference is the clinic-box suites brought in by the
merge (M2/M2b), not a change in the rehearsal.

## Gates on the M8 final tree

Run on `dirgha-server` from a fresh clone of `7f30cb6` (the M8 fixes), `npm ci` from the primed
cache. Every command below ran there; none ran on the laptop.

| Gate | Result |
| :--- | :--- |
| `npm run typecheck` | pass |
| `npm run lint` | 0 errors, 7 pre-existing warnings |
| `npm test` | 114 files, 783 tests pass (core 227, governance 31, cloud-adapters 13, api 246, web 206, root 60) |
| `npm run gates` | typecheck, lint, test, build, size, licences, notices, security-audit pass |
| `npm run e2e` | 51 Playwright tests pass |

M7 baseline was 775 tests + 51 e2e; M8 adds 8 unit tests (3 core pack-id, 4 SQLite store, 1 spawned
CLI) and no e2e change. The rehearsal rerun above is the ninth-step evidence for the same tree.

## Findings closed in M9 (2026-12-05)

`sancho-M9-persistence-completeness` closes the three code findings M8 left open. It does not move a
human blocker: the sign-off, Tamil pack, terminology licences (R3), hosting choice and live-server
decision are unchanged and are carried forward verbatim in "Remaining pilot blockers" below.

| Finding | Fix | Test evidence (run on `dirgha-server`) |
| :--- | :--- | :--- |
| F1 — a case and its brief carry no language-pack identity or review state | `5ecb1bf` — `ReportedFact` and `BriefReportedFact` carry `packId` and `packReviewState` as required nullable fields, so omitting them is a schema failure; `FactSource` gains `tap`, which may never claim a pack and is not labelled as model output; extraction names the pack that covers the spoken language and an explicit null when none does; the brief row renders both | `packages/core/test/case-schemas.test.ts` (pack id + state travel together, tap refusal, omission refused); `packages/core/test/brief.test.ts` (Hinglish brief hi-Latn/machine_draft, tap fact null + source tap, mixed brief); `apps/api/test/extract.test.ts`; day step 2b: `pack_in_brief=hi-Latn/machine_draft,hi-Latn/machine_draft`, `tap_fact=null_pack source=tap draft_label=none` |
| FHIR store missing from the clinic archive | `3d41d21` — archive format 2 stores both `sancho.db` and `fhir.db`, each through SQLite `VACUUM INTO` (never a raw copy of a live WAL); a tampered FHIR file refuses as `clinic_backup_fhir_database_tampered`, a corrupt one as `clinic_backup_fhir_database_corrupt`, and a version-1 archive as `clinic_backup_version_unsupported`; restore rewrites `fhir.db` and its sidecars; doctor prints its integrity and logical record count | `apps/api/test/clinic-backup.test.ts`; day step 6: `fhir_in_backup=10 records`, `tampered_fhir_code=clinic_backup_fhir_database_tampered`, `restored_search=8 records, 2 versions` |
| F3 — no API-process restart was ever proven, because the boot path never opened the FHIR store (`createFhirStoreFromEnv` had no caller) | `cba4156` — `server.ts` opens `<box>/data/fhir.db` through the one selection function and passes it to preflight and the app; `routes/fhir.ts` is a clinician-only surface over the existing port (create, update, read, history, patient/date search), not a FHIR server | `apps/api/test/fhir-routes.test.ts`; day step 4: `write=api restart=kill+start`, `persistence=8 records, 2 versions`, `doctor=fhir records: 10` |

Integrate-first note (POLICY.md): M9 added no dependency and no new component. It wires the M3 pack
registry and review-state machine into the fact record, points the existing `VACUUM INTO` backup path
at the file M8 added, and gives the existing `FhirStore` port its first caller. Medplum and HAPI FHIR
(Apache-2.0) remain the hosted-server candidates; the lockfile and NOTICE are unchanged.

### The M9 rehearsal rerun

Same runner, same command, fresh air-gapped container: **9/9 steps PASS in 5.329 s**, the container
peaked at **1381.3 MiB** against the 4 GiB/no-swap cap. Step timings (seconds): 1 → 0.819, 2a →
0.017, 2b → 0.026, 2c → 0.002, 3 → 0.436, 4 → 1.328, 5 → 0.051, 6 → 2.099, 7 → 0.539.

Three assertions are new or stronger than M8:

- **Step 2b** checks the stored case and the compiled brief fact by fact: each spoken fact names
  `hi-Latn` and `machine_draft`, and a tap fact in the same brief carries an explicit null pack, the
  `tap` source and no AI-drafted label. A missing pack is present as a null, never as an omission.
- **Step 4** writes the mapped resources **through the running API**, makes a second `Encounter`
  version over HTTP, then **kills the API process and starts a new one** against the same box
  volume. Search still finds 8 patient-linked records, the `Encounter` still has 2 versions, the
  pack tag survived, and `doctor` (with the API stopped) reports `fhir database integrity: ok` and
  `fhir records: 10` — 10 stored resources, of which 8 are linked to the patient.
- **Step 6** proves the FHIR store is inside the archive (`fhir_in_backup=10 records`), that a
  tampered `fhir.db` is refused by name with the live file byte-identical afterwards, and that a
  good restore brings records back **searchable through the API** (`restored_search=8 records, 2
  versions`).

The full transcript is written by the runner to `<work>/out/clinic-day.tsv` and
`<work>/out/clinic-day.json`.

## Gates on the M9 final tree

Run on `dirgha-server` from a clone of the milestone commits, `npm ci` from the primed cache. Every
command below ran there; none ran on the laptop.

| Gate | Result |
| :--- | :--- |
| `npm run typecheck` | pass |
| `npm run lint` | 0 errors, 7 pre-existing warnings |
| `npm test` | 115 files, 794 tests pass (core 231, governance 31, cloud-adapters 13, api 253, web 206, root 60) |
| `npm run gates` | typecheck, lint, test, build, size, licences, notices, security-audit, e2e all pass |
| `npm run e2e` | 51 Playwright tests pass |
| clinic-day rehearsal | 9/9 steps PASS, 5.329 s, peak 1381.3 MiB |

M8 baseline was 783 tests + 51 e2e. M9 adds 11 unit tests (5 for F1, 3 for the FHIR store in the
archive, 3 for the FHIR route/restart) and no e2e change.

## What this does not prove

- It does not prove clinical safety, diagnostic accuracy or that any language is supported for
  spoken intake. Packs are `machine_draft`.
- It does not prove a real FHIR server accepts the adapter's requests. The box serves its own SQLite
  store behind the port (M9); the hosted Medplum/HAPI decision is still open, and the HTTP adapter
  is still exercised only against a local fake handler.
- It does not prove the 4 GB claim on real hardware.
- It does not replace the human signature, the LOI or the legal review.
