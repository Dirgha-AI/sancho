import { ApiError } from "../errors.js";
import type { CaseStore, ConsentCheckOptions } from "../store/case-store.js";

/**
 * Returns a check that refuses unless `consentId` matches a granted cloud-processing consent on a stored case. The
 * check runs before any provider is called, and it also runs in demo mode.
 * Throws `consent_required` (403) otherwise.
 *
 * `options` carries the F-02 binding when the caller knows it: the case the consent was recorded on, the verified
 * subject, and the server clock. A consent recorded for a different case or subject, an expired consent, a withdrawn
 * consent, or a future-dated consent does not pass.
 */
export function requireCloudConsent(
  store: Pick<CaseStore, "hasCloudConsent">,
): (consentId: string, organizationId?: string, options?: ConsentCheckOptions) => Promise<void> {
  return async (consentId: string, organizationId?: string, options?: ConsentCheckOptions): Promise<void> => {
    if (!(await store.hasCloudConsent(consentId, organizationId, options))) {
      throw new ApiError("consent_required");
    }
  };
}
