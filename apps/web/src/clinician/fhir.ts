import { toFhirR4Bundle, type CaseRecord, type FhirR4Bundle } from "@sancho/core";
import { resolveApiUrl } from "../net/api-url";

export function exportCaseFhirJson(record: CaseRecord): string {
  return JSON.stringify(toFhirR4Bundle(record), null, 2);
}

export function downloadCaseFhir(record: CaseRecord): void {
  const url = URL.createObjectURL(new Blob([exportCaseFhirJson(record)], { type: "application/fhir+json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `sancho-${record.id}-fhir.json`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export async function fetchCaseFhir(
  fetchFn: typeof fetch,
  input: { readonly caseId: string; readonly accessToken: string; readonly origin?: string },
): Promise<FhirR4Bundle> {
  if (input.accessToken.trim() === "") throw new Error("authentication_required");
  const response = await fetchFn(resolveApiUrl("/v1/cases/:id/fhir", { id: input.caseId }, input.origin), {
    headers: { authorization: `Bearer ${input.accessToken}`, accept: "application/fhir+json" },
  });
  if (!response.ok) throw new Error("fhir_export_unavailable");
  const bundle = await response.json() as FhirR4Bundle;
  if (bundle.resourceType !== "Bundle" || bundle.type !== "document") throw new Error("invalid_fhir_bundle");
  return bundle;
}
