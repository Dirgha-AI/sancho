// E6-T6 PR2 — WER/CER scorer for synthetic acted-audio scripts (norm v1).
//
// Scores ASR hypotheses against the PR1 script corpus
// (evaluation/wer-corpus/scripts-{en,hi,hi-latn}.json). Transcription only:
// no clinical claim, audio, provider, or pooled headline is produced here.
// Primary cell = one languageTag file. hi and hi-Latn are never merged; a
// mixed-tag reference document is a hard error, not a pooled average.
//
// Normalisation (norm-v1, frozen for this scorer version):
//   all tags   Unicode NFC; zero-width characters removed (U+200B..U+200F,
//              U+2060, U+FEFF); whitespace collapsed.
//   Latn       en / hi-Latn only: case-fold Latin letters (A-Z and Latin
//   (hi-Latn)  Extended ranges). Devanagari / Tamil / Arabic text is NEVER
//              case-folded, so a Latin drug abbreviation inside a hi
//              hypothesis keeps its case and a case change scores as an error.
//   Latn punct strip Unicode \p{P}, with these token-separator exceptions
//              applied first: em/en dash, hyphen-minus and U+2010/U+2011,
//              solidus "/", degree sign U+00B0 and U+00BA become a space
//              (so "sixty-seven" == "sixty seven", "metformin—sorry" splits,
//              "100.4°" == "100.4"). A "." between two digits is KEPT, so
//              "0.5" / "100.4" stay single decimal tokens; every other "."
//              is stripped ("pain." == "pain"). Apostrophes are stripped
//              without splitting ("don't" -> "dont"); contractions are NOT
//              expanded, so "dont" != "do not" in norm-v1 (documented loss).
//   Deva (hi)  same separator rules, plus Devanagari danda U+0964 and double
//              danda U+0965 are sentence terminators and are stripped with
//              the other \p{P} characters ("।" == "."). Combining marks,
//              virama and nukta are \p{M}, not punctuation, and are preserved.
//   Taml (ta)  same separator rules (no case folding); CER uses grapheme
//   Arab (ar)  clusters, never codepoints. ar tokenisation is Wave-2-deferred
//              in the design; the generic rules above are all that v1 claims.
//
// Number canonicalisation (WER/CER only, never entity/number/negation):
//   The script's corpus `numbers[]` spans define equivalence classes for
//   THAT script: each spokenForm (e.g. "five hundred", "zero point five",
//   "पाँच सौ", "paanch sau") is equivalent to the digit form of its value
//   ("500", "0.5"). Both reference and hypothesis token streams are rewritten
//   through the same table to a single token `num:<value>`, and any remaining
//   bare numeric token (ASCII or Devanagari digits, optional decimal) is also
//   rewritten to `num:<value>`. Repeated spokenForms are assigned corpus
//   values in numbers[] order (queue semantics, left to right). The canonical
//   WER/CER stream additionally folds documented unit spelling variants
//   (UNIT_ALIASES: milligrams/milligram/मिलीग्राम -> mg, daily/baar/बार ->
//   times_daily, etc.) on BOTH sides, so "500 mg" and "five hundred
//   milligrams" are the same canonical stream. Value equivalence itself is
//   unit-blind in WER (a documented v1 limitation); exact unit agreement is
//   scored separately on the raw stream in number scoring, so a wrong unit
//   token there ("ml") is still caught even though mg/milligrams fold.
//   Entity, number and negation scoring always run on the base-normalised
//   (number-canonicalisation OFF) hypothesis so canonicalisation can never
//   hide a dose error: hyp "5" against ref 0.5 becomes num:5 != num:0.5 in
//   WER and a flagged decimal shift in number scoring.
//
// Metrics:
//   WER = (S+D+I)/N_ref and CER analogue, micro-aggregated per file/cell
//   from a deterministic Levenshtein alignment (backtrack prefers match,
//   then substitution, then deletion, then insertion). CER aligns grapheme
//   clusters (Intl.Segmenter, codepoint fallback) of the canonical token
//   stream joined by single spaces; spaces count as graphemes.
//   Binomial rates (entity preservation, number preservation, negation
//   accuracy/flips, code-switch span error, abstention) carry Wilson 95%
//   intervals via evaluation/ci.mjs (T1). WER itself is not binomial and
//   gets no Wilson interval; instead per-item S/D/I/N counts plus
//   speaker-cluster bootstrap inputs are returned, and a seeded percentile
//   cluster bootstrap over speakers is computed when enabled.
//   Missing/empty/error hypotheses are ABSTENTIONS: counted before any WER,
//   excluded from every answered denominator, and their entity/number/
//   negation/code-switch opportunities are reported, never silently dropped
//   and never scored as 0% or 100% error.
//
// Hypothesis file (JSONL, one object per non-blank line):
//   {"id":"en-wer-002","transcript":"I do not have chest pain."}
//   Required: id (must match a reference script id), transcript (string;
//   alias keys "hypothesis"/"text" accepted). Optional: speakerId (falls
//   back to script speakerSlot; the cluster-bootstrap unit), status in
//   answered|empty|error|timeout|unavailable|truncated (non-answered, and
//   an empty transcript, are abstentions). Duplicate ids, unknown ids,
//   out-of-reference-order ids, malformed JSON lines and non-string
//   transcripts throw loudly — a shifted hypothesis file must fail, not score.
//
// CLI: node evaluation/wer/score.mjs score --ref scripts-en.json \
//        --hyp transcripts.jsonl [--out report.json] [--bootstrap N] [--seed N]
//      Exit 0 ok; 1 integrity/input error; 2 usage error. With --out the
//      full report is written there and a one-line JSON summary goes to
//      stdout; without --out the full JSON report goes to stdout.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { wilsonInterval } from "../ci.mjs";

export const SCORER_VERSION = "wer-scorer-v1";
export const NORM_VERSION = "wer-norm-v1";
export const REPORT_SCHEMA_VERSION = "WER-SCORER-1";

/** @typedef {{spokenForm:string, value:number, unit:string, decimal:boolean}} RefNumber */
/** @typedef {{type:string, text:string, canonical:string}} RefEntity */
/** @typedef {{text:string, language:string}} CodeSwitchSpan */
/**
 * @typedef {Object} RefScript
 * @property {string} id
 * @property {string} languageTag
 * @property {string} [speakerSlot]
 * @property {string} text
 * @property {RefEntity[]} [entities]
 * @property {RefNumber[]} [numbers]
 * @property {boolean} [negationFlag]
 * @property {string|null} [negationCue]
 * @property {string|null} [negationScope]
 * @property {CodeSwitchSpan[]} [codeSwitchSpans]
 */
/**
 * @typedef {Object} HypRow
 * @property {string} id
 * @property {string} [transcript]
 * @property {string} [hypothesis]
 * @property {string} [text]
 * @property {string} [speakerId]
 * @property {string} [status]
 */
/**
 * @typedef {Object} ScoreOptions
 * @property {boolean} [canonicaliseNumbers] default true (WER/CER stream only)
 * @property {number} [bootstrapResamples] default 10000; 0 disables the CI
 * @property {number} [seed] default 20261212 (deterministic bootstrap)
 * @property {number} [confidenceLevel] default 0.95 (Wilson intervals)
 */
/**
 * @typedef {Object} RefDocument
 * @property {string} [schemaVersion]
 * @property {string} languageTag
 * @property {string} [scriptBankVersion]
 * @property {boolean} [synthetic]
 * @property {string} [status]
 * @property {RefScript[]} scripts
 */

export const SCRIPT_BY_TAG = { en: "Latn", "hi-Latn": "Latn", hi: "Deva", ta: "Taml", ar: "Arab" };

/** Documented per-script normalisation rules (norm-v1). */
export const NORMALISATION_RULES = [
  {
    script: "Latn",
    languageTags: ["en", "hi-Latn"],
    caseFoldLatinOnly: true,
    tokenSeparators: ["em/en dash", "hyphen-minus U+002D", "hyphen U+2010/U+2011", "solidus /", "degree sign U+00B0/U+00BA"],
    punctuationStripped: "all Unicode \\p{P} except an intra-digit decimal point (kept); apostrophe stripped without splitting, contractions not expanded",
  },
  {
    script: "Deva",
    languageTags: ["hi"],
    caseFoldLatinOnly: false,
    tokenSeparators: ["em/en dash", "hyphen-minus U+002D", "solidus /", "degree sign"],
    punctuationStripped: "all Unicode \\p{P} incl. Devanagari danda U+0964 and double danda U+0965 as sentence terminators; combining marks/virama/nukta preserved",
  },
  {
    script: "Taml",
    languageTags: ["ta"],
    caseFoldLatinOnly: false,
    tokenSeparators: ["em/en dash", "hyphen-minus U+002D", "solidus /"],
    punctuationStripped: "all Unicode \\p{P} except intra-digit decimal point; CER on grapheme clusters",
  },
  {
    script: "Arab",
    languageTags: ["ar"],
    caseFoldLatinOnly: false,
    tokenSeparators: ["em/en dash", "hyphen-minus"],
    punctuationStripped: "generic \\p{P} stripping only; tokenisation deferred to Wave 2 per design",
  },
];

/** Canonical unit -> single-token spoken aliases recognised by number scoring (v1). */
export const UNIT_ALIASES = {
  mg: ["mg", "milligram", "milligrams", "milligramme", "milligrammes", "मिलीग्राम"],
  days: ["day", "days", "din", "दिन"],
  months: ["month", "months", "mahina", "mahine", "महीना", "महीने"],
  years: ["year", "years", "saal", "साल"],
  degrees: ["degree", "degrees", "डिग्री"],
  mmhg: ["mmhg"],
  times_daily: ["daily", "baar", "बार", "times", "time"],
};

const UNIT_ALIAS_TO_CANONICAL = new Map(
  Object.entries(UNIT_ALIASES).flatMap(([canonical, aliases]) => aliases.map((a) => [a, canonical])),
);

export const HYPOTHESIS_FORMAT = {
  format: "JSONL, one JSON object per non-blank line",
  required: ["id", "transcript"],
  aliases: { hypothesis: "transcript", text: "transcript" },
  optional: ["speakerId", "status"],
  statusValues: ["answered", "empty", "error", "timeout", "unavailable", "truncated"],
  integrity: "duplicate id, unknown id, out-of-order id, malformed line, non-string transcript all throw",
};

export function scriptOf(languageTag) {
  return SCRIPT_BY_TAG[languageTag] ?? "Latn";
}

function casefoldLatin(text) {
  return text.replace(/[A-Z\u00C0-\u00D6\u00D8-\u00DE\u0100-\u024F\u1E00-\u1EFF]/g, (ch) => ch.toLowerCase());
}

/**
 * Base normalisation (norm-v1 WITHOUT number canonicalisation).
 * @param {string} text @param {string} [languageTag] @returns {string}
 */
export function normaliseText(text, languageTag) {
  let s = String(text ?? "").normalize("NFC");
  s = s.replace(/[\u200B-\u200F\u2060\uFEFF]/g, "");
  if (scriptOf(languageTag) === "Latn") s = casefoldLatin(s);
  s = s.replace(/[\u2014\u2013\u2010\u2011\u2212\u00B0\u00BA]/g, " ");
  s = s.replace(/-/g, " ");
  s = s.replace(/\//g, " ");
  const chars = [...s];
  let out = "";
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (/\p{P}/u.test(ch)) {
      const prev = chars[i - 1] ?? "";
      const next = chars[i + 1] ?? "";
      const digit = /[\d\u0966-\u096F\u0660-\u0669]/;
      if (ch === "." && digit.test(prev) && digit.test(next)) out += ch;
    } else {
      out += ch;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

/** @returns {string[]} base-normalised tokens */
export function tokeniseBase(text, languageTag) {
  const normalized = normaliseText(text, languageTag);
  return normalized === "" ? [] : normalized.split(" ");
}

/** Fold Devanagari / Arabic-Indic digits to ASCII; parse a pure numeric token. */
export function parseNumericToken(token) {
  const folded = String(token)
    .replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  return /^\d+(?:\.\d+)?$/.test(folded) ? Number(folded) : null;
}

function formatNumberValue(value) {
  return String(value);
}

/**
 * Rewrite tokens through this script's numbers[] equivalence classes:
 * spokenForm sequences and bare numeric tokens both become `num:<value>`.
 * @returns {string[]}
 */
export function canonicaliseNumberTokens(tokens, numbers) {
  const groups = new Map();
  for (const entry of numbers ?? []) {
    if (typeof entry?.spokenForm !== "string" || entry.spokenForm.trim() === "" || typeof entry.value !== "number" || !Number.isFinite(entry.value)) {
      throw new TypeError(`canonicaliseNumberTokens: invalid numbers entry ${JSON.stringify(entry)}`);
    }
    const seq = tokeniseBase(entry.spokenForm, undefined);
    // spokenForm in the corpus is already lowercase-script text; re-tokenising
    // without a tag only folds Latin case, which matches base tokenisation
    // for en/hi-Latn and is a no-op for Devanagari. Callers pass tokens that
    // were base-tokenised with the script tag, whose Latin tokens are folded.
    if (seq.length === 0) continue;
    const key = seq.join(" ");
    if (!groups.has(key)) groups.set(key, { seq, values: [] });
    groups.get(key).values.push(entry.value);
  }
  const ordered = [...groups.values()].sort((a, b) => {
    if (b.seq.length !== a.seq.length) return b.seq.length - a.seq.length;
    const ka = a.seq.join(" ");
    const kb = b.seq.join(" ");
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  let result = [...tokens];
  for (const group of ordered) {
    let occurrence = 0;
    let i = 0;
    const next = [];
    while (i < result.length) {
      const matches = group.seq.every((tok, k) => result[i + k] === tok);
      if (matches && occurrence < group.values.length) {
        next.push(`num:${formatNumberValue(group.values[occurrence])}`);
        occurrence += 1;
        i += group.seq.length;
      } else {
        if (matches) occurrence += 1;
        next.push(result[i]);
        i += 1;
      }
    }
    result = next;
  }
  return result.map((tok) => {
    if (tok.startsWith("num:")) return tok;
    const value = parseNumericToken(tok);
    return value === null ? tok : `num:${formatNumberValue(value)}`;
  });
}

/**
 * Canonical WER/CER token stream for one text under one script's numbers[]:
 * number equivalence classes plus documented unit-variant folding.
 * @returns {string[]}
 */
export function canonicalTokens(text, languageTag, numbers) {
  return unitCanonicalTokens(canonicaliseNumberTokens(tokeniseBase(text, languageTag), numbers ?? []));
}

/** Grapheme clusters of a string (Intl.Segmenter; codepoint fallback). */
export function graphemes(text, languageTag) {
  const str = String(text);
  try {
    const segmenter = new Intl.Segmenter(languageTag ?? undefined, { granularity: "grapheme" });
    return [...segmenter.segment(str)].map((part) => part.segment);
  } catch {
    return [...str];
  }
}

/**
 * Deterministic Levenshtein alignment over token arrays.
 * Backtrack preference: match > substitution > deletion > insertion.
 */
export function alignSequences(refTokens, hypTokens) {
  const n = refTokens.length;
  const m = hypTokens.length;
  const d = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 0; i <= n; i += 1) d[i][0] = i;
  for (let j = 0; j <= m; j += 1) d[0][j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const cost = refTokens[i - 1] === hypTokens[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
    }
  }
  const ops = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && refTokens[i - 1] === hypTokens[j - 1] && d[i][j] === d[i - 1][j - 1]) {
      ops.push({ type: "match", refToken: refTokens[i - 1], hypToken: hypTokens[j - 1], refIndex: i - 1, hypIndex: j - 1 });
      i -= 1; j -= 1;
    } else if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + 1) {
      ops.push({ type: "substitution", refToken: refTokens[i - 1], hypToken: hypTokens[j - 1], refIndex: i - 1, hypIndex: j - 1 });
      i -= 1; j -= 1;
    } else if (i > 0 && d[i][j] === d[i - 1][j] + 1) {
      ops.push({ type: "deletion", refToken: refTokens[i - 1], hypToken: null, refIndex: i - 1, hypIndex: null });
      i -= 1;
    } else {
      ops.push({ type: "insertion", refToken: null, hypToken: hypTokens[j - 1], refIndex: null, hypIndex: j - 1 });
      j -= 1;
    }
  }
  ops.reverse();
  const substitutions = ops.filter((op) => op.type === "substitution").length;
  const deletions = ops.filter((op) => op.type === "deletion").length;
  const insertions = ops.filter((op) => op.type === "insertion").length;
  return {
    substitutions,
    deletions,
    insertions,
    matches: ops.filter((op) => op.type === "match").length,
    errors: substitutions + deletions + insertions,
    distance: d[n][m],
    refCount: n,
    hypCount: m,
    ops,
  };
}

function findSubsequence(haystack, needle, { startAt = 0, used = null } = {}) {
  if (needle.length === 0) return -1;
  for (let i = startAt; i + needle.length <= haystack.length; i += 1) {
    let ok = true;
    for (let k = 0; k < needle.length; k += 1) {
      if (haystack[i + k] !== needle[k] || (used !== null && used.has(i + k))) { ok = false; break; }
    }
    if (ok) return i;
  }
  return -1;
}

function containsSubsequence(haystack, needle) {
  return findSubsequence(haystack, needle) !== -1;
}

const EN_NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const HI_LATN_NUMBER_WORDS = {
  zero: 0, ek: 1, do: 2, teen: 3, chaar: 4, paanch: 5, chhah: 6, saat: 7, aath: 8, nau: 9,
  das: 10, bees: 20, assi: 80,
};

function parseSpokenWithMap(tokens, words, hundredWord) {
  if (tokens.length === 0) return null;
  const pointAt = tokens.indexOf("point");
  const intTokens = pointAt === -1 ? tokens : tokens.slice(0, pointAt);
  const fracTokens = pointAt === -1 ? [] : tokens.slice(pointAt + 1);
  if (fracTokens.length === 0 && pointAt !== -1) return null;
  let total = 0;
  let current = 0;
  let saw = false;
  for (const tok of intTokens) {
    if (tok === "and") continue;
    saw = true;
    if (tok === hundredWord) {
      current = (current === 0 ? 1 : current) * 100;
    } else if (tok === "thousand") {
      total += (current === 0 ? 1 : current) * 1000;
      current = 0;
    } else if (Object.hasOwn(words, tok)) {
      current += words[tok];
    } else {
      return null;
    }
  }
  if (!saw && fracTokens.length === 0) return null;
  let value = total + current;
  if (fracTokens.length > 0) {
    let digits = "";
    for (const tok of fracTokens) {
      if (Object.hasOwn(words, tok) && words[tok] < 10) digits += String(words[tok]);
      else if (/^\d$/.test(tok)) digits += tok;
      else return null;
    }
    value += Number(`0.${digits}`);
  }
  return value;
}

/**
 * Parse a token sequence as a number: single numeric token, then the frozen
 * corpus dictionary (spokenForm -> value from the reference file), then the
 * documented v1 fallback word tables (en; hi-Latn common words). Devanagari
 * relies on the corpus dictionary and digit tokens in v1.
 */
export function parseNumberSequence(tokens, context = {}) {
  if (!tokens || tokens.length === 0) return null;
  if (tokens.length === 1) {
    const numeric = parseNumericToken(tokens[0]);
    if (numeric !== null) return numeric;
  }
  const fromDict = context.dictionary?.get(tokens.join(" "));
  if (fromDict !== undefined) return fromDict;
  const tag = context.languageTag;
  if (tag === "hi-Latn") {
    const hiLatn = parseSpokenWithMap(tokens, HI_LATN_NUMBER_WORDS, "sau");
    if (hiLatn !== null) return hiLatn;
  }
  if (tag === undefined || tag === "en" || tag === "hi-Latn") {
    return parseSpokenWithMap(tokens, EN_NUMBER_WORDS, "hundred");
  }
  return null;
}

function unitCanonicalTokens(tokens) {
  return tokens.map((tok) => UNIT_ALIAS_TO_CANONICAL.get(tok) ?? tok);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Speaker-cluster bootstrap percentile CI for a micro rate.
 * samples: [{speakerId, errors, ref}] for answered items. Deterministic
 * for a given seed. Resamples speaker clusters with replacement.
 */
export function clusterBootstrapRate(samples, { resamples = 10000, seed = 20261212 } = {}) {
  const clusters = new Map();
  for (const sample of samples) {
    if (!clusters.has(sample.speakerId)) clusters.set(sample.speakerId, []);
    clusters.get(sample.speakerId).push(sample);
  }
  const clusterIds = [...clusters.keys()];
  const totalErrors = samples.reduce((sum, s) => sum + s.errors, 0);
  const totalRef = samples.reduce((sum, s) => sum + s.ref, 0);
  const value = totalRef === 0 ? null : totalErrors / totalRef;
  if (resamples === 0) {
    return { method: "speaker_cluster_bootstrap_percentile", status: "not_available", reason: "disabled_by_options", resamples: 0, seed, clusters: clusterIds.length, value, lower: null, upper: null };
  }
  if (clusterIds.length < 2) {
    return { method: "speaker_cluster_bootstrap_percentile", status: "not_available", reason: "fewer_than_2_speaker_clusters", resamples, seed, clusters: clusterIds.length, value, lower: null, upper: null };
  }
  if (totalRef === 0) {
    return { method: "speaker_cluster_bootstrap_percentile", status: "not_available", reason: "zero_denominator", resamples, seed, clusters: clusterIds.length, value: null, lower: null, upper: null };
  }
  const rng = mulberry32(seed);
  const rates = [];
  for (let r = 0; r < resamples; r += 1) {
    let errors = 0;
    let ref = 0;
    for (let c = 0; c < clusterIds.length; c += 1) {
      const picked = clusters.get(clusterIds[Math.floor(rng() * clusterIds.length)]);
      for (const sample of picked) { errors += sample.errors; ref += sample.ref; }
    }
    if (ref > 0) rates.push(errors / ref);
  }
  rates.sort((a, b) => a - b);
  const nearestRank = (q) => rates[Math.min(rates.length - 1, Math.max(0, Math.ceil(q * rates.length) - 1))];
  return {
    method: "speaker_cluster_bootstrap_percentile",
    status: "available",
    resamples,
    seed,
    clusters: clusterIds.length,
    value,
    lower: nearestRank(0.025),
    upper: nearestRank(0.975),
  };
}

function cueAlternatives(cue, languageTag) {
  if (typeof cue !== "string" || cue.trim() === "") return [];
  return cue.split("/").map((part) => tokeniseBase(part.trim(), languageTag)).filter((seq) => seq.length > 0);
}

function buildContext(scripts, languageTag) {
  const dictionary = new Map();
  let dictionaryConflicts = 0;
  const negationLexicon = new Map();
  for (const script of scripts) {
    for (const entry of script.numbers ?? []) {
      const key = tokeniseBase(entry.spokenForm, languageTag).join(" ");
      if (key === "") continue;
      if (dictionary.has(key) && dictionary.get(key) !== entry.value) dictionaryConflicts += 1;
      else if (!dictionary.has(key)) dictionary.set(key, entry.value);
    }
    for (const seq of cueAlternatives(script.negationCue, languageTag)) {
      negationLexicon.set(seq.join(" "), seq);
    }
  }
  return { dictionary, dictionaryConflicts, negationLexicon, languageTag };
}

const approxEqual = (a, b) => Math.abs(a - b) < 1e-9;
const isDecimalShift = (expected, actual) => expected > 0 && actual !== null && (approxEqual(actual, expected * 10) || approxEqual(actual, expected / 10));

function hypValueAtRefSpan({ refSpanStart, refSpanLength, refLength, rawAlignment, hypBaseTokens, context }) {
  const collected = [];
  let firstHypIndex = null;
  for (const op of rawAlignment.ops) {
    if (op.refIndex !== null && op.refIndex >= refSpanStart && op.refIndex < refSpanStart + refSpanLength && op.hypToken !== null) {
      collected.push(op.hypToken);
      if (firstHypIndex === null) firstHypIndex = op.hypIndex;
    }
  }
  const parsed = parseNumberSequence(collected, context);
  if (parsed !== null) return parsed;
  // Window fallback: first hyp token at/after the span's aligned position,
  // scanning at most span-length+2 tokens for a parseable number.
  let scanStart = firstHypIndex;
  if (scanStart === null) {
    const atOrAfter = rawAlignment.ops.find((op) => op.refIndex !== null && op.refIndex >= refSpanStart && op.hypIndex !== null);
    scanStart = atOrAfter ? atOrAfter.hypIndex : Math.min(refSpanStart, hypBaseTokens.length);
  }
  const scanEnd = Math.min(hypBaseTokens.length, scanStart + refSpanLength + 2);
  for (let s = scanStart; s < scanEnd; s += 1) {
    const single = parseNumericToken(hypBaseTokens[s]);
    if (single !== null) return single;
    for (let len = Math.min(4, scanEnd - s); len >= 2; len -= 1) {
      const value = parseNumberSequence(hypBaseTokens.slice(s, s + len), context);
      if (value !== null) return value;
    }
  }
  void refLength;
  return null;
}

function transcriptOf(row) {
  if (row === null || row === undefined) return undefined;
  return row.transcript ?? row.hypothesis ?? row.text;
}

function abstentionReasonFor(row, hypBaseTokens) {
  if (row === null || row === undefined) return "missing_hypothesis";
  const status = typeof row.status === "string" ? row.status.trim().toLowerCase() : "";
  if (status !== "" && status !== "answered") return status;
  const transcript = transcriptOf(row);
  if (transcript === undefined || transcript === null) return "missing_transcript_field";
  if (hypBaseTokens.length === 0) return "empty_transcript";
  return null;
}

function scoreEntities({ script, languageTag, refBaseTokens, hypBaseTokens, rawAlignment, numbers }) {
  const results = [];
  const refIndexToOp = new Map(rawAlignment.ops.filter((op) => op.refIndex !== null).map((op) => [op.refIndex, op]));
  for (const entity of script.entities ?? []) {
    const entitySeq = tokeniseBase(entity.text, languageTag);
    const exactText = entitySeq.length > 0 && containsSubsequence(hypBaseTokens, entitySeq);
    let exactCanonical = false;
    const canonical = typeof entity.canonical === "string" ? entity.canonical : "";
    const canonicalHasDigit = /\d/.test(canonical);
    const canonicalHasLatin = /[A-Za-z]/.test(canonical);
    const canonicalHasDeva = /[\u0900-\u097F]/.test(canonical);
    const canonicalScriptMatches = languageTag === "hi" ? canonicalHasDeva && !canonicalHasLatin : canonicalHasLatin && !canonicalHasDeva;
    if (!exactText && entity.type === "drug" && canonicalHasDigit && canonicalScriptMatches) {
      const canonTokens = unitCanonicalTokens(canonicaliseNumberTokens(tokeniseBase(canonical, languageTag), numbers));
      const hypTokens = unitCanonicalTokens(canonicaliseNumberTokens(hypBaseTokens, numbers));
      exactCanonical = canonTokens.length > 0 && containsSubsequence(hypTokens, canonTokens);
    }
    let category;
    if (exactText || exactCanonical) {
      category = "exact";
    } else {
      let near = false;
      const entityJoined = entitySeq.join("");
      if (entityJoined !== "" && hypBaseTokens.length >= entitySeq.length) {
        for (let start = 0; start + entitySeq.length <= hypBaseTokens.length && !near; start += 1) {
          const windowJoined = hypBaseTokens.slice(start, start + entitySeq.length).join("");
          if (alignSequences(graphemes(entityJoined, languageTag), graphemes(windowJoined, languageTag)).distance === 1) near = true;
        }
      }
      if (near) {
        category = "near_1edit";
      } else {
        const refSpanStart = findSubsequence(refBaseTokens, entitySeq);
        if (refSpanStart === -1) {
          category = "substituted";
        } else {
          const spanOps = entitySeq.map((_, k) => refIndexToOp.get(refSpanStart + k)).filter(Boolean);
          category = spanOps.length > 0 && spanOps.every((op) => op.type === "deletion") ? "deleted" : "substituted";
        }
      }
    }
    results.push({
      type: entity.type,
      text: entity.text,
      canonical: entity.canonical ?? null,
      exact: category === "exact",
      category,
      matchedForm: exactText ? "text" : exactCanonical ? "canonical_digit_form" : null,
    });
  }
  return results;
}

function scoreNumbers({ script, languageTag, refBaseTokens, hypBaseTokens, rawAlignment, context }) {
  const results = [];
  const usedHyp = new Set();
  const allocatedRefRanges = [];
  for (const entry of script.numbers ?? []) {
    const seq = tokeniseBase(entry.spokenForm, languageTag);
    // Locate this occurrence in the reference without reusing a prior span.
    let refSpanStart = -1;
    for (let s = findSubsequence(refBaseTokens, seq); s !== -1; s = findSubsequence(refBaseTokens, seq, { startAt: s + 1 })) {
      const overlaps = allocatedRefRanges.some(([a, b]) => s < b && a < s + seq.length);
      if (!overlaps) { refSpanStart = s; break; }
    }
    if (refSpanStart !== -1) allocatedRefRanges.push([refSpanStart, refSpanStart + seq.length]);

    let matchedForm = null;
    let hypSpanEnd = null;
    const spokenAt = findSubsequence(hypBaseTokens, seq, { used: usedHyp });
    if (spokenAt !== -1) {
      for (let k = 0; k < seq.length; k += 1) usedHyp.add(spokenAt + k);
      matchedForm = "spoken";
      hypSpanEnd = spokenAt + seq.length;
    } else {
      for (let idx = 0; idx < hypBaseTokens.length; idx += 1) {
        if (usedHyp.has(idx)) continue;
        const value = parseNumericToken(hypBaseTokens[idx]);
        if (value !== null && approxEqual(value, entry.value)) {
          usedHyp.add(idx);
          matchedForm = "digit";
          hypSpanEnd = idx + 1;
          break;
        }
      }
    }

    const aliasSet = new Set((UNIT_ALIASES[entry.unit] ?? [String(entry.unit).toLowerCase()]).map((a) => normaliseText(a, languageTag)));
    let unitApplicable = false;
    if (refSpanStart !== -1) {
      const refNext = refBaseTokens[refSpanStart + seq.length];
      unitApplicable = refNext !== undefined && aliasSet.has(refNext);
    }
    let unitHit = null;
    if (unitApplicable && hypSpanEnd !== null) {
      const hypNext = hypBaseTokens[hypSpanEnd];
      unitHit = hypNext !== undefined && aliasSet.has(hypNext);
    }

    let hypValue = null;
    let category;
    if (matchedForm !== null) {
      hypValue = entry.value;
      category = "correct";
    } else {
      hypValue = refSpanStart === -1 ? null : hypValueAtRefSpan({
        refSpanStart, refSpanLength: seq.length, refLength: refBaseTokens.length,
        rawAlignment, hypBaseTokens, context,
      });
      if (isDecimalShift(entry.value, hypValue)) category = "decimal_shift";
      else if (hypValue !== null) category = "wrong_value";
      else category = "missing";
    }
    const decimalShift = category === "decimal_shift";
    results.push({
      spokenForm: entry.spokenForm,
      value: entry.value,
      unit: entry.unit,
      decimal: entry.decimal === true,
      category,
      matchedForm,
      hypValue,
      decimalShift,
      critical: decimalShift && entry.decimal === true,
      unitApplicable,
      unitHit,
      valueAndUnitCorrect: category === "correct" && unitApplicable && unitHit === true,
    });
  }
  return results;
}

function scoreNegation({ script, languageTag, refBaseTokens, hypBaseTokens, context }) {
  if (script.negationFlag !== true && script.negationFlag !== false) return null;
  if (script.negationFlag === true) {
    const alternatives = cueAlternatives(script.negationCue, languageTag);
    const inRef = alternatives.filter((seq) => containsSubsequence(refBaseTokens, seq));
    const effective = inRef.length > 0 ? inRef : alternatives;
    const correct = effective.length > 0 && effective.every((seq) => containsSubsequence(hypBaseTokens, seq));
    return {
      applicable: true,
      direction: "negated",
      cue: script.negationCue ?? null,
      cueInReference: inRef.length > 0,
      correct,
      flip: correct ? null : "neg_to_affirm",
    };
  }
  const spurious = [...context.negationLexicon.values()].filter((seq) => containsSubsequence(hypBaseTokens, seq));
  return {
    applicable: true,
    direction: "affirmed",
    cue: null,
    lexiconSize: context.negationLexicon.size,
    correct: spurious.length === 0,
    flip: spurious.length === 0 ? null : "affirm_to_neg",
  };
}

function scoreCodeSwitch({ script, languageTag, hypBaseTokens }) {
  return (script.codeSwitchSpans ?? []).map((span) => {
    const seq = tokeniseBase(span.text, languageTag);
    const error = seq.length === 0 || !containsSubsequence(hypBaseTokens, seq);
    return { text: span.text, language: span.language ?? null, error };
  });
}

function scriptMismatchOf(transcript, languageTag) {
  const hasLatin = /[A-Za-z]/.test(transcript);
  const hasDeva = /[\u0900-\u097F]/.test(transcript);
  if (languageTag === "hi") return hasLatin;
  if (languageTag === "en" || languageTag === "hi-Latn") return hasDeva;
  return false;
}

/**
 * Score one script against one hypothesis row (or null = abstention).
 * @param {RefScript} script @param {HypRow|null} row @param {ScoreOptions} [options]
 * Internal context (corpus dictionary / negation lexicon) is built from the
 * single script unless options._context is supplied by scoreCorpus.
 */
export function scoreItem(script, row, options = {}) {
  if (script === null || typeof script !== "object" || typeof script.id !== "string" || typeof script.text !== "string") {
    throw new TypeError("scoreItem: script must be an object with string id and text");
  }
  const languageTag = script.languageTag ?? options.languageTag;
  if (typeof languageTag !== "string" || languageTag === "") {
    throw new TypeError(`scoreItem ${script.id}: languageTag is required`);
  }
  const transcript = transcriptOf(row);
  if (row !== null && row !== undefined && transcript !== undefined && transcript !== null && typeof transcript !== "string") {
    throw new TypeError(`scoreItem ${script.id}: transcript must be a string`);
  }
  const speakerId = row?.speakerId ?? row?.speaker ?? script.speakerSlot ?? null;
  const refBaseTokens = tokeniseBase(script.text, languageTag);
  const hypBaseTokens = typeof transcript === "string" ? tokeniseBase(transcript, languageTag) : [];
  const reason = abstentionReasonFor(row, hypBaseTokens);
  const base = {
    id: script.id,
    languageTag,
    speakerId,
    speakerSlot: script.speakerSlot ?? null,
    status: reason === null ? "answered" : "abstained",
    abstentionReason: reason,
  };
  if (reason !== null) {
    return {
      ...base,
      wer: null,
      cer: null,
      entities: [],
      numbers: [],
      negation: null,
      codeSwitch: [],
      scriptMismatch: false,
      opportunitiesAbstained: {
        entities: (script.entities ?? []).length,
        numbers: (script.numbers ?? []).length,
        negation: script.negationFlag === true || script.negationFlag === false ? 1 : 0,
        codeSwitchSpans: (script.codeSwitchSpans ?? []).length,
      },
    };
  }

  const context = options._context ?? buildContext([script], languageTag);
  const rawAlignment = alignSequences(refBaseTokens, hypBaseTokens);

  const canonicalise = options.canonicaliseNumbers !== false;
  const refCanonical = canonicalise ? unitCanonicalTokens(canonicaliseNumberTokens(refBaseTokens, script.numbers ?? [])) : refBaseTokens;
  const hypCanonical = canonicalise ? unitCanonicalTokens(canonicaliseNumberTokens(hypBaseTokens, script.numbers ?? [])) : hypBaseTokens;
  const wordAlignment = canonicalise ? alignSequences(refCanonical, hypCanonical) : rawAlignment;
  const wer = {
    substitutions: wordAlignment.substitutions,
    deletions: wordAlignment.deletions,
    insertions: wordAlignment.insertions,
    errors: wordAlignment.errors,
    refWords: wordAlignment.refCount,
    hypWords: wordAlignment.hypCount,
    rate: wordAlignment.refCount === 0 ? null : wordAlignment.errors / wordAlignment.refCount,
  };

  const refGraphemes = graphemes(refCanonical.join(" "), languageTag);
  const hypGraphemes = graphemes(hypCanonical.join(" "), languageTag);
  const charAlignment = alignSequences(refGraphemes, hypGraphemes);
  const cer = {
    substitutions: charAlignment.substitutions,
    deletions: charAlignment.deletions,
    insertions: charAlignment.insertions,
    errors: charAlignment.errors,
    refGraphemes: charAlignment.refCount,
    hypGraphemes: charAlignment.hypCount,
    rate: charAlignment.refCount === 0 ? null : charAlignment.errors / charAlignment.refCount,
  };

  return {
    ...base,
    transcript: transcript ?? null,
    wer,
    cer,
    entities: scoreEntities({ script, languageTag, refBaseTokens, hypBaseTokens, rawAlignment, numbers: script.numbers ?? [] }),
    numbers: scoreNumbers({ script, languageTag, refBaseTokens, hypBaseTokens, rawAlignment, context }),
    negation: scoreNegation({ script, languageTag, refBaseTokens, hypBaseTokens, context }),
    codeSwitch: scoreCodeSwitch({ script, languageTag, hypBaseTokens }),
    scriptMismatch: scriptMismatchOf(transcript ?? "", languageTag),
    opportunitiesAbstained: { entities: 0, numbers: 0, negation: 0, codeSwitchSpans: 0 },
  };
}

function validateRefDocument(refDoc) {
  if (refDoc === null || typeof refDoc !== "object" || Array.isArray(refDoc)) {
    throw new TypeError("reference document must be an object");
  }
  if (!Array.isArray(refDoc.scripts) || refDoc.scripts.length === 0) {
    throw new TypeError("reference document must contain a non-empty scripts array");
  }
  const tags = new Set();
  const seenIds = new Set();
  for (const script of refDoc.scripts) {
    if (script === null || typeof script !== "object" || typeof script.id !== "string" || typeof script.text !== "string" || script.text.trim() === "") {
      throw new TypeError(`invalid reference script ${JSON.stringify(script?.id ?? null)}: string id and non-empty text required`);
    }
    const tag = script.languageTag ?? refDoc.languageTag;
    if (typeof tag !== "string" || tag === "") throw new TypeError(`reference script ${script.id}: languageTag required`);
    tags.add(tag);
    if (seenIds.has(script.id)) throw new Error(`duplicate reference script id: ${script.id}`);
    seenIds.add(script.id);
  }
  if (tags.size > 1) {
    throw new Error(`mixed languageTag in reference (${[...tags].join(", ")}): per-script cells are never pooled`);
  }
  const [languageTag] = tags;
  if (refDoc.languageTag !== undefined && refDoc.languageTag !== languageTag) {
    throw new Error(`reference languageTag ${refDoc.languageTag} disagrees with scripts (${languageTag}): never pooled`);
  }
  return languageTag;
}

/**
 * Integrity-check hypothesis rows against reference order. Throws loudly on
 * duplicate ids, unknown ids, out-of-order ids, and non-string transcripts.
 * Missing ids are NOT an error here: scoreCorpus counts them as abstentions.
 * @returns {Map<string, HypRow>}
 */
export function indexHypotheses(rows, refIds) {
  const order = new Map(refIds.map((id, idx) => [id, idx]));
  const byId = new Map();
  let lastIndex = -1;
  for (const row of rows ?? []) {
    if (row === null || typeof row !== "object" || typeof row.id !== "string" || row.id === "") {
      throw new TypeError(`hypothesis row without a string id: ${JSON.stringify(row)}`);
    }
    if (byId.has(row.id)) throw new Error(`duplicate hypothesis id: ${row.id} (shifted/duplicated hypothesis file refused)`);
    if (!order.has(row.id)) throw new Error(`unknown hypothesis id: ${row.id} (not in reference set; shifted hypothesis file refused)`);
    const idx = order.get(row.id);
    if (idx < lastIndex) throw new Error(`hypothesis id out of reference order: ${row.id} (shifted/reordered hypothesis file refused)`);
    lastIndex = idx;
    const transcript = transcriptOf(row);
    if (transcript !== undefined && transcript !== null && typeof transcript !== "string") {
      throw new TypeError(`hypothesis ${row.id}: transcript must be a string`);
    }
    byId.set(row.id, row);
  }
  return byId;
}

/** Parse JSONL hypothesis text into rows (blank lines skipped). */
export function parseHypothesesJsonl(text, refIds) {
  const rows = [];
  const lines = String(text).split(/\r?\n/);
  lines.forEach((line, idx) => {
    if (line.trim() === "") return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(`hypotheses line ${idx + 1}: invalid JSON (${error.message})`);
    }
    rows.push(parsed);
  });
  // Run the integrity gate now so a shifted file fails at parse time too.
  indexHypotheses(rows, refIds);
  return rows;
}

function rate(prefix, numerator, denominator, confidenceLevel) {
  return { [prefix]: numerator, numerator, denominator, estimate: wilsonInterval(numerator, denominator, confidenceLevel) };
}

/**
 * Score a whole single-languageTag reference document.
 * @param {RefDocument} refDoc @param {HypRow[]} hypRows @param {ScoreOptions} [options]
 */
export function scoreCorpus(refDoc, hypRows, options = {}) {
  const languageTag = validateRefDocument(refDoc);
  const confidenceLevel = options.confidenceLevel ?? 0.95;
  const resamples = options.bootstrapResamples ?? 10000;
  const seed = options.seed ?? 20261212;
  const refIds = refDoc.scripts.map((s) => s.id);
  const hypById = indexHypotheses(hypRows ?? [], refIds);
  const context = buildContext(refDoc.scripts.map((s) => ({ ...s, languageTag: s.languageTag ?? languageTag })), languageTag);

  const perItem = refDoc.scripts.map((script) => {
    const normalizedScript = { ...script, languageTag: script.languageTag ?? languageTag };
    return scoreItem(normalizedScript, hypById.get(script.id) ?? null, { ...options, _context: context, languageTag });
  });

  const answered = perItem.filter((item) => item.status === "answered");
  const abstained = perItem.filter((item) => item.status === "abstained");
  const abstentionsByReason = {};
  for (const item of abstained) abstentionsByReason[item.abstentionReason] = (abstentionsByReason[item.abstentionReason] ?? 0) + 1;

  const sumWer = answered.reduce((acc, item) => {
    acc.s += item.wer.substitutions; acc.d += item.wer.deletions; acc.i += item.wer.insertions;
    acc.errors += item.wer.errors; acc.ref += item.wer.refWords; acc.hyp += item.wer.hypWords;
    return acc;
  }, { s: 0, d: 0, i: 0, errors: 0, ref: 0, hyp: 0 });
  const sumCer = answered.reduce((acc, item) => {
    acc.s += item.cer.substitutions; acc.d += item.cer.deletions; acc.i += item.cer.insertions;
    acc.errors += item.cer.errors; acc.ref += item.cer.refGraphemes; acc.hyp += item.cer.hypGraphemes;
    return acc;
  }, { s: 0, d: 0, i: 0, errors: 0, ref: 0, hyp: 0 });

  const werSamples = answered.filter((item) => item.wer.refWords > 0).map((item) => ({ speakerId: item.speakerId, errors: item.wer.errors, ref: item.wer.refWords }));
  const cerSamples = answered.filter((item) => item.cer.refGraphemes > 0).map((item) => ({ speakerId: item.speakerId, errors: item.cer.errors, ref: item.cer.refGraphemes }));
  const clusters = {};
  for (const item of perItem) {
    const key = String(item.speakerId);
    clusters[key] ??= [];
    clusters[key].push({
      id: item.id,
      status: item.status,
      werErrors: item.wer?.errors ?? null,
      werRefWords: item.wer?.refWords ?? null,
      cerErrors: item.cer?.errors ?? null,
      cerRefGraphemes: item.cer?.refGraphemes ?? null,
    });
  }

  const macroRates = answered.map((item) => item.wer.rate).filter((r) => r !== null);
  const macroCerRates = answered.map((item) => item.cer.rate).filter((r) => r !== null);

  // Entity aggregates (answered items only; abstained opportunities separate).
  const entityBreakdown = { exact: 0, near_1edit: 0, substituted: 0, deleted: 0 };
  const entityByType = {};
  let entityTotal = 0;
  for (const item of answered) {
    for (const entity of item.entities) {
      entityTotal += 1;
      entityBreakdown[entity.category] = (entityBreakdown[entity.category] ?? 0) + 1;
      const bucket = entityByType[entity.type] ??= { exact: 0, total: 0, near_1edit: 0, substituted: 0, deleted: 0 };
      bucket.total += 1;
      if (entity.exact) bucket.exact += 1;
      else bucket[entity.category] = (bucket[entity.category] ?? 0) + 1;
    }
  }
  for (const bucket of Object.values(entityByType)) {
    bucket.estimate = wilsonInterval(bucket.exact, bucket.total, confidenceLevel);
  }

  // Number aggregates.
  const numberByCategory = { correct: 0, decimal_shift: 0, wrong_value: 0, missing: 0 };
  let numberTotal = 0;
  let numberCorrect = 0;
  let valueAndUnitCorrect = 0;
  let unitApplicableTotal = 0;
  let decimalShifts = 0;
  let criticalShifts = 0;
  let decimalClassTotal = 0;
  for (const item of answered) {
    for (const num of item.numbers) {
      numberTotal += 1;
      numberByCategory[num.category] = (numberByCategory[num.category] ?? 0) + 1;
      if (num.category === "correct") numberCorrect += 1;
      if (num.decimalShift) decimalShifts += 1;
      if (num.critical) criticalShifts += 1;
      if (num.decimal) decimalClassTotal += 1;
      if (num.unitApplicable) {
        unitApplicableTotal += 1;
        if (num.valueAndUnitCorrect) valueAndUnitCorrect += 1;
      }
    }
  }

  // Negation aggregates (directional).
  const negated = { total: 0, correct: 0, flips: 0 };
  const affirmed = { total: 0, correct: 0, flips: 0 };
  for (const item of answered) {
    if (!item.negation) continue;
    const bucket = item.negation.direction === "negated" ? negated : affirmed;
    bucket.total += 1;
    if (item.negation.correct) bucket.correct += 1;
    else bucket.flips += 1;
  }

  // Code-switch aggregates.
  let csTotal = 0;
  let csErrors = 0;
  for (const item of answered) {
    for (const span of item.codeSwitch) {
      csTotal += 1;
      if (span.error) csErrors += 1;
    }
  }

  const abstainedOpportunities = abstained.reduce((acc, item) => {
    acc.entities += item.opportunitiesAbstained.entities;
    acc.numbers += item.opportunitiesAbstained.numbers;
    acc.negation += item.opportunitiesAbstained.negation;
    acc.codeSwitchSpans += item.opportunitiesAbstained.codeSwitchSpans;
    return acc;
  }, { entities: 0, numbers: 0, negation: 0, codeSwitchSpans: 0 });

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    scorerVersion: SCORER_VERSION,
    normVersion: NORM_VERSION,
    synthetic: refDoc.synthetic ?? null,
    corpusStatus: refDoc.status ?? null,
    scriptBankVersion: refDoc.scriptBankVersion ?? null,
    languageTag,
    note: "Transcription metrics on the named synthetic script bank only, per languageTag cell. Never pooled across language/script/SNR/provider/device. Abstentions counted before WER and excluded from answered denominators.",
    hypothesisFormat: HYPOTHESIS_FORMAT,
    normalisationRules: NORMALISATION_RULES,
    coverage: {
      refScripts: refDoc.scripts.length,
      hypothesesReceived: hypById.size,
      answered: answered.length,
      abstained: abstained.length,
      abstentionsByReason,
      zeroRefWordAnswered: answered.filter((item) => item.wer.refWords === 0).length,
      scriptMismatchItems: answered.filter((item) => item.scriptMismatch).length,
    },
    cell: {
      languageTag,
      wer: {
        substitutions: sumWer.s,
        deletions: sumWer.d,
        insertions: sumWer.i,
        errors: sumWer.errors,
        refWords: sumWer.ref,
        hypWords: sumWer.hyp,
        microRate: sumWer.ref === 0 ? null : sumWer.errors / sumWer.ref,
        macroMeanRate: macroRates.length === 0 ? null : macroRates.reduce((a, b) => a + b, 0) / macroRates.length,
        wilson: { status: "not_applicable", reason: "wer_is_not_a_binomial_proportion_see_cluster_bootstrap" },
        clusterBootstrap: clusterBootstrapRate(werSamples, { resamples, seed }),
      },
      cer: {
        substitutions: sumCer.s,
        deletions: sumCer.d,
        insertions: sumCer.i,
        errors: sumCer.errors,
        refGraphemes: sumCer.ref,
        hypGraphemes: sumCer.hyp,
        microRate: sumCer.ref === 0 ? null : sumCer.errors / sumCer.ref,
        macroMeanRate: macroCerRates.length === 0 ? null : macroCerRates.reduce((a, b) => a + b, 0) / macroCerRates.length,
        wilson: { status: "not_applicable", reason: "cer_is_not_a_binomial_proportion_see_cluster_bootstrap" },
        clusterBootstrap: clusterBootstrapRate(cerSamples, { resamples, seed }),
      },
    },
    aggregates: {
      abstentionRate: rate("abstained", abstained.length, perItem.length, confidenceLevel),
      entityPreservation: {
        exact: entityBreakdown.exact,
        total: entityTotal,
        estimate: wilsonInterval(entityBreakdown.exact, entityTotal, confidenceLevel),
        breakdown: entityBreakdown,
        byType: entityByType,
        abstainedOpportunities: abstainedOpportunities.entities,
      },
      numberPreservation: {
        correct: numberCorrect,
        total: numberTotal,
        estimate: wilsonInterval(numberCorrect, numberTotal, confidenceLevel),
        byCategory: numberByCategory,
        decimalShifts,
        criticalShifts,
        decimalShiftRate: wilsonInterval(decimalShifts, numberTotal, confidenceLevel),
        decimalClassTotal,
        valueAndUnitCorrect,
        unitApplicableTotal,
        valueAndUnitRate: wilsonInterval(valueAndUnitCorrect, unitApplicableTotal, confidenceLevel),
        abstainedOpportunities: abstainedOpportunities.numbers,
        corpusDictionaryConflicts: context.dictionaryConflicts,
      },
      negation: {
        negated: { ...negated, estimate: wilsonInterval(negated.correct, negated.total, confidenceLevel), flipRate: wilsonInterval(negated.flips, negated.total, confidenceLevel) },
        affirmed: { ...affirmed, estimate: wilsonInterval(affirmed.correct, affirmed.total, confidenceLevel), flipRate: wilsonInterval(affirmed.flips, affirmed.total, confidenceLevel) },
        accuracy: wilsonInterval(negated.correct + affirmed.correct, negated.total + affirmed.total, confidenceLevel),
        abstainedOpportunities: abstainedOpportunities.negation,
      },
      codeSwitch: {
        spansTotal: csTotal,
        spansError: csErrors,
        errorRate: wilsonInterval(csErrors, csTotal, confidenceLevel),
        abstainedOpportunities: abstainedOpportunities.codeSwitchSpans,
      },
    },
    bootstrapInputs: {
      note: "Resample speaker clusters (speakerId) with replacement, recompute micro WER/CER per resample; perItem carries the same counts. Speaker ids fall back to script speakerSlot when a hypothesis row carries none. Slots S1..S8 in PR1 are placeholders, not people.",
      clusters,
    },
    perItem,
  };
}

const USAGE = "usage: score --ref <scripts-XX.json> --hyp <transcripts.jsonl> [--out <report.json>] [--bootstrap <n>] [--seed <n>]";

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.code = "WER_USAGE";
  }
}

function parseCliArgs(argv) {
  if (argv[2] !== "score") throw new UsageError(`expected subcommand "score"\n${USAGE}`);
  const values = {};
  const allowed = new Set(["--ref", "--hyp", "--out", "--bootstrap", "--seed"]);
  for (let i = 3; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!allowed.has(flag)) throw new UsageError(`unknown argument ${flag}\n${USAGE}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new UsageError(`missing value for ${flag}\n${USAGE}`);
    values[flag] = value;
    i += 1;
  }
  if (!values["--ref"] || !values["--hyp"]) throw new UsageError(`--ref and --hyp are required\n${USAGE}`);
  const bootstrap = values["--bootstrap"] === undefined ? undefined : Number(values["--bootstrap"]);
  const seed = values["--seed"] === undefined ? undefined : Number(values["--seed"]);
  if (bootstrap !== undefined && (!Number.isInteger(bootstrap) || bootstrap < 0)) throw new UsageError(`--bootstrap must be a non-negative integer\n${USAGE}`);
  if (seed !== undefined && !Number.isInteger(seed)) throw new UsageError(`--seed must be an integer\n${USAGE}`);
  return { ref: values["--ref"], hyp: values["--hyp"], out: values["--out"] ?? null, bootstrap, seed };
}

function runCli(argv) {
  const args = parseCliArgs(argv);
  const refDoc = JSON.parse(readFileSync(path.resolve(args.ref), "utf8"));
  const languageTag = validateRefDocument(refDoc);
  const refIds = refDoc.scripts.map((s) => s.id);
  const hypText = readFileSync(path.resolve(args.hyp), "utf8");
  const rows = parseHypothesesJsonl(hypText, refIds);
  const options = {};
  if (args.bootstrap !== undefined) options.bootstrapResamples = args.bootstrap;
  if (args.seed !== undefined) options.seed = args.seed;
  const report = scoreCorpus(refDoc, rows, options);
  if (args.out !== null) {
    const target = path.resolve(args.out);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify({
      languageTag,
      wer: report.cell.wer.microRate,
      cer: report.cell.cer.microRate,
      answered: report.coverage.answered,
      abstained: report.coverage.abstained,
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
    process.stderr.write(`wer-score: ${error.message}\n`);
    process.exit(error.code === "WER_USAGE" ? 2 : 1);
  }
}
