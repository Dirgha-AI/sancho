import { Suspense, lazy } from "react";
import { ClinicianLayout, DEMO_CASE } from "../clinician/screens/ClinicianQueue";
import { RoleInboxPanel } from "../clinician/screens/ClinicianWorkflow";
import { matchClinicianRoute } from "../clinician/model/routes";
import type { SnapshotStorage } from "../clinician/model/workflow";
import { routePath } from "../ui/routes";

function browserOfflineStorage(): SnapshotStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

const LazyCasePage = lazy(() => import("../clinician/screens/ClinicianScreens").then((m) => ({ default: m.CasePage })));
// Lazy home surface (Q94 size fix): inbox/mirror/reask stay out of the
// initial bundle until /clinician actually renders. Demo builds render the
// labelled static demo cases; live builds read the inbox from the case
// store (ClinicianHome defaults, R3) — no props needed here either way.
const LazyClinicianHome = lazy(() =>
  import("../clinician/screens/ClinicianHome").then((m) => ({ default: m.ClinicianHome })),
);

export function ClinicianQueuePage({ navigate }: { readonly navigate: (path: string) => void }): React.JSX.Element {
  void navigate;
  const offlineStorage = browserOfflineStorage();
  return (
    <ClinicianLayout>
      <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading clinician inbox…</p>}>
        <LazyClinicianHome role="clinician" {...(offlineStorage === undefined ? {} : { offlineStorage })} />
      </Suspense>
      <RoleInboxPanel />
    </ClinicianLayout>
  );
}

export function ClinicianCasePage({ id, navigate }: { readonly id: string; readonly navigate: (path: string) => void }): React.JSX.Element {
  const route = matchClinicianRoute(`${routePath("clinician")}/cases/${id}`);
  if (route === null || route.kind !== "case" || route.caseId !== DEMO_CASE.id) {
    return (
      <ClinicianLayout>
        <p role="alert">Case not found</p>
        <button type="button" onClick={() => navigate(routePath("clinician"))}>Back to queue</button>
      </ClinicianLayout>
    );
  }
  return (
    <ClinicianLayout>
      <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading case workspace…</p>}>
        <LazyCasePage record={DEMO_CASE} onBack={() => navigate(routePath("clinician"))} />
      </Suspense>
    </ClinicianLayout>
  );
}
