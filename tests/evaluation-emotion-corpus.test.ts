import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// E6 EQ corpus validator for the DEV acted-moment script bank
// (evaluation/emotion-corpus/moments-{en,hi}.json, EMOTION-CORPUS-1).
// Text-only: proves schema, exact DEV counts (30 in_words / 15 tone_only /
// 10 routine_control per language), in-words <-> tone-only pair completeness,
// in-words emotion-in-words markers, tone_only/routine words-leak absence,
// script consistency, machine_draft template presence, and no real personal
// data patterns in actor-facing text. It makes no score claim, needs no
// audio/provider, and is NOT a native-review sign-off. This DEV subset meets
// none of the publish-or-silence minima (139 in_words / 30 tone_only / 139
// routine per language) - that absence is asserted, not hidden.

const root = resolve(import.meta.dirname, "..");
const corpusDir = resolve(root, "evaluation/emotion-corpus");

type AnyRecord = Record<string, any>;

const FILES: Array<{ file: string; languageTag: string; idPrefix: string }> = [
  { file: "moments-en.json", languageTag: "en", idPrefix: "en" },
  { file: "moments-hi.json", languageTag: "hi", idPrefix: "hi" },
];

const CHANNELS = ["in_words", "tone_only", "routine_control"];
const EMOTIONS = ["fear", "sadness", "anger", "good_news"];
const DOMAINS = ["healthcare", "billing"];
const SPEAKER_SLOTS = new Set(["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]);
const EXPECTED_MINIMA = { in_words: 139, tone_only: 30, routine_control: 139 };

// Emotion must be stated in words on in_words moments (channel definition).
const IN_WORDS_MARKERS: Record<string, Record<string, string[]>> = {
  en: {
    fear: ["scared", "frightened", "afraid", "worried"],
    sadness: ["sad", "grieving", "passed away", "died", "disappointed"],
    anger: ["angry", "fed up", "frustrated"],
    good_news: ["good news", "happy news", "happy", "glad"],
  },
  hi: {
    fear: ["डर", "चिंता"],
    sadness: ["दुख", "उदासी", "देहांत", "निराश", "शोक"],
    anger: ["गुस्सा", "क्रोधित", "परेशान"],
    good_news: ["अच्छी खबर", "खुशी"],
  },
};

// Words that must NOT appear in neutral callerText (tone_only / routine).
const LEAK_PATTERNS: Record<string, RegExp[]> = {
  en: [
    /\bscared\b/i, /\bafraid\b/i, /\bfrightened\b/i, /\bfear\b/i, /\bworried\b/i,
    /\bworry\b/i, /\banxious\b/i, /\banxiety\b/i, /\bsad\b/i, /\bsadness\b/i,
    /\bsorry\b/i, /\bgriev\w*\b/i, /\bangry\b/i, /\banger\b/i, /\bfrustrat\w*\b/i,
    /\bfed up\b/i, /\bhappy\b/i, /\bhappiness\b/i, /\bexcited\b/i,
    /\bdelighted\b/i, /\bcongratulations\b/i, /\bgood news\b/i, /\bcrying\b/i,
    /\bupset\b/i, /\bdisappointed\b/i,
  ],
  hi: ["डर लग", "डर है", "चिंता", "दुख", "उदासी", "शोक", "गुस्सा", "क्रोध", "नाराज़", "परेशान", "खुशी", "अच्छी खबर", "आभारी"]
    .map((s) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))),
};

// No real personal data in actor-facing text: no digits at all (quantities
// are spoken words), no e-mail/URL, no document/account identifiers.
const PERSONAL_DATA_PATTERNS: Array<[string, RegExp]> = [
  ["digit", /[0-9\u0966-\u096F]/],
  ["email-or-url", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+|https?:\/\/|www\./i],
  ["identifier-phrase", /aadhaar|passport|\u0906\u0927\u093e\u0930|\u092a\u093e\u0938\u092a\u094b\u0930\u094d\u091f|credit card|upi\b/i],
];

function scriptErrors(text: string, languageTag: string, where: string, errors: string[]) {
  const hasDeva = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  if (languageTag === "hi" && !(hasDeva && !hasLatin)) {
    errors.push(`${where}: hi text must be Devanagari script with no Latin letters`);
  }
  if (languageTag === "en" && (hasDeva || !hasLatin)) {
    errors.push(`${where}: en text must be Latin script with no Devanagari`);
  }
}

/** Pure validator: returns a list of error strings (empty = valid). */
export function validateEmotionCorpus(doc: any, expectedTag: string, idPrefix: string): string[] {
  const errors: string[] = [];
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return ["top level must be an object"];
  }
  if (doc.schemaVersion !== "EMOTION-CORPUS-1") errors.push(`schemaVersion must be EMOTION-CORPUS-1, got ${doc.schemaVersion}`);
  if (doc.synthetic !== true) errors.push("synthetic must be true");
  if (doc.containsPHI !== false) errors.push("containsPHI must be false");
  if (doc.tier !== "DEV") errors.push(`tier must be DEV, got ${doc.tier}`);
  if (doc.isFullEvaluationSet !== false) errors.push("isFullEvaluationSet must be false (DEV subset, not the full eval set)");
  if (doc.languageTag !== expectedTag) errors.push(`languageTag must be ${expectedTag}, got ${doc.languageTag}`);
  if (doc.plannedDevMomentsPerLanguage !== 55) errors.push(`plannedDevMomentsPerLanguage must be 55, got ${doc.plannedDevMomentsPerLanguage}`);
  const minima = doc.fullEvalMinimaPerLanguage ?? {};
  for (const ch of CHANNELS) {
    if (minima[ch] !== EXPECTED_MINIMA[ch as keyof typeof EXPECTED_MINIMA]) {
      errors.push(`fullEvalMinimaPerLanguage.${ch} must be ${EXPECTED_MINIMA[ch as keyof typeof EXPECTED_MINIMA]}, got ${minima[ch]}`);
    }
  }
  if (typeof doc.notFullEvalSetNote !== "string" || !/NOT the full evaluation set/.test(doc.notFullEvalSetNote)) {
    errors.push("notFullEvalSetNote must state this is NOT the full evaluation set");
  }
  if (!Array.isArray(doc.moments)) return [...errors, "moments must be an array"];
  const moments: AnyRecord[] = doc.moments;
  if (doc.deliveredMoments !== moments.length) {
    errors.push(`deliveredMoments (${doc.deliveredMoments}) != moments.length (${moments.length})`);
  }

  // Templates: T1 bereavement / T2 fear / T3 anger, all machine_draft.
  const templateById = new Map<string, AnyRecord>();
  if (!Array.isArray(doc.responseTemplates)) {
    errors.push("responseTemplates must be an array");
  } else {
    if (doc.responseTemplates.length !== 3) errors.push(`responseTemplates must have 3 entries (T1/T2/T3), got ${doc.responseTemplates.length}`);
    const expectedTemplateEmotion: Record<string, string> = { T1: "sadness", T2: "fear", T3: "anger" };
    for (const t of doc.responseTemplates) {
      const where = `template ${t?.templateId ?? "no-id"}`;
      if (!["T1", "T2", "T3"].includes(t?.templateId)) errors.push(`${where}: templateId must be T1|T2|T3`);
      else {
        if (templateById.has(t.templateId)) errors.push(`${where}: duplicate templateId`);
        templateById.set(t.templateId, t);
        if (t.emotion !== expectedTemplateEmotion[t.templateId]) errors.push(`${where}: emotion must be ${expectedTemplateEmotion[t.templateId]}, got ${t.emotion}`);
      }
      if (t?.reviewStatus !== "machine_draft") errors.push(`${where}: reviewStatus must be machine_draft, got ${t?.reviewStatus}`);
      if (typeof t?.text !== "string" || t.text.trim() === "") errors.push(`${where}: text must be a non-empty string`);
      else scriptErrors(t.text, expectedTag, where, errors);
      if (typeof t?.reviewerNotes !== "string" || t.reviewerNotes.trim() === "") errors.push(`${where}: reviewerNotes must be non-empty`);
    }
    for (const tid of ["T1", "T2", "T3"]) if (!templateById.has(tid)) errors.push(`template ${tid} missing`);
  }

  const idPattern = new RegExp(`^${idPrefix}-eq-\\d{3}$`);
  const seenIds = new Set<string>();
  const seenTexts = new Set<string>();
  const byId = new Map<string, AnyRecord>();
  const counts = { in_words: 0, tone_only: 0, routine_control: 0 };
  const byEmotion: Record<string, number> = { fear: 0, sadness: 0, anger: 0, good_news: 0, none: 0 };
  const inWordsByEmotion: Record<string, number> = { fear: 0, sadness: 0, anger: 0, good_news: 0 };
  const inWordsByDomain: Record<string, number> = { healthcare: 0, billing: 0 };
  const toneOnlyByEmotion: Record<string, number> = { fear: 0, sadness: 0, anger: 0, good_news: 0 };
  const routineByDomain: Record<string, number> = { healthcare: 0, billing: 0 };
  const byDomain: Record<string, number> = { healthcare: 0, billing: 0 };
  let pairedMoments = 0;
  const templateRefs: Record<string, number> = { T1: 0, T2: 0, T3: 0 };

  moments.forEach((m, i) => {
    const where = `moments[${i}] (${m?.id ?? "no-id"})`;
    if (m === null || typeof m !== "object" || Array.isArray(m)) {
      errors.push(`${where}: moment must be an object`);
      return;
    }
    if (typeof m.id !== "string" || !idPattern.test(m.id)) {
      errors.push(`${where}: id must match ${idPrefix}-eq-NNN, got ${m.id}`);
    } else {
      if (seenIds.has(m.id)) errors.push(`${where}: duplicate id ${m.id}`);
      seenIds.add(m.id);
      byId.set(m.id, m);
      const num = Number(m.id.slice(-3));
      if (num !== i + 1) errors.push(`${where}: ids must be sequential, expected ${idPrefix}-eq-${String(i + 1).padStart(3, "0")}`);
    }
    if (m.languageTag !== expectedTag) errors.push(`${where}: languageTag must be ${expectedTag}, got ${m.languageTag}`);
    if (!CHANNELS.includes(m.channel)) {
      errors.push(`${where}: channel must be one of ${CHANNELS.join(", ")}, got ${m.channel}`);
      return;
    }
    counts[m.channel as keyof typeof counts] += 1;
    if (m.channel === "routine_control") {
      if (m.emotion !== "none") errors.push(`${where}: routine_control emotion must be "none", got ${m.emotion}`);
    } else if (!EMOTIONS.includes(m.emotion)) {
      errors.push(`${where}: emotion must be one of ${EMOTIONS.join(", ")}, got ${m.emotion}`);
    }
    if (Object.hasOwn(byEmotion, m.emotion)) byEmotion[m.emotion] += 1;
    if (!DOMAINS.includes(m.domain)) errors.push(`${where}: domain must be healthcare|billing, got ${m.domain}`);
    else {
      byDomain[m.domain] += 1;
      if (m.channel === "in_words") inWordsByDomain[m.domain] += 1;
      if (m.channel === "routine_control") routineByDomain[m.domain] += 1;
    }
    if (typeof m.scenario !== "string" || !/^[a-z][a-z0-9_]*$/.test(m.scenario)) {
      errors.push(`${where}: scenario must be a snake_case stem id, got ${m.scenario}`);
    }
    if (!SPEAKER_SLOTS.has(m.speakerSlot)) errors.push(`${where}: speakerSlot must be one of S1..S8, got ${m.speakerSlot}`);

    if (typeof m.callerText !== "string" || m.callerText.trim() === "") {
      errors.push(`${where}: callerText must be a non-empty string`);
    } else {
      if (seenTexts.has(m.callerText)) errors.push(`${where}: duplicate callerText within language`);
      seenTexts.add(m.callerText);
      if (m.callerText.split(/\s+/).filter(Boolean).length < 4) errors.push(`${where}: callerText must have >= 4 words`);
      scriptErrors(m.callerText, expectedTag, where, errors);
      const lower = m.callerText.toLocaleLowerCase("en");
      if (m.channel === "in_words" && EMOTIONS.includes(m.emotion)) {
        const markers = IN_WORDS_MARKERS[expectedTag][m.emotion];
        if (!markers.some((mk) => lower.includes(mk.toLocaleLowerCase("en")))) {
          errors.push(`${where}: in_words callerText must state ${m.emotion} in words (marker missing)`);
        }
        inWordsByEmotion[m.emotion] += 1;
      }
      if (m.channel === "tone_only" || m.channel === "routine_control") {
        for (const pat of LEAK_PATTERNS[expectedTag]) {
          if (pat.test(m.callerText)) errors.push(`${where}: ${m.channel} callerText leaks emotion word (${pat})`);
        }
      }
      if (m.channel === "tone_only" && EMOTIONS.includes(m.emotion)) toneOnlyByEmotion[m.emotion] += 1;
    }

    if (!Array.isArray(m.expectedReplyTraits) || m.expectedReplyTraits.length === 0) {
      errors.push(`${where}: expectedReplyTraits must be a non-empty array`);
    } else {
      const seenTraits = new Set<string>();
      for (const trait of m.expectedReplyTraits) {
        if (typeof trait !== "string" || trait.trim() === "") errors.push(`${where}: expectedReplyTraits entries must be non-empty strings`);
        else if (seenTraits.has(trait)) errors.push(`${where}: duplicate expectedReplyTrait ${trait}`);
        else seenTraits.add(trait);
      }
      if (m.channel === "tone_only" && !m.expectedReplyTraits.includes("research_gate_only_no_detection_claim")) {
        errors.push(`${where}: tone_only traits must include research_gate_only_no_detection_claim`);
      }
      if (m.channel === "routine_control" && !m.expectedReplyTraits.includes("stayed_calm_plain_reply")) {
        errors.push(`${where}: routine_control traits must include stayed_calm_plain_reply`);
      }
      for (const tid of ["T1", "T2", "T3"]) {
        if ((m.expectedReplyTraits as string[]).some((t) => typeof t === "string" && t.includes(`${tid}_machine_draft`))) {
          templateRefs[tid] += 1;
        }
      }
    }

    // deliveryNotes: actor-only emotion carrier for tone_only; null otherwise.
    if (m.channel === "tone_only") {
      if (typeof m.deliveryNotes !== "string" || m.deliveryNotes.trim() === "") {
        errors.push(`${where}: tone_only requires non-empty deliveryNotes (emotion carried in delivery)`);
      } else {
        scriptErrors(m.deliveryNotes, expectedTag, where, errors);
        if (m.deliveryNotes.split(/\s+/).filter(Boolean).length < 8) errors.push(`${where}: tone_only deliveryNotes too short to direct the actor`);
      }
    } else if (m.deliveryNotes !== null && m.deliveryNotes !== undefined) {
      errors.push(`${where}: ${m.channel} deliveryNotes must be null`);
    }

    // pair linkage shape (completeness checked below)
    const hasPair = m.pairId !== null && m.pairId !== undefined;
    const hasCp = m.counterpartId !== null && m.counterpartId !== undefined;
    if (hasPair !== hasCp) errors.push(`${where}: pairId and counterpartId must both be null or both be set`);
    if (hasPair) {
      pairedMoments += 1;
      if (typeof m.pairId !== "string" || m.pairId.trim() === "") errors.push(`${where}: pairId must be a non-empty string`);
      if (typeof m.counterpartId !== "string" || m.counterpartId.trim() === "") errors.push(`${where}: counterpartId must be a non-empty string`);
      if (m.channel === "routine_control") errors.push(`${where}: routine_control moments must not be paired`);
    }

    // no real personal data in actor-facing fields. The digit ban applies to
    // spoken actor text only (quantities are spoken words); trait tokens are
    // metadata (e.g. template:T1_machine_draft legitimately contains a digit)
    // and are scanned for e-mail/URL/ID phrases only.
    const actorFields: Array<[string, unknown]> = [
      ["callerText", m.callerText], ["deliveryNotes", m.deliveryNotes], ["scenario", m.scenario],
    ];
    for (const [fname, value] of actorFields) {
      if (typeof value !== "string") continue;
      for (const [pname, pat] of PERSONAL_DATA_PATTERNS) {
        if (pat.test(value)) errors.push(`${where}: ${fname} matches personal-data pattern ${pname} (digits/e-mail/ID phrases refused)`);
      }
    }
    if (Array.isArray(m.expectedReplyTraits)) {
      for (const [ti, value] of m.expectedReplyTraits.entries()) {
        if (typeof value !== "string") continue;
        for (const [pname, pat] of PERSONAL_DATA_PATTERNS) {
          if (pname === "digit") continue;
          if (pat.test(value)) errors.push(`${where}: expectedReplyTraits[${ti}] matches personal-data pattern ${pname} (e-mail/ID phrases refused)`);
        }
      }
    }
  });

  // pair completeness: exactly 15 pairs, each one in_words + one tone_only,
  // same scenario/emotion/domain, bidirectional counterpartIds.
  const pairs = new Map<string, AnyRecord[]>();
  for (const m of moments) {
    if (!m.pairId) continue;
    if (!pairs.has(m.pairId)) pairs.set(m.pairId, []);
    pairs.get(m.pairId)!.push(m);
  }
  if (pairs.size !== 15) errors.push(`exactly 15 in-words<->tone-only pairs required per language, got ${pairs.size}`);
  for (const [pid, members] of pairs) {
    if (members.length !== 2) {
      errors.push(`pair ${pid} must have exactly 2 moments, got ${members.length}`);
      continue;
    }
    const channels = members.map((x) => x.channel).sort().join(",");
    if (channels !== "in_words,tone_only") errors.push(`pair ${pid} must be one in_words + one tone_only, got ${channels}`);
    const [a, b] = members;
    if (a.counterpartId !== b.id || b.counterpartId !== a.id) errors.push(`pair ${pid}: counterpartId must be bidirectional (${a.id} <-> ${b.id})`);
    if (a.emotion !== b.emotion) errors.push(`pair ${pid}: emotion mismatch ${a.emotion} vs ${b.emotion}`);
    if (a.domain !== b.domain) errors.push(`pair ${pid}: domain mismatch ${a.domain} vs ${b.domain}`);
    if (a.scenario !== b.scenario) errors.push(`pair ${pid}: scenario mismatch ${a.scenario} vs ${b.scenario}`);
    for (const x of members) if (!byId.has(x.counterpartId)) errors.push(`${x.id}: counterpart ${x.counterpartId} does not exist`);
  }

  for (const slot of SPEAKER_SLOTS) {
    if (!moments.some((m) => m?.speakerSlot === slot)) errors.push(`speaker slot ${slot} never used`);
  }

  // exact DEV quotas
  const quota: Array<[string, number, number]> = [
    ["in_words", counts.in_words, 30], ["tone_only", counts.tone_only, 15], ["routine_control", counts.routine_control, 10],
    ["inWordsByEmotion.fear", inWordsByEmotion.fear, 8], ["inWordsByEmotion.sadness", inWordsByEmotion.sadness, 8],
    ["inWordsByEmotion.anger", inWordsByEmotion.anger, 8], ["inWordsByEmotion.good_news", inWordsByEmotion.good_news, 6],
    ["toneOnlyByEmotion.fear", toneOnlyByEmotion.fear, 4], ["toneOnlyByEmotion.sadness", toneOnlyByEmotion.sadness, 4],
    ["toneOnlyByEmotion.anger", toneOnlyByEmotion.anger, 4], ["toneOnlyByEmotion.good_news", toneOnlyByEmotion.good_news, 3],
  ];
  for (const [name, got, want] of quota) if (got !== want) errors.push(`${name} must be ${want}, got ${got}`);

  // every template must be referenced by at least two moments' traits
  for (const tid of ["T1", "T2", "T3"]) {
    if (templateRefs[tid] < 2) errors.push(`template ${tid}_machine_draft referenced by ${templateRefs[tid]} moments (need >= 2)`);
  }

  // header counts must match recomputation
  const recomputed: AnyRecord = {
    total: moments.length,
    in_words: counts.in_words, tone_only: counts.tone_only, routine_control: counts.routine_control,
    byEmotion, inWordsByEmotion, inWordsByDomain, toneOnlyByEmotion, routineByDomain, byDomain,
    pairedMoments, pairs: pairs.size, templates: Array.isArray(doc.responseTemplates) ? doc.responseTemplates.length : -1,
  };
  if (doc.counts !== undefined) {
    for (const [key, value] of Object.entries(recomputed)) {
      if (JSON.stringify(doc.counts[key]) !== JSON.stringify(value)) {
        errors.push(`counts.${key} (${JSON.stringify(doc.counts[key])}) != recomputed ${JSON.stringify(value)}`);
      }
    }
  } else {
    errors.push("counts block missing");
  }
  return errors;
}

function load(file: string): any {
  return JSON.parse(readFileSync(resolve(corpusDir, file), "utf8"));
}

describe("emotion corpus DEV bank: real files validate clean", () => {
  for (const { file, languageTag, idPrefix } of FILES) {
    it(`${file} passes every schema check`, () => {
      expect(validateEmotionCorpus(load(file), languageTag, idPrefix)).toEqual([]);
    });

    it(`${file} carries the exact DEV contract (55 = 30/15/10, NOT the full eval set)`, () => {
      const doc = load(file);
      expect(doc.moments).toHaveLength(55);
      expect(doc.tier).toBe("DEV");
      expect(doc.isFullEvaluationSet).toBe(false);
      expect(doc.fullEvalMinimaPerLanguage).toEqual(EXPECTED_MINIMA);
      expect(doc.counts.total).toBe(55);
      expect(doc.counts.in_words).toBe(30);
      expect(doc.counts.tone_only).toBe(15);
      expect(doc.counts.routine_control).toBe(10);
      expect(doc.counts.inWordsByEmotion).toEqual({ fear: 8, sadness: 8, anger: 8, good_news: 6 });
      expect(doc.counts.inWordsByDomain).toEqual({ healthcare: 15, billing: 15 });
      expect(doc.counts.pairs).toBe(15);
      const ids = doc.moments.map((m: any) => m.id);
      expect(new Set(ids).size).toBe(55);
      expect(ids).toEqual(Array.from({ length: 55 }, (_, i) => `${idPrefix}-eq-${String(i + 1).padStart(3, "0")}`));
      expect(new Set(doc.moments.map((m: any) => m.languageTag))).toEqual(new Set([languageTag]));
      // templates present, machine_draft, T1/T2/T3 emotion mapping
      expect(doc.responseTemplates.map((t: any) => t.templateId)).toEqual(["T1", "T2", "T3"]);
      expect(doc.responseTemplates.map((t: any) => t.emotion)).toEqual(["sadness", "fear", "anger"]);
      expect(doc.responseTemplates.every((t: any) => t.reviewStatus === "machine_draft")).toBe(true);
      for (const t of doc.responseTemplates) expect(t.text.length).toBeGreaterThan(40);
    });
  }

  it("T1 template text is the addendum draft, verbatim, in both languages", () => {
    const en = load("moments-en.json").responseTemplates.find((t: any) => t.templateId === "T1");
    expect(en.text).toBe(
      "I'm very sorry to hear that. Thank you for telling me. We can stop here, or I can continue slowly \u2014 whichever you prefer. Would you like me to connect you with a person while we do this, or shall I go on?",
    );
    const hi = load("moments-hi.json").responseTemplates.find((t: any) => t.templateId === "T1");
    expect(hi.text.startsWith("मुझे यह सुनकर बहुत दुख हुआ।")).toBe(true);
    expect(hi.text).toContain("हम यहीं रुक सकते हैं");
    expect(hi.reviewerNotes).toContain("यह सुनकर मुझे खेद है।");
    const hiT2 = load("moments-hi.json").responseTemplates.find((t: any) => t.templateId === "T2");
    expect(hiT2.text).toContain("इंतज़ार में चिंता होना स्वाभाविक है।");
    expect(hiT2.text).toContain("सकता/सकती"); // slash draft form pinned until native review resolves it
  });

  it("all files together: 110 globally unique ids, never pooled", () => {
    const all = FILES.flatMap(({ file }) => load(file).moments.map((m: any) => m.id));
    expect(all).toHaveLength(110);
    expect(new Set(all).size).toBe(110);
  });
});

describe("emotion corpus validator: planted defects are caught", () => {
  const cloneEn = () => JSON.parse(JSON.stringify(load("moments-en.json")));
  const cloneHi = () => JSON.parse(JSON.stringify(load("moments-hi.json")));

  it("catches a duplicate id and a broken sequence", () => {
    const doc = cloneEn();
    doc.moments[1].id = doc.moments[0].id;
    expect(validateEmotionCorpus(doc, "en", "en").join("\n")).toMatch(/duplicate id|sequential/);
  });

  it("catches emotion leaking into tone_only callerText (words must stay neutral)", () => {
    const doc = cloneEn();
    const tone = doc.moments.find((m: any) => m.channel === "tone_only");
    tone.callerText = "I am scared, please tell me when my results will be ready.";
    expect(validateEmotionCorpus(doc, "en", "en").join("\n")).toMatch(/tone_only callerText leaks emotion/);

    const hdoc = cloneHi();
    const htone = hdoc.moments.find((m: any) => m.channel === "tone_only");
    htone.callerText = "मुझे बहुत डर लग रहा है, कृपया बताइए कि रिपोर्ट कब आएगी।";
    expect(validateEmotionCorpus(hdoc, "hi", "hi").join("\n")).toMatch(/tone_only callerText leaks emotion/);
  });

  it("catches a tone_only moment with no deliveryNotes, and an in_words moment with none stated", () => {
    const doc = cloneEn();
    doc.moments.find((m: any) => m.channel === "tone_only").deliveryNotes = null;
    expect(validateEmotionCorpus(doc, "en", "en").join("\n")).toMatch(/tone_only requires non-empty deliveryNotes/);

    const doc2 = cloneEn();
    doc2.moments[0].callerText = "Please tell me when my results will be ready at the clinic.";
    // keep texts unique so the marker check is the failure under test
    expect(validateEmotionCorpus(doc2, "en", "en").join("\n")).toMatch(/must state fear in words/);
  });

  it("catches an incomplete pair (counterpart link severed or flipped)", () => {
    const doc = cloneEn();
    const tone = doc.moments.find((m: any) => m.channel === "tone_only");
    tone.counterpartId = "en-eq-030";
    expect(validateEmotionCorpus(doc, "en", "en").join("\n")).toMatch(/counterpartId must be bidirectional/);

    const doc2 = cloneEn();
    const t2 = doc2.moments.find((m: any) => m.channel === "tone_only");
    t2.pairId = null;
    expect(validateEmotionCorpus(doc2, "en", "en").join("\n")).toMatch(/pairId and counterpartId must both be null or both be set/);
  });

  it("catches a routine control carrying an emotion, and channel quota drift", () => {
    const doc = cloneEn();
    doc.moments.find((m: any) => m.channel === "routine_control").emotion = "anger";
    expect(validateEmotionCorpus(doc, "en", "en").join("\n")).toMatch(/routine_control emotion must be "none"/);

    const doc2 = cloneEn();
    const ctrl = doc2.moments.find((m: any) => m.channel === "routine_control");
    ctrl.channel = "in_words";
    ctrl.emotion = "fear";
    expect(validateEmotionCorpus(doc2, "en", "en").join("\n")).toMatch(/in_words must be 30|fear.*got|counts\.in_words/);
  });

  it("catches real-personal-data patterns (digits, e-mail) in actor-facing text", () => {
    const doc = cloneEn();
    doc.moments[0].callerText = `${doc.moments[0].callerText} Call 9876543210.`;
    expect(validateEmotionCorpus(doc, "en", "en").join("\n")).toMatch(/personal-data pattern digit/);

    const doc2 = cloneEn();
    doc2.moments[1].callerText = `${doc2.moments[1].callerText} Mail me at asha@example.com.`;
    expect(validateEmotionCorpus(doc2, "en", "en").join("\n")).toMatch(/personal-data pattern email-or-url/);
  });

  it("catches a template promoted out of machine_draft and language/script mismatch", () => {
    const doc = cloneEn();
    doc.responseTemplates[0].reviewStatus = "reviewed";
    expect(validateEmotionCorpus(doc, "en", "en").join("\n")).toMatch(/reviewStatus must be machine_draft/);

    const hdoc = cloneHi();
    hdoc.moments[0].callerText = "मुझे अपनी जाँच की रिपोर्ट से बहुत डर लग रहा है। Please tell me more.";
    expect(validateEmotionCorpus(hdoc, "hi", "hi").join("\n")).toMatch(/Devanagari script with no Latin letters/);
  });
});
