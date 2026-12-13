/**
 * The scripted Kamla Devi walkthrough.
 *
 * This is a SYNTHETIC demo: every line is fixed text, not a live model reply,
 * and no microphone is used. Kamla states her own history (including the
 * medicine she took); Sancho only asks and summarises, never diagnoses or
 * prescribes. The summary is derived by folding the facts each patient turn
 * states, so the UI can show it growing as the script plays.
 */

export type DemoRole = "kamala" | "agent";

/** Structured facts a patient turn states, in plain words. */
export interface DemoFacts {
  readonly presentingProblem?: string;
  readonly onset?: string;
  readonly medicines?: readonly string[];
  readonly allergies?: string;
  readonly redFlags?: string;
}

export interface DemoLine {
  readonly id: string;
  readonly role: DemoRole;
  readonly textEn: string;
  readonly textHi: string;
  /** Facts stated on this turn; only patient (kamala) turns carry them. */
  readonly facts?: DemoFacts;
}

export interface VisitSummary {
  readonly presentingProblem: string;
  readonly onset: string;
  /** Medicines the patient says she took. Never advice, never a dose. */
  readonly medicinesTaken: readonly string[];
  readonly allergies: string;
  readonly redFlags: string;
  readonly noteForDoctor: string;
}

export const KAMLA_PATIENT = {
  name: "Kamla Devi",
  age: 64,
  synthetic: true,
} as const;

export const KAMLA_SCRIPT: readonly DemoLine[] = [
  {
    id: "kamla-1",
    role: "kamala",
    textEn:
      "Namaste. I am Kamla Devi, 64. Since yesterday evening I have had a fever and a cough, and I feel a little dizzy.",
    textHi:
      "नमस्ते। मैं कमला देवी हूँ, 64 साल की। कल शाम से बुखार और खाँसी है, और थोड़ा चक्कर भी आ रहा है।",
    facts: { onset: "since yesterday evening" },
  },
  {
    id: "sancho-1",
    role: "agent",
    textEn:
      "Namaste Kamla-ji. How high does the fever feel, and is the cough dry or bringing up phlegm?",
    textHi:
      "नमस्ते कमला जी। बुखार कितना तेज़ लगता है, और खाँसी सूखी है या बलगम के साथ?",
  },
  {
    id: "kamla-2",
    role: "kamala",
    textEn:
      "The fever is mild and has been there since yesterday. The cough is dry and worse in the evening.",
    textHi:
      "बुखार हल्का है और कल से है। खाँसी सूखी है और शाम को ज़्यादा बढ़ती है।",
    facts: {
      presentingProblem: "Mild fever and dry cough, worse in the evening, with dizziness",
    },
  },
  {
    id: "sancho-2",
    role: "agent",
    textEn: "Have you taken any medicine for the fever or the cough?",
    textHi: "बुखार या खाँसी के लिए आपने कोई दवा ली है?",
  },
  {
    id: "kamla-3",
    role: "kamala",
    textEn:
      "I took one paracetamol tablet last night. I also take my blood-pressure medicine every morning.",
    textHi:
      "कल रात एक पैरासिटामोल की गोली ली थी। साथ में सुबह बीपी की दवा भी लेती हूँ।",
    facts: {
      medicines: [
        "Paracetamol, one tablet last night (patient's own statement)",
        "Daily blood-pressure medicine in the morning (patient's own statement)",
      ],
    },
  },
  {
    id: "sancho-3",
    role: "agent",
    textEn: "Do you have any known allergies to medicines?",
    textHi: "किसी दवा से कोई ज्ञात एलर्जी है?",
  },
  {
    id: "kamla-4",
    role: "kamala",
    textEn:
      "No known allergy to any medicine. And I am not breathless, and there is no chest pain.",
    textHi:
      "किसी दवा से ज्ञात एलर्जी नहीं है। और मुझे साँस फूलना या सीने में दर्द नहीं है।",
    facts: {
      allergies: "No known allergy (patient states)",
      redFlags: "No breathlessness and no chest pain (patient states)",
    },
  },
  {
    id: "sancho-4",
    role: "agent",
    textEn:
      "Thank you. I have noted: no breathlessness, no chest pain, and no known allergy. I will prepare a short summary of what you shared so a doctor can review it.",
    textHi:
      "धन्यवाद। मैंने लिख लिया: साँस फूलना नहीं, सीने में दर्द नहीं, और कोई ज्ञात एलर्जी नहीं। मैं आपकी बातों का छोटा सारांश तैयार करूँगा ताकि डॉक्टर उसे देख सकें।",
  },
] as const;

/** The script line in the active language. */
export function lineText(line: DemoLine, isHindi: boolean): string {
  return isHindi ? line.textHi : line.textEn;
}

const EMPTY_SUMMARY: VisitSummary = {
  presentingProblem: "",
  onset: "",
  medicinesTaken: [],
  allergies: "",
  redFlags: "",
  noteForDoctor: "",
};

/**
 * Folds the facts stated by the given turns into a visit summary. Passing a
 * prefix of the script (the turns played so far) yields a partial summary;
 * passing the whole script yields the final one.
 */
export function deriveVisitSummary(lines: readonly DemoLine[]): VisitSummary {
  let presentingProblem = "";
  let onset = "";
  let allergies = "";
  let redFlags = "";
  const medicinesTaken: string[] = [];

  for (const line of lines) {
    if (line.role !== "kamala" || line.facts === undefined) continue;
    const { facts } = line;
    if (facts.presentingProblem !== undefined) presentingProblem = facts.presentingProblem;
    if (facts.onset !== undefined) onset = facts.onset;
    if (facts.allergies !== undefined) allergies = facts.allergies;
    if (facts.redFlags !== undefined) redFlags = facts.redFlags;
    for (const medicine of facts.medicines ?? []) {
      if (!medicinesTaken.includes(medicine)) medicinesTaken.push(medicine);
    }
  }

  const noteParts: string[] = [];
  if (presentingProblem !== "") noteParts.push(presentingProblem);
  if (onset !== "") noteParts.push(`Onset ${onset}`);
  if (medicinesTaken.length > 0) noteParts.push(`Medicines taken by the patient, as stated: ${medicinesTaken.join("; ")}`);
  if (allergies !== "") noteParts.push(allergies);
  if (redFlags !== "") noteParts.push(redFlags);

  const hasAnything =
    presentingProblem !== "" ||
    onset !== "" ||
    medicinesTaken.length > 0 ||
    allergies !== "" ||
    redFlags !== "";

  return {
    presentingProblem,
    onset,
    medicinesTaken,
    allergies,
    redFlags,
    noteForDoctor: hasAnything ? `${noteParts.join(". ")}. Please review with the patient.` : EMPTY_SUMMARY.noteForDoctor,
  };
}
