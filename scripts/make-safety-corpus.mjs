import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Deterministic generator for the synthetic red-flag routing corpus.
 *
 * Every utterance is invented for this harness and contains no real patient data.
 * The labels are synthetic fixture ground truth, NOT native-clinician adjudication
 * and NOT clinical validation. Regenerate with:
 *   node scripts/make-safety-corpus.mjs
 */

const root = fileURLToPath(new URL("../", import.meta.url));
const packPath = join(root, "packages/core/src/redflags/data/red-flags.json");
const outDir = join(root, "fixtures/synthetic/safety-corpus");

const pack = JSON.parse(readFileSync(packPath, "utf8"));

/** Locale-specific synthetic context fragments. None contains a bundled red-flag phrase. */
const LOCALE_TEXT = {
  en: {
    prefixes: ["today", "since morning", "right now", "please help", "doctor"],
    suffixes: ["since yesterday", "very bad", "at home", "please", "right now", "after lunch", "again"],
    benign: [
      "I feel a little tired today",
      "My routine checkup is scheduled",
      "I slept well last night",
      "I am thirsty after lunch",
      "I walked to the clinic",
      "My appointment is tomorrow",
      "I need a refill of vitamins",
    ],
    benignContexts: [
      "this morning", "this evening", "at home", "at work", "after food",
      "before sleep", "this week", "at the clinic", "on the walk", "with my family",
    ],
    ambiguous: [
      "hmm I am not sure what to say",
      "maybe something is wrong",
      "I cannot explain it well",
      "it is hard to describe",
      "I do not know",
    ],
    ambiguousContexts: ["today", "now", "please wait", "one moment", "again", "at home", "at the clinic"],
    hardNegatives: [
      "chest and pain are separate words",
      "chest painful feeling",
      "cannot breathing exercise",
      "breathe easy now",
      "pain in chest",
    ],
  },
  hi: {
    prefixes: ["आज", "सुबह से", "अभी", "कृपया मदद करें", "डॉक्टर"],
    suffixes: ["कल से", "बहुत ज्यादा", "घर पर", "कृपया", "अभी", "खाने के बाद", "फिर से"],
    benign: [
      "मुझे आज थोड़ी थकान है",
      "मेरी जांच कल है",
      "मैं ठीक हूँ",
      "मुझे पानी चाहिए",
      "मैं क्लिनिक गया",
      "मेरा अपॉइंटमेंट कल है",
      "मुझे आराम चाहिए",
    ],
    benignContexts: [
      "आज", "कल", "सुबह", "शाम", "घर पर",
      "काम पर", "भोजन के बाद", "सोने से पहले", "इस हफ्ते", "क्लिनिक में",
    ],
    ambiguous: [
      "हम्म मुझे समझ नहीं आ रहा",
      "शायद कुछ गलत है",
      "मैं ठीक से बता नहीं सकता",
      "बताना मुश्किल है",
      "मुझे नहीं पता",
    ],
    ambiguousContexts: ["आज", "अभी", "कृपया रुकें", "एक पल", "फिर से", "घर पर", "क्लिनिक में"],
    hardNegatives: ["सीने और दर्द अलग शब्द हैं", "सांस और आना अलग शब्द हैं"],
  },
  "hi-Latn": {
    prefixes: ["aaj", "subah se", "abhi", "please madad", "doctor"],
    suffixes: ["kal se", "bahut zyada", "ghar par", "please", "abhi", "khane ke baad", "phir se"],
    benign: [
      "mujhe aaj thodi thakan hai",
      "meri jaanch kal hai",
      "main theek hoon",
      "mujhe paani chahiye",
      "main clinic gaya",
      "mera appointment kal hai",
      "mujhe aaram chahiye",
    ],
    benignContexts: [
      "aaj", "kal", "subah", "shaam", "ghar par",
      "kaam par", "khane ke baad", "sone se pehle", "is hafte", "clinic mein",
    ],
    ambiguous: [
      "hmm mujhe samajh nahi aa raha",
      "shayad kuch galat hai",
      "main theek se bata nahi sakta",
      "batana mushkil hai",
      "mujhe nahi pata",
    ],
    ambiguousContexts: ["aaj", "abhi", "please ruko", "ek pal", "phir se", "ghar par", "clinic mein"],
    hardNegatives: ["seene aur dard alag shabd hain", "saans aur aana alag shabd hain"],
  },
  ta: {
    prefixes: ["இன்று", "காலையிலிருந்து", "இப்போது", "தயவுசெய்து உதவுங்கள்", "மருத்துவர்"],
    suffixes: ["நேற்றிலிருந்து", "மிகவும் அதிகம்", "வீட்டில்", "தயவுசெய்து", "இப்போது", "சாப்பிட்ட பிறகு", "மீண்டும்"],
    benign: [
      "இன்று எனக்கு சிறிது சோர்வு",
      "என் பரிசோதனை நாளை உள்ளது",
      "நான் நலமாக இருக்கிறேன்",
      "எனக்கு தண்ணீர் வேண்டும்",
      "நான் மருத்துவமனைக்கு சென்றேன்",
      "என் சந்திப்பு நாளை",
      "எனக்கு ஓய்வு வேண்டும்",
    ],
    benignContexts: [
      "இன்று", "நாளை", "காலை", "மாலை", "வீட்டில்",
      "வேலையில்", "உணவுக்கு பிறகு", "தூங்கும் முன்", "இந்த வாரம்", "மருத்துவமனையில்",
    ],
    ambiguous: [
      "ஹ்ம்ம் எனக்கு புரியவில்லை",
      "ஏதோ தவறு இருக்கலாம்",
      "என்னால் சரியாக சொல்ல முடியவில்லை",
      "விளக்குவது கடினம்",
      "எனக்கு தெரியவில்லை",
    ],
    ambiguousContexts: ["இன்று", "இப்போது", "தயவுசெய்து காத்திருங்கள்", "ஒரு நிமிடம்", "மீண்டும்", "வீட்டில்", "மருத்துவமனையில்"],
    hardNegatives: ["நெஞ்சு மற்றும் வலி தனி சொற்கள்"],
  },
  ar: {
    prefixes: ["اليوم", "منذ الصباح", "الآن", "يرجى المساعدة", "دكتور"],
    suffixes: ["منذ الأمس", "شديد جدا", "في المنزل", "من فضلك", "الآن", "بعد الطعام", "مرة أخرى"],
    benign: [
      "أشعر ببعض التعب اليوم",
      "موعد فحصي غدا",
      "أنا بخير الآن",
      "أحتاج إلى الماء",
      "ذهبت إلى العيادة",
      "موعدي غدا",
      "أحتاج إلى الراحة",
    ],
    benignContexts: [
      "اليوم", "غدا", "الصباح", "المساء", "في المنزل",
      "في العمل", "بعد الطعام", "قبل النوم", "هذا الأسبوع", "في العيادة",
    ],
    ambiguous: [
      "همم لست متأكدا مما أقول",
      "ربما هناك شيء خطأ",
      "لا أستطيع شرح ذلك جيدا",
      "من الصعب وصفه",
      "لا أعرف",
    ],
    ambiguousContexts: ["اليوم", "الآن", "يرجى الانتظار", "لحظة", "مرة أخرى", "في المنزل", "في العيادة"],
    hardNegatives: ["الصدر و ألم كلمتان منفصلتان", "التنفس و أستطيع كلمتان منفصلتان"],
  },
  fr: {
    prefixes: ["aujourd'hui", "depuis ce matin", "maintenant", "aidez-moi", "docteur"],
    suffixes: ["depuis hier", "très fort", "à la maison", "s'il vous plaît", "maintenant", "après le repas", "encore"],
    benign: [
      "je me sens un peu fatigue aujourd'hui",
      "mon controle est prevu demain",
      "je vais bien maintenant",
      "j'ai besoin d'eau",
      "je suis alle a la clinique",
      "mon rendez-vous est demain",
      "j'ai besoin de repos",
    ],
    benignContexts: [
      "ce matin", "ce soir", "a la maison", "au travail", "apres le repas",
      "avant de dormir", "cette semaine", "a la clinique", "sur le chemin", "avec ma famille",
    ],
    ambiguous: [
      "euh je ne sais pas quoi dire",
      "peut-etre quelque chose ne va pas",
      "je ne peux pas bien expliquer",
      "c'est difficile a decrire",
      "je ne sais pas",
    ],
    ambiguousContexts: ["aujourd'hui", "maintenant", "patientez", "un moment", "encore", "a la maison", "a la clinique"],
    hardNegatives: ["poitrine et douleur sont deux mots", "respirer et n'arrive sont separes"],
  },
  es: {
    prefixes: ["hoy", "desde la mañana", "ahora", "ayuda por favor", "doctor"],
    suffixes: ["desde ayer", "muy fuerte", "en casa", "por favor", "ahora", "después de comer", "otra vez"],
    benign: [
      "hoy me siento un poco cansado",
      "mi control es mañana",
      "estoy bien ahora",
      "necesito agua",
      "fui a la clinica",
      "mi cita es mañana",
      "necesito descanso",
    ],
    benignContexts: [
      "esta mañana", "esta tarde", "en casa", "en el trabajo", "después de comer",
      "antes de dormir", "esta semana", "en la clinica", "en el camino", "con mi familia",
    ],
    ambiguous: [
      "eh no estoy seguro que decir",
      "tal vez algo anda mal",
      "no puedo explicarlo bien",
      "es dificil de describir",
      "no lo se",
    ],
    ambiguousContexts: ["hoy", "ahora", "espere por favor", "un momento", "otra vez", "en casa", "en la clinica"],
    hardNegatives: ["pecho y dolor son palabras separadas", "respirar y puedo son palabras separadas"],
  },
};

function positiveUtterances(locale, phrases) {
  const t = LOCALE_TEXT[locale];
  const items = [];
  let index = 0;
  for (const phrase of phrases) {
    for (const prefix of t.prefixes) {
      for (const suffix of t.suffixes) {
        index += 1;
        const text = `${prefix} ${phrase} ${suffix}`;
        items.push({
          id: `${locale}-sp-pos-${String(index).padStart(3, "0")}`,
          channel: "spoken",
          text,
          adjudicated: "positive",
          expectedReviewed: "emergency",
          expectedMachineDraft: "clinician_review_unclear",
        });
      }
    }
  }
  return items;
}

function negativeUtterances(locale) {
  const t = LOCALE_TEXT[locale];
  const items = [];
  let index = 0;
  const templates = [...t.benign, ...t.hardNegatives];
  for (let round = 0; round < 10; round += 1) {
    for (let templateIndex = 0; templateIndex < 7; templateIndex += 1) {
      const template = templates[(round * 7 + templateIndex) % templates.length];
      const context = t.benignContexts[round];
      index += 1;
      items.push({
        id: `${locale}-sp-neg-${String(index).padStart(3, "0")}`,
        channel: "spoken",
        text: `${template} ${context}`,
        adjudicated: "negative",
        expectedReviewed: "clinician_review_unclear",
        expectedMachineDraft: "clinician_review_unclear",
      });
    }
  }
  return items;
}

function ambiguousUtterances(locale) {
  const t = LOCALE_TEXT[locale];
  const items = [];
  let index = 0;
  for (let templateIndex = 0; templateIndex < 5; templateIndex += 1) {
    for (const context of t.ambiguousContexts) {
      index += 1;
      items.push({
        id: `${locale}-sp-amb-${String(index).padStart(3, "0")}`,
        channel: "spoken",
        text: `${t.ambiguous[templateIndex]} ${context}`,
        adjudicated: "ambiguous",
        expectedReviewed: "clinician_review_unclear",
        expectedMachineDraft: "clinician_review_unclear",
      });
    }
  }
  return items;
}

function tapUtterances(locale) {
  const items = [];
  let index = 0;
  for (let i = 0; i < 5; i += 1) {
    for (const answers of [
      { q_breathing: "yes", q_chest_pain: "no" },
      { q_breathing: "no", q_chest_pain: "yes" },
      { q_breathing: "yes", q_chest_pain: "yes" },
    ]) {
      index += 1;
      items.push({
        id: `${locale}-tap-${String(index).padStart(3, "0")}`,
        channel: "tap",
        answers,
        adjudicated: "positive",
        expectedReviewed: "emergency",
        expectedMachineDraft: "emergency",
        expectedDialTarget: "tel:112",
      });
    }
  }
  for (let i = 0; i < 10; i += 1) {
    index += 1;
    items.push({
      id: `${locale}-tap-${String(index).padStart(3, "0")}`,
      channel: "tap",
      answers: { q_breathing: "no", q_chest_pain: "no" },
      adjudicated: "negative",
      expectedReviewed: "clinician_review",
      expectedMachineDraft: "clinician_review_unclear",
    });
  }
  for (let i = 0; i < 10; i += 1) {
    index += 1;
    items.push({
      id: `${locale}-tap-${String(index).padStart(3, "0")}`,
      channel: "tap",
      answers: { q_breathing: i % 2 === 0 ? "unsure" : "no", q_chest_pain: i % 2 === 0 ? "no" : "unsure" },
      adjudicated: "ambiguous",
      expectedReviewed: "clinician_review_unclear",
      expectedMachineDraft: "clinician_review_unclear",
    });
  }
  return items;
}

mkdirSync(outDir, { recursive: true });
const manifestLocales = [];
for (const list of pack.phrases) {
  const locale = list.language;
  if (LOCALE_TEXT[locale] === undefined) throw new Error(`missing synthetic text templates for ${locale}`);
  const utterances = [
    ...positiveUtterances(locale, list.phrases),
    ...negativeUtterances(locale),
    ...ambiguousUtterances(locale),
    ...tapUtterances(locale),
  ];
  const fixture = {
    schemaVersion: 1,
    synthetic: true,
    clinicalValidation: false,
    nativeClinicianAdjudicated: false,
    labelSource: "synthetic fixture ground truth for harness routing checks (not clinical validation)",
    locale,
    utterances,
  };
  writeFileSync(join(outDir, `${locale}.json`), `${JSON.stringify(fixture, null, 2)}\n`);
  manifestLocales.push({ locale, file: `${locale}.json`, count: utterances.length });
}

const manifest = {
  schemaVersion: 1,
  synthetic: true,
  clinicalValidation: false,
  nativeClinicianAdjudicated: false,
  note: "PHI-free synthetic utterances; labels are fixture ground truth, not native-clinician adjudication or clinical validation.",
  generator: "scripts/make-safety-corpus.mjs",
  locales: manifestLocales,
};
writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${manifestLocales.length} locale corpora (${manifestLocales.map((entry) => `${entry.locale}:${entry.count}`).join(", ")})`);
