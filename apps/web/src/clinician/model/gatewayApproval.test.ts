import { describe, expect, it } from "vitest";
import { submitApproval } from "./gatewayApproval";

function response(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("submitApproval", () => {
  it("returns the instruction when the server accepts the approval", async () => {
    const fetchImpl = async () => response(200, { prescriptionId: "p1" });
    const outcome = await submitApproval({ caseId: "c1", prescription: { dose: "1" }, fetchImpl: fetchImpl as typeof fetch });
    expect(outcome).toEqual({ ok: true, instruction: { prescriptionId: "p1" } });
  });

  it("surfaces the server refusal code for a stripped approval", async () => {
    const fetchImpl = async () => response(403, { error: { code: "approval_signature_invalid" } });
    const outcome = await submitApproval({ caseId: "c1", prescription: { dose: "1" }, fetchImpl: fetchImpl as typeof fetch });
    expect(outcome).toEqual({ ok: false, status: 403, code: "approval_signature_invalid" });
  });

  it("does not send a signature field when none is supplied", async () => {
    let captured: string | undefined;
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      captured = String(init?.body);
      return response(403, { error: { code: "approval_signature_invalid" } });
    };
    await submitApproval({ caseId: "c1", prescription: { dose: "1" }, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(captured).toBeDefined();
    expect(JSON.parse(captured ?? "{}")).not.toHaveProperty("signature");
  });

  it("includes the signature when one is supplied", async () => {
    let captured: string | undefined;
    const fetchImpl = async (_url: string, init?: RequestInit) => {
      captured = String(init?.body);
      return response(200, { prescriptionId: "p1" });
    };
    await submitApproval({
      caseId: "c1",
      prescription: { dose: "1" },
      signature: { receipt: {}, signature: "ab", publicKey: "pem" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(JSON.parse(captured ?? "{}")).toHaveProperty("signature");
  });

  it("reports a network failure without throwing", async () => {
    const fetchImpl = async () => {
      throw new Error("down");
    };
    const outcome = await submitApproval({ caseId: "c1", prescription: {}, fetchImpl: fetchImpl as typeof fetch });
    expect(outcome).toEqual({ ok: false, status: 0, code: "network_error" });
  });
});
