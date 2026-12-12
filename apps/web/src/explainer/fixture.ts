import type { ApprovedBrief, ApprovalProvenance } from "./brief";

/**
 * Synthetic fixture — the ONLY text PR1 ships, and every string in it is
 * marked CLINICIAN-APPROVED-CONTENT-REQUIRED. This is composite-001-class
 * placeholder text for tests: generic educational labels only, no real
 * guidance, no real rates, nothing a patient may act on. A production brief
 * must come from a clinician through the §8.1 pipeline (R12).
 */
export const CLINICIAN_APPROVED_CONTENT_REQUIRED = "CLINICIAN-APPROVED-CONTENT-REQUIRED" as const;

const M = `[${CLINICIAN_APPROVED_CONTENT_REQUIRED}]`;

/** Synthetic approver for the fixture only — proves provenance shape, asserts no real approval. */
const SYNTHETIC_APPROVAL: ApprovalProvenance = { approvedBy: "synthetic-fixture-clinician", approvedAtISO: "2026-12-13T00:00:00.000Z" };

export const SYNTHETIC_APPROVED_BRIEF: ApprovedBrief = {
  id: "composite-001-synthetic-fixture",
  yourWords: [
    { text: `I want to know what is going on and what happens next. ${M}`, approval: SYNTHETIC_APPROVAL },
    { text: `I want to know what to watch for at home. ${M}`, approval: SYNTHETIC_APPROVAL },
  ],
  meaning: {
    text: `Blood sugar stays high in the body. The body needs help to bring it down. ${M}`,
    approval: SYNTHETIC_APPROVAL,
  },
  choices: [
    {
      label: `Choice A - daily food and walk plan ${M}`,
      benefit: `Can help blood sugar come down slowly. ${M}`,
      effort: `Food changes and a daily walk, every day. ${M}`,
      watchouts: `Needs care every day at home. ${M}`,
      approval: SYNTHETIC_APPROVAL,
    },
    {
      label: `Choice B - clinic medicine plan ${M}`,
      benefit: `Can help blood sugar come down. ${M}`,
      effort: `Clinic visits, and medicine at home each day. ${M}`,
      watchouts: `Ask the clinic what problems to watch for. ${M}`,
      approval: SYNTHETIC_APPROVAL,
    },
  ],
  timeline: [
    { label: `Start today ${M}`, relativeLabel: "Today", done: true, approval: SYNTHETIC_APPROVAL },
    { label: `First clinic check ${M}`, whenISO: "2026-12-20", relativeLabel: "In 7 days", done: false, approval: SYNTHETIC_APPROVAL },
    { label: `Check if the plan is working ${M}`, whenISO: "2027-01-17", relativeLabel: "In about 5 weeks", done: false, approval: SYNTHETIC_APPROVAL },
    { label: `Next visit ${M}`, whenISO: "2027-01-17", relativeLabel: "In about 5 weeks", done: false, approval: SYNTHETIC_APPROVAL },
  ],
  watchFors: [
    { text: `Feeling worse instead of better at home. ${M}`, approval: SYNTHETIC_APPROVAL },
    { text: `Any new problem the clinic told you to watch for. ${M}`, approval: SYNTHETIC_APPROVAL },
  ],
  doctorQuestions: [
    { text: `What choices do I have? ${M}`, approval: SYNTHETIC_APPROVAL },
    { text: `What should I watch for at home? ${M}`, approval: SYNTHETIC_APPROVAL },
    { text: `When is my next visit? ${M}`, approval: SYNTHETIC_APPROVAL },
  ],
};

/**
 * Approved **demo** brief for the post-approval demo path (PR4).
 *
 * DEMO DATA ONLY: provenance is the labelled synthetic `demo-clinician`,
 * every string is generic educational structure (yourWords echo the demo
 * case's cough), and every clinical string still carries the
 * CLINICIAN-APPROVED-CONTENT-REQUIRED marker. No diagnosis, medicine, or
 * dose claim appears anywhere — the PR1 ban-list guards must pass on it.
 * A production brief must come from a real clinician approval through the
 * §8.1 pipeline (R12), never from this builder.
 */
export const DEMO_CLINICIAN_APPROVAL: ApprovalProvenance = {
  approvedBy: "demo-clinician",
  approvedAtISO: "2026-12-13T00:00:00.000Z",
};

export function buildApprovedDemoBrief(): ApprovedBrief {
  const approval = DEMO_CLINICIAN_APPROVAL;
  return {
    id: "demo-approved-brief-synthetic",
    yourWords: [
      { text: `I have a cough. I want to know what happens next. ${M}`, approval },
    ],
    meaning: {
      text: `A cough can have many causes. Your care team checks what is going on and explains the plan. ${M}`,
      approval,
    },
    choices: [
      {
        label: `Follow the plan your doctor explained ${M}`,
        benefit: `You know what to do each day. ${M}`,
        effort: `Follow the plan at home. ${M}`,
        watchouts: `Ask the clinic if new problems come up. ${M}`,
        approval,
      },
      {
        label: `Wait and ask the clinic again ${M}`,
        benefit: `You can ask more questions first. ${M}`,
        effort: `A clinic visit to ask again. ${M}`,
        watchouts: `How you feel may change while you wait. ${M}`,
        approval,
      },
    ],
    timeline: [
      { label: `Start the plan your doctor explained ${M}`, relativeLabel: "Today", done: true, approval },
      { label: `Clinic check ${M}`, whenISO: "2026-12-20", relativeLabel: "In 7 days", done: false, approval },
      { label: `Check if the plan is working ${M}`, whenISO: "2027-01-17", relativeLabel: "In about 5 weeks", done: false, approval },
    ],
    watchFors: [
      { text: `Feeling worse instead of better at home. ${M}`, approval },
      { text: `Any new problem the clinic told you to watch for. ${M}`, approval },
    ],
    doctorQuestions: [
      { text: `What choices do I have? ${M}`, approval },
      { text: `When is my next visit? ${M}`, approval },
    ],
  };
}

/** Every patient-facing string in the fixture, for guard tests. */
export function fixtureTexts(brief: ApprovedBrief): string[] {
  return [
    ...brief.yourWords.map((line) => line.text),
    brief.meaning.text,
    ...brief.choices.flatMap((choice) => [choice.label, choice.benefit, choice.effort, choice.watchouts]),
    ...brief.timeline.flatMap((item) => [item.label, ...(item.relativeLabel !== undefined ? [item.relativeLabel] : [])]),
    ...brief.watchFors.map((line) => line.text),
    ...brief.doctorQuestions.map((line) => line.text),
  ];
}
