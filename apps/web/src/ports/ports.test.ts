import { describe, expect, it } from "vitest";
import {
  MockBillingAdapter,
  MockFhirAdapter,
  MockIdentityAdapter,
  MockNotifyAdapter,
  MockPolicyAdapter,
  MockStoreAdapter,
  unavailableBillingAdapter,
  unavailableFhirAdapter,
  unavailableIdentityAdapter,
  unavailableNotifyAdapter,
  unavailablePolicyAdapter,
  unavailableStoreAdapter,
} from "./index";

type Ok<T> = { readonly ok: true; readonly value: T };
type AnyRefusal = { readonly ok: false; readonly code: string; readonly message: string };

function unwrap<T>(result: Ok<T> | AnyRefusal): T {
  if (!result.ok) throw new Error(`unexpected refusal: ${result.code} (${result.message})`);
  return result.value;
}

function expectRefusal(result: { readonly ok: true } | AnyRefusal, code: string): void {
  if (result.ok) throw new Error("expected a refusal, got an ok result");
  expect(result.code).toBe(code);
}

describe("IdentityPort", () => {
  it("verifies seeded credentials deterministically", async () => {
    const identity = new MockIdentityAdapter();
    const first = unwrap(await identity.verify("mock-patient"));
    const second = unwrap(await identity.verify("mock-patient"));
    expect(first).toEqual({ subject: "patient-1", roles: ["patient"] });
    expect(second).toEqual(first);
  });

  it("refuses unknown credentials without throwing", async () => {
    expectRefusal(await new MockIdentityAdapter().verify("nope"), "IDENTITY_REJECTED");
  });

  it("defaults fail closed", async () => {
    expectRefusal(await unavailableIdentityAdapter.verify("anything"), "IDENTITY_UNAVAILABLE");
  });
});

describe("FhirPort", () => {
  it("reads seeded resources by type and id", async () => {
    const fhir = new MockFhirAdapter([{ resourceType: "Patient", id: "p1", data: { name: "Example Patient" } }]);
    const resource = unwrap(await fhir.read("Patient", "p1"));
    expect(resource).toEqual({ resourceType: "Patient", id: "p1", data: { name: "Example Patient" } });
  });

  it("refuses a missing resource without throwing", async () => {
    expectRefusal(await new MockFhirAdapter().read("Patient", "missing"), "FHIR_NOT_FOUND");
  });

  it("defaults fail closed", async () => {
    expectRefusal(await unavailableFhirAdapter.read("Patient", "p1"), "FHIR_UNAVAILABLE");
  });
});

describe("PolicyPort", () => {
  const request = { principal: "clinician-1", action: "read", resource: "Patient/p1" } as const;

  it("allows an exact grant", async () => {
    const policy = new MockPolicyAdapter([request]);
    expect(unwrap(await policy.decide(request))).toEqual({ effect: "allow", reason: "matching grant" });
  });

  it("denies everything without a grant", async () => {
    expect(unwrap(await new MockPolicyAdapter().decide(request)).effect).toBe("deny");
  });

  it("defaults fail closed with a refusal, never an allow", async () => {
    expectRefusal(await unavailablePolicyAdapter.decide(request), "POLICY_UNAVAILABLE");
  });
});

describe("NotifyPort", () => {
  const fixedNow = () => new Date("2026-01-01T00:00:00.000Z");

  it("issues deterministic sequential receipts on an injected clock", async () => {
    const notify = new MockNotifyAdapter({ now: fixedNow });
    const first = unwrap(await notify.send({ channel: "email", recipient: "a@example.test", template: "welcome" }));
    const second = unwrap(await notify.send({ channel: "sms", recipient: "+10000000000", template: "reminder" }));
    expect(first).toEqual({ id: "mock-notify-1", acceptedAtISO: "2026-01-01T00:00:00.000Z" });
    expect(second.id).toBe("mock-notify-2");
  });

  it("records sends in memory, in order", async () => {
    const notify = new MockNotifyAdapter();
    await notify.send({ channel: "push", recipient: "device-1", template: "ping" });
    await notify.send({ channel: "push", recipient: "device-2", template: "ping" });
    expect(notify.sent.map((notification) => notification.recipient)).toEqual(["device-1", "device-2"]);
  });

  it("refuses an empty recipient without throwing", async () => {
    expectRefusal(
      await new MockNotifyAdapter().send({ channel: "email", recipient: " ", template: "welcome" }),
      "NOTIFY_INVALID",
    );
  });

  it("defaults fail closed", async () => {
    expectRefusal(
      await unavailableNotifyAdapter.send({ channel: "email", recipient: "a@example.test", template: "welcome" }),
      "NOTIFY_UNAVAILABLE",
    );
  });
});

describe("BillingPort", () => {
  const charge = { amountMinor: 50000, currency: "INR", reference: "visit-1" } as const;

  it("charges and keeps receipts in memory", async () => {
    expect(unwrap(await new MockBillingAdapter().charge(charge))).toEqual({
      id: "mock-charge-1",
      amountMinor: 50000,
      currency: "INR",
    });
  });

  it("is idempotent per reference", async () => {
    const billing = new MockBillingAdapter();
    const first = unwrap(await billing.charge(charge));
    const replay = unwrap(await billing.charge({ ...charge, amountMinor: 999 }));
    expect(replay).toEqual(first);
  });

  it("refuses a non-positive amount without throwing", async () => {
    expectRefusal(await new MockBillingAdapter().charge({ ...charge, amountMinor: 0 }), "BILLING_INVALID");
  });

  it("defaults fail closed", async () => {
    expectRefusal(await unavailableBillingAdapter.charge(charge), "BILLING_UNAVAILABLE");
  });
});

describe("StorePort", () => {
  it("round-trips values in memory", async () => {
    const store = new MockStoreAdapter();
    unwrap(await store.put("case:1", { status: "open" }));
    expect(unwrap(await store.get<{ status: string }>("case:1"))).toEqual({ status: "open" });
    expect(unwrap(await store.delete("case:1"))).toBe(true);
  });

  it("returns undefined for a missing key", async () => {
    expect(unwrap(await new MockStoreAdapter().get("missing"))).toBeUndefined();
  });

  it("reports false when deleting a missing key", async () => {
    expect(unwrap(await new MockStoreAdapter().delete("missing"))).toBe(false);
  });

  it("defaults fail closed on every operation", async () => {
    expectRefusal(await unavailableStoreAdapter.get("k"), "STORE_UNAVAILABLE");
    expectRefusal(await unavailableStoreAdapter.put("k", 1), "STORE_UNAVAILABLE");
    expectRefusal(await unavailableStoreAdapter.delete("k"), "STORE_UNAVAILABLE");
  });
});
