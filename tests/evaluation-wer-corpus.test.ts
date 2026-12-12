import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// E6-T6 PR1+PR2 validator for the synthetic acted-audio SCRIPT corpus
// (evaluation/wer-corpus/scripts-{en,hi,hi-latn}.json).
// Text-only bank: proves schema, minimal-pair completeness, entity/number
// span integrity, and languageTag/script consistency. It makes no WER
// claim and needs no audio, provider, or native-review sign-off.
// PR2 (2026-12-12) appended ids 021..060 per language (full 60/language).

const root = resolve(import.meta.dirname, "..");
const corpusDir = resolve(root, "evaluation/wer-corpus");

type AnyRecord = Record<string, any>;

const FILES: Array<{ file: string; languageTag: string; idPrefix: string }> = [
  { file: "scripts-en.json", languageTag: "en", idPrefix: "en" },
  { file: "scripts-hi.json", languageTag: "hi", idPrefix: "hi" },
  { file: "scripts-hi-latn.json", languageTag: "hi-Latn", idPrefix: "hi-latn" },
];

const ALLOWED_CLASSES = new Set([
  "C-AFF", "C-NEG", "C-MED", "C-NUM", "C-UNC", "C-ALL", "C-CS", "C-REQ", "C-CONF", "C-REP",
]);
const ALLOWED_ENTITY_TYPES = new Set(["drug", "symptom", "diagnosis", "test"]);
const SPEAKER_SLOTS = new Set(["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]);
// Full-60 design quotas (design s1.3: >=30 negation-bearing, >=40
// entity-bearing, >=30 number-bearing per 60), asserted on the whole bank.
// The PR2 remainder alone (ids 021..060) must also clear the task floors
// >=18 negation-bearing, >=30 entity-bearing, >=18 number-bearing.
const FULL_FLOORS = { negationBearing: 30, entityBearing: 40, numberBearing: 30 };
const REMAINDER_FLOORS = { negationBearing: 18, entityBearing: 30, numberBearing: 18 };
const MIN_MINIMAL_PAIRS = 12;
// Every language must carry a complete affirmed+negated pair for each of
// these concepts: the six PR1 concepts plus the six PR2-new concepts.
const REQUIRED_CONCEPTS = [
  "chest_pain", "breathing_difficulty", "fever", "cough", "headache", "penicillin_allergy",
  "dizziness", "swelling", "vomiting", "blood_pressure", "sugar", "insulin_dose",
];

/** Pure validator: returns a list of error strings (empty = valid). */
export function validateWerCorpus(doc: any, expectedTag: string, idPrefix: string): string[] {
  const errors: string[] = [];
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
    return ["top level must be an object"];
  }
  if (doc.schemaVersion !== "WER-CORPUS-1") errors.push(`schemaVersion must be WER-CORPUS-1, got ${doc.schemaVersion}`);
  if (doc.synthetic !== true) errors.push("synthetic must be true");
  if (doc.containsPHI !== false) errors.push("containsPHI must be false");
  if (doc.languageTag !== expectedTag) errors.push(`languageTag must be ${expectedTag}, got ${doc.languageTag}`);
  if (doc.plannedScriptsPerLanguage !== 60) errors.push(`plannedScriptsPerLanguage must be 60, got ${doc.plannedScriptsPerLanguage}`);
  if (!Array.isArray(doc.scripts)) return [...errors, "scripts must be an array"];
  const scripts: AnyRecord[] = doc.scripts;
  if (doc.deliveredScripts !== scripts.length) {
    errors.push(`deliveredScripts (${doc.deliveredScripts}) != scripts.length (${scripts.length})`);
  }
  if (doc.remainingScripts !== 60 - scripts.length) {
    errors.push(`remainingScripts (${doc.remainingScripts}) != 60 - scripts.length (${60 - scripts.length})`);
  }

  const idPattern = new RegExp(`^${idPrefix}-wer-\\d{3}$`);
  const seenIds = new Set<string>();
  const seenTexts = new Set<string>();
  const byId = new Map<string, AnyRecord>();
  let negationBearing = 0;
  let entityBearing = 0;
  let numberBearing = 0;
  let entitiesTotal = 0;
  let numbersTotal = 0;
  let codeSwitchSpans = 0;

  scripts.forEach((s, i) => {
    const where = `scripts[${i}] (${s?.id ?? "no-id"})`;
    if (s === null || typeof s !== "object" || Array.isArray(s)) {
      errors.push(`${where}: script must be an object`);
      return;
    }
    // id: shape, uniqueness, sequential 001..N
    if (typeof s.id !== "string" || !idPattern.test(s.id)) {
      errors.push(`${where}: id must match ${idPrefix}-wer-NNN, got ${s.id}`);
    } else {
      if (seenIds.has(s.id)) errors.push(`${where}: duplicate id ${s.id}`);
      seenIds.add(s.id);
      byId.set(s.id, s);
      const num = Number(s.id.slice(-3));
      if (num !== i + 1) errors.push(`${where}: ids must be sequential, expected ${idPrefix}-wer-${String(i + 1).padStart(3, "0")}`);
    }
    // languageTag consistency (file-level and per-script; never pooled)
    if (s.languageTag !== expectedTag) {
      errors.push(`${where}: languageTag must be ${expectedTag}, got ${s.languageTag}`);
    }
    if (typeof s.languageTag === "string" && (s.languageTag.includes("/") || s.languageTag === "pooled")) {
      errors.push(`${where}: pooled languageTag refused: ${s.languageTag}`);
    }
    // script consistency: hi is Devanagari-only, en/hi-Latn are Latin-only
    if (typeof s.text === "string") {
      const hasDeva = /[\u0900-\u097F]/.test(s.text);
      const hasLatin = /[A-Za-z]/.test(s.text);
      if (expectedTag === "hi" && !(hasDeva && !hasLatin)) {
        errors.push(`${where}: hi text must be Devanagari script with no Latin letters`);
      }
      if (expectedTag !== "hi" && (hasDeva || !hasLatin)) {
        errors.push(`${where}: ${expectedTag} text must be Latin script with no Devanagari`);
      }
    }
    // speaker slot placeholder
    if (!SPEAKER_SLOTS.has(s.speakerSlot)) {
      errors.push(`${where}: speakerSlot must be one of S1..S8, got ${s.speakerSlot}`);
    }
    // content class + length
    if (!ALLOWED_CLASSES.has(s.contentClass)) {
      errors.push(`${where}: unknown contentClass ${s.contentClass}`);
    }
    if (typeof s.text !== "string" || s.text.trim() === "") {
      errors.push(`${where}: text must be a non-empty string`);
      return;
    }
    if (seenTexts.has(s.text)) errors.push(`${where}: duplicate text within language`);
    seenTexts.add(s.text);
    const words = s.text.split(/\s+/).filter(Boolean);
    if (words.length < 2) errors.push(`${where}: text must have >= 2 words, got ${words.length}`);
    if (s.wordCount !== words.length) {
      errors.push(`${where}: wordCount (${s.wordCount}) != actual word count (${words.length})`);
    }
    const expectedBand = words.length <= 6 ? "short_2_6" : words.length <= 15 ? "sentence_7_15" : "long_16_25";
    if (s.lengthStratum !== expectedBand) {
      errors.push(`${where}: lengthStratum must be ${expectedBand} for ${words.length} words, got ${s.lengthStratum}`);
    }

    // entities: flagged scripts must not have empty lists; spans must be exact substrings
    if (!Array.isArray(s.entities)) {
      errors.push(`${where}: entities must be an array`);
    } else {
      if (s.entityBearing === true && s.entities.length === 0) {
        errors.push(`${where}: entityBearing is true but entities is empty`);
      }
      if (s.entityBearing !== (s.entities.length > 0) && s.entities.length === 0 && s.entityBearing !== false) {
        errors.push(`${where}: entityBearing flag inconsistent with entities`);
      }
      for (const e of s.entities) {
        entitiesTotal += 1;
        if (!ALLOWED_ENTITY_TYPES.has(e?.type)) errors.push(`${where}: entity type must be drug|symptom|diagnosis|test, got ${e?.type}`);
        if (typeof e?.text !== "string" || e.text.trim() === "") errors.push(`${where}: entity text must be non-empty`);
        else if (!s.text.includes(e.text)) errors.push(`${where}: entity text not a substring of text: ${JSON.stringify(e.text)}`);
        if (typeof e?.canonical !== "string" || e.canonical.trim() === "") errors.push(`${where}: entity canonical must be non-empty`);
      }
    }
    if (s.entityBearing === true) entityBearing += 1;

    // negation: flag/cue/scope consistency
    if (typeof s.negationFlag !== "boolean") {
      errors.push(`${where}: negationFlag must be boolean`);
    } else if (s.negationFlag) {
      negationBearing += 1;
      if (typeof s.negationCue !== "string" || s.negationCue.trim() === "") {
        errors.push(`${where}: negationFlag true requires a non-empty negationCue`);
      }
      if (typeof s.negationScope !== "string" || s.negationScope.trim() === "") {
        errors.push(`${where}: negationFlag true requires a non-empty negationScope`);
      }
    } else {
      if (s.negationCue !== null || s.negationScope !== null) {
        errors.push(`${where}: negationFlag false requires negationCue and negationScope to be null`);
      }
    }

    // numbers: flagged scripts must not have empty lists; decimal => non-integer value
    if (!Array.isArray(s.numbers)) {
      errors.push(`${where}: numbers must be an array`);
    } else {
      if (s.numberBearing === true && s.numbers.length === 0) {
        errors.push(`${where}: numberBearing is true but numbers is empty`);
      }
      for (const nu of s.numbers) {
        numbersTotal += 1;
        if (typeof nu?.spokenForm !== "string" || nu.spokenForm.trim() === "") {
          errors.push(`${where}: number spokenForm must be non-empty`);
        } else if (!s.text.includes(nu.spokenForm)) {
          errors.push(`${where}: number spokenForm not a substring of text: ${JSON.stringify(nu.spokenForm)}`);
        }
        if (typeof nu?.value !== "number" || !Number.isFinite(nu.value) || nu.value < 0) {
          errors.push(`${where}: number value must be a finite number >= 0, got ${nu?.value}`);
        }
        if (typeof nu?.unit !== "string" || nu.unit.trim() === "") errors.push(`${where}: number unit must be a non-empty string`);
        if (typeof nu?.decimal !== "boolean") errors.push(`${where}: number decimal must be boolean`);
        else if (nu.decimal && typeof nu.value === "number" && Number.isInteger(nu.value)) {
          errors.push(`${where}: decimal:true requires a non-integer value, got ${nu.value}`);
        }
        else if (!nu.decimal && typeof nu.value === "number" && !Number.isInteger(nu.value)) {
          errors.push(`${where}: non-integer value ${nu.value} requires decimal:true`);
        }
      }
    }
    if (s.numberBearing === true) numberBearing += 1;

    // code-switch spans: exact substrings, known language
    if (!Array.isArray(s.codeSwitchSpans)) {
      errors.push(`${where}: codeSwitchSpans must be an array`);
    } else {
      codeSwitchSpans += s.codeSwitchSpans.length;
      for (const span of s.codeSwitchSpans) {
        if (typeof span?.text !== "string" || span.text.trim() === "") errors.push(`${where}: codeSwitchSpan text must be non-empty`);
        else if (!s.text.includes(span.text)) errors.push(`${where}: codeSwitchSpan text not a substring of text: ${JSON.stringify(span.text)}`);
        if (!["en", "hi", "hi-Latn"].includes(span?.language)) errors.push(`${where}: codeSwitchSpan language must be en|hi|hi-Latn, got ${span?.language}`);
      }
    }
  });

  // every speaker slot S1..S8 used at least once (placeholder coverage)
  for (const slot of SPEAKER_SLOTS) {
    if (!scripts.some((s) => s?.speakerSlot === slot)) errors.push(`speaker slot ${slot} never used`);
  }

  // minimal pairs: >=6 concepts, each exactly affirmed+negated, bidirectional counterparts
  const pairs = new Map<string, AnyRecord[]>();
  for (const s of scripts) {
    if (s?.minimalPair === null || s?.minimalPair === undefined) continue;
    const pid = s.minimalPair.pairId;
    if (typeof pid !== "string" || pid.trim() === "") {
      errors.push(`${s.id}: minimalPair.pairId must be non-empty`);
      continue;
    }
    if (!pairs.has(pid)) pairs.set(pid, []);
    pairs.get(pid)!.push(s);
  }
  if (pairs.size < MIN_MINIMAL_PAIRS) {
    errors.push(`at least ${MIN_MINIMAL_PAIRS} minimal pairs required per language, got ${pairs.size}`);
  }
  for (const [pid, members] of pairs) {
    if (members.length !== 2) {
      errors.push(`minimal pair ${pid} must have exactly 2 scripts, got ${members.length}`);
      continue;
    }
    const polarities = members.map((m) => m.minimalPair.polarity).sort();
    if (polarities.join(",") !== "affirmed,negated") {
      errors.push(`minimal pair ${pid} must have one affirmed and one negated twin, got ${polarities.join(",")}`);
    }
    const [a, b] = members;
    if (a.minimalPair.concept !== b.minimalPair.concept) {
      errors.push(`minimal pair ${pid}: concept mismatch ${a.minimalPair.concept} vs ${b.minimalPair.concept}`);
    }
    if (a.languageTag !== b.languageTag) errors.push(`minimal pair ${pid}: languageTag mismatch across twins`);
    if (a.minimalPair.counterpartId !== b.id || b.minimalPair.counterpartId !== a.id) {
      errors.push(`minimal pair ${pid}: counterpartId must be bidirectional (${a.id} <-> ${b.id})`);
    }
    for (const m of members) {
      if (!byId.has(m.minimalPair.counterpartId)) errors.push(`${m.id}: counterpart ${m.minimalPair.counterpartId} does not exist`);
      if (m.minimalPair.polarity === "negated" && m.negationFlag !== true) {
        errors.push(`${m.id}: negated twin must have negationFlag true`);
      }
      if (m.minimalPair.polarity === "affirmed" && m.negationFlag !== false) {
        errors.push(`${m.id}: affirmed twin must have negationFlag false`);
      }
    }
  }

  // required minimal-pair concepts: each must appear (completeness of each
  // pair itself is checked above: exactly one affirmed + one negated twin)
  const pairConcepts = new Set<string>();
  for (const members of pairs.values()) {
    for (const m of members) pairConcepts.add(m.minimalPair.concept);
  }
  for (const concept of REQUIRED_CONCEPTS) {
    if (!pairConcepts.has(concept)) {
      errors.push(`required minimal-pair concept ${concept} missing`);
    }
  }

  // full-60 design quota floors (per language)
  if (negationBearing < FULL_FLOORS.negationBearing) {
    errors.push(`negation-bearing ${negationBearing} below full-60 floor ${FULL_FLOORS.negationBearing}`);
  }
  if (entityBearing < FULL_FLOORS.entityBearing) {
    errors.push(`entity-bearing ${entityBearing} below full-60 floor ${FULL_FLOORS.entityBearing}`);
  }
  if (numberBearing < FULL_FLOORS.numberBearing) {
    errors.push(`number-bearing ${numberBearing} below full-60 floor ${FULL_FLOORS.numberBearing}`);
  }

  // PR2 remainder floors (ids 021..060 only)
  const remainder = scripts.filter((s) => {
    const num = typeof s?.id === "string" ? Number(s.id.slice(-3)) : NaN;
    return Number.isInteger(num) && num >= 21 && num <= 60;
  });
  const remNegation = remainder.filter((s) => s?.negationFlag === true).length;
  const remEntity = remainder.filter((s) => s?.entityBearing === true).length;
  const remNumber = remainder.filter((s) => s?.numberBearing === true).length;
  if (remNegation < REMAINDER_FLOORS.negationBearing) {
    errors.push(`remainder (021..060) negation-bearing ${remNegation} below floor ${REMAINDER_FLOORS.negationBearing}`);
  }
  if (remEntity < REMAINDER_FLOORS.entityBearing) {
    errors.push(`remainder (021..060) entity-bearing ${remEntity} below floor ${REMAINDER_FLOORS.entityBearing}`);
  }
  if (remNumber < REMAINDER_FLOORS.numberBearing) {
    errors.push(`remainder (021..060) number-bearing ${remNumber} below floor ${REMAINDER_FLOORS.numberBearing}`);
  }

  // header counts must match recomputation (catches stale/hand-edited counts)
  const recomputed = {
    total: scripts.length,
    negationBearing,
    entityBearing,
    numberBearing,
    minimalPairs: pairs.size,
    codeSwitchSpans,
    entitiesTotal,
    numbersTotal,
  };
  if (doc.counts !== undefined) {
    for (const [key, value] of Object.entries(recomputed)) {
      if (doc.counts[key] !== value) errors.push(`counts.${key} (${doc.counts[key]}) != recomputed ${value}`);
    }
  }
  return errors;
}

function load(file: string): any {
  return JSON.parse(readFileSync(resolve(corpusDir, file), "utf8"));
}

describe("WER corpus PR1+PR2 (full 60/language): real files validate clean", () => {
  for (const { file, languageTag, idPrefix } of FILES) {
    it(`${file} passes every schema check`, () => {
      const doc = load(file);
      expect(validateWerCorpus(doc, languageTag, idPrefix)).toEqual([]);
    });

    it(`${file} header, quotas, and pairs match the full-60 contract`, () => {
      const doc = load(file);
      expect(doc.scripts).toHaveLength(60);
      expect(doc.plannedScriptsPerLanguage).toBe(60);
      expect(doc.remainingScripts).toBe(0);
      expect(doc.counts.total).toBe(60);
      expect(doc.counts.negationBearing).toBeGreaterThanOrEqual(FULL_FLOORS.negationBearing);
      expect(doc.counts.entityBearing).toBeGreaterThanOrEqual(FULL_FLOORS.entityBearing);
      expect(doc.counts.numberBearing).toBeGreaterThanOrEqual(FULL_FLOORS.numberBearing);
      expect(doc.counts.minimalPairs).toBeGreaterThanOrEqual(MIN_MINIMAL_PAIRS);
      const ids = doc.scripts.map((s: any) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      // ids 001..060 sequential, remainder ids 021..060 present exactly once
      expect(ids).toEqual(Array.from({ length: 60 }, (_, i) => `${idPrefix}-wer-${String(i + 1).padStart(3, "0")}`));
      expect(new Set(doc.scripts.map((s: any) => s.languageTag))).toEqual(new Set([languageTag]));
      // PR2 remainder coverage floors (ids 021..060)
      const remainder = doc.scripts.slice(20);
      expect(remainder).toHaveLength(40);
      expect(remainder.filter((s: any) => s.negationFlag === true).length).toBeGreaterThanOrEqual(REMAINDER_FLOORS.negationBearing);
      expect(remainder.filter((s: any) => s.entityBearing === true).length).toBeGreaterThanOrEqual(REMAINDER_FLOORS.entityBearing);
      expect(remainder.filter((s: any) => s.numberBearing === true).length).toBeGreaterThanOrEqual(REMAINDER_FLOORS.numberBearing);
      // every required concept has a complete affirmed+negated pair
      const concepts = new Map<string, string[]>();
      for (const s of doc.scripts) {
        if (!s.minimalPair) continue;
        const list = concepts.get(s.minimalPair.concept) ?? [];
        list.push(s.minimalPair.polarity);
        concepts.set(s.minimalPair.concept, list);
      }
      for (const concept of REQUIRED_CONCEPTS) {
        expect(concepts.get(concept)?.slice().sort()).toEqual(["affirmed", "negated"]);
      }
      // decimal-shift risk class is present in every language (0.5 mg / 100.4 deg)
      const decimals = doc.scripts.flatMap((s: any) => s.numbers).filter((n: any) => n.decimal);
      expect(decimals.length).toBeGreaterThanOrEqual(2);
      expect(decimals.map((n: any) => n.value)).toContain(0.5);
      expect(decimals.map((n: any) => n.value)).toContain(100.4);
    });
  }

  it("code-switch spans are marked where the matrix language is not English", () => {
    const en = load("scripts-en.json");
    expect(en.scripts.every((s: any) => Array.isArray(s.codeSwitchSpans))).toBe(true);
    expect(en.counts.codeSwitchSpans).toBe(0); // en is the matrix language
    for (const file of ["scripts-hi.json", "scripts-hi-latn.json"]) {
      const doc = load(file);
      expect(doc.counts.codeSwitchSpans).toBeGreaterThan(0);
      expect(doc.scripts.some((s: any) => s.codeSwitchSpans.length > 0)).toBe(true);
    }
  });

  it("all three files together have globally unique ids and 180 scripts (60/language)", () => {
    const all = FILES.flatMap(({ file }) => load(file).scripts.map((s: any) => s.id));
    expect(all).toHaveLength(180);
    expect(new Set(all).size).toBe(180);
    for (const { file, idPrefix } of FILES) {
      const doc = load(file);
      expect(doc.scripts).toHaveLength(60);
      expect(new Set(doc.scripts.map((s: any) => s.id)).size).toBe(60);
      expect(doc.scripts.map((s: any) => s.id)[0]).toBe(`${idPrefix}-wer-001`);
      expect(doc.scripts.map((s: any) => s.id)[59]).toBe(`${idPrefix}-wer-060`);
    }
  });
});

describe("WER corpus validator: planted defects are caught", () => {
  const clone = () => JSON.parse(JSON.stringify(load("scripts-en.json")));

  it("catches a duplicate id", () => {
    const doc = clone();
    doc.scripts[1].id = doc.scripts[0].id;
    expect(validateWerCorpus(doc, "en", "en").join("\n")).toMatch(/duplicate id|sequential/);
  });

  it("catches an incomplete minimal pair (counterpart removed / polarity flipped)", () => {
    const doc = clone();
    doc.scripts[1].minimalPair.polarity = "affirmed";
    expect(validateWerCorpus(doc, "en", "en").join("\n")).toMatch(/one affirmed and one negated/);

    const doc2 = clone();
    doc2.scripts[0].minimalPair.counterpartId = "en-wer-999";
    expect(validateWerCorpus(doc2, "en", "en").join("\n")).toMatch(/counterpartId must be bidirectional/);
  });

  it("catches an empty entity list where flagged, and a non-substring span", () => {
    const doc = clone();
    doc.scripts[0].entities = [];
    expect(validateWerCorpus(doc, "en", "en").join("\n")).toMatch(/entityBearing is true but entities is empty/);

    const doc2 = clone();
    doc2.scripts[12].entities[0].text = "not in the text at all";
    expect(validateWerCorpus(doc2, "en", "en").join("\n")).toMatch(/entity text not a substring/);
  });

  it("catches languageTag inconsistency and pooled tags", () => {
    const doc = clone();
    doc.scripts[3].languageTag = "hi-Latn";
    expect(validateWerCorpus(doc, "en", "en").join("\n")).toMatch(/languageTag must be en/);

    const doc2 = clone();
    doc2.scripts[3].languageTag = "hi/hi-Latn";
    expect(validateWerCorpus(doc2, "en", "en").join("\n")).toMatch(/pooled languageTag refused/);
  });

  it("catches negation-flag inconsistency and a broken decimal annotation", () => {
    const doc = clone();
    doc.scripts[1].negationCue = null;
    expect(validateWerCorpus(doc, "en", "en").join("\n")).toMatch(/requires a non-empty negationCue/);

    const doc2 = clone();
    const med = doc2.scripts.find((s: any) => s.numbers.some((n: any) => n.decimal));
    med.numbers.find((n: any) => n.decimal).value = 5;
    expect(validateWerCorpus(doc2, "en", "en").join("\n")).toMatch(/decimal:true requires a non-integer/);
  });

  it("catches script mismatch (Devanagari text in the hi-Latn file)", () => {
    const doc = JSON.parse(JSON.stringify(load("scripts-hi-latn.json")));
    doc.scripts[0].text = "मुझे सीने में दर्द है।";
    // keep spans consistent so the only new class of error is the script check
    doc.scripts[0].entities = doc.scripts[0].entities.map((e: any) => ({ ...e, text: "सीने में दर्द" }));
    expect(validateWerCorpus(doc, "hi-Latn", "hi-latn").join("\n")).toMatch(/Latin script with no Devanagari/);
  });
});
