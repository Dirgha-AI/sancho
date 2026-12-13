import "./strings";
import {
  gradeDistribution,
  highlightedSegments,
  type BoardGradeLetter,
  type BoardSpanLevel,
  type BoardSpanView,
  type BoardStanceRow,
  type EvidenceBoardClaimView,
  type EvidenceBoardScreenState,
} from "./evidenceBoardView";

/**
 * Evidence board screen (E3-T3 UI slice).
 *
 * One component, two depths, selected by `tier`:
 *
 * - `clinician` (default): verbatim span highlighting (`<mark>`, only for a
 *   span that actually occurs in the claim text — never synthesised), grade
 *   badges A–D/U with per-axis reason text when a projector supplies it,
 *   Supports/Contradicts stance columns with denominators and row metadata,
 *   counterexamples, gaps with clinician questions, and provenance lines.
 * - `patient`: counts with denominators only. No grade letters or reasons,
 *   no spans or passages, no per-paper rows, no twin numbers — and no
 *   percentages at either tier: a count of papers is shown as a count.
 *
 * Withheld, denied, and unavailable states are explicit cards that render
 * no claim text at all: their state types carry no claims field, so this
 * component structurally cannot leak a released claim through them. The
 * disclaimer renders on every state.
 */

export type EvidenceBoardTier = "clinician" | "patient";

const SPAN_LEVEL_KEYS: Readonly<Record<BoardSpanLevel, string>> = {
  full_text: "research.board.levelFullText",
  abstract: "research.board.levelAbstract",
  title_only: "research.board.levelTitleOnly",
  synthetic: "research.board.levelSynthetic",
};

function spanLevelLabel(level: BoardSpanLevel | undefined, text: (key: string) => string): string | undefined {
  return level !== undefined ? text(SPAN_LEVEL_KEYS[level]) : undefined;
}

function DisclaimerLine({
  text,
  disclaimer,
}: {
  readonly text: (key: string) => string;
  readonly disclaimer?: string;
}): React.JSX.Element {
  return (
    <p className="text-sm text-muted-foreground">
      {disclaimer !== undefined && disclaimer !== "" ? disclaimer : text("research.board.disclaimer")}
    </p>
  );
}

function GradeBadge({
  claim,
  text,
}: {
  readonly claim: EvidenceBoardClaimView;
  readonly text: (key: string) => string;
}): React.JSX.Element {
  if (claim.grade === null) {
    return <p className="text-sm text-muted-foreground">{text("research.board.notGraded")}</p>;
  }
  const letter: BoardGradeLetter = claim.grade;
  const label =
    letter === "U"
      ? `${text("research.board.grade")} U — ${text("research.board.gradeU")}`
      : `${text("research.board.grade")} ${letter}`;
  const reasons = claim.gradeReasons;
  const axes: readonly (readonly [string, string | undefined])[] =
    reasons !== undefined
      ? [
          [text("research.board.quality"), reasons.quality],
          [text("research.board.certainty"), reasons.certainty],
          [text("research.board.relevance"), reasons.relevance],
        ]
      : [];
  const hasReasons =
    reasons !== undefined &&
    (axes.some(([, value]) => value !== undefined && value !== "") ||
      (reasons.adjustments !== undefined && reasons.adjustments.length > 0));
  return (
    <details className="grid gap-1.5">
      <summary
        className="inline-flex min-h-11 w-fit cursor-pointer items-center rounded-full border border-primary/30 bg-[var(--color-pastel-mint)] px-3 font-mono text-xs font-semibold tracking-wider text-primary"
        aria-label={label}
      >
        {/* Grade letters are data, not prose: keep them Latin for assistive tech. */}
        <span lang="en">{label}</span>
      </summary>
      <div className="grid gap-1.5 rounded-lg border border-border/35 bg-surface px-3 py-2.5 text-sm leading-relaxed">
        {hasReasons ? (
          <>
            <dl className="grid gap-1">
              {axes
                .filter(([, value]) => value !== undefined && value !== "")
                .map(([axis, value]) => (
                  <div key={axis} className="flex flex-wrap gap-x-2">
                    <dt className="font-medium">{axis}:</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
            </dl>
            {reasons?.adjustments !== undefined && reasons.adjustments.length > 0 ? (
              <div>
                <p className="font-medium">{text("research.board.adjustments")}</p>
                <ul className="mt-0.5 grid list-disc gap-0.5 ps-5">
                  {reasons.adjustments.map((adjustment) => (
                    <li key={adjustment}>{adjustment}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        ) : (
          <p>{text("research.board.gradeReasonNotRecorded")}</p>
        )}
      </div>
    </details>
  );
}

function ClaimText({
  claim,
  tier,
}: {
  readonly claim: EvidenceBoardClaimView;
  readonly tier: EvidenceBoardTier;
}): React.JSX.Element {
  if (tier === "clinician") {
    for (const span of claim.spans) {
      const segments = highlightedSegments(claim.text, span);
      if (segments !== null) {
        return (
          <p className="leading-relaxed">
            {segments.before}
            <mark className="bg-[var(--color-pastel-mint)] underline decoration-2 underline-offset-2">
              {segments.marked}
            </mark>
            {segments.after}
          </p>
        );
      }
    }
  }
  return <p className="leading-relaxed">{claim.text}</p>;
}

function SpanPassage({
  span,
  text,
}: {
  readonly span: BoardSpanView;
  readonly text: (key: string) => string;
}): React.JSX.Element {
  const levelLabel = spanLevelLabel(span.level, text);
  const provenance: string[] = [
    ...(levelLabel !== undefined ? [levelLabel] : []),
    ...(span.journal !== undefined && span.journal !== "" ? [span.journal] : []),
    ...(span.year !== undefined && span.year !== null && span.year !== "" ? [String(span.year)] : []),
    ...(span.sourceId !== undefined && span.sourceId !== "" ? [span.sourceId] : []),
    ...(span.doi !== undefined && span.doi !== null && span.doi !== "" ? [`DOI ${span.doi}`] : []),
    ...(span.pmid !== undefined && span.pmid !== null && span.pmid !== "" ? [`PMID ${span.pmid}`] : []),
  ];
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium">
        {text("research.board.showSourcePassage")}
      </summary>
      <div className="grid gap-1.5 rounded-lg border border-border/35 bg-surface px-3 py-2.5">
        <blockquote className="text-sm leading-relaxed" lang="en" dir="auto">
          {span.text}
        </blockquote>
        <p className="text-xs text-muted-foreground" dir="ltr">
          {provenance.join(" · ")}
        </p>
      </div>
    </details>
  );
}

function StanceRowView({
  row,
  text,
}: {
  readonly row: BoardStanceRow;
  readonly text: (key: string) => string;
}): React.JSX.Element {
  const notReported = text("research.board.notReported");
  const meta: string[] = [
    row.design !== undefined && row.design !== null && row.design !== ""
      ? row.design
      : `${text("research.board.notReported")}`,
    row.population !== undefined && row.population !== null && row.population !== ""
      ? row.population
      : notReported,
    row.sampleSize !== undefined && row.sampleSize !== null
      ? `N = ${row.sampleSize}`
      : `${text("research.board.sampleSize")}: ${notReported}`,
    row.year !== undefined && row.year !== null && row.year !== "" ? String(row.year) : notReported,
  ];
  return (
    <li className="grid gap-0.5 rounded-md border border-border/25 bg-card px-2.5 py-2 text-sm leading-relaxed">
      <span>
        <span className="font-medium">{row.citationShort}</span>{" "}
        <span className="font-mono text-xs text-muted-foreground" dir="ltr">
          ({row.sourceId})
        </span>
      </span>
      <span className="text-xs text-muted-foreground">{meta.join(" · ")}</span>
      <span className="text-xs text-muted-foreground">
        {text("research.board.whyMayDiffer")}:{" "}
        {row.whyMayDiffer !== undefined && row.whyMayDiffer !== null && row.whyMayDiffer !== ""
          ? row.whyMayDiffer
          : text("research.board.noDifferenceRecorded")}
      </span>
      {row.span !== null && row.span !== undefined && row.span.level !== undefined ? (
        <span className="text-xs text-muted-foreground">{spanLevelLabel(row.span.level, text)}</span>
      ) : null}
    </li>
  );
}

function ClaimArticle({
  claim,
  index,
  tier,
  text,
}: {
  readonly claim: EvidenceBoardClaimView;
  readonly index: number;
  readonly tier: EvidenceBoardTier;
  readonly text: (key: string) => string;
}): React.JSX.Element {
  const headingId = `evidence-board-claim-${index}-title`;
  const stance = claim.stance;
  const supportsCount = stance?.supports.length ?? 0;
  const contradictsCount = stance?.contradicts.length ?? 0;
  const includedTotal = stance?.includedTotal ?? 0;
  const hasVerifiedSpan =
    tier === "clinician" && claim.spans.some((span) => highlightedSegments(claim.text, span) !== null);
  return (
    <article aria-labelledby={headingId} className="grid gap-2.5 rounded-lg border border-border/35 bg-surface p-3.5">
      <h4 id={headingId} className="sr-only">
        {text("research.board.title")} {index + 1}
      </h4>
      <ClaimText claim={claim} tier={tier} />
      {tier === "clinician" ? (
        <>
          <GradeBadge claim={claim} text={text} />
          {claim.modelSynthesis === true ? (
            <p className="flex flex-wrap gap-1.5">
              <span className="inline-flex w-fit rounded-full border border-border/40 bg-card px-2.5 py-1 font-mono text-xs">
                {text("research.board.modelSynthesis")}
              </span>
              <span className="inline-flex w-fit rounded-full border border-border/40 bg-card px-2.5 py-1 font-mono text-xs">
                {text("research.board.needsClinician")}
              </span>
            </p>
          ) : null}
          {hasVerifiedSpan
            ? claim.spans.map((span) => <SpanPassage key={`${span.sourceId ?? ""}-${span.text}`} span={span} text={text} />)
            : null}
          {!hasVerifiedSpan ? (
            <p className="text-sm text-muted-foreground">{text("research.board.noSpanLine")}</p>
          ) : null}
        </>
      ) : null}
      {stance !== undefined ? (
        <div className="grid gap-2.5">
          <p data-testid="evidence-board-stance-counts" className="text-sm font-medium leading-relaxed">
            {text("research.supports")} {supportsCount} {text("research.board.of")} {includedTotal}
            {" · "}
            {text("research.contradicts")} {contradictsCount} {text("research.board.of")} {includedTotal}
          </p>
          <p className="text-xs leading-relaxed text-muted-foreground">{text("research.board.voteCountCaption")}</p>
          {tier === "clinician" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <section aria-label={text("research.supports")} className="grid content-start gap-1.5">
                <h5 className="text-sm font-medium">{text("research.supports")}</h5>
                {stance.supports.length > 0 ? (
                  <ul className="grid gap-1.5">
                    {stance.supports.map((row) => (
                      <StanceRowView key={row.sourceId} row={row} text={text} />
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">{text("research.board.noSupporting")}</p>
                )}
              </section>
              <section aria-label={text("research.contradicts")} className="grid content-start gap-1.5">
                <h5 className="text-sm font-medium">{text("research.contradicts")}</h5>
                {stance.contradicts.length > 0 ? (
                  <ul className="grid gap-1.5">
                    {stance.contradicts.map((row) => (
                      <StanceRowView key={row.sourceId} row={row} text={text} />
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">{text("research.board.noContradicting")}</p>
                )}
              </section>
            </div>
          ) : null}
          {tier === "clinician" &&
          stance.mentions !== undefined &&
          stance.mentions.length > 0 ? (
            <details>
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium">
                {text("research.board.mentions")} ({stance.mentions.length} {text("research.board.of")}{" "}
                {includedTotal})
              </summary>
              <ul className="mt-1.5 grid gap-1.5">
                {stance.mentions.map((row) => (
                  <StanceRowView key={row.sourceId} row={row} text={text} />
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
      {tier === "clinician" &&
      claim.counterexamples !== undefined &&
      claim.counterexamples.length > 0 ? (
        <div>
          <h5 className="text-sm font-medium">{text("research.board.counterexamples")}</h5>
          <ul className="mt-1 grid list-disc gap-1 ps-5 text-sm leading-relaxed">
            {claim.counterexamples.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}

function ReleasedBoard({
  state,
  tier,
  text,
}: {
  readonly state: Extract<EvidenceBoardScreenState, { readonly state: "released" }>;
  readonly tier: EvidenceBoardTier;
  readonly text: (key: string) => string;
}): React.JSX.Element {
  const claims = state.claims;
  const gaps = state.gaps ?? [];
  const distribution = gradeDistribution(claims);
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex w-fit items-center rounded-full border border-primary/25 bg-[var(--color-pastel-mint)] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
          {text("research.board.title")}
        </span>
        {state.status !== undefined ? (
          <span className="inline-flex w-fit items-center rounded-full border border-border/40 bg-card px-2.5 py-1 text-xs">
            {state.status === "pending_clinician"
              ? text("research.board.pendingClinician")
              : state.status === "approved"
                ? text("research.board.approved")
                : text("research.board.anchored")}
          </span>
        ) : null}
        {state.status === "anchored" ? (
          <span className="inline-flex w-fit items-center rounded-full border border-border/40 bg-card px-2.5 py-1 text-xs">
            {text("research.board.witnessUnavailable")}
          </span>
        ) : null}
        {state.sourceLabel !== undefined ? (
          <span className="inline-flex w-fit items-center rounded-full border border-border/40 bg-card px-2.5 py-1 text-xs">
            {state.sourceLabel === "synthetic"
              ? text("research.board.sourceSynthetic")
              : text("research.board.sourceLive")}
          </span>
        ) : null}
      </div>
      <DisclaimerLine text={text} disclaimer={state.disclaimer} />
      <p data-testid="evidence-board-receipt" className="text-sm leading-relaxed text-muted-foreground">
        {state.receipt !== undefined ? text("research.board.receiptVerified") : text("research.board.receiptLegacy")}
        {tier === "clinician" && state.receipt?.keyLabel !== undefined ? (
          <span dir="ltr">
            {" "}
            (
            <span className="font-mono text-xs">{state.receipt.keyLabel}</span>)
          </span>
        ) : null}
      </p>
      {tier === "clinician" ? (
        <p data-testid="evidence-board-grade-distribution" className="text-sm leading-relaxed">
          {distribution.length > 0 ? (
            <>
              {distribution.map((entry) => (
                <span key={entry.grade} className="me-2">
                  <span lang="en">
                    {text("research.board.grade")} {entry.grade}
                  </span>
                  {": "}
                  {entry.count} {text("research.board.of")} {claims.length}{" "}
                  {text("research.board.claimsWord")}
                </span>
              ))}
            </>
          ) : (
            <>
              0 {text("research.board.of")} {claims.length} {text("research.board.claimsWord")}
            </>
          )}
        </p>
      ) : (
        <div className="grid gap-1">
          <p data-testid="evidence-board-claim-count" className="text-sm leading-relaxed">
            {claims.length} {text("research.board.claimsWord")}
          </p>
          <p className="text-sm text-muted-foreground">{text("research.board.clinicianGradesNote")}</p>
        </div>
      )}
      <div className="grid gap-3">
        {claims.map((claim, index) => (
          <ClaimArticle key={claim.id} claim={claim} index={index} tier={tier} text={text} />
        ))}
      </div>
      {tier === "clinician" ? (
        <section aria-label={text("research.gaps")} className="grid gap-2">
          <h4 className="font-medium">{text("research.gaps")}</h4>
          {gaps.length > 0 ? (
            <ul className="grid gap-2">
              {gaps.map((gap) => (
                <li key={gap.id} className="grid gap-1 rounded-lg border border-border/35 bg-surface px-3 py-2.5 text-sm leading-relaxed">
                  <p className="font-medium">{gap.title}</p>
                  {gap.detail !== undefined && gap.detail !== "" ? <p>{gap.detail}</p> : null}
                  {gap.whatWouldChangeGrade !== undefined && gap.whatWouldChangeGrade !== "" ? (
                    <p className="text-muted-foreground">
                      {text("research.board.whatWouldChangeGrade")}: {gap.whatWouldChangeGrade}
                    </p>
                  ) : null}
                  {gap.clinicianQuestions !== undefined && gap.clinicianQuestions.length > 0 ? (
                    <ol className="grid list-decimal gap-0.5 ps-5">
                      {gap.clinicianQuestions.map((question) => (
                        <li key={question}>{question}</li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{text("research.board.noGapsRecorded")}</p>
          )}
          {state.clinicianQuestions !== undefined && state.clinicianQuestions.length > 0 ? (
            <div>
              <h5 className="font-medium">{text("research.clinicianQuestions")}</h5>
              <ol className="mt-1 grid list-decimal gap-1 ps-5 text-sm leading-relaxed">
                {state.clinicianQuestions.map((question) => (
                  <li key={question}>{question}</li>
                ))}
              </ol>
            </div>
          ) : null}
        </section>
      ) : (
        <p data-testid="evidence-board-gap-count" className="text-sm leading-relaxed">
          {text("research.gaps")}: {gaps.length}
        </p>
      )}
      {tier === "clinician" && state.followUps !== undefined && state.followUps.length > 0 ? (
        <section aria-label={text("research.board.followUpsClinicianTitle")} className="grid gap-2">
          <h4 className="font-medium">{text("research.board.followUpsClinicianTitle")}</h4>
          <ol className="grid list-decimal gap-1 ps-5 text-sm leading-relaxed">
            {state.followUps.map((followUp) => (
              <li key={followUp.id ?? followUp.text}>
                {followUp.text}{" "}
                <span className="text-xs text-muted-foreground">
                  (
                  {followUp.status === "confirmed"
                    ? text("research.board.followUpConfirmed")
                    : text("research.board.followUpDraft")}
                  )
                </span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {tier === "patient" &&
      state.followUps !== undefined &&
      state.followUps.some((followUp) => followUp.status === "confirmed") ? (
        <section
          data-testid="evidence-board-followups"
          aria-label={text("research.board.followUpsPatientTitle")}
          className="grid gap-2 rounded-lg border border-border/35 bg-surface px-3 py-2.5"
        >
          <h4 className="font-medium">{text("research.board.followUpsPatientTitle")}</h4>
          <ol className="grid list-decimal gap-1 ps-5 text-sm leading-relaxed">
            {state.followUps
              .filter((followUp) => followUp.status === "confirmed")
              .map((followUp) => (
                <li key={followUp.id ?? followUp.text}>{followUp.text}</li>
              ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

export function EvidenceBoard({
  text,
  state,
  tier = "clinician",
}: {
  readonly text: (key: string) => string;
  readonly state: EvidenceBoardScreenState;
  readonly tier?: EvidenceBoardTier;
}): React.JSX.Element {
  if (state.state === "released") {
    return <ReleasedBoard state={state} tier={tier} text={text} />;
  }
  if (state.state === "withheld_instability") {
    return (
      <div data-testid="evidence-board-withheld" role="status" className="grid gap-2 rounded-lg border border-border/40 bg-surface px-3 py-3">
        <h3 className="font-semibold">{text("research.board.withheldTitle")}</h3>
        <p className="text-sm leading-relaxed">{text("research.board.withheldBody")}</p>
        {state.twinSummary !== undefined && state.twinSummary !== "" ? (
          <p className="text-sm leading-relaxed text-muted-foreground">{state.twinSummary}</p>
        ) : null}
        <DisclaimerLine text={text} disclaimer={state.disclaimer} />
      </div>
    );
  }
  if (state.state === "denied_consent") {
    return (
      <div data-testid="evidence-board-denied" role="alert" className="grid gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-3">
        <h3 className="font-semibold">{text("research.board.deniedTitle")}</h3>
        <p className="text-sm leading-relaxed">{text("research.board.deniedBody")}</p>
        {state.denialReason !== undefined && state.denialReason !== "" ? (
          <p className="text-sm">
            <code className="font-mono text-xs">({state.denialReason})</code>
          </p>
        ) : null}
        <DisclaimerLine text={text} disclaimer={state.disclaimer} />
      </div>
    );
  }
  return (
    <div data-testid="evidence-board-unavailable" role="status" className="grid gap-2 rounded-lg border border-border/40 bg-surface px-3 py-3">
      <h3 className="font-semibold">{text("research.board.unavailableReplayTitle")}</h3>
      <p className="text-sm leading-relaxed">
        {state.state === "unavailable_replay"
          ? text("research.board.unavailableReplayBody")
          : text("research.board.unavailableBoardBody")}
      </p>
      <DisclaimerLine text={text} disclaimer={state.disclaimer} />
    </div>
  );
}
