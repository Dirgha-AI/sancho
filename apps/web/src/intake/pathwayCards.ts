export type PathwayId = "fever_cough" | "stomach_ors" | "bp_sugar";
export type BilingualText = { readonly en: string; readonly hi: string };

export interface PracticalAdviceItem {
  readonly title: BilingualText;
  readonly detail: BilingualText;
}

export interface PathwayCardSummary {
  readonly id: PathwayId;
  readonly title: BilingualText;
  readonly subtitle: BilingualText;
  readonly examplePatient: BilingualText;
  readonly interimCareTitle: BilingualText;
  readonly interimCareDisclaimer: BilingualText;
  readonly interimCareSteps: readonly PracticalAdviceItem[];
}

export const KAMLA_DEMO_ID = "kamla-devi-sitapur";
export const KAMLA_DEMO_PATHWAY: PathwayId = "fever_cough";

export function pickLangText(text: BilingualText, langTag: string): string {
  return langTag === "hi" || langTag === "hi-Latn" ? text.hi : text.en;
}

export const PATHWAY_CARDS: readonly PathwayCardSummary[] = [
  {
    id: "fever_cough",
    title: {
      en: "Fever, chills & cough",
      hi: "बुखार, ठंड और खाँसी",
    },
    subtitle: {
      en: "Common seasonal fever, throat, or cough check",
      hi: "मौसमी बुखार, गले या खाँसी की सामान्य जाँच",
    },
    examplePatient: {
      en: "Example: “Fever and dizziness since last night”",
      hi: "उदाहरण: “कल रात से चक्कर और बुखार आ रहा है”",
    },
    interimCareTitle: {
      en: "Practical home care while waiting for the doctor",
      hi: "डॉक्टर से बात होने तक घर पर सुरक्षित देखभाल",
    },
    interimCareDisclaimer: {
      en: "General public-health care tips only — not a diagnosis or prescription.",
      hi: "यह केवल सामान्य देखभाल की सलाह है — यह जाँच का नतीजा या दवाई का पर्चा नहीं है।",
    },
    interimCareSteps: [
      {
        title: { en: "Small frequent sips of water or ORS", hi: "थोड़ा-थोड़ा पानी या ORS घूँट-घूँट पिएँ" },
        detail: {
          en: "Take clean water, ORS, or thin dal water every 20 minutes to prevent dehydration.",
          hi: "बुखार में हर 20 मिनट में साफ पानी, ORS या पतली दाल का पानी पिएँ।",
        },
      },
      {
        title: { en: "Lukewarm water sponging if fever feels high", hi: "बुखार तेज़ लगे तो गुनगुने पानी की पट्टी करें" },
        detail: {
          en: "Wipe forehead and neck with lukewarm water; avoid ice-cold water.",
          hi: "गुनगुने पानी से माथा व गर्दन पोंछें; बर्फ वाला पानी न लगाएँ।",
        },
      },
      {
        title: { en: "Keep tablet strips ready — do not guess new doses", hi: "दवाई के पत्ते रखें — खुद नई दवा न शुरू करें" },
        detail: {
          en: "Show existing strips to the doctor; never double doses or take leftover antibiotics.",
          hi: "पुराने पत्ते डॉक्टर को दिखाएँ; बिना सलाह के दुगनी गोली न खाएँ।",
        },
      },
    ],
  },
  {
    id: "stomach_ors",
    title: {
      en: "Stomach pain, vomiting & loose motion",
      hi: "पेट दर्द, उल्टी और दस्त",
    },
    subtitle: {
      en: "Focuses on dehydration check and safe ORS preparation",
      hi: "पानी की कमी की जाँच और सही ORS बनाने की जानकारी",
    },
    examplePatient: {
      en: "Example: “3 loose stools since morning and weakness”",
      hi: "उदाहरण: “सुबह से 3 बार पतले दस्त और कमज़ोरी”",
    },
    interimCareTitle: {
      en: "Safe hydration while waiting for clinician advice",
      hi: "डॉक्टर की सलाह मिलने तक पानी की कमी से बचाव",
    },
    interimCareDisclaimer: {
      en: "General WHO / NHM hydration guidance only — not a diagnosis or prescription.",
      hi: "यह केवल WHO / NHM की सामान्य हाइड्रेशन सलाह है — यह निदान या पर्चा नहीं है।",
    },
    interimCareSteps: [
      {
        title: { en: "Mix 1 ORS packet in 1 litre clean water", hi: "1 पूरा ORS पैकेट 1 लीटर साफ पानी में घोलें" },
        detail: {
          en: "Use boiled-and-cooled drinking water within 24 hours; do not boil the ORS.",
          hi: "उबालकर ठंडे किए पानी में घोलें और 24 घंटे में इस्तेमाल करें; ORS को उबालें नहीं।",
        },
      },
      {
        title: { en: "Take 1 spoon every 3–5 minutes if nauseous", hi: "जी मिचलाए तो हर 3–5 मिनट में एक चम्मच पिएँ" },
        detail: {
          en: "Slow spoon sips prevent vomiting and help fluids absorb.",
          hi: "चम्मच से धीरे-धीरे पीने से उल्टी नहीं होती और पानी शरीर में टिकता है।",
        },
      },
      {
        title: { en: "Choose gentle foods when hungry", hi: "भूख लगने पर हल्का खाना लें" },
        detail: {
          en: "Plain banana, rice water, khichdi, or curd are gentle on the stomach.",
          hi: "केला, मांड, खिचड़ी या दही पेट के लिए हल्का रहता है।",
        },
      },
    ],
  },
  {
    id: "bp_sugar",
    title: {
      en: "BP, sugar & daily medicine check",
      hi: "बीपी, शुगर और रोज़ की दवाई जाँच",
    },
    subtitle: {
      en: "Review missed doses, dizziness, or tablet strips with your doctor",
      hi: "छूटी हुई खुराक, चक्कर या दवाई के पत्ते डॉक्टर को दिखाएँ",
    },
    examplePatient: {
      en: "Example: “Running low on sugar tablets, mild dizziness”",
      hi: "उदाहरण: “शुगर की गोली खत्म होने वाली है, हल्का चक्कर है”",
    },
    interimCareTitle: {
      en: "Safe everyday medicine habits before your review",
      hi: "डॉक्टर की समीक्षा से पहले सुरक्षित दवाई आदतें",
    },
    interimCareDisclaimer: {
      en: "Never change or double a dose on your own — wait for clinician confirmation.",
      hi: "अपनी मर्ज़ी से खुराक न बदलें और न दुगनी करें — डॉक्टर की सलाह का इंतज़ार करें।",
    },
    interimCareSteps: [
      {
        title: { en: "Never double a missed BP or sugar dose", hi: "गोली छूट जाए तो कभी दुगनी खुराक न लें" },
        detail: {
          en: "Doubling tablets can drop BP or blood sugar dangerously low.",
          hi: "एक साथ दो गोलियाँ लेने से बीपी या शुगर अचानक बहुत कम हो सकता है।",
        },
      },
      {
        title: { en: "Stand up slowly if dizzy", hi: "चक्कर आ रहे हों तो धीरे-धीरे उठें" },
        detail: {
          en: "Sit on the edge of the bed for 30 seconds before standing.",
          hi: "खड़े होने से पहले 30 सेकंड बिस्तर के किनारे बैठें।",
        },
      },
      {
        title: { en: "Photograph all strips for your doctor", hi: "सभी गोलियों के पत्ते की फ़ोटो लें" },
        detail: {
          en: "Clear photos prevent strength mix-ups (e.g., 500 mg vs 850 mg).",
          hi: "साफ फ़ोटो ताक़त की गलती (जैसे 500 mg बनाम 850 mg) से बचाती है।",
        },
      },
    ],
  },
];
