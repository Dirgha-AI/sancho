import { createHash, randomBytes, sign as edSign, verify as edVerify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { KeyObject } from "node:crypto";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const SIGNATURE = /^[A-Za-z0-9_-]+$/;

/**
 * Deterministic JSON: object keys sorted, no whitespace, undefined members
 * omitted. Every receipt member is a string or boolean, so this is the RFC 8785
 * encoding for the payloads this box signs.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new Error("canonical JSON cannot encode a non-finite number");
      return JSON.stringify(value);
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
      const record = value as Record<string, unknown>;
      const members = Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
      return `{${members.join(",")}}`;
    }
    default:
      throw new Error(`canonical JSON cannot encode a ${typeof value}`);
  }
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Binds a receipt to the exact prescription it approved. */
export function prescriptionSha256(prescription: unknown): string {
  return sha256Hex(canonicalJson(prescription));
}

export const ApprovalPayload = z.strictObject({
  type: z.literal("approval_receipt"),
  caseId: z.string().regex(UUID),
  prescriptionId: z.string().regex(UUID),
  clinicianId: z.string().min(1).max(64),
  approvedAtISO: z.string().min(1).max(64),
  prescriptionSha256: z.string().regex(SHA256),
});
export type ApprovalPayload = z.infer<typeof ApprovalPayload>;

export const ApprovalReceipt = z.strictObject({
  version: z.literal(1),
  alg: z.literal("Ed25519"),
  kid: z.string().min(1).max(64),
  payload: ApprovalPayload,
  signature: z.string().regex(SIGNATURE),
});
export type ApprovalReceipt = z.infer<typeof ApprovalReceipt>;

export function createReceipt(payload: ApprovalPayload, clinicianId: string, key: KeyObject): ApprovalReceipt {
  const parsed = ApprovalPayload.parse(payload);
  const signature = edSign(null, Buffer.from(canonicalJson(parsed), "utf8"), key).toString("base64url");
  return ApprovalReceipt.parse({ version: 1, alg: "Ed25519", kid: clinicianId, payload: parsed, signature });
}

export type ReceiptVerification =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

/** Verifies the envelope shape and the Ed25519 signature over the canonical payload. */
export function verifyReceipt(receipt: unknown, publicKeyPem: string | undefined): ReceiptVerification {
  const parsed = ApprovalReceipt.safeParse(receipt);
  if (!parsed.success) return { ok: false, reason: "receipt shape is invalid" };
  if (parsed.data.kid !== parsed.data.payload.clinicianId) {
    return { ok: false, reason: "receipt key ID does not match the approving clinician" };
  }
  if (publicKeyPem === undefined) return { ok: false, reason: `no public key for "${parsed.data.kid}"` };
  const signature = Buffer.from(parsed.data.signature, "base64url");
  if (signature.length === 0 || signature.toString("base64url") !== parsed.data.signature) {
    return { ok: false, reason: "receipt signature is not base64url" };
  }
  const signed = Buffer.from(canonicalJson(parsed.data.payload), "utf8");
  let valid = false;
  try {
    valid = edVerify(null, signed, publicKeyPem, signature);
  } catch {
    valid = false;
  }
  return valid ? { ok: true } : { ok: false, reason: "receipt signature does not verify" };
}

export interface StagedReceipt {
  readonly receipt: ApprovalReceipt;
  commit(): void;
  discard(): void;
}

/** Append-only receipt directory. One file per approved prescription, written by rename. */
export class ReceiptStore {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
    mkdirSync(directory, { recursive: true, mode: 0o700 });
  }

  get path(): string {
    return this.directory;
  }

  private fileFor(receipt: ApprovalReceipt): string {
    return join(this.directory, `${receipt.payload.caseId}.${receipt.payload.prescriptionId}.json`);
  }

  private readAll(): ApprovalReceipt[] {
    if (!existsSync(this.directory)) return [];
    const receipts: ApprovalReceipt[] = [];
    for (const name of readdirSync(this.directory).sort()) {
      if (!name.endsWith(".json")) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(join(this.directory, name), "utf8"));
      } catch {
        throw new Error(`clinic receipt ${name} is unreadable`);
      }
      const receipt = ApprovalReceipt.safeParse(parsed);
      if (!receipt.success) throw new Error(`clinic receipt ${name} is invalid`);
      receipts.push(receipt.data);
    }
    return receipts;
  }

  list(caseId?: string): readonly ApprovalReceipt[] {
    return this.readAll()
      .filter((receipt) => caseId === undefined || receipt.payload.caseId === caseId)
      .sort(
        (left, right) =>
          left.payload.approvedAtISO.localeCompare(right.payload.approvedAtISO) ||
          left.payload.prescriptionId.localeCompare(right.payload.prescriptionId),
      );
  }

  count(): number {
    return this.readAll().length;
  }

  /** Writes to a hidden temporary file; the caller commits after the store accepts the approval. */
  stage(receipt: ApprovalReceipt): StagedReceipt {
    const parsed = ApprovalReceipt.parse(receipt);
    const target = this.fileFor(parsed);
    const temporary = join(this.directory, `.${randomBytes(8).toString("hex")}.tmp`);
    writeFileSync(temporary, `${canonicalJson(parsed)}\n`, { encoding: "utf8", mode: 0o600 });
    let settled = false;
    return {
      receipt: parsed,
      commit() {
        if (settled) return;
        renameSync(temporary, target);
        settled = true;
      },
      discard() {
        if (settled) return;
        settled = true;
        if (existsSync(temporary)) unlinkSync(temporary);
      },
    };
  }

  write(receipt: ApprovalReceipt): void {
    this.stage(receipt).commit();
  }
}
