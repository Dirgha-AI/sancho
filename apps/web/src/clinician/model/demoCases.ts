import type { BriefCaseLike } from "./clinicianBrief";
import type { ClinicianInboxCase } from "../screens/ClinicianInbox";

/**
 * Synthetic demo inbox cases (PR4 mount fixture).
 *
 * Demo data only: invented names/words for the clinician home surface,
 * shaped to satisfy both the inbox card (`ClinicianInboxCase`) and the
 * brief builder (`BriefCaseLike`) from the same objects. No real patient
 * words, no clinical claims beyond the words a patient might say.
 */
export interface DemoClinicianCase extends ClinicianInboxCase, BriefCaseLike {
  readonly name: string;
  readonly version: string;
  readonly facts: readonly {
    readonly id: string;
    readonly reviewStatus?: string;
    readonly confirmed?: boolean;
  }[];
}

export const DEMO_INBOX_CASES: readonly DemoClinicianCase[] = [
  {
    id: "demo-emergency-1",
    name: "Asha demo",
    languageTag: "en",
    redFlagState: "triggered",
    clinicianStatus: "needs_review",
    createdAtISO: "2026-12-13T08:00:00.000Z",
    version: "v1",
    transcriptOriginal: "I have chest pain and breathing is hard.",
    facts: [
      { id: "f-emergency-1", reviewStatus: "confirmed", confirmed: true },
      { id: "f-emergency-2", reviewStatus: "drafted", confirmed: false },
    ],
    unknowns: ["duration_days"],
    contradictions: [],
  },
  {
    id: "demo-unclear-1",
    name: "Ravi demo",
    languageTag: "hi",
    redFlagState: "unclear",
    clinicianStatus: "needs_review",
    createdAtISO: "2026-12-13T09:00:00.000Z",
    version: "v1",
    transcriptOriginal: "मुझे खाँसी है।",
    facts: [{ id: "f-unclear-1", reviewStatus: "drafted", confirmed: false }],
    unknowns: ["duration_days", "known_allergies"],
    contradictions: [],
  },
  {
    id: "demo-routine-1",
    name: "Meena demo",
    languageTag: "en",
    redFlagState: "negative_by_explicit_answer",
    clinicianStatus: "needs_review",
    createdAtISO: "2026-12-13T10:00:00.000Z",
    version: "v1",
    transcriptOriginal: "Please check my medicine list.",
    facts: [
      { id: "f-routine-1", reviewStatus: "confirmed", confirmed: true },
      { id: "f-routine-2", reviewStatus: "edited", confirmed: true },
    ],
    unknowns: [],
    contradictions: [],
  },
];
