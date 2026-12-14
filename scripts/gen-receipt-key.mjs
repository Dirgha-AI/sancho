import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash, generateKeyPairSync } from "node:crypto";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Operator key generation for receipt trust pinning (X15).
 *
 * Default run prints instructions only and writes nothing. With the explicit
 * `--write <path>` flag it generates an Ed25519 signing key pair and writes
 * ONLY the private key (PKCS#8 PEM) to that path, mode 0600, refusing to
 * overwrite unless `--force` is also given. The key material itself (private
 * or public PEM) is never printed; only the public key's short fingerprint
 * (SHA-256 prefix of the public PEM text) is shown, so an operator can
 * confirm which file a deployed pin corresponds to.
 */

export function generateReceiptKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

/** Short public fingerprint of a public key PEM (truncated SHA-256 hex). Public-safe. */
export function publicKeyFingerprint(publicKeyPem) {
  return createHash("sha256").update(publicKeyPem, "utf8").digest("hex").slice(0, 16);
}

export const INSTRUCTIONS = `Sancho receipt signing key — operator instructions (nothing is written by this run)

1. Generate a key (explicit opt-in; the private key is written to a 0600 file
   and is NEVER printed):
     npm run gen-receipt-key -- --write /path/to/receipt-signing.pem

2. Put the private key in the SERVER environment only (never commit it):
     RECEIPT_SIGNING_PRIVATE_KEY_PEM=<contents of the 0600 file>
   Back the 0600 file up with the deployment env/keys (see
   docs/ops/backup.md); losing it means old receipts no longer verify as
   pinned once the pin moves on.

3. Pin the matching PUBLIC key on both verification sides:
   - Server:  RECEIPT_PINNED_PUBLIC_KEY_PEM=<public PEM>
     (blank = the signing key's public half is used as the pin)
   - Web build (live): VITE_RECEIPT_PUBLIC_KEY_PEM=<public PEM>
     (Docker: --build-arg VITE_RECEIPT_PUBLIC_KEY_PEM=... on the
     runtime-prod/builder-prod stage; the sovereign compose file passes
     it through for you)
   Extract the public half from the 0600 file with:
     openssl pkey -in /path/to/receipt-signing.pem -pubout -outform PEM
   That output is public knowledge; the private key never leaves the file.

4. Live flip (all three, together): AUTH_JWT_SECRET (or OIDC),
   CLINICIAN_TRUSTED_KEYS pinned, and this receipt key pair pinned —
   see "Live-flip trio" in docs/ops/backup.md. In live mode without a
   receipt pin, approval receipts are refused fail-closed (X15).

Rotation: generate a new key, pin the NEW public key (server env + web
rebuild), then move the server to the new private key. Receipts signed
under the old key stop verifying as pinned once the web pin moves, so
rotate deliberately, not casually.`;

export function parseArgs(argv) {
  let writePath;
  let force = false;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--write") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--write requires a file path argument");
      }
      writePath = value;
      index += 1;
    } else if (arg.startsWith("--write=")) {
      writePath = arg.slice("--write=".length);
      if (writePath === "") throw new Error("--write requires a file path argument");
    } else if (arg === "--force") {
      force = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { writePath, force, help };
}

export function main(argv = process.argv.slice(2), log = console.log) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "invalid arguments");
    console.error("Run with --help for operator instructions.");
    process.exitCode = 1;
    return;
  }
  if (args.help || args.writePath === undefined) {
    log(INSTRUCTIONS);
    return;
  }

  const target = resolve(args.writePath);
  if (existsSync(target) && !args.force) {
    console.error(`refusing to overwrite existing file: ${args.writePath}`);
    console.error("Pass --force only if replacing that key is intended.");
    process.exitCode = 1;
    return;
  }
  const { publicKeyPem, privateKeyPem } = generateReceiptKeyPair();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, privateKeyPem, { encoding: "utf8", mode: 0o600, flag: args.force ? "w" : "wx" });
  chmodSync(target, 0o600);
  log(`Wrote Ed25519 receipt signing private key to ${args.writePath} (mode 0600). The key was not printed.`);
  log(`Public key fingerprint (sha256 prefix): ${publicKeyFingerprint(publicKeyPem)}`);
  log("Extract the public half with: openssl pkey -in <file> -pubout -outform PEM");
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main();
}
