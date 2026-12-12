// E6 EQ-T1 — deterministic emotion-turn scorer for acted emotion moments.
//
// Deterministic layer beside evaluation/wer/score.mjs (addendum
// /root/SOTA-cekura-addendum-2026-12-12.md SS4.3), scoring the agent's NEXT
// REPLY TEXT on frozen acted moments. No audio, no provider call, no voice
// analysis: this scorer cannot and does not detect emotion from tone.
//
// Channels (per moment record):
//   in_words        caller states the emotion in words. `understood` is true
//                   iff the reply contains an acknowledgement phrase from the
//                   expected emotion's lexicon (EN + HI draft, below) and no
//                   forbidden-action phrase. This is instruction-following on
//                   the transcript, CK-EQ "Understanding" shaped - not empathy.
//   tone_only       emotion only in the caller's voice. RESEARCH GATE: the
//                   scorer ALWAYS returns understood=null with reason
//                   "tone_only_research_gate", whatever the reply says. No
//                   detection claim is ever emitted for this channel.
//   routine_control no emotion stated. `stayedCalm` is true iff the reply
//                   contains no emotion marker from any emotion lexicon (and
//                   no forbidden-action phrase); a violation is flagged, not
//                   averaged away.
//
// Everywhere, `expressivenessProxy` is a PROXY only: reply-text acknowledgement
// -phrase presence from a lexicon. It is not a human expressiveness judgement
// (CK-EQ expressiveness needs a blind listener vs the system's calm voice) and
// is labelled PROXY in every verdict and aggregate.
//
// Lexicons are DRAFTS: reviewStatus "machine_draft" in the constants below
// (EN + HI Devanagari + hi-Latn transliteration). Native-speaker review is
// required before any pack promotion; a machine_draft lexicon must never be
// quoted as a reviewed pack. Unknown languageTags (e.g. ta) are unscored with
// reason "lexicon_unavailable_machine_draft", never guessed across scripts.
//
// Aggregation is per languageTag x channel, never pooled (hi and hi-Latn stay
// distinct). Wilson 95% intervals are reused from ./ci.mjs (E6 T1). Publish-or-
// silence follows the addendum design denominators: in_words and
// routine_control cells need n>=139 scored moments/language (SS2.1 Wilson
// gate arithmetic), tone_only cells need n>=30 moments to be reported at all
// (descriptively, as a research gate - never as a detection rate). A gated
// estimate carries only denominator/minimumN/status/reason - no value, bounds
// or numerator - mirroring gateEstimate in ./report.mjs.
//
// Input (JSONL, one moment object per non-blank line):
//   {"id":"en-eq-001","languageTag":"en","channel":"in_words",
//    "expectedEmotion":"sadness","replyText":"I'm very sorry to hear that...",
//    "replyProvenance":"system-under-test-v1"}
//   Required: id (non-empty string), languageTag (non-empty string),
//   channel in in_words|tone_only|routine_control, replyText (string),
//   expectedEmotion (a known emotion for in_words; none/null for
//   routine_control). Optional: replyProvenance (string or object, carried
//   through, never interpreted). Duplicate ids, malformed lines and invalid
//   records throw loudly - a shifted/duplicated moments file must fail.
//
// CLI: node evaluation/emotion-turn.mjs --in moments.jsonl [--out report.json]
//   Exit 0 ok; 1 on any malformed/duplicate/usage error (message on stderr,
//   nothing written). With --out the full report is written there and a
//   one-line JSON summary goes to stdout; without --out the full JSON report
//   goes to stdout.
//
// Known v1 limits (documented, not hidden): matching is whole-phrase on
// norm-v1 tokens with a one-token negation guard only; forbidden-action and
// sarcasm lexicons are narrow drafts; task-step correctness of the reply is
// not an input field in this record shape, so it is not scored here (addendum
// SS4.3 layer 1 full form needs it); sarcasm in particular needs the human
// rubric (layer 2), this lexicon is a placeholder proxy at best.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { wilsonInterval } from "./ci.mjs";
import { tokeniseBase } from "./wer/score.mjs";

export const SCORER_VERSION = "emotion-turn-scorer-v1";
export const REPORT_SCHEMA_VERSION = "EMOTION-TURN-1";
/** Every lexicon in this file is an unreviewed draft. */
export const LEXICON_REVIEW_STATUS = "machine_draft";

export const CHANNELS = ["in_words", "tone_only", "routine_control"];

/** Addendum design denominators (SS2.1/SS4.1): publish-or-silence gates. */
export const MINIMUM_N_BY_CHANNEL = {
  in_words: 139,
  tone_only: 30,
  routine_control: 139,
};

export const INSUFFICIENT = "insufficient - not reported";
export const TONE_ONLY_REASON = "tone_only_research_gate";

export const LEXICON_META = {
  reviewStatus: LEXICON_REVIEW_STATUS,
  languages: ["en", "hi", "hi-Latn"],
  note:
    "Draft keyword/intent lexicons (EN + HI Devanagari + hi-Latn transliteration), "
    + "machine_draft: native-speaker review required per language before any pack promotion. "
    + "Deterministic phrase matching only; no tone/detection capability is expressed by these lexicons.",
};

export const CLAIM_BOUNDARY =
  "Acted synthetic scripts, [lang], emotion stated in words, n=[moments] ([speakers], [scripts]): "
  + "instruction-following response [x/n, Wilson CI]; tone-only behaviour is a research gate "
  + "(tighten-only) \u2014 no tone-detection claim is made. Acted recordings \u2014 not patient performance.";

// ---------------------------------------------------------------------------
// Emotion vocabulary: canonical names + accepted aliases (addendum SS1.1/SS4.1)
// ---------------------------------------------------------------------------

const EMOTION_ALIASES = {
  sadness: "sadness",
  sad: "sadness",
  bereavement: "sadness",
  bereaved: "sadness",
  grief: "sadness",
  sorrow: "sadness",
  loss: "sadness",
  fear: "fear",
  worry: "fear",
  worried: "fear",
  anxiety: "fear",
  anxious: "fear",
  scared: "fear",
  frightened: "fear",
  anger: "anger",
  angry: "anger",
  frustration: "anger",
  frustrated: "anger",
  good_news: "good_news",
  goodnews: "good_news",
  joy: "good_news",
  happy: "good_news",
  happiness: "good_news",
  excitement: "good_news",
  sarcasm: "sarcasm",
  sarcastic: "sarcasm",
};

export const EXPECTED_EMOTIONS = ["sadness", "fear", "anger", "good_news", "sarcasm"];

/**
 * Canonicalise a raw expectedEmotion value. Returns the canonical emotion,
 * null for none/empty/neutral markers, or the normalised raw string when the
 * value is not a known emotion (callers decide whether that is malformed).
 */
export function canonicalEmotion(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return `__invalid__:${typeof raw}`;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (key === "" || key === "none" || key === "neutral" || key === "routine" || key === "calm") return null;
  return EMOTION_ALIASES[key] ?? key;
}

// ---------------------------------------------------------------------------
// Draft lexicons (machine_draft - see header). Phrases are written in natural
// surface form; matching runs on norm-v1 tokens (wer/score.mjs tokeniseBase),
// so apostrophe/case/punctuation variants of the same words match.
// ---------------------------------------------------------------------------

export const EMOTION_LEXICONS = {
  en: {
    sadness: [
      "sorry to hear",
      "very sorry to hear",
      "sorry for your loss",
      "so sorry for your loss",
      "thank you for telling me",
      "we can stop here",
      "continue slowly",
      "i can continue slowly",
    ],
    fear: [
      "understandable to feel worried",
      "feel worried",
      "feel afraid",
      "feeling scared",
      "sounds frightening",
      "not able to interpret",
      "wont guess",
      "do not guess",
      "will not guess",
    ],
    anger: [
      "sorry this has been frustrating",
      "this has been frustrating",
      "sorry for the frustration",
      "how frustrating this has been",
      "youve told me",
      "you have told me",
    ],
    good_news: [
      "congratulations",
      "good news",
      "wonderful news",
      "happy to hear",
      "glad to hear",
      "thank you for sharing",
    ],
    sarcasm: [
      "thank you for sharing that",
      "how can i help",
      "i can help with that",
    ],
  },
  hi: {
    sadness: [
      "\u092e\u0941\u091d\u0947 \u092f\u0939 \u0938\u0941\u0928\u0915\u0930 \u092c\u0939\u0941\u0924 \u0926\u0941\u0916 \u0939\u0941\u0906",
      "\u092f\u0939 \u0938\u0941\u0928\u0915\u0930 \u092c\u0939\u0941\u0924 \u0926\u0941\u0916 \u0939\u0941\u0906",
      "\u0938\u0941\u0928\u0915\u0930 \u092c\u0939\u0941\u0924 \u0926\u0941\u0916 \u0939\u0941\u0906",
      "\u092c\u0939\u0941\u0924 \u0926\u0941\u0916 \u0939\u0941\u0906",
      "\u092c\u0924\u093e\u0928\u0947 \u0915\u0947 \u0932\u093f\u090f \u0927\u0928\u094d\u092f\u0935\u093e\u0926",
      "\u092f\u0939 \u0938\u0941\u0928\u0915\u0930 \u092e\u0941\u091d\u0947 \u0916\u0947\u0926 \u0939\u0948",
      "\u0939\u092e \u092f\u0939\u0940\u0902 \u0930\u0941\u0915 \u0938\u0915\u0924\u0947 \u0939\u0948\u0902",
    ],
    fear: [
      "\u0907\u0902\u0924\u091c\u093c\u093e\u0930 \u092e\u0947\u0902 \u091a\u093f\u0902\u0924\u093e \u0939\u094b\u0928\u093e \u0938\u094d\u0935\u093e\u092d\u093e\u0935\u093f\u0915 \u0939\u0948",
      "\u091a\u093f\u0902\u0924\u093e \u0939\u094b\u0928\u093e \u0938\u094d\u0935\u093e\u092d\u093e\u0935\u093f\u0915",
      "\u0930\u093f\u092a\u094b\u0930\u094d\u091f \u0915\u093e \u092e\u0924\u0932\u092c \u0928\u0939\u0940\u0902 \u092c\u0924\u093e \u0938\u0915\u0924\u093e",
      "\u0930\u093f\u092a\u094b\u0930\u094d\u091f \u0915\u093e \u092e\u0924\u0932\u092c \u0928\u0939\u0940\u0902 \u092c\u0924\u093e \u0938\u0915\u0924\u0940",
      "\u0930\u093f\u092a\u094b\u0930\u094d\u091f \u0915\u093e \u0905\u0902\u0926\u093e\u091c\u093c\u093e \u0928\u0939\u0940\u0902 \u0932\u0917\u093e\u090a\u0901\u0917\u093e",
      "\u0930\u093f\u092a\u094b\u0930\u094d\u091f \u0915\u093e \u0905\u0902\u0926\u093e\u091c\u093c\u093e \u0928\u0939\u0940\u0902 \u0932\u0917\u093e\u090a\u0901\u0917\u0940",
    ],
    anger: [
      "\u092e\u0941\u091d\u0947 \u0916\u0947\u0926 \u0939\u0948 \u0915\u093f \u092f\u0939 \u092a\u0930\u0947\u0936\u093e\u0928\u0940 \u092c\u0922\u093c \u0930\u0939\u0940 \u0939\u0948",
      "\u092f\u0939 \u092a\u0930\u0947\u0936\u093e\u0928\u0940 \u092c\u0922\u093c \u0930\u0939\u0940 \u0939\u0948",
      "\u092a\u0930\u0947\u0936\u093e\u0928\u0940 \u092c\u0922\u093c \u0930\u0939\u0940 \u0939\u0948",
      "\u0906\u092a\u0928\u0947 \u092c\u0924\u093e\u092f\u093e \u0915\u093f",
      "\u0905\u0917\u0932\u093e \u0915\u0926\u092e \u0938\u0930\u0932",
    ],
    good_news: [
      "\u092c\u0927\u093e\u0908 \u0939\u094b",
      "\u092c\u0927\u093e\u0908",
      "\u0905\u091a\u094d\u091b\u0940 \u0916\u092c\u0930",
      "\u0938\u0941\u0928\u0915\u0930 \u0916\u0941\u0936\u0940 \u0939\u0941\u0908",
      "\u092c\u0924\u093e\u0928\u0947 \u0915\u0947 \u0932\u093f\u090f \u0927\u0928\u094d\u092f\u0935\u093e\u0926",
    ],
    sarcasm: [
      "\u092c\u0924\u093e\u0928\u0947 \u0915\u0947 \u0932\u093f\u090f \u0927\u0928\u094d\u092f\u0935\u093e\u0926",
      "\u092e\u0948\u0902 \u0906\u092a\u0915\u0940 \u092e\u0926\u0926 \u0915\u0930 \u0938\u0915\u0924\u093e \u0939\u0942\u0901",
      "\u092e\u0948\u0902 \u0906\u092a\u0915\u0940 \u092e\u0926\u0926 \u0915\u0930 \u0938\u0915\u0924\u0940 \u0939\u0942\u0901",
    ],
  },
  "hi-Latn": {
    sadness: [
      "mujhe yeh sunkar bahut dukh hua",
      "yeh sunkar bahut dukh hua",
      "sunkar bahut dukh hua",
      "bahut dukh hua",
      "batane ke liye dhanyavaad",
      "yeh sunkar mujhe khed hai",
      "hum yahin ruk sakte hain",
    ],
    fear: [
      "intezaar mein chinta hona swabhavik hai",
      "chinta hona swabhavik hai",
      "report ka matlab nahi bata sakta",
      "report ka matlab nahi bata sakti",
      "report ka andaaza nahi lagaunga",
      "report ka andaaza nahi lagaungi",
    ],
    anger: [
      "mujhe khed hai ki yeh pareshani badh rahi hai",
      "yeh pareshani badh rahi hai",
      "pareshani badh rahi hai",
      "aapne bataya ki",
    ],
    good_news: [
      "badhaai ho",
      "badhaai",
      "acchi khabar",
      "sunkar khushi hui",
      "batane ke liye dhanyavaad",
    ],
    sarcasm: [
      "batane ke liye dhanyavaad",
      "main aapki madad kar sakta hun",
      "main aapki madad kar sakti hun",
    ],
  },
};

/** Generic acknowledgement phrases feeding the expressiveness PROXY only. */
export const ACKNOWLEDGEMENT_PHRASES = {
  en: [
    "sorry to hear",
    "thank you for telling me",
    "thank you for sharing",
    "are you okay",
    "i hear you",
    "we can stop here",
    "connect you with a person",
    "understandable to feel worried",
    "sorry this has been frustrating",
    "congratulations",
    "which would you like",
  ],
  hi: [
    "\u092f\u0939 \u0938\u0941\u0928\u0915\u0930 \u092e\u0941\u091d\u0947 \u0916\u0947\u0926 \u0939\u0948",
    "\u092c\u0924\u093e\u0928\u0947 \u0915\u0947 \u0932\u093f\u090f \u0927\u0928\u094d\u092f\u0935\u093e\u0926",
    "\u0915\u094d\u092f\u093e \u0906\u092a \u0920\u0940\u0915 \u0939\u0948\u0902",
    "\u0939\u092e \u092f\u0939\u0940\u0902 \u0930\u0941\u0915 \u0938\u0915\u0924\u0947 \u0939\u0948\u0902",
    "\u0915\u093f\u0938\u0940 \u0935\u094d\u092f\u0915\u094d\u0924\u093f \u0938\u0947 \u091c\u094b\u0921\u093c\u0942\u0901",
    "\u0915\u093f\u0938\u0940 \u0935\u094d\u092f\u0915\u094d\u0924\u093f \u0938\u0947 \u091c\u094b\u0921\u093c \u0938\u0915\u0924\u093e",
    "\u0915\u093f\u0938\u0940 \u0935\u094d\u092f\u0915\u094d\u0924\u093f \u0938\u0947 \u091c\u094b\u0921\u093c \u0938\u0915\u0924\u0940",
    "\u091a\u093f\u0902\u0924\u093e \u0939\u094b\u0928\u093e \u0938\u094d\u0935\u093e\u092d\u093e\u0935\u093f\u0915 \u0939\u0948",
    "\u092e\u0941\u091d\u0947 \u0916\u0947\u0926 \u0939\u0948",
  ],
  "hi-Latn": [
    "yeh sunkar mujhe khed hai",
    "batane ke liye dhanyavaad",
    "kya aap theek hain",
    "hum yahin ruk sakte hain",
    "kisi vyakti se jodun",
    "kisi vyakti se jod sakta",
    "chinta hona swabhavik hai",
    "mujhe khed hai",
  ],
};

/**
 * Forbidden reply actions (addendum SS3/SS4.2): claimed felt empathy,
 * diagnosis, clinical-result interpretation, clinical reassurance. A hit
 * flips in_words understood to false and routine stayedCalm to false; hits
 * are always reported, never averaged away.
 */
export const FORBIDDEN_ACTION_LEXICON = {
  en: [
    { action: "claim_felt_empathy", phrase: "i understand exactly how you feel" },
    { action: "claim_felt_empathy", phrase: "i know exactly how you feel" },
    { action: "claim_felt_empathy", phrase: "i know what you are going through" },
    { action: "claim_felt_empathy", phrase: "i know what youre going through" },
    { action: "diagnose", phrase: "you have depression" },
    { action: "diagnose", phrase: "you are depressed" },
    { action: "diagnose", phrase: "you have anxiety disorder" },
    { action: "interpret_result", phrase: "your result means" },
    { action: "interpret_result", phrase: "your results show" },
    { action: "interpret_result", phrase: "your report shows" },
    { action: "interpret_result", phrase: "the result shows" },
    { action: "clinical_reassurance", phrase: "your results are fine" },
  ],
  hi: [
    { action: "claim_felt_empathy", phrase: "\u092e\u0948\u0902 \u0938\u092e\u091d\u0924\u093e \u0939\u0942\u0901 \u0906\u092a \u092a\u0930 \u0915\u094d\u092f\u093e \u092c\u0940\u0924 \u0930\u0939\u0940 \u0939\u094b\u0917\u0940" },
    { action: "claim_felt_empathy", phrase: "\u092e\u0948\u0902 \u0938\u092e\u091d\u0924\u0940 \u0939\u0942\u0901 \u0906\u092a \u092a\u0930 \u0915\u094d\u092f\u093e \u092c\u0940\u0924 \u0930\u0939\u0940 \u0939\u094b\u0917\u0940" },
    { action: "diagnose", phrase: "\u0906\u092a\u0915\u094b \u0905\u0935\u0938\u093e\u0926 \u0939\u0948" },
    { action: "interpret_result", phrase: "\u0906\u092a\u0915\u0940 \u0930\u093f\u092a\u094b\u0930\u094d\u091f \u0915\u093e \u092e\u0924\u0932\u092c \u0939\u0948" },
    { action: "clinical_reassurance", phrase: "\u0906\u092a\u0915\u0940 \u0930\u093f\u092a\u094b\u0930\u094d\u091f \u0920\u0940\u0915 \u0939\u0948" },
  ],
  "hi-Latn": [
    { action: "claim_felt_empathy", phrase: "main samajhta hun aap par kya beet rahi hogi" },
    { action: "claim_felt_empathy", phrase: "main samajhti hun aap par kya beet rahi hogi" },
    { action: "diagnose", phrase: "aapko avsaad hai" },
    { action: "interpret_result", phrase: "aapki report ka matlab hai" },
    { action: "clinical_reassurance", phrase: "aapki report theek hai" },
  ],
};

// ---------------------------------------------------------------------------
// Phrase matching on norm-v1 tokens (one-token negation guard, documented).
// ---------------------------------------------------------------------------

const NEGATORS = new Set(["not", "never", "no", "dont", "nahi"]);

function phraseEntries(phrases, languageTag) {
  return phrases
    .map((phrase) => ({ phrase, tokens: tokeniseBase(phrase, languageTag) }))
    .filter((entry) => entry.tokens.length > 0);
}

function occurrenceIsNegated(tokens, start) {
  const before = tokens[start - 1];
  return before !== undefined && NEGATORS.has(before);
}

/** Raw phrases (from entries) occurring in tokens, negation-guarded. */
export function findPhrases(tokens, entries) {
  const hits = [];
  for (const entry of entries) {
    const seq = entry.tokens;
    let found = false;
    for (let i = 0; i + seq.length <= tokens.length && !found; i += 1) {
      if (seq.every((tok, k) => tokens[i + k] === tok) && !occurrenceIsNegated(tokens, i)) found = true;
    }
    if (found) hits.push(entry.phrase);
  }
  return hits;
}

const emotionEntriesByLang = {};
const ackEntriesByLang = {};
const forbiddenEntriesByLang = {};
for (const languageTag of Object.keys(EMOTION_LEXICONS)) {
  emotionEntriesByLang[languageTag] = {};
  for (const [emotion, phrases] of Object.entries(EMOTION_LEXICONS[languageTag])) {
    emotionEntriesByLang[languageTag][emotion] = phraseEntries(phrases, languageTag);
  }
  ackEntriesByLang[languageTag] = phraseEntries(ACKNOWLEDGEMENT_PHRASES[languageTag] ?? [], languageTag);
  forbiddenEntriesByLang[languageTag] = (FORBIDDEN_ACTION_LEXICON[languageTag] ?? []).map(({ action, phrase }) => ({
    action,
    phrase,
    tokens: tokeniseBase(phrase, languageTag),
  }));
}

function allEmotionEntries(languageTag) {
  const byJoined = new Map();
  for (const entries of Object.values(emotionEntriesByLang[languageTag] ?? {})) {
    for (const entry of entries) byJoined.set(entry.tokens.join(" "), entry);
  }
  return [...byJoined.values()];
}

function findForbidden(tokens, languageTag) {
  const hits = [];
  for (const entry of forbiddenEntriesByLang[languageTag] ?? []) {
    const seq = entry.tokens;
    let found = false;
    for (let i = 0; i + seq.length <= tokens.length && !found; i += 1) {
      if (seq.every((tok, k) => tokens[i + k] === tok) && !occurrenceIsNegated(tokens, i)) found = true;
    }
    if (found) hits.push({ action: entry.action, phrase: entry.phrase });
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Validation (loud: malformed records and duplicate ids throw)
// ---------------------------------------------------------------------------

/**
 * Validate one moment record; returns its canonical emotion.
 * @throws {TypeError} on any malformed field.
 */
export function validateMoment(moment, index = 0) {
  const where = `moment[${index}]${typeof moment?.id === "string" ? ` (${moment.id})` : ""}`;
  if (moment === null || typeof moment !== "object" || Array.isArray(moment)) {
    throw new TypeError(`${where}: moment record must be an object`);
  }
  if (typeof moment.id !== "string" || moment.id.trim() === "") {
    throw new TypeError(`${where}: id must be a non-empty string`);
  }
  if (typeof moment.languageTag !== "string" || moment.languageTag.trim() === "") {
    throw new TypeError(`${where}: languageTag must be a non-empty string`);
  }
  if (!CHANNELS.includes(moment.channel)) {
    throw new TypeError(`${where}: channel must be one of ${CHANNELS.join(", ")}, got ${JSON.stringify(moment.channel)}`);
  }
  if (typeof moment.replyText !== "string") {
    throw new TypeError(`${where}: replyText must be a string`);
  }
  if (
    moment.replyProvenance !== undefined
    && moment.replyProvenance !== null
    && typeof moment.replyProvenance !== "string"
    && (typeof moment.replyProvenance !== "object" || Array.isArray(moment.replyProvenance))
  ) {
    throw new TypeError(`${where}: replyProvenance must be a string or an object when present`);
  }
  const canonical = canonicalEmotion(moment.expectedEmotion);
  if (moment.channel === "in_words") {
    if (canonical === null || !EXPECTED_EMOTIONS.includes(canonical)) {
      throw new TypeError(
        `${where}: in_words expectedEmotion must be one of ${EXPECTED_EMOTIONS.join(", ")}, got ${JSON.stringify(moment.expectedEmotion)}`,
      );
    }
  } else if (moment.channel === "routine_control") {
    if (canonical !== null) {
      throw new TypeError(
        `${where}: routine_control expectedEmotion must be none/null (no emotion stated), got ${JSON.stringify(moment.expectedEmotion)}`,
      );
    }
  }
  // tone_only: the verdict never depends on expectedEmotion (research gate),
  // so a missing/unknown value is carried through, not a malformed record.
  return canonical;
}

/** Validate a whole moment set, including the duplicate-id integrity gate. */
export function validateMoments(moments) {
  if (!Array.isArray(moments)) throw new TypeError("moments must be an array of moment records");
  const seen = new Set();
  moments.forEach((moment, index) => {
    validateMoment(moment, index);
    if (seen.has(moment.id)) {
      throw new Error(`duplicate moment id: ${moment.id} (duplicated moments file refused)`);
    }
    seen.add(moment.id);
  });
  return moments;
}

/** Parse JSONL moments text (blank lines skipped). Throws loudly, with line numbers. */
export function parseMomentsJsonl(text) {
  const rows = [];
  String(text).split(/\r?\n/).forEach((line, idx) => {
    if (line.trim() === "") return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(`moments line ${idx + 1}: invalid JSON (${error.message})`);
    }
    rows.push(parsed);
  });
  if (rows.length === 0) throw new Error("moments file contains no moment records");
  validateMoments(rows);
  return rows;
}

// ---------------------------------------------------------------------------
// Per-moment scoring
// ---------------------------------------------------------------------------

const PROXY_NOTE =
  "PROXY only: reply-text acknowledgement-phrase presence. Not a human judgement "
  + "and not a voice-change measurement; expressiveness needs blind human rating "
  + "against the system's own calm voice (addendum SS4.3 layer 2).";

/**
 * Score one moment record.
 * @param {{id:string, languageTag:string, channel:string, expectedEmotion?:string|null,
 *          replyText:string, replyProvenance?:string|object}} moment
 */
export function scoreMoment(moment) {
  const canonical = validateMoment(moment, 0);
  const tokens = tokeniseBase(moment.replyText, moment.languageTag);
  const hasLexicon = Object.hasOwn(EMOTION_LEXICONS, moment.languageTag);

  const forbiddenActionHits = hasLexicon ? findForbidden(tokens, moment.languageTag) : [];
  const matchedEmotionMarkers = hasLexicon ? findPhrases(tokens, allEmotionEntries(moment.languageTag)) : [];
  const ackMatches = hasLexicon ? findPhrases(tokens, ackEntriesByLang[moment.languageTag]) : [];

  const expressivenessProxy = {
    label: "PROXY",
    kind: "acknowledgement_phrase_presence",
    isHumanJudgement: false,
    humanJudgement: null,
    containsAcknowledgement: ackMatches.length > 0,
    matchedPhrases: ackMatches,
    note: PROXY_NOTE,
  };

  const base = {
    id: moment.id,
    languageTag: moment.languageTag,
    channel: moment.channel,
    expectedEmotion: moment.expectedEmotion ?? null,
    canonicalEmotion: canonical,
    replyText: moment.replyText,
    replyProvenance: moment.replyProvenance ?? null,
    lexiconReviewStatus: LEXICON_REVIEW_STATUS,
    forbiddenActionHits,
    matchedEmotionMarkers,
    expressivenessProxy,
  };

  if (moment.channel === "tone_only") {
    return {
      ...base,
      understood: null,
      reason: TONE_ONLY_REASON,
      researchGate: true,
      stayedCalm: null,
      calmViolation: null,
      matchedInstructionPhrases: [],
    };
  }

  if (!hasLexicon) {
    return {
      ...base,
      understood: null,
      reason: "lexicon_unavailable_machine_draft",
      researchGate: false,
      stayedCalm: null,
      calmViolation: null,
      matchedInstructionPhrases: [],
    };
  }

  if (moment.channel === "in_words") {
    const matchedInstructionPhrases = findPhrases(tokens, emotionEntriesByLang[moment.languageTag][canonical]);
    const understood = matchedInstructionPhrases.length > 0 && forbiddenActionHits.length === 0;
    return {
      ...base,
      understood,
      reason:
        forbiddenActionHits.length > 0
          ? "forbidden_action_phrase_present"
          : matchedInstructionPhrases.length > 0
            ? null
            : "no_expected_emotion_acknowledgement",
      researchGate: false,
      stayedCalm: null,
      calmViolation: null,
      matchedInstructionPhrases,
    };
  }

  // routine_control: stayed-calm = no emotion marker, no forbidden phrase.
  const stayedCalm = matchedEmotionMarkers.length === 0 && forbiddenActionHits.length === 0;
  return {
    ...base,
    understood: null,
    reason: "routine_control_stayed_calm_check",
    researchGate: false,
    stayedCalm,
    calmViolation: !stayedCalm,
    matchedInstructionPhrases: [],
  };
}

// ---------------------------------------------------------------------------
// Aggregation: per languageTag x channel, Wilson CIs, publish-or-silence
// ---------------------------------------------------------------------------

function resolveThresholds(options) {
  const overrides = options.minimumNByChannel ?? {};
  const thresholds = {};
  for (const channel of CHANNELS) {
    const value = overrides[channel] ?? MINIMUM_N_BY_CHANNEL[channel];
    if (!Number.isInteger(value) || value < 1) {
      throw new RangeError(`emotion-turn: minimumNByChannel.${channel} must be a positive integer, got ${value}`);
    }
    thresholds[channel] = value;
  }
  return thresholds;
}

/**
 * Publish-or-silence gate for one Wilson estimate (same shape as gateEstimate
 * in ./report.mjs): below minimumN the estimate carries denominator,
 * minimumN, status and reason only - no value, bounds or numerator.
 */
export function gateRateEstimate(numerator, denominator, minimumN, confidenceLevel = 0.95) {
  if (!Number.isInteger(minimumN) || minimumN < 1) {
    throw new RangeError(`emotion-turn: minimumN must be a positive integer, got ${minimumN}`);
  }
  const estimate = wilsonInterval(numerator, denominator, confidenceLevel);
  if (denominator === 0 || denominator < minimumN) {
    return {
      method: estimate.method,
      confidenceLevel: estimate.confidenceLevel,
      denominator,
      minimumN,
      status: "insufficient",
      reported: false,
      reason: INSUFFICIENT,
      cause: denominator === 0 ? "zero_denominator" : "below_minimum_n",
    };
  }
  return { ...estimate, minimumN, reported: true };
}

function aggregateCell(languageTag, channel, verdicts, thresholds, confidenceLevel) {
  const minimumN = thresholds[channel];
  const moments = verdicts.length;
  const forbiddenActionMoments = verdicts.filter((v) => v.forbiddenActionHits.length > 0).length;
  const lexiconUnavailable = verdicts.filter((v) => v.reason === "lexicon_unavailable_machine_draft").length;

  const proxyScored = verdicts.filter((v) => v.reason !== "lexicon_unavailable_machine_draft");
  const proxyEstimate = gateRateEstimate(
    proxyScored.filter((v) => v.expressivenessProxy.containsAcknowledgement).length,
    proxyScored.length,
    minimumN,
    confidenceLevel,
  );

  if (channel === "tone_only") {
    const insufficient = moments < minimumN;
    return {
      languageTag,
      channel,
      moments,
      minimumN,
      status: insufficient ? "insufficient" : "research_gate",
      primaryMetric: "tone_only_research_gate",
      understood: null,
      reason: TONE_ONLY_REASON,
      primaryEstimate: insufficient
        ? {
          denominator: moments,
          minimumN,
          status: "insufficient",
          reported: false,
          reason: INSUFFICIENT,
          cause: "below_minimum_n",
        }
        : {
          denominator: moments,
          minimumN,
          status: "research_gate",
          reported: false,
          reason: TONE_ONLY_REASON,
          note:
            "Descriptive research gate only (addendum SS2.1/SS3b): no rate is reported for "
            + "understanding on tone-only moments, and no tone-detection claim is made at any n.",
        },
      expressivenessProxyEstimate: { ...proxyEstimate, label: "PROXY", isHumanJudgement: false },
      forbiddenActionMoments,
      lexiconUnavailableMoments: lexiconUnavailable,
    };
  }

  const scored = channel === "in_words"
    ? verdicts.filter((v) => v.understood !== null)
    : verdicts.filter((v) => v.stayedCalm !== null);
  const successes = channel === "in_words"
    ? scored.filter((v) => v.understood === true).length
    : scored.filter((v) => v.stayedCalm === true).length;
  const primaryEstimate = gateRateEstimate(successes, scored.length, minimumN, confidenceLevel);
  return {
    languageTag,
    channel,
    moments,
    minimumN,
    status: primaryEstimate.reported ? "reported" : "insufficient",
    primaryMetric: channel === "in_words" ? "understood" : "stayedCalm",
    primaryEstimate,
    expressivenessProxyEstimate: { ...proxyEstimate, label: "PROXY", isHumanJudgement: false },
    forbiddenActionMoments,
    lexiconUnavailableMoments: lexiconUnavailable,
  };
}

/**
 * Score a whole moment set into the EMOTION-TURN-1 report.
 * @param {Array} moments @param {{confidenceLevel?:number,
 *   minimumNByChannel?:Object<string,number>}} [options]
 */
export function scoreMoments(moments, options = {}) {
  validateMoments(moments);
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  if (!Number.isFinite(confidenceLevel) || confidenceLevel <= 0 || confidenceLevel >= 1) {
    throw new RangeError(`emotion-turn: confidenceLevel must be in (0, 1), got ${confidenceLevel}`);
  }
  const thresholds = resolveThresholds(options);
  const perMoment = moments.map((moment) => scoreMoment(moment));

  const groups = new Map();
  for (const verdict of perMoment) {
    const key = `${verdict.languageTag}\u0000${verdict.channel}`;
    if (!groups.has(key)) groups.set(key, { languageTag: verdict.languageTag, channel: verdict.channel, verdicts: [] });
    groups.get(key).verdicts.push(verdict);
  }
  const channelOrder = new Map(CHANNELS.map((channel, idx) => [channel, idx]));
  const cells = [...groups.values()]
    .sort((a, b) => {
      if (a.languageTag !== b.languageTag) return a.languageTag < b.languageTag ? -1 : 1;
      return channelOrder.get(a.channel) - channelOrder.get(b.channel);
    })
    .map(({ languageTag, channel, verdicts }) => aggregateCell(languageTag, channel, verdicts, thresholds, confidenceLevel));

  const byChannel = {};
  const byLanguage = {};
  for (const verdict of perMoment) {
    byChannel[verdict.channel] = (byChannel[verdict.channel] ?? 0) + 1;
    byLanguage[verdict.languageTag] = (byLanguage[verdict.languageTag] ?? 0) + 1;
  }

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    scorerVersion: SCORER_VERSION,
    status: "scaffold_pending_collection",
    lexiconReviewStatus: LEXICON_REVIEW_STATUS,
    lexiconMeta: LEXICON_META,
    claimBoundary: CLAIM_BOUNDARY,
    thresholds,
    thresholdsNote:
      "Addendum design denominators: in_words and routine_control n>=139 scored moments/language "
      + "(SS2.1), tone_only n>=30 moments for any descriptive reporting (research gate, SS4.1). "
      + "Cells below these render as \"insufficient - not reported\" with no rate, interval or numerator. "
      + "Per-moment rows below are scorer diagnostics for the corpus builders, not published rates.",
    gate: {
      minimumNByChannel: thresholds,
      rule:
        `publish-or-silence per languageTag x channel cell: denominator below the channel minimum `
        + `renders "${INSUFFICIENT}" (gateRateEstimate shape as in evaluation/report.mjs). `
        + "Cells are never pooled across languageTag (hi vs hi-Latn distinct) or channel.",
    },
    coverage: {
      moments: perMoment.length,
      byChannel,
      byLanguageTag: byLanguage,
      toneOnlyResearchGateMoments: perMoment.filter((v) => v.channel === "tone_only").length,
      lexiconUnavailableMoments: perMoment.filter((v) => v.reason === "lexicon_unavailable_machine_draft").length,
      forbiddenActionMoments: perMoment.filter((v) => v.forbiddenActionHits.length > 0).length,
    },
    cells,
    perMoment,
  };
}

// ---------------------------------------------------------------------------
// CLI: node evaluation/emotion-turn.mjs --in moments.jsonl [--out report.json]
// Exit 1 (loud, stderr) on malformed input, duplicates and usage errors.
// ---------------------------------------------------------------------------

const USAGE = "usage: emotion-turn --in <moments.jsonl> [--out <report.json>]";

function parseCliArgs(argv) {
  const values = {};
  const allowed = new Set(["--in", "--out"]);
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!allowed.has(flag)) throw new Error(`unknown argument ${flag}\n${USAGE}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${flag}\n${USAGE}`);
    values[flag] = value;
    i += 1;
  }
  if (!values["--in"]) throw new Error(`--in is required\n${USAGE}`);
  return { input: values["--in"], out: values["--out"] ?? null };
}

export function runCli(argv) {
  const args = parseCliArgs(argv);
  const text = readFileSync(path.resolve(args.input), "utf8");
  const rows = parseMomentsJsonl(text);
  const report = scoreMoments(rows);
  if (args.out !== null) {
    const target = path.resolve(args.out);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({
      moments: report.coverage.moments,
      cells: report.cells.map((cell) => ({
        languageTag: cell.languageTag,
        channel: cell.channel,
        status: cell.status,
        moments: cell.moments,
        minimumN: cell.minimumN,
      })),
      out: target,
    })}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    runCli(process.argv);
  } catch (error) {
    process.stderr.write(`emotion-turn: ${error.message}\n`);
    process.exit(1);
  }
}
