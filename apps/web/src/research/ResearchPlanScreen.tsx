import "./strings";
import { useEffect, useRef, useState } from "react";
import { guardAction, type GuardResult } from "@sancho/governance/guardrail";
import { DEFAULT_DEMO_CONSENT_ID, speakTextBilingual, stopSpeech, type SpeakOptions } from "@/audio/tts";
import { Button } from "@/ui/button";
import { EvidenceBoard, type EvidenceBoardTier } from "./EvidenceBoard";
import {
  evidenceBoardFromBrief,
  type EvidenceBoardScreenState,
  type LabBriefLike,
} from "./evidenceBoardView";
import { RESEARCH_BRIEF_DEMO, type ResearchBriefExample } from "./researchBrief";

/**
 * The guard decision for creating a research brief from the demo snapshot.
 *
 * The snapshot comes from a machine-drafted intake whose hearing confidence
 * was low, and the brief itself is a model draft — so even with research
 * consent granted the guard holds the brief at clinician review. With
 * consent off it refuses outright, and the screen shows that refusal instead
 * of the brief.
 */
export function researchBriefGuard(researchConsent: boolean): GuardResult {
  return guardAction({
    action: "create_research_brief",
    consent: { mic: true, camera: true, cloud: true, research: researchConsent },
    redFlagState: "unclear",
    packReview: "machine_draft",
    asrConfidence: null,
    source: "model_draft",
  });
}

const REASON_KEYS: Readonly<Record<string, string>> = {
  research_consent_missing_or_declined: "research.reasonConsentMissing",
  model_draft_clamped: "research.reasonModelDraftClamped",
  model_draft_requires_clinician_review: "research.reasonModelDraftReview",
  red_flag_unclear_requires_clinician_review: "research.reasonRedFlagUnclear",
  low_or_missing_asr_confidence_abstain_clinician_review: "research.reasonLowAsr",
};

function humanReason(code: string, text: (key: string) => string): string {
  const key = REASON_KEYS[code];
  return key !== undefined ? text(key) : code.replaceAll("_", " ");
}

function speechAvailable(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/**
 * The spoken-summary request: the brief's plain-language summary, tied to the
 * demo consent and to the same synthetic case the snapshot previews, so a TTS
 * receipt names the consent and case it was read for.
 */
export function summarySpeechOptions(
  brief: ResearchBriefExample,
  languageTag: string,
  onEnd: () => void,
): SpeakOptions {
  return {
    text: brief.summaryForPatient,
    languageTag,
    consentId: DEFAULT_DEMO_CONSENT_ID,
    caseId: brief.snapshot.wouldLeave.caseReference,
    onEnd,
  };
}

export function ResearchPlanScreen({
  text,
  languageTag,
  brief: briefResponse,
  board,
  boardTier = "patient",
}: {
  readonly text: (key: string) => string;
  readonly languageTag: string;
  /**
   * A Lab brief response (`POST /v1/lab/brief`), when a real one exists.
   * Absent on the demo path: the screen then shows the replay fixture in
   * Step 3 and the honest unavailable-board state in Step 4 — never a
   * fabricated board for a recorded example.
   */
  readonly brief?: LabBriefLike | null;
  /** A projector-supplied board state, overriding the brief adaptation. */
  readonly board?: EvidenceBoardScreenState | null;
  readonly boardTier?: EvidenceBoardTier;
}): React.JSX.Element {
  const brief = RESEARCH_BRIEF_DEMO;
  const boardState: EvidenceBoardScreenState =
    board ?? evidenceBoardFromBrief(briefResponse ?? null);
  // Demo consent persists for this tab session only (sessionStorage): the
  // guided demo never re-asks on every navigation, a fresh tab still
  // starts OFF. Toggling OFF in Step 1 clears it again.
  const [researchConsent, setResearchConsent] = useState<boolean>(() => {
    try {
      return window.sessionStorage?.getItem("sancho.researchConsent.v1") === "1";
    } catch {
      return false;
    }
  });
  const briefRef = useRef<HTMLElement | null>(null);
  const setResearchConsentPersisted = (on: boolean): void => {
    setResearchConsent(on);
    try {
      if (on) window.sessionStorage?.setItem("sancho.researchConsent.v1", "1");
      else window.sessionStorage?.removeItem("sancho.researchConsent.v1");
    } catch {
      // Ignore restricted storage access.
    }
  };
  const [speechStatus, setSpeechStatus] = useState<string | null>(null);
  const guard = researchBriefGuard(researchConsent);
  const blocked = guard.decision === "refuse";
  const canHear = speechAvailable();

  useEffect(() => () => stopSpeech(), []);

  const hearSummary = (): void => {
    setSpeechStatus(text("research.speechPlaying"));
    void speakTextBilingual(
      summarySpeechOptions(brief, languageTag, () => setSpeechStatus(text("research.speechFinished"))),
    ).catch(() => setSpeechStatus(text("research.speechFailed")));
  };

  // One-tap jury path: consent on (visible in Step 1), scroll to the
  // brief, then speak the summary — the whole research demo in one tap.
  const playGuidedDemo = (): void => {
    setResearchConsentPersisted(true);
    window.setTimeout(() => {
      briefRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      window.setTimeout(() => hearSummary(), 900);
    }, 350);
  };

  const safetyLine =
    `diagnostic: ${String(brief.safety.diagnostic)} · prescription: ${String(brief.safety.prescription)} · ` +
    `clinicalAuthority: ${String(brief.safety.clinicalAuthority)} · synthetic: ${String(brief.safety.synthetic)}`;

  return (
    <section className="mx-auto grid max-w-3xl gap-4 px-4 py-6 sm:px-6">
      <header className="grid gap-1.5 border-b border-border/25 pb-4">
        <span className="inline-flex w-fit items-center rounded-full border border-primary/25 bg-[var(--color-pastel-mint)] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
          {brief.label}
        </span>
        <h1 className="text-balance font-display text-2xl font-semibold leading-tight sm:text-3xl">{text("research.title")}</h1>
        <p className="max-w-2xl text-pretty leading-relaxed text-muted-foreground">{text("research.intro")}</p>
        <div className="pt-1">
          <Button type="button" className="min-h-14" onClick={playGuidedDemo}>
            {text("research.playGuidedDemo")}
          </Button>
        </div>
      </header>

      <section aria-labelledby="research-consent-title" className="grid gap-3 rounded-xl border border-border/35 bg-card p-4 sm:p-5">
        <h2 id="research-consent-title" className="font-semibold">{text("research.step1Title")}</h2>
        <label className="flex min-h-14 cursor-pointer items-start gap-3 text-start">
          <input
            type="checkbox"
            checked={researchConsent}
            onChange={(event) => setResearchConsentPersisted(event.currentTarget.checked)}
            className="mt-0.5 size-6 shrink-0 accent-primary"
          />
          <span className="leading-relaxed">{text("research.consentLabel")}</span>
        </label>
        <p role="status" className="text-sm text-muted-foreground">
          {researchConsent ? text("research.consentStateOn") : text("research.consentStateOff")}
        </p>
        <div className="rounded-lg border border-border/35 bg-surface px-3 py-2.5 text-sm">
          <p>
            {text("research.guardLabel")} <code className="font-mono">create_research_brief</code>:{" "}
            <strong data-testid="research-guard-decision">{guard.decision}</strong>
          </p>
          <ul className="mt-1 grid list-disc gap-0.5 ps-5 text-muted-foreground">
            {guard.reasons.map((reason) => (
              <li key={reason}>
                {humanReason(reason, text)} <code className="font-mono text-xs">({reason})</code>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-labelledby="research-snapshot-title" className="grid gap-3 rounded-xl border border-border/35 bg-card p-4 sm:p-5">
        <h2 id="research-snapshot-title" className="font-semibold">{text("research.step2Prefix")} {text("research.snapshotTitle")}</h2>
        <dl className="grid gap-2 text-sm leading-relaxed">
          <div className="flex flex-wrap gap-x-2">
            <dt className="font-medium">{text("research.snapshotCaseReference")}:</dt>
            <dd className="font-mono">{brief.snapshot.wouldLeave.caseReference}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="font-medium">{text("research.snapshotAgeBand")}:</dt>
            <dd>{brief.ageBand ?? text("research.notRecorded")}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="font-medium">{text("research.snapshotSymptoms")}:</dt>
            <dd>{brief.snapshot.wouldLeave.symptoms.join(", ")}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="font-medium">{text("research.snapshotDuration")}:</dt>
            <dd>{brief.snapshot.wouldLeave.durationInPatientWords}</dd>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="font-medium">{text("research.snapshotMedicines")}:</dt>
            <dd>{brief.snapshot.wouldLeave.medicines.join(", ")}</dd>
          </div>
          <div>
            <dt className="font-medium">{text("research.snapshotQuestion")}:</dt>
            <dd className="mt-0.5 rounded-lg bg-surface px-3 py-2">“{brief.questionInPatientWords}”</dd>
          </div>
        </dl>
        <div>
          <h3 className="font-medium">{text("research.neverLeaveTitle")}: {text("research.off")}</h3>
          <p className="mt-1 text-sm font-medium">{text("research.neverLeaveLine")}</p>
          <ul className="mt-2 flex flex-wrap gap-1.5 text-sm">
            {brief.snapshot.neverLeaves.map((item) => (
              <li key={item} className="rounded-full border border-border/40 bg-surface px-2.5 py-1">
                {item}: <strong>{text("research.off")}</strong>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section ref={briefRef} aria-labelledby="research-brief-title" className="grid gap-3 rounded-xl border border-border/35 bg-card p-4 sm:p-5">
        <h2 id="research-brief-title" className="font-semibold">{text("research.step3Prefix")} {text("research.briefTitle")}</h2>
        {blocked ? (
          <div role="alert" className="grid gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm">
            <p className="font-semibold">{text("research.blockedTitle")}</p>
            <p>
              {text("research.blockedBody")} ({guard.reasons.join(", ")})
            </p>
          </div>
        ) : (
          <>
            <p className="inline-flex w-fit rounded-full border border-primary/25 bg-[var(--color-pastel-mint)] px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
              {brief.label}
            </p>
            <p className="text-sm leading-relaxed text-muted-foreground">{brief.note}</p>
            {/* Fixture body (candidates/questions/summary) is intentionally not translated yet. */}
            <p role="note" className="rounded-lg border border-border/35 bg-surface px-3 py-2 text-sm text-muted-foreground">
              {text("research.englishReplayNote")}
            </p>
            <div className="grid gap-4">
              {brief.candidates.map((candidate) => (
                <article key={candidate.title} className="grid gap-2 rounded-lg border border-border/35 bg-surface p-3.5">
                  <h3 className="font-medium leading-snug">{candidate.title}</h3>
                  <p className="text-xs text-muted-foreground">{text("research.evidenceGrade")}: {candidate.grade}</p>
                  <h4 className="text-sm font-medium">{text("research.supports")}</h4>
                  <ul className="grid list-disc gap-1 ps-5 text-sm leading-relaxed">
                    {candidate.supports.map((item) => (
                      <li key={`${item.citation}-${item.text}`}>
                        {item.text} <code className="font-mono text-xs">[{item.citation}]</code>
                      </li>
                    ))}
                  </ul>
                  <h4 className="text-sm font-medium">{text("research.contradicts")}</h4>
                  <ul className="grid list-disc gap-1 ps-5 text-sm leading-relaxed">
                    {candidate.contradicts.map((item) => (
                      <li key={`${item.citation}-${item.text}`}>
                        {item.text} <code className="font-mono text-xs">[{item.citation}]</code>
                      </li>
                    ))}
                  </ul>
                  <h4 className="text-sm font-medium">{text("research.gaps")}</h4>
                  <ul className="grid list-disc gap-1 ps-5 text-sm leading-relaxed">
                    {candidate.gaps.map((gap) => (
                      <li key={gap}>{gap}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
            <div>
              <h3 className="font-medium">{text("research.clinicianQuestions")}</h3>
              <ol className="mt-1 grid list-decimal gap-1 ps-5 text-sm leading-relaxed">
                {brief.clinicianQuestions.map((question) => (
                  <li key={question}>{question}</li>
                ))}
              </ol>
            </div>
            <p className="text-sm leading-relaxed">
              <span className="font-medium">{text("research.inventedPapers")}: </span>
              {brief.papers.map((paper) => paper.id).join(", ")}
            </p>
            <div className="grid gap-2 rounded-lg bg-surface px-3 py-2.5">
              <p className="text-sm leading-relaxed">{brief.summaryForPatient}</p>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" className="min-h-14" onClick={hearSummary} disabled={!canHear}>
                  {text("research.hearSummary")}
                </Button>
                {speechStatus ? (
                  <p role="status" className="text-sm text-muted-foreground">{speechStatus}</p>
                ) : null}
              </div>
              {!canHear ? <p className="text-sm text-muted-foreground">{text("research.hearUnavailable")}</p> : null}
            </div>
            <footer className="grid gap-1 border-t border-border/25 pt-3 text-sm">
              <p className="font-medium">{text("research.footerNote")}</p>
              <p className="font-mono text-xs text-muted-foreground">{safetyLine}</p>
            </footer>
          </>
        )}
      </section>

      <section aria-labelledby="research-board-title" className="grid gap-3 rounded-xl border border-border/35 bg-card p-4 sm:p-5">
        <h2 id="research-board-title" className="font-semibold">{text("research.board.step4Title")}</h2>
        <EvidenceBoard text={text} state={boardState} tier={boardTier} />
      </section>
    </section>
  );
}
