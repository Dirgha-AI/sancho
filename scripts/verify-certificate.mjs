#!/usr/bin/env node
/**
 * Verify a TwinSight deployment certificate for Sancho.
 *
 * A certificate binds one exact provider/model configuration (by SHA-256
 * of its canonical JSON) to one passing TwinSight gate report (dataset
 * digest + check counts), optionally Ed25519-signed by the issuer.
 * The canonicalization + signing payload are shared with the TwinSight
 * issuer (`twinsight certify`): sorted keys, no whitespace, UTF-8.
 * See certification/certificate.schema.json and docs/certification.md.
 *
 * Usage:
 *   node scripts/verify-certificate.mjs --cert cert.json --config config.json \
 *     --pubkey issuer-public.pem [--allow-unsigned] [--now 2026-12-13T00:00:00Z]
 *   node scripts/verify-certificate.mjs --self-test
 *
 * Exit 0 = valid (warnings allowed), 1 = invalid, 2 = usage/IO error.
 */
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Canonical JSON: sorted object keys, no whitespace. Arrays keep order. */
export function canonicalStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
}

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function hashConfig(config) {
  return sha256Hex(canonicalStringify(config));
}

function signingPayload(cert) {
  const { signatures: _ignored, ...unsigned } = cert;
  return Buffer.from(canonicalStringify(unsigned), "utf8");
}

/** Sign an unsigned certificate object; returns the certificate with signatures attached. */
export function signCertificate(unsigned, privateKeyPem, keyId = "default") {
  const signature = sign(null, signingPayload(unsigned), privateKeyPem).toString("base64");
  return { ...unsigned, signatures: [{ alg: "Ed25519", keyId, value: signature }] };
}

/**
 * Verify a certificate. Returns { ok, reasons, warnings }.
 * - config (optional): when provided, the certificate's configHash must match.
 * - publicKeyPem (optional): when provided, at least one Ed25519 signature
 *   must verify with it. Without a key, unsigned certs fail unless
 *   allowUnsigned is set (then a warning is recorded).
 */
export function verifyCertificate(cert, { config = null, publicKeyPem = null, allowUnsigned = false, now = new Date() } = {}) {
  const reasons = [];
  const warnings = [];
  if (!cert || typeof cert !== "object") return { ok: false, reasons: ["certificate is not an object"], warnings };
  if (cert.version !== 1) reasons.push(`unsupported certificate version: ${cert.version}`);
  if (cert.product !== "sancho") reasons.push(`unexpected product: ${cert.product}`);
  const gate = cert.gate ?? {};
  if (gate.status !== "pass") reasons.push(`gate status is not pass: ${gate.status}`);
  const counts = gate.counts ?? {};
  if (!(counts.checks > 0)) reasons.push("gate counts.checks must be > 0");
  if (counts.failing !== 0) reasons.push(`gate has failing checks: ${counts.failing}`);
  if (!gate.dataset?.digest) reasons.push("gate.dataset.digest is missing");
  if (!cert.configHash) reasons.push("configHash is missing");
  if (config !== null && cert.configHash && hashConfig(config) !== cert.configHash) {
    reasons.push("configHash mismatch: certificate does not bind to this configuration");
  }
  if (cert.expiresAt) {
    const expiry = Date.parse(cert.expiresAt);
    if (Number.isNaN(expiry)) reasons.push(`expiresAt is not a valid date: ${cert.expiresAt}`);
    else if (expiry <= now.getTime()) reasons.push(`certificate expired at ${cert.expiresAt}`);
  }
  const signatures = Array.isArray(cert.signatures) ? cert.signatures : [];
  if (publicKeyPem) {
    if (signatures.length === 0) {
      reasons.push("certificate has no signatures but a public key was supplied");
    } else {
      const payload = signingPayload(cert);
      const valid = signatures.some((s) => {
        try {
          return s.alg === "Ed25519" && verify(null, payload, publicKeyPem, Buffer.from(s.value, "base64"));
        } catch {
          return false;
        }
      });
      if (!valid) reasons.push("no Ed25519 signature verifies against the supplied public key");
    }
  } else if (signatures.length === 0) {
    if (allowUnsigned) warnings.push("certificate is UNSIGNED (allowUnsigned was set)");
    else reasons.push("certificate is unsigned and no public key/allowUnsigned was supplied");
  }
  return { ok: reasons.length === 0, reasons, warnings };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--self-test") out.selfTest = true;
    else if (a === "--allow-unsigned") out.allowUnsigned = true;
    else if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
    else throw new Error(`unexpected argument: ${a}`);
  }
  return out;
}

function runCli(argv) {
  const args = parseArgs(argv);
  if (args.selfTest) return runSelfTest();
  if (!args.cert || !args.config) {
    console.error("usage: verify-certificate.mjs --cert <path> --config <path> [--pubkey <pem>] [--allow-unsigned] [--now <iso>] | --self-test");
    return 2;
  }
  let cert, config, publicKeyPem = null;
  try {
    cert = JSON.parse(readFileSync(args.cert, "utf8"));
    config = JSON.parse(readFileSync(args.config, "utf8"));
    if (args.pubkey) publicKeyPem = readFileSync(args.pubkey, "utf8");
  } catch (error) {
    console.error(`error: ${error.message}`);
    return 2;
  }
  const now = args.now ? new Date(args.now) : new Date();
  if (Number.isNaN(now.getTime())) {
    console.error(`error: invalid --now value: ${args.now}`);
    return 2;
  }
  const result = verifyCertificate(cert, { config, publicKeyPem, allowUnsigned: Boolean(args.allowUnsigned), now });
  for (const w of result.warnings) console.log(`WARN ${w}`);
  if (result.ok) {
    console.log("CERTIFICATE VALID");
    return 0;
  }
  for (const r of result.reasons) console.log(`INVALID ${r}`);
  return 1;
}

function runSelfTest() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" });
  const publicPem = publicKey.export({ type: "spki", format: "pem" });
  const config = { providerMode: "demo", asr: "fixture", languages: ["en", "hi"] };
  const unsigned = {
    version: 1,
    product: "sancho",
    gate: {
      schema: "twinsight.gate/1",
      status: "pass",
      run: "self-test",
      dataset: { name: "synthetic-self-test", n_pairs: 4, digest: "selftestdigest0000000000000000" },
      counts: { checks: 4, failing: 0 },
      tolerance: 0.03,
    },
    configHash: hashConfig(config),
    issuedAt: "2026-12-08T00:00:00Z",
    expiresAt: "2027-12-08T00:00:00Z",
  };
  const cert = signCertificate(unsigned, privatePem, "self-test-key");
  const now = new Date("2026-12-08T00:00:00Z");
  const cases = [
    ["valid cert verifies", verifyCertificate(cert, { config, publicKeyPem: publicPem, now }).ok === true],
    ["tampered gate counts fail", verifyCertificate({ ...cert, gate: { ...cert.gate, counts: { checks: 4, failing: 1 } } }, { config, publicKeyPem: publicPem, now }).ok === false],
    ["config mismatch fails", verifyCertificate(cert, { config: { ...config, asr: "other" }, publicKeyPem: publicPem, now }).ok === false],
    ["expired cert fails", verifyCertificate(cert, { config, publicKeyPem: publicPem, now: new Date("2028-01-01T00:00:00Z") }).ok === false],
    ["unsigned cert fails by default", verifyCertificate(unsigned, { config, publicKeyPem: publicPem, now }).ok === false],
    ["unsigned cert passes only with allowUnsigned", verifyCertificate(unsigned, { config, allowUnsigned: true, now }).ok === true],
  ];
  let failed = 0;
  for (const [name, ok] of cases) {
    console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
    if (!ok) failed++;
  }
  console.log(failed === 0 ? "SELF-TEST PASS" : `SELF-TEST FAIL (${failed})`);
  return failed === 0 ? 0 : 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    process.exit(runCli(process.argv.slice(2)));
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
}
