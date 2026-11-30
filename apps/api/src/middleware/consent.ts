import { ApiError } from "../errors.js";
import type { CaseStore } from "../store/case-store.js";

/**
 * Returns a check that refuses unless `consentId` matches a granted cloud-processing consent on a stored case. The
 * check runs before any provider is called, and it also runs in demo mode.
 * Throws `consent_required` (403) otherwise.
 */
export function requireCloudConsent(
  store: Pick<CaseStore, "hasCloudConsent">,
): (consentId: string, organizationId?: string) => Promise<void> {
  return async (consentId: string, organizationId?: string): Promise<void> => {
    if (!(await store.hasCloudConsent(consentId, organizationId))) {
      throw new ApiError("consent_required");
    }
  };
}
