import { bundledQuestionSet, type QuestionSpec } from "@sancho/core";

export type PathwayId = "fever_cough" | "stomach_ors" | "bp_sugar";
export type BilingualText = { readonly en: string; readonly hi: string };

export interface PathwayQuestion {
  readonly id: string;
  readonly group: QuestionSpec["group"];
  readonly answer: QuestionSpec["answer"];
  readonly prompt: BilingualText;
  readonly hint?: BilingualText;
}

export interface PracticalAdviceItem {
  readonly title: BilingualText;
  readonly detail: BilingualText;
}

export interface IllnessPathway {
  readonly id: PathwayId;
  readonly sourceProtocol: BilingualText;
  readonly title: BilingualText;
  readonly subtitle: BilingualText;
  readonly examplePatient: BilingualText;
  readonly questions: readonly PathwayQuestion[];
  readonly interimCareTitle: BilingualText;
  readonly interimCareDisclaimer: BilingualText;
  readonly interimCareSteps: readonly PracticalAdviceItem[];
  readonly urgentSignsTitle: BilingualText;
  readonly urgentSigns: readonly BilingualText[];
}

export const ILLNESS_PATHWAYS: readonly IllnessPathway[] = [
  {
    id: "fever_cough",
    sourceProtocol: {
      en: "Public health triage guide: Fever & Cough (WHO IMCI / NHM Primary Care)",
      hi: "जन-स्वास्थ्य जाँच मार्गदर्शिका: बुखार और खाँसी (WHO / NHM प्राथमिक स्वास्थ्य)",
    },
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
    questions: [
      {
        id: "q_breathing",
        group: "red_flag",
        answer: "yes_no",
        prompt: {
          en: "Are you having trouble breathing or speaking full sentences right now?",
          hi: "क्या अभी आपको साँस लेने या पूरा वाक्य बोलने में परेशानी हो रही है?",
        },
        hint: {
          en: "Safety check: fast or difficult breathing needs urgent doctor care.",
          hi: "सुरक्षा जाँच: साँस फूलना या तकलीफ़ होने पर तुरंत डॉक्टर की ज़रूरत होती है।",
        },
      },
      {
        id: "q_chest_pain",
        group: "red_flag",
        answer: "yes_no",
        prompt: {
          en: "Are you feeling chest pain, tightness, or severe dizziness / fainting?",
          hi: "क्या आपको सीने में दर्द, जकड़न या बहुत ज़्यादा चक्कर / बेहोशी जैसा लग रहा है?",
        },
        hint: {
          en: "Tap Yes right away if you feel faint or have chest pressure.",
          hi: "अगर चक्कर से गिरने जैसा लगे या सीने में दबाव हो, तो तुरंत 'हाँ' दबाएँ।",
        },
      },
      {
        id: "q_complaint",
        group: "complaint",
        answer: "open",
        prompt: {
          en: "Tell the doctor what is bothering you most today (fever, chills, cough, body ache).",
          hi: "डॉक्टर को बताइए आज आपको सबसे ज़्यादा क्या तकलीफ़ है (बुखार, ठंड, खाँसी, बदन दर्द)।",
        },
        hint: {
          en: "You can speak in Hindi, Hinglish, or English.",
          hi: "आप हिंदी या अपनी बोलचाल की भाषा में बोल या लिख सकते हैं।",
        },
      },
      {
        id: "q_duration",
        group: "duration",
        answer: "open",
        prompt: {
          en: "How many days have you had fever or cough? Does fever come with chills in the evening?",
          hi: "बुखार या खाँसी कितने दिनों से है? क्या शाम को ठंड लगकर बुखार आता है?",
        },
        hint: {
          en: "Doctors also check if any cough has lasted more than 14 days.",
          hi: "डॉक्टर यह भी देखते हैं कि खाँसी 14 दिन से ज़्यादा पुरानी तो नहीं है।",
        },
      },
      {
        id: "q_hydration",
        group: "complaint",
        answer: "open",
        prompt: {
          en: "Are you able to drink water, eat light food, and pass urine normally?",
          hi: "क्या आप पानी पी पा रहे हैं, हल्का खाना खा पा रहे हैं और पेशाब सामान्य हो रहा है?",
        },
      },
      {
        id: "q_medicines",
        group: "medicines",
        answer: "open",
        prompt: {
          en: "What tablets or syrups have you already taken? Do you have BP or diabetes?",
          hi: "आपने अभी तक कौन सी गोली या दवा ली है? क्या आपको बीपी या शुगर की समस्या है?",
        },
        hint: {
          en: "On the next screen you can also snap a photo of your tablet strip.",
          hi: "अगली स्क्रीन पर आप अपनी दवाई के पत्ते की फ़ोटो भी ले सकते हैं।",
        },
      },
      {
        id: "q_allergies",
        group: "allergies",
        answer: "open",
        prompt: {
          en: "Have you ever had an allergy or skin rash from any medicine?",
          hi: "क्या आपको पहले कभी किसी दवाई से एलर्जी, खुजली या दाने हुए हैं?",
        },
      },
    ],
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
          en: "Fever dries the body out. Take clean water, ORS, coconut water, or thin dal water every 20 minutes.",
          hi: "बुखार में शरीर में पानी की कमी हो जाती है। हर 20 मिनट में साफ पानी, ORS या पतली दाल का पानी पिएँ।",
        },
      },
      {
        title: { en: "Lukewarm water sponging if fever feels high", hi: "बुखार तेज़ लगे तो गुनगुने पानी की पट्टी करें" },
        detail: {
          en: "Wipe forehead, neck, and arms with a cloth dipped in room-temperature or lukewarm water. Avoid ice-cold water.",
          hi: "सामान्य या गुनगुने पानी में कपड़ा भिगोकर माथे, गर्दन और बाँहों पर पोंछें। बर्फ वाला पानी न लगाएँ।",
        },
      },
      {
        title: { en: "Keep all tablet strips ready — do not guess new doses", hi: "दवाई के पत्ते संभाल कर रखें — खुद नई दवा शुरू न करें" },
        detail: {
          en: "Keep old strips or clinic slips to show the doctor. Never double a dose or take leftover antibiotics without review.",
          hi: "डॉक्टर को दिखाने के लिए पुराने पत्ते या पर्ची पास रखें। बिना सलाह के दुगनी गोली या एंटीबायोटिक न खाएँ।",
        },
      },
    ],
    urgentSignsTitle: {
      en: "Go to the clinic or call 112 right away if you notice:",
      hi: "ये लक्षण दिखें तो तुरंत अस्पताल जाएँ या 112 पर कॉल करें:",
    },
    urgentSigns: [
      { en: "Fast breathing, chest pain, or blue lips", hi: "तेज़ साँस चलना, सीने में दर्द या होंठ नीले पड़ना" },
      { en: "Unable to keep water down or no urine for 8 hours", hi: "बार-बार उल्टी से पानी न टिकना या 8 घंटे से पेशाब न होना" },
      { en: "Severe drowsiness, confusion, or fever lasting over 3 days", hi: "बहुत सुस्ती, बहकी बातें या 3 दिन से ज़्यादा लगातार बुखार" },
    ],
  },
  {
    id: "stomach_ors",
    sourceProtocol: {
      en: "Public health triage guide: Stomach & Hydration (WHO / NHM Diarrhoea Care)",
      hi: "जन-स्वास्थ्य जाँच मार्गदर्शिका: पेट व पानी की कमी (WHO / NHM ORS देखभाल)",
    },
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
    questions: [
      {
        id: "q_breathing",
        group: "red_flag",
        answer: "yes_no",
        prompt: {
          en: "Are you feeling too dizzy to sit up, or having trouble breathing?",
          hi: "क्या आपको बैठने में भी बहुत चक्कर आ रहे हैं या साँस लेने में दिक्कत है?",
        },
      },
      {
        id: "q_chest_pain",
        group: "red_flag",
        answer: "yes_no",
        prompt: {
          en: "Do you have severe unbearable stomach pain, blood in stool, or chest pain?",
          hi: "क्या पेट में बहुत तेज़ असहनीय दर्द, दस्त में खून या सीने में दर्द है?",
        },
      },
      {
        id: "q_complaint",
        group: "complaint",
        answer: "open",
        prompt: {
          en: "How many times have loose stools or vomiting happened today?",
          hi: "आज कितनी बार उल्टी या पतले दस्त हुए हैं? किस चीज़ के बाद शुरू हुआ?",
        },
      },
      {
        id: "q_duration",
        group: "duration",
        answer: "open",
        prompt: {
          en: "Can you keep small spoonfuls of water or ORS down without vomiting?",
          hi: "क्या थोड़ा-थोड़ा पानी या ORS पीने पर पेट में टिक रहा है या उल्टी हो जाती है?",
        },
      },
      {
        id: "q_medicines",
        group: "medicines",
        answer: "open",
        prompt: {
          en: "Have you started ORS or any medicine yet? Any ongoing sugar/BP medicines?",
          hi: "क्या आपने अभी ORS या कोई दवा ली है? क्या बीपी या शुगर की कोई रोज़ की दवा चलती है?",
        },
      },
      {
        id: "q_allergies",
        group: "allergies",
        answer: "open",
        prompt: {
          en: "Do you have any medicine allergies?",
          hi: "क्या आपको किसी दवाई से एलर्जी है?",
        },
      },
    ],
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
        title: { en: "How to mix a WHO ORS packet safely", hi: "ORS का पैकेट सही तरीके से कैसे घोलें" },
        detail: {
          en: "Dissolve 1 full standard ORS packet in 1 litre of clean boiled-and-cooled drinking water. Use within 24 hours; do not boil the ORS.",
          hi: "1 पूरा मानक ORS पैकेट 1 लीटर साफ उबालकर ठंडे किए पानी में घोलें। 24 घंटे में इस्तेमाल करें; ORS को उबालें नहीं।",
        },
      },
      {
        title: { en: "Take 1 spoon every 3–5 minutes if nauseous", hi: "जी मिचलाए तो हर 3–5 मिनट में एक चम्मच पिएँ" },
        detail: {
          en: "Gulping a full glass can trigger vomiting. Slow spoon sips let the stomach absorb fluids safely.",
          hi: "एक साथ पूरा गिलास पीने से उल्टी हो सकती है। धीरे-धीरे चम्मच से पीने से पानी शरीर में टिकता है।",
        },
      },
      {
        title: { en: "Avoid sugary sodas and eat gentle foods when hungry", hi: "मीठे कोल्ड ड्रिंक से बचें और भूख लगने पर हल्का खाना लें" },
        detail: {
          en: "Plain banana, rice water, khichdi, or curd are easier on the stomach than fried or spicy food.",
          hi: "तले-भुने खाने की जगह केला, मांड, खिचड़ी या दही पेट के लिए हल्का रहता है।",
        },
      },
    ],
    urgentSignsTitle: {
      en: "Seek emergency hospital care or call 112 immediately if:",
      hi: "ये लक्षण दिखें तो तुरंत अस्पताल जाएँ या 112 पर कॉल करें:",
    },
    urgentSigns: [
      { en: "Blood in stool or black tarry stool", hi: "दस्त में खून या काला मल आना" },
      { en: "Dry mouth, sunken eyes, or no urine for 8 hours", hi: "मुँह सूखना, आँखें धँसना या 8 घंटे से पेशाब न होना" },
      { en: "Cannot keep even small sips down", hi: "एक चम्मच पानी भी पेट में न टिकना" },
    ],
  },
  {
    id: "bp_sugar",
    sourceProtocol: {
      en: "Public health guide: BP & Diabetes Follow-up (NPCDCS Chronic Care)",
      hi: "जन-स्वास्थ्य जाँच मार्गदर्शिका: बीपी व शुगर दवाई जाँच (NPCDCS)",
    },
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
    questions: [
      {
        id: "q_breathing",
        group: "red_flag",
        answer: "yes_no",
        prompt: {
          en: "Are you having trouble breathing, slurred speech, or sudden weakness in one arm or leg?",
          hi: "क्या आपको साँस लेने में दिक्कत, बोलने में लड़खड़ाहट या एक हाथ-पैर में अचानक कमज़ोरी लग रही है?",
        },
      },
      {
        id: "q_chest_pain",
        group: "red_flag",
        answer: "yes_no",
        prompt: {
          en: "Are you having chest pain, heavy sweating, or feeling like you might faint?",
          hi: "क्या आपको सीने में दर्द, बहुत पसीना आना या बेहोशी जैसा लग रहा है?",
        },
      },
      {
        id: "q_complaint",
        group: "complaint",
        answer: "open",
        prompt: {
          en: "How have you been feeling? Tell us if you felt dizzy, weak, or noticed blurred vision.",
          hi: "आपको कैसा महसूस हो रहा है? बताएँ कि चक्कर, कमज़ोरी या धुँधला दिखने जैसी परेशानी तो नहीं है।",
        },
      },
      {
        id: "q_duration",
        group: "duration",
        answer: "open",
        prompt: {
          en: "When was your BP or blood sugar last checked, and have you missed any tablet doses?",
          hi: "आखिरी बार बीपी या शुगर की जाँच कब हुई थी? क्या कोई गोली छूटी है?",
        },
      },
      {
        id: "q_medicines",
        group: "medicines",
        answer: "open",
        prompt: {
          en: "Read out the names on your BP or sugar tablet strips (or snap a photo next).",
          hi: "अपनी बीपी या शुगर की गोली का नाम बोलें (या अगले कदम में पत्ते की फ़ोटो लें)।",
        },
      },
      {
        id: "q_allergies",
        group: "allergies",
        answer: "open",
        prompt: {
          en: "Any side effects or allergies from your current tablets?",
          hi: "क्या आपकी अभी की गोलियों से कोई परेशानी या एलर्जी हुई है?",
        },
      },
    ],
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
        title: { en: "Never take a double dose if you missed a tablet", hi: "गोली छूट जाए तो कभी दुगनी खुराक न लें" },
        detail: {
          en: "Taking two BP or diabetes pills together can drop pressure or blood sugar dangerously low.",
          hi: "बीपी या शुगर की दो गोलियाँ एक साथ खाने से बीपी या शुगर अचानक बहुत कम हो सकता है।",
        },
      },
      {
        title: { en: "Stand up slowly from bed or a chair", hi: "बिस्तर या कुर्सी से धीरे-धीरे उठें" },
        detail: {
          en: "Sit on the edge of the bed for 30 seconds before standing if you feel dizzy.",
          hi: "चक्कर आ रहे हों तो उठने से पहले 30 सेकंड बिस्तर के किनारे बैठें।",
        },
      },
      {
        title: { en: "Photograph all tablet strips for your clinician", hi: "डॉक्टर को दिखाने के लिए सभी गोलियों के पत्ते की फ़ोटो लें" },
        detail: {
          en: "Similar-looking strips can have different strengths (like 500 mg vs 850 mg). A clear photo protects against mix-ups.",
          hi: "एक जैसे दिखने वाले पत्तों की ताक़त अलग हो सकती है (जैसे 500 mg और 850 mg)। साफ फ़ोटो गलती से बचाती है।",
        },
      },
    ],
    urgentSignsTitle: {
      en: "Call 112 or reach emergency care immediately for:",
      hi: "इन संकेतों पर तुरंत 112 पर कॉल करें या अस्पताल जाएँ:",
    },
    urgentSigns: [
      { en: "Chest pain, sweating, or breathlessness", hi: "सीने में दर्द, ठंडा पसीना या साँस फूलना" },
      { en: "Face droop, one-sided weakness, or sudden confusion", hi: "मुँह टेढ़ा होना, एक तरफ़ कमज़ोरी या अचानक बोलने में दिक्कत" },
      { en: "Severe shaking/sweating from very low sugar", hi: "शुगर बहुत कम होने से तेज़ कंपकंपी या बेहोशी" },
    ],
  },
];

export function getPathway(id?: string | null): IllnessPathway {
  return ILLNESS_PATHWAYS.find((p) => p.id === id) ?? ILLNESS_PATHWAYS[0]!;
}

/** Converts a pathway's public-health questions into QuestionSpec entries compatible with core state machine. */
export function pathwayToQuestions(pathway: IllnessPathway): readonly QuestionSpec[] {
  const specs: QuestionSpec[] = pathway.questions.map((q, index) => ({
    id: q.id,
    group: q.group,
    answer: q.answer,
    order: index + 1,
    promptKey: `q.${q.id}`,
  }));
  return specs.length > 0 ? specs : bundledQuestionSet;
}

export function findPathwayQuestion(pathway: IllnessPathway, questionId: string): PathwayQuestion | undefined {
  return pathway.questions.find((q) => q.id === questionId);
}

export function pickLangText(text: BilingualText, langTag: string): string {
  return langTag === "hi" || langTag === "hi-Latn" ? text.hi : text.en;
}

export interface DemoPatientPreset {
  readonly id: string;
  readonly patientLabel: BilingualText;
  readonly pathwayId: PathwayId;
  readonly spokenTranscript: string;
  readonly ocrCandidate: string;
  readonly answersByQuestionId: Readonly<Record<string, string>>;
}

export const KAMLA_DEVI_DEMO: DemoPatientPreset = {
  id: "kamla-devi-sitapur",
  patientLabel: {
    en: "Kamla Devi, 64 · Sitapur Clinic (Synthetic Demo)",
    hi: "कमला देवी, 64 वर्ष · सीतापुर क्लिनिक (डेमो उदाहरण)",
  },
  pathwayId: "fever_cough",
  spokenTranscript: "Kal raat se chakkar aa raha hai, bukhar aur halka khansi bhi hai",
  ocrCandidate: "Paracetamol 500 mg",
  answersByQuestionId: {
    q_complaint: "Kal raat se chakkar aa raha hai, bukhar aur halka khansi bhi hai",
    q_duration: "2 days fever with evening chills; mild dry cough (not >14 days)",
    q_hydration: "Drinking small sips of water, passed urine this morning",
    q_medicines: "Took 1 Paracetamol 500 mg tablet last night; has mild high BP",
    q_allergies: "No known drug allergies",
  },
};
