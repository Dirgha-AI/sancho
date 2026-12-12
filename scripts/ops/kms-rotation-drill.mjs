#!/usr/bin/env node
/**
 * KMS rotation drill (sovereign subset port; runbook: docs/ops/backup.md,
 * section "KMS rotation drill (kms-rotation-drill)").
 *
 * Synthetic-only and disposable. It probes the dev file-backed KMS provider
 * through the built envelope manager (CmekManager + DevKmsKeyProvider from
 * apps/api/dist/crypto) — the provider interface a managed KMS implements —
 * using two throwaway 32-byte key files generated in a temp dir:
 *
 *   node scripts/ops/kms-rotation-drill.mjs            # dry-run (default)
 *   node scripts/ops/kms-rotation-drill.mjs --dry-run  # same, explicit
 *   SANCHO_KMS_DRILL_ALLOW_LIVE=1 \
 *     node scripts/ops/kms-rotation-drill.mjs --live [--keep]
 *
 * Dry-run is the default and writes nothing: no temp dir, no key files, no
 * dist loads — it validates config and prints the probe plan. Live mode
 * requires --live AND SANCHO_KMS_DRILL_ALLOW_LIVE=1 (fail closed, like
 * pg-drill.sh) and the built dist; it fails closed naming the first missing
 * prerequisite before generating any key. Live probes (each a PASS/FAIL
 * line, exit 1 on any failure; see KMS_DRILL_PROBES in lib.mjs):
 *
 *   envelope_round_trip      encrypt a synthetic payload under key A; the
 *                            envelope names A's fingerprint, the synthetic
 *                            marker is absent from the ciphertext envelope,
 *                            and decrypt returns the payload.
 *   retired_key_decrypt_only rotate to key B primary with A retired
 *                            (SANCHO_DEV_KMS_RETIRED_KEY_FILES): the key-A
 *                            envelope still decrypts, encrypting under the
 *                            retired key is refused.
 *   new_writes_under_primary new envelopes name key B; the old key-A
 *                            envelope is unchanged.
 *   wrong_key_refusal        key B only (no retired A): reading the key-A
 *                            envelope throws and leaves it unchanged.
 *   boot_probe_failure       provider construction fails closed when the
 *                            key-file env var is unset, the file is missing,
 *                            or it does not hold exactly 32 bytes.
 *
 * Production guard: under NODE_ENV=production the drill is refused in both
 * modes (validateKmsDrillConfig) — the dev file provider is dev/test-only
 * and this drill must not bless it for production. Printed key ids are
 * public fingerprints (truncated SHA-256), never key material. Without
 * --keep the temp dir (throwaway keys + synthetic envelope) is removed;
 * with --keep only its basename is printed — delete it when done.
 *
 * Scope vs the private donor: the donor proved rotation through a SQLite
 * case store (core + SqliteCaseStore + PhiCodec AAD binding). This port
 * proves the provider/manager envelope contract only (no store, no AAD);
 * store-level proof stays with the PG drill / future codec port. Exit
 * codes: 0 = plan printed (dry-run) or every live probe PASS, 1 = refusal
 * or any probe FAIL.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  KMS_DRILL_ALLOW_LIVE_ENV,
  KMS_DRILL_PROBES,
  kmsDrillPlan,
  loadKmsDrillConfig,
  parseCli,
  validateKmsDrillConfig,
} from "./lib.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const load = (rel) => import(pathToFileURL(resolve(repoRoot, rel)).href);
const DIST_FILES = [
  "apps/api/dist/crypto/dev-kms-provider.js",
  "apps/api/dist/crypto/cmek-manager.js",
];

const failures = [];
function check(label, condition) {
  console.log(`${condition ? "PASS" : "FAIL"} ${label}`);
  if (!condition) failures.push(label);
}

function fail(message) {
  console.error(`kms-rotation-drill: ${message}`);
  process.exit(1);
}

async function main() {
  const args = parseCli(process.argv.slice(2), {
    options: [],
    flags: ["help", "dry-run", "live", "keep"],
  });
  if (args.help) {
    console.log("usage: node scripts/ops/kms-rotation-drill.mjs [--dry-run | --live [--keep]]");
    console.log(`  live requires ${KMS_DRILL_ALLOW_LIVE_ENV}=1 and the built apps/api dist (dev-kms-provider + cmek-manager)`);
    return;
  }
  const config = validateKmsDrillConfig(loadKmsDrillConfig());
  const wantLive = args.live === true;
  const wantDry = args["dry-run"] === true;
  if (wantLive && wantDry) {
    fail("specify only one of --live / --dry-run");
  }

  if (!wantLive) {
    console.log("kms-rotation-drill dry-run plan (writes nothing, generates no keys):");
    for (const step of kmsDrillPlan(config)) {
      console.log(`dry-run: ${step}`);
    }
    console.log(`dry-run: probes: ${KMS_DRILL_PROBES.join(", ")}`);
    console.log("dry-run: no files written");
    return;
  }

  if (!config.allowLive) {
    fail(`refusing live run without ${KMS_DRILL_ALLOW_LIVE_ENV}=1 (dry-run is the default; it writes nothing)`);
  }
  const missingDist = DIST_FILES.filter((rel) => !existsSync(resolve(repoRoot, rel)));
  if (missingDist.length > 0) {
    fail(
      `built dist missing (${missingDist.join(", ")}); build the api dist first (requires the landed dev-KMS codec/provider port) — refusing to drill without the provider under test`,
    );
  }

  const keep = args.keep === true;
  const dir = mkdtempSync(join(tmpdir(), "sancho-kms-drill-"));
  try {
    const [{ CmekManager }, { DevKmsKeyProvider }] = await Promise.all([
      load("apps/api/dist/crypto/cmek-manager.js"),
      load("apps/api/dist/crypto/dev-kms-provider.js"),
    ]);

    // Throwaway keys only: generated here, mode 0600, removed on exit.
    const keyAFile = join(dir, "kms-key-a.bin");
    const keyBFile = join(dir, "kms-key-b.bin");
    writeFileSync(keyAFile, randomBytes(32), { mode: 0o600 });
    writeFileSync(keyBFile, randomBytes(32), { mode: 0o600 });

    const marker = "SYNTHETIC_KMS_DRILL_A";
    const payload = JSON.stringify({ marker, synthetic: true });

    // Probe: envelope round-trip under key A.
    const kmsA = DevKmsKeyProvider.fromEnvironment({ SANCHO_DEV_KMS_KEY_FILE: keyAFile });
    const managerA = new CmekManager(kmsA);
    const envelopeA = await managerA.encrypt(kmsA.keyId, Buffer.from(payload, "utf8"));
    const envelopeASnapshot = JSON.stringify(envelopeA);
    check(`envelope names key A fingerprint (${kmsA.keyId})`, envelopeA.keyId === kmsA.keyId);
    check(
      "synthetic marker absent from envelope ciphertext",
      !JSON.stringify(envelopeA).includes(marker),
    );
    const roundTrip = await managerA.decrypt(envelopeA);
    check(
      "envelope decrypts back to the synthetic payload",
      roundTrip.toString("utf8") === payload,
    );

    // Probe: rotation — B primary, A retired (decrypt-only).
    const kmsRotated = DevKmsKeyProvider.fromEnvironment({
      SANCHO_DEV_KMS_KEY_FILE: keyBFile,
      SANCHO_DEV_KMS_RETIRED_KEY_FILES: keyAFile,
    });
    const managerRotated = new CmekManager(kmsRotated);
    check("rotated primary is key B (different fingerprint)", kmsRotated.keyId !== kmsA.keyId);
    if (typeof kmsRotated.canDecryptDataKey === "function") {
      check(
        "retired key A is decrypt-capable after rotation",
        (await kmsRotated.canDecryptDataKey(kmsA.keyId)) === true,
      );
    }
    check(
      "retired key A is not encrypt-capable after rotation",
      (await kmsRotated.isKeyActive(kmsA.keyId)) === false,
    );
    const afterRotation = await managerRotated.decrypt(envelopeA);
    check(
      "key-A envelope still decrypts after rotation (retired key unwraps)",
      afterRotation.toString("utf8") === payload,
    );
    let retiredEncryptRefused = false;
    try {
      await managerRotated.encrypt(kmsA.keyId, Buffer.from(payload, "utf8"));
    } catch {
      retiredEncryptRefused = true;
    }
    check("encrypting under the retired key A is refused", retiredEncryptRefused);

    // Probe: new writes name the new primary; the old envelope is untouched.
    const envelopeB = await managerRotated.encrypt(kmsRotated.keyId, Buffer.from(payload, "utf8"));
    check(
      `new writes encrypt under key B fingerprint (${kmsRotated.keyId})`,
      envelopeB.keyId === kmsRotated.keyId,
    );
    check(
      "key-A envelope unchanged by the new write (still names key A, same ciphertext)",
      envelopeA.keyId === kmsA.keyId && JSON.stringify(envelopeA) === envelopeASnapshot,
    );

    // Probe: wrong-key-only read fails closed and does not mutate the envelope.
    const kmsWrong = DevKmsKeyProvider.fromEnvironment({ SANCHO_DEV_KMS_KEY_FILE: keyBFile });
    const managerWrong = new CmekManager(kmsWrong);
    const envelopeABefore = envelopeASnapshot;
    let wrongThrew = false;
    try {
      await managerWrong.decrypt(envelopeA);
    } catch {
      wrongThrew = true;
    }
    check("key-A envelope fails closed without retired key A (wrong-key-only)", wrongThrew);
    check("failed read left the key-A envelope unchanged", JSON.stringify(envelopeA) === envelopeABefore);
    const bStillReads = await managerWrong.decrypt(envelopeB);
    check("wrong-key-only provider still reads key-B envelopes", bStillReads.toString("utf8") === payload);

    // Probe: boot failures refuse closed (unset var, missing file, bad length).
    let unsetThrew = false;
    try {
      DevKmsKeyProvider.fromEnvironment({});
    } catch {
      unsetThrew = true;
    }
    check("boot probe: unset SANCHO_DEV_KMS_KEY_FILE is refused", unsetThrew);

    let missingThrew = false;
    try {
      DevKmsKeyProvider.fromEnvironment({ SANCHO_DEV_KMS_KEY_FILE: join(dir, "no-such-key.bin") });
    } catch {
      missingThrew = true;
    }
    check("boot probe: missing key file is refused", missingThrew);

    const shortKeyFile = join(dir, "kms-key-short.bin");
    writeFileSync(shortKeyFile, randomBytes(5), { mode: 0o600 });
    let shortThrew = false;
    try {
      DevKmsKeyProvider.fromEnvironment({ SANCHO_DEV_KMS_KEY_FILE: shortKeyFile });
    } catch {
      shortThrew = true;
    }
    check("boot probe: key file that is not exactly 32 bytes is refused", shortThrew);
  } catch (error) {
    // Provider errors name variables/fingerprints only; still, never echo
    // anything beyond the message, and record a crash as a failure.
    console.error(`kms-rotation-drill: ${error instanceof Error ? error.message : "drill failed"}`);
    failures.push("drill crashed");
  } finally {
    if (keep) {
      console.log(`KEEP ${basename(dir)} (in the OS temp dir; synthetic data + throwaway keys — delete when done)`);
    } else {
      rmSync(dir, { recursive: true, force: true });
      console.log(`CLEANUP removed ${basename(dir)}`);
    }
  }

  if (failures.length > 0) {
    console.error(`kms-rotation-drill: ${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log("kms-rotation-drill: OK");
}

main().then(
  () => process.exit(0),
  (error) => fail(error instanceof Error ? error.message : "drill failed"),
);
