import { Suspense, lazy } from "react";
import { ClinicianLayout, DEMO_CASE, QueuePage } from "../clinician/screens/ClinicianQueue";
import { matchClinicianRoute } from "../clinician/model/routes";
import { routePath } from "../ui/routes";

const LazyCasePage = lazy(() => import("../clinician/screens/ClinicianScreens").then((m) => ({ default: m.CasePage })));

export function ClinicianQueuePage({ navigate }: { readonly navigate: (path: string) => void }): React.JSX.Element {
  return (
    <ClinicianLayout>
      <QueuePage cases={[DEMO_CASE]} caseLabel="Demo case" onOpen={(id) => navigate(`${routePath("clinician")}/cases/${id}`)} />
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
