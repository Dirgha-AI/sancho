import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  APPROVAL_RECORD_SCHEMA_FILE,
  APPROVAL_RECORD_SCHEMA_ID,
  approvalRecordFromSignedReceipt,
  approvalRecordViolations,
} from "../src/approval-record.js";
import type { SignedReceipt } from "../src/receipt.js";

const schema = JSON.parse(
  readFileSync(fileURLToPath(new URL("../schema/approval-record.schema.json", import.meta.url)), "utf8"),
) as Record<string, unknown>;

const SIGNED: SignedReceipt = {
  receipt: {
    receiptId: "rcpt_1",
    timestamp: "2027-01-02T00:00:00.000Z",
    actor: { type: "clinician", id: "clinician-1" },
    action: "approve_instruction",
    policyDigest: "a".repeat(64),
    payloadHash: "b".repeat(64),
    verdict: "ALLOW",
  },
  signature: "cd".repeat(32),
  publicKey: "ed25519:test",
};

const CONTEXT = {
  workspaceId: "sancho",
  target: "approve_instruction",
  summary: "clinician approves a prescription instruction",
  inputDigest: "sha256:" + "c".repeat(64),
};

describe("dirgha.approval-record/v1 adapter", () => {
  it("names the shared schema", () => {
    expect(APPROVAL_RECORD_SCHEMA_ID).toBe("dirgha.approval-record/v1");
    expect(schema.title).toContain("dirgha.approval-record/v1");
    expect(APPROVAL_RECORD_SCHEMA_FILE).toBe("packages/governance/schema/approval-record.schema.json");
  });

  it("maps a signed clinician receipt onto a valid record", () => {
    const record = approvalRecordFromSignedReceipt(SIGNED, CONTEXT);
    expect(record.schema).toBe("dirgha.approval/v1");
    expect(record.id).toBe("rcpt_1");
    expect(record.requester).toEqual({ id: "clinician-1", kind: "user" });
    expect(record.action).toEqual({
      tool: "sancho",
      action: "approve_instruction",
      target: "approve_instruction",
      inputDigest: CONTEXT.inputDigest,
    });
    expect(record.status).toBe("pending");
    expect(record.receiptRef).toBe("rcpt_1");
    expect(approvalRecordViolations(record, schema)).toEqual([]);
  });

  it("computes expiresAt from the receipt timestamp and ttl", () => {
    const record = approvalRecordFromSignedReceipt(SIGNED, { ...CONTEXT, ttlSeconds: 60 });
    expect(record.expiresAt).toBe("2027-01-02T00:01:00.000Z");
  });

  it("rejects records that miss required members or carry bad enums", () => {
    const record = approvalRecordFromSignedReceipt(SIGNED, CONTEXT);
    const { action, ...withoutAction } = record;
    expect(approvalRecordViolations(withoutAction, schema)).toContain("approval.action is required");
    expect(approvalRecordViolations({ ...record, kind: "teleport" }, schema).length).toBeGreaterThan(0);
    expect(approvalRecordViolations({ ...record, riskLevel: "extreme" }, schema).length).toBeGreaterThan(0);
    const { inputDigest: _dropped, ...withoutDigest } = action as Record<string, unknown>;
    expect(approvalRecordViolations({ ...record, action: withoutDigest }, schema)).toContain(
      "approval.action.inputDigest is required",
    );
  });
});
