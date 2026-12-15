/**
 * Ports barrel.
 *
 * Each port is a capability seam with a deterministic mock adapter for tests
 * and a fail-closed default for wiring that is not configured yet. Expected
 * failures are typed refusals (`ok: false`), never thrown errors.
 */

export { MockIdentityAdapter, unavailableIdentityAdapter } from "./IdentityPort";
export type {
  IdentityPort,
  IdentityRefusal,
  IdentityResult,
  MockIdentityAdapterOptions,
  Principal,
} from "./IdentityPort";

export { MockFhirAdapter, unavailableFhirAdapter } from "./FhirPort";
export type { ClinicalResource, FhirPort, FhirRefusal, FhirResult } from "./FhirPort";

export { MockPolicyAdapter, unavailablePolicyAdapter } from "./PolicyPort";
export type {
  MockPolicyRule,
  PolicyDecision,
  PolicyPort,
  PolicyRefusal,
  PolicyRequest,
  PolicyResult,
} from "./PolicyPort";

export { MockNotifyAdapter, unavailableNotifyAdapter } from "./NotifyPort";
export type {
  DeliveryReceipt,
  MockNotifyAdapterOptions,
  Notification,
  NotificationChannel,
  NotifyPort,
  NotifyRefusal,
  NotifyResult,
} from "./NotifyPort";

export { MockBillingAdapter, unavailableBillingAdapter } from "./BillingPort";
export type { BillingPort, BillingRefusal, BillingResult, ChargeReceipt, ChargeRequest } from "./BillingPort";

export { MockStoreAdapter, unavailableStoreAdapter } from "./StorePort";
export type { StorePort, StoreRefusal, StoreResult } from "./StorePort";
