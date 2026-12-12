/**
 * Synthetic demo patient fixture for the warm check-in flow (PR1).
 *
 * SYNTHETIC DEMO DATA everywhere: "Ramesh" is a fictional demo patient,
 * medicines/reports/slots are invented for demonstration, and no string
 * here is medical guidance. The UI labels this surface as demo data.
 * Display strings deliberately avoid percent signs and clinical jargon;
 * findings use plain level words (kamzor / theek) instead of assertions.
 */

export const SYNTHETIC_DEMO_LABEL = "SYNTHETIC DEMO DATA" as const;

export interface DemoMedication {
  readonly id: string;
  readonly name: string;
  /** Schedule instruction shown verbatim in Phase 2 — stored fixture text only. */
  readonly instruction: string;
  readonly slotLabel: string;
  readonly stockDays: number;
  readonly dueNow: boolean;
  /** PH1: only approved-prescription items may ever be offered for refill. */
  readonly approved: boolean;
  /** PH1: scheduled doses per day (structured; drives daysLeft). */
  readonly dosesPerDay: number;
}

export interface DemoFinding {
  readonly label: string;
  readonly levelLabel: string;
}

export interface DemoSlot {
  readonly id: string;
  readonly label: string;
}

export interface PatientContext {
  readonly patientLabel: string;
  readonly greetingPref: string;
  readonly assignedDoctor: string;
  readonly meds: readonly DemoMedication[];
  readonly latestReport: { readonly findings: readonly DemoFinding[] };
  readonly slots: readonly DemoSlot[];
  readonly symptomChips: readonly string[];
  readonly emergencyKeywords: readonly string[];
  readonly anxiousKeywords: readonly string[];
  readonly wellPhrases: readonly string[];
  readonly pharmacyEtaLabel: string;
  readonly pharmacyAmountLabel: string;
}

export const RAMESH_DEMO_CONTEXT: PatientContext = {
  patientLabel: "Ramesh (demo patient)",
  greetingPref: "Radhe Radhe",
  assignedDoctor: "Demo Doctor",
  meds: [
    {
      id: "demo-med-sugar",
      name: "Sugar control dawai (demo)",
      instruction: "Khali pet wali dawai khaane ke baad lein",
      slotLabel: "Subah",
      stockDays: 2,
      dueNow: true,
      approved: true,
      dosesPerDay: 1,
    },
    {
      id: "demo-med-daily",
      name: "Roz wali dawai (demo)",
      instruction: "Shaam ko khaane ke baad lein",
      slotLabel: "Shaam",
      stockDays: 12,
      dueNow: false,
      approved: true,
      dosesPerDay: 1,
    },
  ],
  latestReport: {
    findings: [
      { label: "Sugar ki report kamzor hai", levelLabel: "kamzor" },
      { label: "Khoon ki report theek hai", levelLabel: "theek" },
    ],
  },
  slots: [
    { id: "instant", label: "Abhi turant clinic call (demo)" },
    { id: "video", label: "Aaj shaam 17:00 video par" },
    { id: "clinic", label: "Aaj clinic mein aayein" },
  ],
  symptomChips: ["Bilkul theek hoon", "Thoda bukhaar hai", "Khansi hai", "Pet mein dard hai"],
  emergencyKeywords: ["seene mein dard", "chest pain", "saans lene mein takleef", "breathing trouble", "saans phool"],
  anxiousKeywords: ["ghabrahat", "dar lag raha hai", "bahut chinta", "worried", "anxious"],
  wellPhrases: ["bilkul theek hoon", "bilkul theek hun", "theek hoon"],
  pharmacyEtaLabel: "kal subah tak",
  pharmacyAmountLabel: "Demo amount: ₹0",
};

/** Every patient-displayed fixture string (keyword lists excluded), for ban/guard tests. */
export function fixtureDisplayTexts(context: PatientContext): string[] {
  return [
    context.greetingPref,
    context.assignedDoctor,
    ...context.meds.flatMap((med) => [med.name, med.instruction, med.slotLabel]),
    ...context.latestReport.findings.flatMap((finding) => [finding.label, finding.levelLabel]),
    ...context.slots.map((slot) => slot.label),
    ...context.symptomChips,
    context.pharmacyEtaLabel,
    context.pharmacyAmountLabel,
  ];
}
