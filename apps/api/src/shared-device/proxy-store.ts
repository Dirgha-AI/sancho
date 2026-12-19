import type { CaregiverProxyConsent, MinorConsent } from "@sancho/core";

/**
 * In-memory store for explicit caregiver-proxy and minor-guardian consent
 * records, keyed by verified tenant + owning subject. Reads are scoped to the
 * caller's own key, so one subject can never list another's consent records.
 */
export class MemoryProxyConsentStore {
  readonly #caregiver = new Map<string, CaregiverProxyConsent[]>();
  readonly #minor = new Map<string, MinorConsent[]>();

  #key(organizationId: string, subjectId: string): string {
    return `${organizationId}:${subjectId}`;
  }

  async addCaregiver(organizationId: string, subjectId: string, consent: CaregiverProxyConsent): Promise<void> {
    const key = this.#key(organizationId, subjectId);
    this.#caregiver.set(key, [...(this.#caregiver.get(key) ?? []), consent]);
  }

  async listCaregiver(organizationId: string, subjectId: string): Promise<readonly CaregiverProxyConsent[]> {
    return [...(this.#caregiver.get(this.#key(organizationId, subjectId)) ?? [])];
  }

  async addMinor(organizationId: string, guardianId: string, consent: MinorConsent): Promise<void> {
    const key = this.#key(organizationId, guardianId);
    this.#minor.set(key, [...(this.#minor.get(key) ?? []), consent]);
  }

  async listMinor(organizationId: string, guardianId: string): Promise<readonly MinorConsent[]> {
    return [...(this.#minor.get(this.#key(organizationId, guardianId)) ?? [])];
  }
}
