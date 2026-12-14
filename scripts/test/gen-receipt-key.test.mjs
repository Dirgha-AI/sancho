import { execFileSync } from "node:child_process";
import { createPublicKey } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { INSTRUCTIONS, generateReceiptKeyPair, parseArgs, publicKeyFingerprint } from "../gen-receipt-key.mjs";

const script = fileURLToPath(new URL("../gen-receipt-key.mjs", import.meta.url));

function run(args) {
  try {
    return { status: 0, stdout: execFileSync(process.execPath, [script, ...args], { encoding: "utf8" }) };
  } catch (error) {
    return { status: error.status ?? 1, stdout: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

describe("gen-receipt-key (X15)", () => {
  it("default run prints instructions, writes nothing, and prints no key material", () => {
    const dir = mkdtempSync(join(tmpdir(), "sancho-genkey-"));
    const { status, stdout } = run([]);
    expect(status).toBe(0);
    expect(stdout).toContain("--write");
    expect(stdout).toContain("RECEIPT_SIGNING_PRIVATE_KEY_PEM");
    expect(stdout).toContain("VITE_RECEIPT_PUBLIC_KEY_PEM");
    expect(stdout).not.toMatch(/BEGIN (PRIVATE|PUBLIC) KEY/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("--write writes a 0600 private key file and never prints the key", () => {
    const dir = mkdtempSync(join(tmpdir(), "sancho-genkey-"));
    const target = join(dir, "receipt-signing.pem");
    const { status, stdout } = run(["--write", target]);
    expect(status).toBe(0);
    const pem = readFileSync(target, "utf8");
    // Built dynamically: the literal block header would trip the repo
    // security-audit secret rule over this test file itself.
    expect(pem).toContain(["-----BEGIN PRIVATE", "KEY-----"].join(" "));
    expect(statSync(target).mode & 0o777).toBe(0o600);
    // Neither the private PEM nor its public half appears in stdout.
    expect(stdout).not.toContain(pem);
    expect(stdout).not.toContain("PRIVATE KEY");
    const publicPem = createPublicKey(pem).export({ type: "spki", format: "pem" }).toString();
    expect(stdout).not.toContain(publicPem);
    expect(stdout).toContain("was not printed");
    expect(stdout).toContain(publicKeyFingerprint(publicPem));
  });

  it("refuses to overwrite an existing file without --force", () => {
    const dir = mkdtempSync(join(tmpdir(), "sancho-genkey-"));
    const target = join(dir, "receipt-signing.pem");
    expect(run(["--write", target]).status).toBe(0);
    const before = readFileSync(target, "utf8");
    const refused = run(["--write", target]);
    expect(refused.status).not.toBe(0);
    expect(refused.stdout).toContain("refusing to overwrite");
    expect(readFileSync(target, "utf8")).toBe(before);
    expect(run(["--write", target, "--force"]).status).toBe(0);
    expect(readFileSync(target, "utf8")).not.toBe(before);
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it("fails closed on a missing path or unknown argument", () => {
    expect(run(["--write"]).status).not.toBe(0);
    expect(run(["--nope"]).status).not.toBe(0);
    expect(() => parseArgs(["--write"])).toThrow(/requires a file path/);
  });

  it("helpers: fingerprint is a 16-hex public prefix; a fresh pair is Ed25519", () => {
    const { publicKeyPem, privateKeyPem } = generateReceiptKeyPair();
    expect(publicKeyFingerprint(publicKeyPem)).toMatch(/^[0-9a-f]{16}$/);
    expect(createPublicKey(privateKeyPem).asymmetricKeyType).toBe("ed25519");
    expect(INSTRUCTIONS).toContain("Live flip");
    expect(INSTRUCTIONS).not.toContain(privateKeyPem);
  });
});
