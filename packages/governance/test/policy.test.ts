import { describe, expect, it } from "vitest";
import { generateSigningKeyPair } from "../src/keys.js";
import { evaluateToolCall } from "../src/policy.js";
import { createReceipt } from "../src/receipt.js";

const KEYS = generateSigningKeyPair();
const OTHER_KEYS = generateSigningKeyPair();
const TRUSTED = [KEYS.publicKeyPem];
const POLICY = { name: "lokahi", version: 1 };

function clinicianApproval(action: string, payload: unknown, keys = KEYS) {
  return createReceipt(
    {
      receiptId: "20000000-0000-4000-8000-000000000002",
      timestamp: "2026-12-01T10:00:00Z",
      actor: { type: "clinician", id: "clinician-1" },
      action,
      payload,
      policy: POLICY,
      verdict: "ALLOW",
    },
    keys,
  );
}

describe("Rule 14 tool-call evaluation", () => {
  it("denies a prohibited clinical action regardless of any approval", () => {
    const args = { text: "take 5mg" };
    const decision = evaluateToolCall("prescribe_dose", args, {
      approval: clinicianApproval("prescribe_dose", args),
      trustedPublicKeys: TRUSTED,
    });
    expect(decision).toMatchObject({ verdict: "DENY", reason: "rule14_prohibited" });
  });

  it("denies an unknown tool rather than allowing it", () => {
    expect(evaluateToolCall("launch_missiles", {})).toMatchObject({ verdict: "DENY", reason: "unknown_tool" });
  });

  it("allows a read-only tool", () => {
    expect(evaluateToolCall("read_case", { id: "case-1" })).toMatchObject({ verdict: "ALLOW", reason: "read_only" });
  });

  it("requires approval for a clinical action with no approval", () => {
    expect(evaluateToolCall("create_reminder", { patientRef: "case-1" }, { trustedPublicKeys: TRUSTED })).toMatchObject({
      verdict: "REQUIRE_ED25519_APPROVAL",
      reason: "approval_missing_or_invalid",
    });
  });

  it("refuses a self-signed approval when no key is trusted", () => {
    const args = { patientRef: "case-1" };
    const approval = clinicianApproval("create_reminder", args);
    expect(evaluateToolCall("create_reminder", args, { approval })).toMatchObject({
      verdict: "REQUIRE_ED25519_APPROVAL",
    });
  });

  it("allows a clinical action only with a trusted clinician approval over the exact payload", () => {
    const args = { patientRef: "case-1", atISO: "2026-12-02T09:00:00Z" };
    const approval = clinicianApproval("create_reminder", args);
    expect(evaluateToolCall("create_reminder", args, { approval, trustedPublicKeys: TRUSTED })).toMatchObject({
      verdict: "ALLOW",
      reason: "clinician_approved",
    });
  });

  it("refuses an approval that does not cover the payload being run", () => {
    const approval = clinicianApproval("create_reminder", { patientRef: "case-1" });
    expect(
      evaluateToolCall("create_reminder", { patientRef: "case-2" }, { approval, trustedPublicKeys: TRUSTED }),
    ).toMatchObject({ verdict: "REQUIRE_ED25519_APPROVAL" });
  });

  it("refuses an approval signed for a different action", () => {
    const args = { patientRef: "case-1" };
    const approval = clinicianApproval("emit_medication_request", args);
    expect(evaluateToolCall("create_reminder", args, { approval, trustedPublicKeys: TRUSTED })).toMatchObject({
      verdict: "REQUIRE_ED25519_APPROVAL",
    });
  });

  it("refuses an approval whose signing key is not trusted", () => {
    const args = { patientRef: "case-1" };
    const approval = clinicianApproval("create_reminder", args, OTHER_KEYS);
    expect(evaluateToolCall("create_reminder", args, { approval, trustedPublicKeys: TRUSTED })).toMatchObject({
      verdict: "REQUIRE_ED25519_APPROVAL",
    });
  });

  it("refuses an approval whose signature was tampered with", () => {
    const args = { patientRef: "case-1" };
    const approval = clinicianApproval("create_reminder", args);
    const tampered = { ...approval, signature: approval.signature.replace(/^./, approval.signature[0] === "a" ? "b" : "a") };
    expect(evaluateToolCall("create_reminder", args, { approval: tampered, trustedPublicKeys: TRUSTED })).toMatchObject({
      verdict: "REQUIRE_ED25519_APPROVAL",
    });
  });

  it("refuses a trusted-key approval issued by a non-clinician actor", () => {
    const args = { patientRef: "case-1" };
    const approval = createReceipt(
      {
        receiptId: "30000000-0000-4000-8000-000000000003",
        timestamp: "2026-12-01T10:00:00Z",
        actor: { type: "agent", id: "crew-1" },
        action: "create_reminder",
        payload: args,
        policy: POLICY,
        verdict: "ALLOW",
      },
      KEYS,
    );
    expect(evaluateToolCall("create_reminder", args, { approval, trustedPublicKeys: TRUSTED })).toMatchObject({
      verdict: "REQUIRE_ED25519_APPROVAL",
    });
  });
});
