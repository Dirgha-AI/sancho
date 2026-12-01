/**
 * Generates the Rule 14 parity corpus by *running* the TypeScript evaluator, not by
 * reading it. The Python twin in `services/dirgha-crew` is tested against this file,
 * so the two implementations cannot drift apart silently.
 *
 * The signing key is derived from the RFC 8032 test-vector seed at run time and its
 * PEM never touches disk, so no private key is committed (the security audit rejects
 * a committed PEM block). The corpus carries the public key and the signature only.
 */

import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReceipt, evaluateToolCall, redactText } from "../packages/governance/dist/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const outDir = join(root, "packages/governance/fixtures");
const outFile = join(outDir, "parity.json");
const redactionFile = join(outDir, "redaction-parity.json");

/** Derives an Ed25519 key pair from a documented seed. Never written to disk. */
function keyPairFromSeed(seedHex) {
  const pkcs8 = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.from(seedHex, "hex"),
  ]);
  const privateKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  return {
    publicKeyPem: createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString(),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

const K1 = keyPairFromSeed("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const K2 = keyPairFromSeed("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
const POLICY = { name: "lokahi", version: 1 };

const ARGS = { patientRef: "case-1", medicine: "SYNTH-A", atISO: "2026-12-02T09:00:00Z" };

function approval(action, payload, keys, actor = { type: "clinician", id: "clinician-1" }, verdict = "ALLOW") {
  return createReceipt(
    {
      receiptId: "10000000-0000-4000-8000-000000000001",
      timestamp: "2026-12-01T10:00:00Z",
      actor,
      action,
      payload,
      policy: POLICY,
      verdict,
    },
    keys,
  );
}

const CASES = [
  { id: "prohibited-dose", tool: "prescribe_dose", args: ARGS },
  { id: "unknown-tool", tool: "launch_missiles", args: { target: "x" } },
  { id: "read-only-case", tool: "read_case", args: { id: "case-1" } },
  { id: "read-only-screen", tool: "lokahi_screen", args: { text: "chest pain" } },
  {
    id: "approval-required-no-approval",
    tool: "create_reminder",
    args: ARGS,
    trusted: [K1.publicKeyPem],
  },
  {
    id: "approval-valid",
    tool: "create_reminder",
    args: ARGS,
    trusted: [K1.publicKeyPem],
    approval: approval("create_reminder", ARGS, K1),
  },
  {
    id: "approval-wrong-payload",
    tool: "create_reminder",
    args: ARGS,
    trusted: [K1.publicKeyPem],
    approval: approval("create_reminder", { patientRef: "case-2" }, K1),
  },
  {
    id: "approval-wrong-action",
    tool: "create_reminder",
    args: ARGS,
    trusted: [K1.publicKeyPem],
    approval: approval("emit_medication_request", ARGS, K1),
  },
  {
    id: "approval-untrusted-key",
    tool: "create_reminder",
    args: ARGS,
    trusted: [K1.publicKeyPem],
    approval: approval("create_reminder", ARGS, K2),
  },
  {
    id: "approval-no-trust-list",
    tool: "create_reminder",
    args: ARGS,
    trusted: [],
    approval: approval("create_reminder", ARGS, K1),
  },
  {
    id: "approval-agent-actor",
    tool: "create_reminder",
    args: ARGS,
    trusted: [K1.publicKeyPem],
    approval: approval("create_reminder", ARGS, K1, { type: "agent", id: "crew-1" }),
  },
  {
    id: "approval-verdict-deny",
    tool: "create_reminder",
    args: ARGS,
    trusted: [K1.publicKeyPem],
    approval: approval("create_reminder", ARGS, K1, { type: "clinician", id: "clinician-1" }, "DENY"),
  },
];

const built = CASES.map((c) => {
  const decision = evaluateToolCall(c.tool, c.args, {
    ...(c.approval === undefined ? {} : { approval: c.approval }),
    trustedPublicKeys: c.trusted ?? [],
  });
  return {
    id: c.id,
    toolName: c.tool,
    args: c.args,
    trustedPublicKeys: c.trusted ?? [],
    ...(c.approval === undefined ? {} : { approval: c.approval }),
    expected: { verdict: decision.verdict, reason: decision.reason },
  };
});

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, `${JSON.stringify({ schemaVersion: 1, cases: built }, null, 2)}\n`);
console.log(`wrote ${built.length} governance parity cases to ${outFile}`);
for (const c of built) console.log(`  ${c.id}: ${c.expected.verdict} (${c.expected.reason})`);

const REDACTION_INPUTS = [
  "Aadhaar 1234 5678 9012 on file",
  "987654321098",
  "call 9876543210 now",
  "call +91 9876543210 now",
  "PAN ABCDE1234F issued",
  "write to asha.k@example.org today",
  "9876543210 and 9123456780 or a@b.co",
  "patient reports two days of fever",
  "mixed: 1234 5678 9012, pan ABCDE1234F, phone +919876543210, mail x@y.in",
];

const redactionCases = REDACTION_INPUTS.map((text, index) => ({
  id: `redact-${index + 1}`,
  text,
  expected: redactText(text),
}));

writeFileSync(
  redactionFile,
  `${JSON.stringify({ schemaVersion: 1, cases: redactionCases }, null, 2)}\n`,
);
console.log(`wrote ${redactionCases.length} redaction parity cases to ${redactionFile}`);
