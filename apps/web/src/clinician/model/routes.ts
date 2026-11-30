import { routePath } from "../../ui/routes";

export type ClinicianRoute =
  | { readonly kind: "queue" }
  | { readonly kind: "case"; readonly caseId: string };

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const DEMO_CLINICIAN_ID = "00000000-0000-4000-8000-000000000007";
export const DEMO_CLINICIAN = { clinicianId: DEMO_CLINICIAN_ID, label: "Demo clinician" } as const;

const QUEUE = routePath("clinician");
const CASE = new RegExp(`^${QUEUE}/cases/([^/]+)$`);

/** The synthetic case the demo queue serves, and the only id the case page opens. */
export const DEMO_CASE_ID = "10000000-0000-4000-8000-000000000001";

export function clinicianCasePath(caseId: string): string { return `${QUEUE}/cases/${caseId}`; }

export function matchClinicianRoute(pathname: string): ClinicianRoute | null {
  if (pathname === QUEUE || pathname === `${QUEUE}/`) return { kind: "queue" };
  const match = CASE.exec(pathname);
  return match?.[1] !== undefined && UUID_V4.test(match[1]) ? { kind: "case", caseId: match[1] } : null;
}
