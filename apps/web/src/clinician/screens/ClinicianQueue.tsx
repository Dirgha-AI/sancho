import type * as React from "react";
import type { CaseRecord } from "@sancho/core";
import { DEMO_CASE_ID, DEMO_CLINICIAN } from "../model/routes";
import { ageHours, sortQueue, toQueueItems } from "../model/queue";
import { redFlagStateLabel } from "../model/clinicianBrief";
import { Link } from "@/ui/router";
import { routePath } from "@/ui/routes";

const now = "2026-11-19T12:00:00.000Z";

export const DEMO_CASE: CaseRecord = {
  id: DEMO_CASE_ID,
  createdAtISO: "2026-11-18T12:00:00.000Z",
  languageDetected: "en",
  languagesSpoken: ["en"],
  scriptsObserved: ["Latn"],
  capabilityAtCapture: "text_only",
  facts: [
    {
      id: "20000000-0000-4000-8000-000000000001",
      key: "symptom",
      value: "Cough",
      source: "patient_text",
      confirmed: false,
      language: "en",
      originalText: "Cough",
      reviewStatus: "drafted",
      evidenceRef: { answerId: "30000000-0000-4000-8000-000000000001", span: { start: 0, end: 5, text: "Cough" } },
    },
  ],
  consents: [],
  answers: [],
  transcriptOriginal: "Cough",
  transcriptEnglish: "Cough",
  translationStatus: "complete",
  ocrCandidates: [
    {
      id: "40000000-0000-4000-8000-000000000001",
      sourcePhotoBlobId: "50000000-0000-4000-8000-000000000001",
      text: "Paracetamol 500 mg",
      originalLanguage: "en",
      confirmed: false,
    },
  ],
  redFlagState: "unclear",
  redFlagEvidence: [],
  clinicianStatus: "needs_review",
  prescriptions: [],
  provenance: [],
  auditEvents: [],
};

export function ClinicianLayout({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-6xl flex-col gap-6 bg-canvas p-4 sm:p-6" data-clinician-layout>
      <header className="flex items-center justify-between border-b border-border/25 pb-4">
        <div className="flex items-center gap-2.5">
          <Link href={routePath("clinician")} className="font-display text-lg font-semibold tracking-tight text-ink">
            Sancho
          </Link>
          <span className="rounded-full border border-primary/20 bg-[var(--color-pastel-mint)] px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-primary">
            Clinician
          </span>
        </div>
        <span aria-label="Signed in clinician" className="rounded-xl border border-border/25 bg-surface px-3 py-1.5 text-sm font-medium text-ink-muted">
          {DEMO_CLINICIAN.label}
        </span>
      </header>
      {children}
    </div>
  );
}

export function QueuePage({
  cases,
  onOpen,
  caseLabel,
}: {
  readonly cases: readonly CaseRecord[];
  readonly onOpen: (id: string) => void;
  readonly caseLabel?: string;
}) {
  const items = sortQueue(toQueueItems(cases));
  const label = caseLabel ?? "Open case";
  return (
    <section aria-labelledby="queue-title">
      <h1 id="queue-title">Clinician queue</h1>
      <p>Cases needing clinician review, oldest first within each flag group.</p>
      <div className="grid gap-3">
        {items.map((item) => (
          <article key={item.id} className="rounded-xl border">
            <button
              type="button"
              className="w-full rounded-t-xl px-4 py-3 text-start font-semibold hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              onClick={() => onOpen(item.id)}
            >
              {label}
            </button>
            <p className="px-4 pb-3 text-sm text-muted-foreground">
              {item.languageTag} · {redFlagStateLabel(item.redFlagState)} · {Math.floor(ageHours(item.createdAtISO, new Date(now)))} hours old · {item.unknownCount} unknowns
            </p>
          </article>
        ))}
        {items.length === 0 ? (
          <div className="grid gap-2 rounded-xl border border-dashed p-5">
            <p className="font-medium">No cases need review.</p>
            <p className="text-sm text-muted-foreground">
              New intakes appear here as soon as a patient finishes describing their problem.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
