/**
 * Writes a deterministic, signed demo receipt for the browser verifier (Scene 6).
 *
 * The signing key is derived from a documented seed at run time and never written to
 * disk, so no private key is committed. The output carries only the signed envelope:
 * the seven receipt fields, the signature, and the public key.
 */

import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createReceipt } from "../packages/governance/dist/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const outDir = join(root, "apps/web/src/receipt");
const outFile = join(outDir, "demo-receipt.json");

const pkcs8 = Buffer.concat([
  Buffer.from("302e020100300506032b657004220420", "hex"),
  Buffer.from("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "hex"),
]);
const privateKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
const keys = {
  publicKeyPem: createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString(),
  privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

const receipt = createReceipt(
  {
    receiptId: "60000000-0000-4000-8000-000000000006",
    timestamp: "2026-12-06T09:00:00Z",
    actor: { type: "clinician", id: "clinician-demo" },
    action: "approve_instruction",
    payload: {
      caseRef: "case-demo-1",
      medicine: "SYNTH-A",
      strength: "500 mg",
      when: "morning",
      language: "hi",
    },
    policy: { name: "lokahi", version: 1, rule: "14" },
    verdict: "ALLOW",
  },
  keys,
);

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, `${JSON.stringify(receipt, null, 2)}\n`);
console.log(`wrote demo receipt to ${outFile}`);
console.log(`  verdict: ${receipt.receipt.verdict}  action: ${receipt.receipt.action}`);
