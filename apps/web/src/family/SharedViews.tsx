import { useEffect, useState } from "react";
import { useStrings } from "../i18n/useStrings";
import "./strings";
import { PageHeader } from "../ui/PageHeader";
import { routePath } from "../ui/routes";
import type { ConsultantEvidenceProjection, FamilyClient, SharedProjection, SharedSummaryProjection } from "./client";

/**
 * Shared-projection views (PR-4): what a grantee actually sees.
 * Summary view (caregiver/friend) shows plain words only — no evidence
 * spans, no fact internals. Evidence view (consultant) is read-only:
 * there is deliberately no download/export control anywhere here.
 */

export function SharedSummaryView({ summary }: { summary: SharedSummaryProjection }): React.JSX.Element {
  const { text } = useStrings();
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
      <PageHeader title={text("share.shared_summary_title")} back={routePath("settings")} backLabel={text("share.back_to_settings")} />
      <p className="text-base leading-relaxed">{summary.patientWordsSummary}</p>
      <section aria-labelledby="shared-timeline-heading" className="grid gap-2">
        <h2 id="shared-timeline-heading" className="text-lg font-semibold">{text("share.timeline_title")}</h2>
        <ul className="grid gap-2">
          {summary.timelineLabels.map((label, index) => (
            <li key={`${label}:${index}`} className="rounded-xl border border-border/60 bg-card px-4 py-3 text-sm">{label}</li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="shared-watch-heading" className="grid gap-2">
        <h2 id="shared-watch-heading" className="text-lg font-semibold">{text("share.watch_title")}</h2>
        <ul className="grid gap-2">
          {summary.watchFors.map((item, index) => (
            <li key={`${item}:${index}`} className="rounded-xl border border-border/60 bg-card px-4 py-3 text-sm">{item}</li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="shared-questions-heading" className="grid gap-2">
        <h2 id="shared-questions-heading" className="text-lg font-semibold">{text("share.questions_title")}</h2>
        <ul className="grid gap-2">
          {summary.doctorQuestions.map((question, index) => (
            <li key={`${question}:${index}`} className="rounded-xl border border-border/60 bg-card px-4 py-3 text-sm">{question}</li>
          ))}
        </ul>
      </section>
    </main>
  );
}

export function ConsultantEvidenceView({
  evidence,
  nowISO,
}: {
  evidence: ConsultantEvidenceProjection;
  nowISO: string;
}): React.JSX.Element {
  const { text } = useStrings();
  const expiresMs = evidence.expiresAtISO !== undefined ? Date.parse(evidence.expiresAtISO) : Number.NaN;
  const nowMs = Date.parse(nowISO);
  if (!Number.isNaN(expiresMs) && !Number.isNaN(nowMs) && nowMs >= expiresMs) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p role="status" className="text-base">{text("share.ended")}</p>
      </main>
    );
  }
  const daysLeft = !Number.isNaN(expiresMs) && !Number.isNaN(nowMs)
    ? Math.max(0, Math.ceil((expiresMs - nowMs) / 86_400_000))
    : null;
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6">
      <PageHeader title={text("share.evidence_title")} back={routePath("settings")} backLabel={text("share.back_to_settings")} />
      {daysLeft !== null ? (
        <p className="text-sm text-muted-foreground">
          {text("share.ends_in_days").replace("{days}", String(daysLeft))}
        </p>
      ) : null}
      <ul className="grid gap-3">
        {evidence.claims.map((claim, index) => (
          <li key={`${claim.spanDigest}:${index}`} className="rounded-2xl border border-border bg-card p-4 shadow-soft">
            <p className="text-base leading-relaxed">{claim.text}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              {text("share.grade_label")}: {claim.grade}
              <span className="font-mono text-xs"> · {claim.spanDigest.slice(0, 12)}</span>
            </p>
          </li>
        ))}
      </ul>
    </main>
  );
}

/** Deep-link entry: loads the projection for one grant; ended/inaccessible renders the plain ended line. */
export function SharedProjectionScreen({
  client,
  granteeId,
  grantId,
}: {
  client: FamilyClient;
  granteeId: string;
  grantId: string;
}): React.JSX.Element {
  const { text } = useStrings();
  const [projection, setProjection] = useState<SharedProjection | null | undefined>(undefined);
  const [nowISO] = useState(() => new Date().toISOString());

  useEffect(() => {
    let alive = true;
    void client
      .getProjection(granteeId, grantId)
      .then((next) => {
        if (alive) setProjection(next);
      })
      .catch(() => {
        if (alive) setProjection(null);
      });
    return () => {
      alive = false;
    };
  }, [client, granteeId, grantId]);

  if (projection === undefined) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {text("share.shared_loading")}
        </p>
      </main>
    );
  }
  if (projection === null) {
    return (
      <main className="mx-auto w-full max-w-2xl p-6">
        <p role="status" className="text-base">{text("share.ended")}</p>
      </main>
    );
  }
  return projection.kind === "evidence"
    ? <ConsultantEvidenceView evidence={projection} nowISO={nowISO} />
    : <SharedSummaryView summary={projection} />;
}
