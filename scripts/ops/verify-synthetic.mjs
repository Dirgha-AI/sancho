#!/usr/bin/env node
/**
 * Post-restore verification for the PG backup/restore drill. Part of
 * pg-drill.sh; can also be run standalone against the restored disposable
 * database (see docs/ops/backup.md, "Postgres drill (pg-drill)"):
 *
 *   SANCHO_DATABASE_URL=postgres://owner/... \
 *   SANCHO_DRILL_APP_URL=postgres://restricted/... \
 *   SANCHO_PG_DRILL_DIR=<workdir> node scripts/ops/verify-synthetic.mjs
 *
 * Checks — every line is PASS/FAIL and any failure exits 1:
 * - case A decrypts under its tenant with the synthetic marker; the raw
 *   column does not contain the marker; cross-tenant store reads are empty;
 * - RLS isolation probe: raw SQL under the restricted role with the OTHER
 *   tenant in app.tenant_id returns 0 cases / 0 consent events, while the
 *   owning tenant returns rows (restore kept data + RLS);
 * - consent-ledger probes: org A's chain verifies, org B's (empty,
 *   pre-ledger legacy) verifies as genesis-only, the fold denies A's
 *   withdrawn grant and fails closed for B, and the same-transaction
 *   outcome holds — A's events match A's stored consents by kind counts
 *   (the store appends each event in the consent's transaction, so the two
 *   histories cannot diverge by a crash; this probe checks that outcome);
 * - receipt chain verify: linkage + hash recompute over the chain file
 *   (SANCHO_PG_DRILL_RECEIPTS, else receipts.json in the drill workdir).
 *   Signatures are NOT checked by this probe.
 *
 * Sovereign port notes: --dry-run validates config and prints the probe
 * plan only (no database, dist, or file reads; writes nothing). A live run
 * fails closed when env, seed file, built dist, or the pg driver is absent.
 * Chain checks use the pure helpers in lib.mjs (structure + digests); schema
 * validation remains the core's job when its dist is available. Connection
 * URLs are never printed. Legacy DRILL_DIR is accepted as a fallback for
 * SANCHO_PG_DRILL_DIR.
 */
import { existsSync, readFileSync, writeSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  PG_DRILL_PROBE_SQL,
  PG_DRILL_PROBES,
  consentLedgerMatchesConsents,
  loadPgDrillConfig,
  parseCli,
  pgDrillPlan,
  validatePgDrillConfig,
  verifyConsentChainLinks,
  verifyReceiptChainLinks,
} from "./lib.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const load = (rel) => import(pathToFileURL(resolve(repoRoot, rel)).href);
const DIST_FILES = [
  "apps/api/dist/store/postgres-rls-store.js",
  "apps/api/dist/crypto/cmek-manager.js",
  "apps/api/dist/crypto/dev-kms-provider.js",
  "apps/api/dist/crypto/phi-codec.js",
  "apps/api/dist/middleware/consent.js",
  "packages/core/dist/index.js",
];

const failures = [];
function check(label, condition) {
  writeSync(1, `${condition ? "PASS" : "FAIL"} ${label}\n`);
  if (!condition) failures.push(label);
}

function drillDirOf(env) {
  const value = env.SANCHO_PG_DRILL_DIR ?? env.DRILL_DIR;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** @param {unknown} value @returns {any} parsed JSONB cell (object passthrough) */
function cellJson(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

async function main() {
  const args = parseCli(process.argv.slice(2), { options: [], flags: ["help", "dry-run"] });
  if (args.help) {
    console.log("usage: node scripts/ops/verify-synthetic.mjs [--dry-run]");
    console.log("  live: SANCHO_DATABASE_URL + SANCHO_DRILL_APP_URL + SANCHO_PG_DRILL_DIR required");
    return;
  }
  const config = validatePgDrillConfig(loadPgDrillConfig());
  const drillDir = drillDirOf(process.env);
  const seedPath = config.seedPath ?? (drillDir !== undefined ? join(drillDir, "seed.json") : undefined);

  if (args["dry-run"] === true) {
    if (seedPath === undefined) {
      throw new Error("SANCHO_PG_DRILL_DIR (or SANCHO_PG_DRILL_SEED) is required (seed.json would be read from there)");
    }
    console.log("dry-run: read-only probe plan (no database contacted, no files read or written):");
    for (const step of pgDrillPlan(config)) {
      console.log(`dry-run:   ${step}`);
    }
    for (const probe of PG_DRILL_PROBES) {
      const sql = probe.sql.length > 0 ? probe.sql.join(" ;; ") : "(file-based receipt chain verify; no SQL)";
      console.log(`dry-run:   probe ${probe.id}: ${sql}`);
    }
    console.log(`dry-run: seed file: ${basename(seedPath)}`);
    console.log("dry-run: no files written");
    return;
  }

  const ownerUrl = (process.env.SANCHO_DATABASE_URL ?? "").trim();
  const restrictedUrl = (process.env.SANCHO_DRILL_APP_URL ?? "").trim();
  if (ownerUrl.length === 0) throw new Error("SANCHO_DATABASE_URL is required");
  if (restrictedUrl.length === 0) throw new Error("SANCHO_DRILL_APP_URL is required (restricted RLS role URL)");
  if (seedPath === undefined) throw new Error("SANCHO_PG_DRILL_DIR is required (seed.json is read from there)");

  const seed = JSON.parse(readFileSync(seedPath, "utf8"));

  const missingDist = DIST_FILES.filter((rel) => !existsSync(resolve(repoRoot, rel)));
  if (missingDist.length > 0) {
    throw new Error(`built dist missing (${missingDist.join(", ")}); build core + api first — refusing to verify without the store factory`);
  }
  const pg = await import("pg").catch(() => {
    throw new Error('the "pg" package is not installed. Install it with: npm install -w apps/api pg');
  });

  const [
    { createPostgresRlsCaseStore },
    { CmekManager },
    { DevKmsKeyProvider },
    { PhiCodec },
    { requireCloudConsent },
  ] = await Promise.all([
    load("apps/api/dist/store/postgres-rls-store.js"),
    load("apps/api/dist/crypto/cmek-manager.js"),
    load("apps/api/dist/crypto/dev-kms-provider.js"),
    load("apps/api/dist/crypto/phi-codec.js"),
    load("apps/api/dist/middleware/consent.js"),
  ]);

  const kms = DevKmsKeyProvider.fromEnvironment();
  const codec = new PhiCodec(new CmekManager(kms), kms.keyId);
  const store = await createPostgresRlsCaseStore({
    connectionString: ownerUrl,
    codec,
    initializeSchema: false,
  });

  // Decrypt + tenant isolation through the store.
  const caseA = await store.get(seed.caseA, seed.orgA);
  check("case A decrypts under org A with marker", caseA?.transcriptEnglish === seed.markerA);
  check("case A carries grant+withdrawal records", caseA?.consents.length === 2);
  check("case A is invisible to org B", (await store.get(seed.caseA, seed.orgB)) === undefined);
  const caseB = await store.get(seed.caseB, seed.orgB);
  check("case B decrypts under org B with marker", caseB?.transcriptEnglish === seed.markerB);

  // Ciphertext at rest (owner connection bypasses RLS; reads the raw column).
  const ownerPool = new pg.Pool({ connectionString: ownerUrl });
  let eventsA = [];
  let eventsB = [];
  let ledgerError = false;
  try {
    const raw = await ownerPool.query(PG_DRILL_PROBE_SQL.rawCaseColumn, [seed.caseA]);
    const text = raw.rows[0]?.t ?? "";
    check("raw case column is non-empty ciphertext without the marker", text.length > 0 && !text.includes(seed.markerA));

    // Raw ledger rows (owner read) feed the pure chain + correspondence probes.
    try {
      const rowsA = await ownerPool.query(PG_DRILL_PROBE_SQL.consentEventsForOrg, [seed.orgA]);
      eventsA = rowsA.rows.map((row) => cellJson(row.record_json));
      const rowsB = await ownerPool.query(PG_DRILL_PROBE_SQL.consentEventsForOrg, [seed.orgB]);
      eventsB = rowsB.rows.map((row) => cellJson(row.record_json));
    } catch {
      ledgerError = true;
    }
  } finally {
    await ownerPool.end().catch(() => undefined);
  }

  // Ledger chains + same-transaction outcome + fold decisions.
  const storeEventsA = await store.consentLedgerEvents(seed.orgA).catch(() => []);
  check(
    "org A chain kinds are granted,withdrawn in order",
    storeEventsA.map((e) => e.kind).join(",") === "granted,withdrawn",
  );
  check("org A chain verifies", !ledgerError && verifyConsentChainLinks(eventsA).valid === true);
  check("org B chain is empty (legacy pre-ledger state)", !ledgerError && eventsB.length === 0);
  check("org B chain verifies", !ledgerError && verifyConsentChainLinks(eventsB).valid === true);

  // Same-transaction outcome: owner-read consents for case A must pair
  // 1:1 with org A's events for that case, by granted/withdrawn counts.
  let sameTx = false;
  if (!ledgerError) {
    const pool2 = new pg.Pool({ connectionString: ownerUrl });
    try {
      const cons = await pool2.query(PG_DRILL_PROBE_SQL.consentsForCase, [seed.caseA]);
      const caseEventsA = eventsA.filter((event) => event?.caseId === seed.caseA);
      sameTx =
        consentLedgerMatchesConsents(caseEventsA, cons.rows).valid &&
        verifyConsentChainLinks(caseEventsA).valid === true;
    } catch {
      sameTx = false;
    } finally {
      await pool2.end().catch(() => undefined);
    }
  }
  check("consent ledger matches stored consents (same-transaction outcome, org A)", sameTx);

  const at = (minute) => new Date(Date.UTC(2026, 10, 18, 10, minute)).toISOString();
  const checkConsent = requireCloudConsent(store);
  let deniedWithdrawn = false;
  try {
    await checkConsent({
      consentId: seed.grantA,
      caseId: seed.caseA,
      provider: seed.provider,
      subjectId: seed.subjectA,
      at: at(40),
      organizationId: seed.orgA,
    });
  } catch (error) {
    deniedWithdrawn = error?.fields?.includes("withdrawn") === true;
  }
  check("fold denies org A withdrawn grant", deniedWithdrawn);

  // Org B's grant has no ledger events yet (pre-ledger state), so the fold
  // must fail closed — this is the state a ledger backfill fixes.
  let deniedBClosed = false;
  try {
    await checkConsent({
      consentId: seed.grantB,
      caseId: seed.caseB,
      provider: seed.provider,
      subjectId: seed.subjectB,
      at: at(40),
      organizationId: seed.orgB,
    });
  } catch (error) {
    deniedBClosed = error?.code === "consent_required";
  }
  check("fold fails closed for org B legacy grant (no events yet)", deniedBClosed);

  // RLS isolation probe: raw SQL under the restricted role. A probe error
  // (e.g. a missing pre-ledger table) is a FAIL, never a silent skip.
  const restricted = new pg.Client({ connectionString: restrictedUrl });
  await restricted.connect();
  try {
    const countAs = async (tenant, sql, params) => {
      try {
        await restricted.query("BEGIN");
        await restricted.query(PG_DRILL_PROBE_SQL.tenantContext, [tenant]);
        const res = await restricted.query(sql, params);
        await restricted.query("COMMIT");
        return Number(res.rows[0]?.n ?? -1);
      } catch {
        await restricted.query("ROLLBACK").catch(() => undefined);
        return -1;
      }
    };
    check(
      "restricted role as org B sees 0 org-A cases",
      (await countAs(seed.orgB, PG_DRILL_PROBE_SQL.casesCount, [seed.orgA])) === 0,
    );
    check(
      "restricted role as org B sees 0 org-A consent events",
      (await countAs(seed.orgB, PG_DRILL_PROBE_SQL.consentEventsCount, [seed.orgA])) === 0,
    );
    check(
      "restricted role as org A sees its own case (restore kept data)",
      (await countAs(seed.orgA, PG_DRILL_PROBE_SQL.casesCount, [seed.orgA])) >= 1,
    );
    check(
      "restricted role as org A sees its own consent events",
      (await countAs(seed.orgA, PG_DRILL_PROBE_SQL.consentEventsCount, [seed.orgA])) >= 1,
    );
  } finally {
    await restricted.end().catch(() => undefined);
  }

  // Receipt chain verify: linkage + hash recompute over the chain file.
  // Signatures are not checked (no key is pinned in this subset).
  const receiptsPath =
    config.receiptsPath ?? (drillDir !== undefined ? join(drillDir, "receipts.json") : undefined);
  let receiptOk = false;
  let receiptCount = 0;
  if (receiptsPath !== undefined) {
    try {
      const parsed = JSON.parse(readFileSync(receiptsPath, "utf8"));
      const receipts = Array.isArray(parsed) ? parsed : parsed?.receipts;
      if (Array.isArray(receipts)) {
        const result = verifyReceiptChainLinks(receipts);
        // The pure helper verifies an empty chain as genesis-only; the drill
        // expects the seeded chain, so an empty file is a drill FAIL here.
        receiptOk = result.valid && receipts.length >= 1;
        receiptCount = receipts.length;
      }
    } catch {
      receiptOk = false;
    }
  }
  check(`receipt chain verifies (linkage + hash; signatures not checked, ${receiptCount} receipts)`, receiptOk);

  if (failures.length > 0) {
    writeSync(2, `verify-synthetic: ${failures.length} check(s) failed\n`);
    process.exit(1);
  }
  writeSync(1, "verify-synthetic: OK\n");
  process.exit(0);
}

main().catch((error) => {
  let message = error instanceof Error ? error.message : "verification failed";
  // Never echo connection URLs even if a driver error embeds one.
  for (const name of ["SANCHO_DATABASE_URL", "SANCHO_DRILL_APP_URL"]) {
    const value = process.env[name];
    if (typeof value === "string" && value.length > 0) message = message.split(value).join(name);
  }
  writeSync(2, `verify-synthetic: ${message}\n`);
  process.exit(1);
});
