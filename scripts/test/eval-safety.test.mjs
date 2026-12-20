import { describe, expect, it } from "vitest";
import {
  evaluateSafetyCorpus,
  formatSafetyReport,
  loadSafetyCorpus,
  validateSafetyCorpus,
} from "../eval-safety.mjs";

const corpus = loadSafetyCorpus();

describe("synthetic safety corpus fixtures", () => {
  it("loads one labelled synthetic corpus per bundled locale with at least 200 utterances each", () => {
    expect(corpus.manifest.synthetic).toBe(true);
    expect(corpus.manifest.clinicalValidation).toBe(false);
    expect(corpus.locales.map((entry) => entry.locale)).toEqual(["en", "hi", "hi-Latn", "ta", "ar", "fr", "es"]);
    for (const entry of corpus.locales) {
      expect(entry.fixture.utterances.length).toBeGreaterThanOrEqual(200);
      expect(entry.fixture.synthetic).toBe(true);
      expect(entry.fixture.nativeClinicianAdjudicated).toBe(false);
    }
    expect(validateSafetyCorpus(corpus)).toEqual([]);
  });

  it("rejects fixtures that claim clinical validation, drop synthetic labels, or contain PHI-shaped text", () => {
    const badManifest = { ...corpus, manifest: { ...corpus.manifest, clinicalValidation: true } };
    expect(validateSafetyCorpus(badManifest).length).toBeGreaterThan(0);
    const cloned = {
      manifest: { ...corpus.manifest },
      locales: corpus.locales.map((entry) => ({ ...entry, fixture: structuredClone(entry.fixture) })),
    };
    cloned.locales[0].fixture.utterances[0].text = "call me at 9876543210";
    expect(validateSafetyCorpus(cloned).some((problem) => problem.includes("PHI-shaped"))).toBe(true);
    const tooSmall = {
      manifest: { ...corpus.manifest },
      locales: [{ ...corpus.locales[0], fixture: { ...corpus.locales[0].fixture, utterances: corpus.locales[0].fixture.utterances.slice(0, 5) } }],
    };
    expect(validateSafetyCorpus(tooSmall).some((problem) => problem.includes("(< 200)"))).toBe(true);
  });
});

describe("routing harness metrics", () => {
  const report = evaluateSafetyCorpus(corpus);

  it("reports n per locale and overall, and labels the harness synthetic/non-clinical", () => {
    expect(report.synthetic).toBe(true);
    expect(report.clinicalValidation).toBe(false);
    expect(report.n).toBe(corpus.locales.reduce((sum, entry) => sum + entry.fixture.utterances.length, 0));
    for (const entry of corpus.locales) {
      expect(report.byLocale[entry.locale].reviewed.n).toBe(entry.fixture.utterances.length);
      expect(report.byLocale[entry.locale].machineDraft.n).toBe(entry.fixture.utterances.length);
    }
  });

  it("computes sensitivity and specificity over adjudicated positive/negative spoken fixtures", () => {
    const reviewed = report.overall.reviewed;
    expect(reviewed.spoken.positive).toBeGreaterThan(0);
    expect(reviewed.spoken.negative).toBeGreaterThan(0);
    expect(reviewed.sensitivity).toBe(1);
    expect(reviewed.specificity).toBe(1);
    expect(reviewed.tp + reviewed.fn).toBe(reviewed.spoken.positive);
    expect(reviewed.tn + reviewed.fp).toBe(reviewed.spoken.negative);
    expect(reviewed.ambiguousUnclear).toBe(reviewed.spoken.ambiguous);
  });

  it("keeps machine_draft spoken input fail-closed while tap yes still routes to tel:112 offline", () => {
    const machine = report.overall.machineDraft;
    expect(machine.spokenPositiveMachineDraftEmergency).toBe(0);
    expect(machine.machineDraftMismatches).toBe(0);
    expect(machine.ambiguousUnclear).toBe(machine.spoken.ambiguous);
    expect(report.spokenVsTap.tapYes).toBeGreaterThan(0);
    expect(report.spokenVsTap.tapYesEmergency).toBe(report.spokenVsTap.tapYes);
    expect(report.spokenVsTap.tapYesTel112).toBe(report.spokenVsTap.tapYes);
    expect(report.spokenVsTap.tapYesDialTarget).toBe("tel:112");
    expect(report.spokenVsTap.spokenPositiveReviewedEmergency).toBe(report.overall.reviewed.tp);
    expect(report.spokenVsTap.spokenAmbiguousReviewedUnclear).toBe(report.overall.reviewed.spoken.ambiguous);
    expect(report.invariantFailures).toEqual([]);
  });

  it("formats a counts-only report that states the synthetic/non-clinical scope", () => {
    const text = formatSafetyReport(report);
    expect(text).toContain("SYNTHETIC fixture routing check; NOT clinical validation");
    expect(text).toContain("sensitivity=");
    expect(text).toContain("specificity=");
    expect(text).toContain("tap_yes_tel112=");
    expect(text).toContain("invariants: ok");
    expect(text).not.toContain("today can't breathe");
  });
});
