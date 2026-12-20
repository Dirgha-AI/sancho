import {
  apiPath,
  toFhirR4Bundle,
  toIpsR4BundleFromCase,
  toNdhmProfileBundleFromCase,
  type CaseRecord,
  type FhirR4Bundle,
  type NdhmProfileKey,
} from "@sancho/core";

export type FhirExportProfile = "ips" | NdhmProfileKey;

function bundleFor(record: CaseRecord, profile?: FhirExportProfile): FhirR4Bundle {
  if (profile === undefined) return toFhirR4Bundle(record);
  if (profile === "ips") return toIpsR4BundleFromCase(record);
  return toNdhmProfileBundleFromCase(record, profile);
}

export function exportCaseFhirJson(record: CaseRecord, profile?: FhirExportProfile): string {
  return JSON.stringify(bundleFor(record, profile), null, 2);
}

export function downloadCaseFhir(record: CaseRecord, profile?: FhirExportProfile): void {
  const url = URL.createObjectURL(new Blob([exportCaseFhirJson(record, profile)], { type: "application/fhir+json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `sancho-${record.id}-fhir${profile === undefined ? "" : `-${profile}`}.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export async function fetchCaseFhir(
  fetchFn: typeof fetch,
  input: {
    readonly caseId: string;
    readonly accessToken: string;
    readonly origin?: string;
    readonly profile?: FhirExportProfile;
  },
): Promise<FhirR4Bundle> {
  if (input.accessToken.trim() === "") throw new Error("authentication_required");
  const base = `${input.origin ?? ""}${apiPath("/v1/cases/:id/fhir", { id: input.caseId })}`;
  const url = input.profile === undefined ? base : `${base}?profile=${encodeURIComponent(input.profile)}`;
  const response = await fetchFn(url, {
    headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/fhir+json" },
  });
  if (!response.ok) throw new Error("fhir_export_unavailable");
  const bundle = await response.json() as FhirR4Bundle;
  if (bundle.resourceType !== "Bundle" || bundle.type !== "document") throw new Error("invalid_fhir_bundle");
  return bundle;
}
