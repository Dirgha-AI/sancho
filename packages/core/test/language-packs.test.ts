import { describe, expect, it } from "vitest";
import {
  activeRedFlagPack,
  assessConsentScript,
  bundledLanguagePacks,
  candidatePackForHarness,
  evaluatePackRecall,
  isLanguageSupported,
  loadLanguagePack,
  loadPackFixtures,
  packForLanguage,
  reviewPack,
  type LanguagePackManifest,
  type PackReviewer,
} from "../src/language/packs.js";
import { evaluateRedFlags } from "../src/redflags/evaluate.js";
import { routeRedFlags } from "../src/redflags/route.js";
import fixturesData from "../src/language/data/packs/fixtures.json" with { type: "json" };

const fixtures = loadPackFixtures(fixturesData);
const reviewer: PackReviewer = { name: "Synthetic Clinician", credentials: "Synthetic MBBS", reviewedAt: "2026-12-05" };

function pack(tag: string): LanguagePackManifest {
  const found = packForLanguage(bundledLanguagePacks, tag);
  if (found === undefined) {
    throw new Error("missing pack");
  }
  return found;
}

describe("bundled language packs", () => {
  it("ship Hindi and Hinglish as unsigned machine drafts with a stated threshold", () => {
    expect(bundledLanguagePacks.map((entry) => entry.packId)).toEqual(["hi-Deva", "hi-Latn"]);
    for (const entry of bundledLanguagePacks) {
      expect(entry.reviewState).toBe("machine_draft");
      expect(entry.reviewer).toBeNull();
      expect(entry.recallThreshold).toBe(0.95);
      expect(entry.consentScript.trim().length).toBeGreaterThan(0);
      expect(isLanguageSupported(entry, fixtures)).toBe(false);
    }
  });

  it("keep the existing deterministic phrases inside the pack phrase sets", () => {
    expect(pack("hi").phrasesByCategory.chest_pain).toContain("सीने में दर्द");
    expect(pack("hi").phrasesByCategory.breathing_trouble).toContain("सांस नहीं आ रही");
    expect(pack("hi-Latn").phrasesByCategory.chest_pain).toContain("seene mein dard");
    expect(pack("hi-Latn").phrasesByCategory.breathing_trouble).toContain("saans nahi aa rahi");
  });

  it("record Sarvam live verification as pending instead of faking a pass", () => {
    expect(pack("hi").asr).toMatchObject({ provider: "sarvam", model: "saaras:v4" });
    expect(pack("hi").asr.liveVerification).toBe("pending: Salik key (H1)");
  });
});

describe("pack recall harness", () => {
  it("measures Hindi and Hinglish fixture suites at full recall with no false escalations", () => {
    const result = evaluatePackRecall(candidatePackForHarness(bundledLanguagePacks), fixtures);
    for (const category of ["chest_pain", "breathing_trouble", "fainting", "heavy_bleeding"] as const) {
      expect(result.categories[category].recall).toBe(1);
      expect(result.categories[category].total).toBeGreaterThan(0);
    }
    expect(result.misses).toEqual([]);
    expect(result.negatives).toEqual({ total: 10, falseEscalations: 0, falseEscalationIds: [] });
  });

  it("reports per-suite recall for Hindi, Hinglish and code-switch separately", () => {
    for (const suite of ["hi", "hi-Latn", "code-switch"]) {
      const suiteFixtures = fixtures.filter((fixture) => fixture.suite === suite);
      const result = evaluatePackRecall(candidatePackForHarness(bundledLanguagePacks), suiteFixtures);
      for (const category of ["chest_pain", "breathing_trouble", "fainting", "heavy_bleeding"] as const) {
        expect(result.categories[category].recall).toBe(1);
      }
    }
  });
});

describe("review gate", () => {
  it("blocks the flip when a deliberately weakened phrase set falls below threshold", () => {
    const weakened = loadLanguagePack({
      ...pack("hi"),
      phrasesByCategory: { ...pack("hi").phrasesByCategory, fainting: ["चक्कर आकर गिर गया"] },
    });
    const outcome = reviewPack({ manifest: weakened, fixtures, reviewer });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reasons.some((reason) => reason.includes("fainting recall"))).toBe(true);
    }
  });

  it("blocks the flip with an empty consent script", () => {
    const noConsent = loadLanguagePack({ ...pack("hi"), consentScript: "  " });
    const outcome = reviewPack({ manifest: noConsent, fixtures, reviewer });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.reasons.some((reason) => reason.includes("consent script is empty"))).toBe(true);
    }
  });

  it("blocks a clinician-reviewed manifest that has no reviewer identity", () => {
    expect(() =>
      loadLanguagePack({ ...pack("hi"), reviewState: "clinician_reviewed", reviewer: null }),
    ).toThrowError("Language pack failed validation");
  });

  it("flips only with a named reviewer, passing harness and passing consent", () => {
    const outcome = reviewPack({ manifest: pack("hi"), fixtures, reviewer });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.pack.reviewState).toBe("clinician_reviewed");
      expect(outcome.pack.reviewer).toEqual(reviewer);
      expect(isLanguageSupported(outcome.pack, fixtures)).toBe(true);
    }
  });
});

describe("spoken path wiring", () => {
  it("fail-closes an unreviewed Hindi red-flag utterance to clinician_review_unclear", () => {
    const result = evaluateRedFlags({
      language: "hi",
      transcript: "मुझे सीने में दर्द है",
      answers: {},
      pack: activeRedFlagPack(),
    });
    expect(result.state).toBe("unclear");
    expect(routeRedFlags(result).action).toBe("clinician_review_unclear");
  });

  it("keeps the tap path triggering on an explicit yes with no reviewed pack", () => {
    const result = evaluateRedFlags({
      language: "hi",
      answers: { q_chest_pain: "yes" },
      pack: activeRedFlagPack(),
    });
    expect(result.state).toBe("triggered");
    expect(routeRedFlags(result).action).toBe("emergency");
  });

  it("escalates a spoken phrase only after the pack is clinician-reviewed", () => {
    const outcome = reviewPack({ manifest: pack("hi-Latn"), fixtures, reviewer });
    if (!outcome.ok) {
      throw new Error("expected a passing review");
    }
    const result = evaluateRedFlags({
      language: "hi-Latn",
      transcript: "mujhe seene mein dard ho raha hai",
      answers: {},
      pack: activeRedFlagPack([outcome.pack]),
    });
    expect(result.state).toBe("triggered");
    expect(routeRedFlags(result).action).toBe("emergency");
  });
});

describe("consent plain-language rule", () => {
  it("passes the bundled Hindi and Hinglish consent scripts", () => {
    for (const entry of bundledLanguagePacks) {
      const assessment = assessConsentScript(entry.consentScript);
      expect(assessment.ok).toBe(true);
      expect(assessment.sentenceCount).toBeGreaterThanOrEqual(2);
      expect(assessment.averageWordsPerSentence).toBeLessThanOrEqual(15);
      expect(assessment.maxWordsPerSentence).toBeLessThanOrEqual(20);
    }
  });

  it("rejects an empty script and a single over-long sentence", () => {
    expect(assessConsentScript("").ok).toBe(false);
    const long = `${Array.from({ length: 25 }, (_, index) => `word${index}`).join(" ")}. Short one here.`;
    const assessment = assessConsentScript(long);
    expect(assessment.ok).toBe(false);
    expect(assessment.reasons.some((reason) => reason.includes("longer than"))).toBe(true);
  });
});
