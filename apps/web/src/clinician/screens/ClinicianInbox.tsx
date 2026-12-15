import { useStrings } from "@/i18n/useStrings";
import "../strings";
import {
  countsPill,
  groupCases,
  type TriageCaseLike,
  type TriageGroups,
} from "../model/clinicianTriage";
import { redFlagStateLabel } from "../model/clinicianBrief";

export interface ClinicianInboxCase extends TriageCaseLike {
  readonly name?: string;
  readonly languageTag?: string;
}

/** Plain age band for a card line, derived from the stored timestamps only. */
export function ageBand(
  createdAtISO: string | undefined,
  nowISO: string,
): string {
  if (createdAtISO === undefined) return "";
  const created = Date.parse(createdAtISO);
  const now = Date.parse(nowISO);
  if (Number.isNaN(created) || Number.isNaN(now)) return "";
  const hours = Math.max(0, Math.floor((now - created) / 3_600_000));
  if (hours < 1) return "Under an hour old";
  if (hours < 24) return `${hours} hours old`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days} days old` : "7+ days old";
}

interface GroupCopy {
  readonly heading: string;
  readonly emptyText: string;
}

function CaseCard({
  caseLike,
  openLabel,
  playLabel,
  nowISO,
  onOpen,
  onPlayBrief,
  disputeCount,
  disputeLabel,
}: {
  readonly caseLike: ClinicianInboxCase;
  readonly openLabel: string;
  readonly playLabel: string;
  readonly nowISO: string;
  readonly onOpen: (id: string) => void;
  readonly onPlayBrief?: (caseLike: ClinicianInboxCase) => void;
  readonly disputeCount?: number;
  readonly disputeLabel?: string;
}) {
  const title = caseLike.name ?? openLabel;
  const band = ageBand(caseLike.createdAtISO, nowISO);
  const meta = [caseLike.languageTag ?? "", band]
    .filter((part) => part.length > 0)
    .join(" · ");
  return (
    <article className="rounded-xl border" data-case-id={caseLike.id}>
      <button
        type="button"
        className="w-full rounded-t-xl px-4 py-3 text-start font-semibold hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        onClick={() => onOpen(caseLike.id)}
      >
        {title}
      </button>
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3 text-sm text-muted-foreground">
        {meta.length > 0 ? <span>{meta}</span> : null}
        {caseLike.redFlagState !== undefined ? (
          <span
            className="rounded border px-2 py-0.5"
            data-state-chip={caseLike.redFlagState}
          >
            {redFlagStateLabel(caseLike.redFlagState)}
          </span>
        ) : null}
        {disputeCount !== undefined && disputeCount > 0 ? (
          <span
            className="rounded border px-2 py-0.5"
            data-testid="dispute-chip"
            data-count={disputeCount}
          >
            {disputeCount} {disputeLabel}
          </span>
        ) : null}
        <button
          type="button"
          className="rounded border px-3 py-1 font-medium text-ink hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          onClick={(event) => {
            event.stopPropagation();
            onPlayBrief?.(caseLike);
          }}
        >
          {playLabel}
        </button>
      </div>
    </article>
  );
}

function GroupSection({
  testId,
  copy,
  cases,
  openLabel,
  playLabel,
  nowISO,
  onOpen,
  onPlayBrief,
  openDisputeCounts,
  recheckLabelFor,
}: {
  readonly testId: string;
  readonly copy: GroupCopy;
  readonly cases: readonly ClinicianInboxCase[];
  readonly openLabel: string;
  readonly playLabel: string;
  readonly nowISO: string;
  readonly onOpen: (id: string) => void;
  readonly onPlayBrief?: (caseLike: ClinicianInboxCase) => void;
  readonly openDisputeCounts?: Readonly<Record<string, number>>;
  readonly recheckLabelFor?: (count: number) => string;
}) {
  return (
    <section aria-label={copy.heading} data-testid={testId} className="grid gap-2">
      <h2 className="text-base font-semibold">
        {copy.heading} {cases.length}
      </h2>
      {cases.length === 0 ? (
        <p className="text-sm text-muted-foreground">{copy.emptyText}</p>
      ) : (
        cases.map((caseLike) => (
          <CaseCard
            key={caseLike.id}
            caseLike={caseLike}
            openLabel={openLabel}
            playLabel={playLabel}
            nowISO={nowISO}
            onOpen={onOpen}
            onPlayBrief={onPlayBrief}
            disputeCount={openDisputeCounts?.[caseLike.id]}
            disputeLabel={recheckLabelFor?.(openDisputeCounts?.[caseLike.id] ?? 0)}
          />
        ))
      )}
    </section>
  );
}

/**
 * Clinician inbox shell (PR1): three triage groups under a counts pill.
 * Tapping a card opens the case through the existing onOpen pattern;
 * the Play brief button is a stub wired to onPlayBrief by the caller.
 * Approval lives in a later PR and is deliberately absent here.
 */
export function ClinicianInbox({
  cases,
  onOpen,
  onPlayBrief,
  caseLabel,
  nowISO,
  openDisputeCounts,
}: {
  readonly cases: readonly ClinicianInboxCase[];
  readonly onOpen: (id: string) => void;
  readonly onPlayBrief?: (caseLike: ClinicianInboxCase) => void;
  readonly caseLabel?: string;
  readonly nowISO?: string;
  /** Open-dispute counts per case id (PR3): cards with count > 0 show a re-check chip. */
  readonly openDisputeCounts?: Readonly<Record<string, number>>;
}) {
  const { text } = useStrings();
  const groups: TriageGroups<ClinicianInboxCase> = groupCases(cases);
  const pill = countsPill(groups);
  const now = nowISO ?? new Date().toISOString();
  const openLabel = caseLabel ?? text("clinicianInbox.openCase");
  const playLabel = text("clinicianInbox.playBrief");
  const recheckLabelFor = (count: number): string =>
    text(count === 1 ? "clinicianInbox.recheckOne" : "clinicianInbox.recheckMany");

  return (
    <section aria-labelledby="clinician-inbox-title" className="grid gap-5">
      <h1 id="clinician-inbox-title" className="text-xl font-semibold">
        {text("clinicianInbox.title")}
      </h1>
      <p
        data-testid="inbox-pill"
        className="w-fit rounded-full border px-4 py-1.5 text-sm font-medium"
      >
        {text("clinicianInbox.emergency")} {pill.emergency} ·{" "}
        {text("clinicianInbox.needsReview")} {pill.unclear} ·{" "}
        {text("clinicianInbox.routine")} {pill.routine}
      </p>
      <GroupSection
        testId="group-emergency"
        copy={{
          heading: text("clinicianInbox.emergency"),
          emptyText: text("clinicianInbox.noEmergencies"),
        }}
        cases={groups.emergency}
        openLabel={openLabel}
        playLabel={playLabel}
        nowISO={now}
        onOpen={onOpen}
        onPlayBrief={onPlayBrief}
        openDisputeCounts={openDisputeCounts}
        recheckLabelFor={recheckLabelFor}
      />
      <GroupSection
        testId="group-unclear"
        copy={{
          heading: text("clinicianInbox.needsReview"),
          emptyText: text("clinicianInbox.noUnclear"),
        }}
        cases={groups.unclear}
        openLabel={openLabel}
        playLabel={playLabel}
        nowISO={now}
        onOpen={onOpen}
        onPlayBrief={onPlayBrief}
        openDisputeCounts={openDisputeCounts}
        recheckLabelFor={recheckLabelFor}
      />
      <GroupSection
        testId="group-routine"
        copy={{
          heading: text("clinicianInbox.routine"),
          emptyText: text("clinicianInbox.noRoutine"),
        }}
        cases={groups.routine}
        openLabel={openLabel}
        playLabel={playLabel}
        nowISO={now}
        onOpen={onOpen}
        onPlayBrief={onPlayBrief}
        openDisputeCounts={openDisputeCounts}
        recheckLabelFor={recheckLabelFor}
      />
    </section>
  );
}
