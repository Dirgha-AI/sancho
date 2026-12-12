/**
 * Labelled replay fixture for the research-plan screen.
 *
 * This mirrors `fixtures/research-brief.example.json` at the repository root
 * (kept byte-identical by `tests/research-brief.test.ts`). The web app may
 * not import outside its own root, so the screen reads this local copy.
 * Everything here is synthetic and invented for the demo: paper ids such as
 * `synthetic-t2d-001` are invented examples, never real literature.
 *
 * Truthfulness notes (2026-12-13): this generic replay case records no age
 * band (`ageBand: null`, snapshot shows "not recorded") and no confirmed
 * symptom duration, so the snapshot duration stays neutral ("for some time
 * now - doctor will confirm duration") and duration is asked as a clinician
 * question instead of asserted. Do not invent a duration or an age band here.
 */

export interface ResearchBriefCandidateSupport {
  readonly text: string;
  readonly citation: string;
}

export interface ResearchBriefCandidate {
  readonly title: string;
  readonly supports: readonly ResearchBriefCandidateSupport[];
  readonly contradicts: readonly ResearchBriefCandidateSupport[];
  readonly gaps: readonly string[];
  readonly grade: string;
}

export interface ResearchBriefPaper {
  readonly id: string;
  readonly title: string;
  readonly synthetic: boolean;
}

export interface ResearchBriefExample {
  readonly synthetic: boolean;
  readonly label: string;
  readonly note: string;
  readonly caseRef: string;
  readonly ageBand: string | null;
  readonly questionInPatientWords: string;
  readonly snapshot: {
    readonly wouldLeave: {
      readonly caseReference: string;
      readonly ageBand: string;
      readonly symptoms: readonly string[];
      readonly durationInPatientWords: string;
      readonly medicines: readonly string[];
      readonly questionInPatientWords: string;
    };
    readonly neverLeaves: readonly string[];
  };
  readonly safety: {
    readonly diagnostic: boolean;
    readonly prescription: boolean;
    readonly clinicalAuthority: boolean;
    readonly synthetic: boolean;
    readonly requiresClinicianVerification: boolean;
  };
  readonly candidates: readonly ResearchBriefCandidate[];
  readonly clinicianQuestions: readonly string[];
  readonly papers: readonly ResearchBriefPaper[];
  readonly summaryForPatient: string;
}

export const RESEARCH_BRIEF_DEMO: ResearchBriefExample = {
  "synthetic": true,
  "label": "REPLAY - recorded synthetic example",
  "note": "Separate synthetic replay case. Invented for the demo: every paper below is invented, marked synthetic, and no real literature is claimed. This is not the clinician demo case and not a live research run.",
  "caseRef": "case_7f3a",
  "ageBand": null,
  "questionInPatientWords": "My sugar report is high, but I take my tablet every day. Why do I still feel tired and thirsty?",
  "snapshot": {
    "wouldLeave": {
      "caseReference": "case_7f3a",
      "ageBand": "not recorded",
      "symptoms": [
        "tiredness",
        "increased thirst"
      ],
      "durationInPatientWords": "for some time now - doctor will confirm duration",
      "medicines": [
        "one blood-sugar tablet, taken daily (medicine name removed)"
      ],
      "questionInPatientWords": "My sugar report is high, but I take my tablet every day. Why do I still feel tired and thirsty?"
    },
    "neverLeaves": [
      "name",
      "phone number",
      "email",
      "government IDs",
      "exact address",
      "voice recording"
    ]
  },
  "safety": {
    "diagnostic": false,
    "prescription": false,
    "clinicalAuthority": false,
    "synthetic": true,
    "requiresClinicianVerification": true
  },
  "candidates": [
    {
      "title": "Blood sugar may still be above target despite a daily tablet",
      "supports": [
        {
          "text": "Thirst and tiredness for some time now, in the patient's words",
          "citation": "synthetic-t2d-001"
        },
        {
          "text": "A high sugar report is reported, with the tablet taken daily",
          "citation": "synthetic-t2d-001"
        }
      ],
      "contradicts": [
        {
          "text": "Tablet timing, missed doses and diet are not recorded, so adherence cannot be judged from the snapshot",
          "citation": "synthetic-t2d-002"
        }
      ],
      "gaps": [
        "Latest sugar report value and date are not in the snapshot",
        "Which tablet, at what dose and time of day, is not recorded"
      ],
      "grade": "low — synthetic example only"
    },
    {
      "title": "Poor sleep may be contributing to daytime tiredness",
      "supports": [
        {
          "text": "Tiredness persists even though the patient reports sleeping through the night",
          "citation": "synthetic-t2d-002"
        }
      ],
      "contradicts": [
        {
          "text": "No snoring, witnessed breathing pauses or morning headache are recorded",
          "citation": "synthetic-t2d-002"
        }
      ],
      "gaps": [
        "Sleep timing, snoring and daytime sleepiness have not been asked about yet"
      ],
      "grade": "low — synthetic example only"
    }
  ],
  "clinicianQuestions": [
    "Which tablet do you take, at what dose, and at what time of day?",
    "Have any doses been missed in the last month?",
    "What was the date and value of the latest sugar report?",
    "What did you eat and drink yesterday?",
    "Does anyone hear snoring or pauses in your breathing at night?",
    "How sleepy do you feel during the day?",
    "How long have you felt tired and thirsty?"
  ],
  "papers": [
    {
      "id": "synthetic-t2d-001",
      "title": "Invented example paper: tablet timing and fasting sugar variability (synthetic)",
      "synthetic": true
    },
    {
      "id": "synthetic-t2d-002",
      "title": "Invented example paper: sleep-disordered breathing prompts in diabetes care (synthetic)",
      "synthetic": true
    }
  ],
  "summaryForPatient": "Two possible explanations were drafted for your clinician to check. One is that blood sugar may still be high even with a daily tablet. The other is that poor sleep may add to tiredness. This is not a diagnosis. Your clinician will check the medicine, the latest report and your sleep, then decide."
};
