/**
 * The shared approval record (dirgha.approval-record/v1).
 *
 * Sancho's clinician approval is a signed governance receipt; this module maps
 * it onto the cross-product approval record owned by Dirgha-AI/dirgha and
 * validates the result against the vendored JSON schema
 * (`schema/approval-record.schema.json`, byte-identical to the owner file, kept
 * in sync by the Dirgha-AI/.github contracts check). The receipt itself stays
 * sancho's own Ed25519/BLAKE3 format: this is an adapter, not a new signer.
 */

import type { SignedReceipt } from "./receipt.js";

export const APPROVAL_RECORD_SCHEMA_ID = "dirgha.approval-record/v1";
export const APPROVAL_RECORD_SCHEMA_FILE = "packages/governance/schema/approval-record.schema.json";

type JsonSchema = Record<string, unknown>;

/** The subset of JSON Schema the approval-record contract uses. */
function matches(value: unknown, schema: JsonSchema, path: string, problems: string[]): void {
  if ("const" in schema && value !== schema.const) {
    problems.push(`${path}: must be ${JSON.stringify(schema.const)}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    problems.push(`${path}: must be one of ${JSON.stringify(schema.enum)}`);
  }
  const types = schema.type === undefined ? null : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types) {
    const ok = (types as string[]).some((kind) => {
      if (kind === "object") return typeof value === "object" && value !== null && !Array.isArray(value);
      if (kind === "array") return Array.isArray(value);
      if (kind === "integer") return typeof value === "number" && Number.isInteger(value);
      if (kind === "number") return typeof value === "number";
      if (kind === "null") return value === null;
      return typeof value === kind;
    });
    if (!ok) {
      problems.push(`${path}: must be ${JSON.stringify(types)}`);
      return;
    }
  }
  if (typeof schema.pattern === "string" && typeof value === "string") {
    if (!new RegExp(schema.pattern).test(value)) problems.push(`${path}: does not match ${schema.pattern}`);
  }
  if (Array.isArray(schema.oneOf)) {
    const matched = schema.oneOf.filter((option) => {
      const local: string[] = [];
      matches(value, option as JsonSchema, path, local);
      return local.length === 0;
    }).length;
    if (matched !== 1) problems.push(`${path}: must match exactly one variant (matched ${matched})`);
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const field of (schema.required as string[] | undefined) ?? []) {
      if (!(field in record)) problems.push(`${path}.${field} is required`);
    }
    const properties = (schema.properties as Record<string, JsonSchema> | undefined) ?? {};
    for (const [field, sub] of Object.entries(properties)) {
      if (field in record) matches(record[field], sub, `${path}.${field}`, problems);
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => matches(item, schema.items as JsonSchema, `${path}[${index}]`, problems));
  }
}

/** Violations of the approval record contract; an empty array means valid. */
export function approvalRecordViolations(record: unknown, schema: JsonSchema): string[] {
  const problems: string[] = [];
  matches(record, schema, "approval", problems);
  return problems;
}

export interface ApprovalRecordContext {
  workspaceId: string;
  target: string;
  summary: string;
  ttlSeconds?: number;
  inputDigest: string;
}

/**
 * Map a signed clinician receipt onto the shared record. `inputDigest` is the
 * digest of the exact payload that was approved, so the record binds the same
 * action the signature covers.
 */
export function approvalRecordFromSignedReceipt(
  signed: SignedReceipt,
  context: ApprovalRecordContext,
): Record<string, unknown> {
  const { receipt } = signed;
  const ttl = context.ttlSeconds ?? 300;
  const createdAt = receipt.timestamp;
  const created = Date.parse(createdAt);
  const expiresAt = Number.isFinite(created) ? new Date(created + ttl * 1000).toISOString() : createdAt;
  return {
    schema: "dirgha.approval/v1",
    id: receipt.receiptId,
    workspaceId: context.workspaceId,
    kind: "tool_action",
    requester: { id: receipt.actor.id, kind: receipt.actor.type === "clinician" ? "user" : "agent" },
    action: {
      tool: "sancho",
      action: receipt.action,
      target: context.target,
      inputDigest: context.inputDigest,
    },
    resource: { summary: context.summary, diffRef: null, contextRef: null },
    riskLevel: "high",
    stepUp: { required: true, methods: ["ed25519"] },
    ttlSeconds: ttl,
    createdAt,
    expiresAt,
    status: "pending",
    decision: null,
    cancelled: null,
    auditRef: null,
    receiptRef: receipt.receiptId,
  };
}
