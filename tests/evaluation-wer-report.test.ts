import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FREEZE_MANIFEST_NAME, freezeCaseSet } from "../evaluation/freeze.mjs";
import {
  INSUFFICIENT,
  assertCorpusMatchesFreeze,
  buildWerReport,
  renderJsonWerReport,
  renderMarkdownWerReport,
} from "../evaluation/wer/report.mjs";

// E6 integration (evaluation/wer/report.mjs + run.mjs): frozen en corpus ->
// deterministic perturbed hypotheses -> per-languageTag x SNR cells scored
// through wer/score.mjs, gated publish-or-silence at the design section 4.3
// powered thresholds. Text only: no audio, no provider.

const root = resolve(import.meta.dirname, "..");
const corpusDir = resolve(root, "evaluation/wer-corpus");
const enBytes = readFileSync(join(corpusDir, "scripts-en.json"));
const enDoc: any = JSON.parse(enBytes.toString("utf8"));
const enSha = createHash("sha256").update(enBytes).digest("hex");
const COMMIT = "7269e14b3315727a55f0af4e7deafa84ed6f8c5d";
const SPEAKERS = ["spk-01", "spk-02", "spk-03", "spk-04", "spk-05", "spk-06"];

const tempDirs: string[] = [];
function makeTemp(prefix = "wer-report-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function freezeEnCorpus() {
  const outputDir = join(makeTemp("wer-freeze-"), "v1");
  const manifest = freezeCaseSet({
    inputDir: corpusDir,
    files: ["scripts-en.json"],
    outputDir,
    caseSetVersion: "wer-v1",
    packVersion: null,
    commitSha: COMMIT,
    timestamp: "2026-12-13T00:00:00.000Z",
  });
  return { outputDir, manifest };
}

/** Deterministic planted errors: negation flip, decimal shift, insertion. */
function perturbed(script: any, index: number): string {
  if (script.id === "en-wer-002") return script.text.replace("do not have", "have");
  if (script.id === "en-wer-014") return script.text.replace("zero point five", "five");
  if (index % 10 === 9) return `${script.text.replace(/\.$/, "")} please.`;
  return script.text;
}

function rowsFor(snrDb: number, scripts: any[], reps = 1) {
  const rows: any[] = [];
  scripts.forEach((script, i) => {
    for (let rep = 0; rep < reps; rep += 1) {
      rows.push({
        id: script.id,
        languageTag: "en",
        snrDb,
        hypothesis: perturbed(script, i),
        speakerId: SPEAKERS[(i + rep) % SPEAKERS.length],
      });
    }
  });
  return rows;
}

const LOWERED = {
  minUtterances: 4,
  minBaseScripts: 4,
  minSpeakers: 2,
  minRefWords: 10,
  minTokenOpportunities: 2,
  maxAbstentionRate: 0.2,
};

describe("WER report pipeline: powered cell publishes at design defaults, small cell silences", () => {
  it("scores 60 scripts x 3 speakers at SNR 20 and silences a 2-row SNR 0 cell", () => {
    const { manifest } = freezeEnCorpus();
    const rows = [
      ...rowsFor(20, enDoc.scripts, 3),
      { id: "en-wer-001", languageTag: "en", snrDb: 0, hypothesis: "I have chest pain.", speakerId: "spk-01" },
      { id: "en-wer-002", languageTag: "en", snrDb: 0, hypothesis: "I do not have chest pain.", speakerId: "spk-02" },
    ];
    const report: any = buildWerReport({
      corpora: { en: enDoc },
      hypotheses: rows,
      freezeManifest: manifest,
      corpusHashes: { en: enSha },
      bootstrapResamples: 100,
    });

    expect(report.schemaVersion).toBe("WER-REPORT-1");
    expect(report.status).toBe("scaffold_pending_collection");
    expect(report.summary).toMatchObject({ cells: 2, reportedCells: 1, silencedCells: 1 });
    expect(report.provenance.freeze.caseSetSha256).toBe(manifest.caseSetSha256);
    expect(report.provenance.corpora.en.sha256).toBe(enSha);
    expect(report.provenance.scorer).toMatchObject({ scorerVersion: "wer-scorer-v1", normVersion: "wer-norm-v1" });

    const powered = report.cells.find((cell: any) => cell.snrCell === "20");
    expect(powered.reported).toBe(true);
    expect(powered.gate.reasons).toEqual([]);
    expect(powered.coverage).toMatchObject({ received: 180, answered: 180, abstained: 0, distinctBaseScriptsAnswered: 60, distinctSpeakersAnswered: 6 });
    // Hand-computed planted errors: en-wer-002 drops "do not" (2 deletions
    // x 3 reps), en-wer-014 "zero point five" -> "five" (1 substitution
    // x 3), every 10th script (indices 9..59) gains "please" (1 insertion
    // x 6 scripts x 3 reps) = 6 + 3 + 18 = 27 errors over 1587 canonical
    // ref words (529/script-bank x 3).
    expect(powered.wer).toMatchObject({ reported: true, errors: 27, refWords: 1587 });
    expect(powered.wer.microRate).toBeCloseTo(27 / 1587, 12);
    expect(powered.wer.clusterBootstrap.status).toBe("available");
    expect(powered.entityPreservation).toMatchObject({ reported: true, numerator: 222, denominator: 225 });
    expect(powered.entityPreservation.lower).toBeLessThan(powered.entityPreservation.value);
    expect(powered.entityPreservation.upper).toBeGreaterThan(powered.entityPreservation.value);
    expect(powered.numberPreservation).toMatchObject({ reported: true, correct: 138, total: 141, decimalShifts: 3, criticalShifts: 3 });
    expect(powered.negation.accuracy).toMatchObject({ reported: true, numerator: 177, denominator: 180 });
    // Directional negation denominators (93 negated, 87 affirmed) are each
    // below the 100-opportunity token gate, so they silence individually
    // while the 180-denominator accuracy publishes.
    expect(powered.negation.negated.estimate).toMatchObject({ status: "insufficient", reported: false, denominator: 93 });
    expect(powered.negation.negated.estimate).not.toHaveProperty("value");
    expect(powered.negation.affirmed.estimate).not.toHaveProperty("value");
    expect(powered.abstentionRate).toMatchObject({ reported: true, value: 0, denominator: 180 });

    const small = report.cells.find((cell: any) => cell.snrCell === "0");
    expect(small.reported).toBe(false);
    expect(small.status).toBe("insufficient");
    expect(small.gate.reasons).toEqual(
      expect.arrayContaining(["below_minimum_utterances", "below_minimum_base_scripts", "below_minimum_speakers", "below_minimum_ref_words"]),
    );
    expect(small.wer).not.toHaveProperty("microRate");
    expect(small.wer).not.toHaveProperty("errors");
    expect(small.entityPreservation).toMatchObject({ status: "insufficient", reported: false, denominator: 2 });
    expect(small.entityPreservation).not.toHaveProperty("value");
    expect(small.entityPreservation).not.toHaveProperty("numerator");
    expect(small.negation.accuracy).not.toHaveProperty("value");

    const markdown = renderMarkdownWerReport(report);
    expect(markdown).toContain("en | 20 dB");
    expect(markdown).toContain("cluster bootstrap");
    const smallRow = markdown.split("\n").find((line: string) => line.startsWith("| en | 0 dB |"));
    expect(smallRow).toContain(INSUFFICIENT);
    expect(smallRow).not.toContain("%");
    expect(JSON.parse(renderJsonWerReport(report)).summary.cells).toBe(2);
  });

  it("computes a hand-verified small cell exactly (WER 2/20, one negation flip, one abstention)", () => {
    const { manifest } = freezeEnCorpus();
    const scripts = enDoc.scripts.slice(0, 5);
    const rows = [
      ...rowsFor(10, scripts.slice(0, 4)),
      { id: "en-wer-005", languageTag: "en", snrDb: 10, speakerId: "spk-01", status: "error" },
    ];
    const report: any = buildWerReport({
      corpora: { en: enDoc },
      hypotheses: rows,
      freezeManifest: manifest,
      corpusHashes: { en: enSha },
      minimums: LOWERED,
      bootstrapResamples: 50,
    });
    const cell = report.cells[0];
    expect(cell.reported).toBe(true);
    // en-wer-001..004: 4 + 6 + 4 + 6 = 20 canonical ref words; only the
    // en-wer-002 negation flip ("do not" deleted) errors -> WER 0.1.
    expect(cell.wer).toMatchObject({ errors: 2, refWords: 20, substitutions: 0, deletions: 2, insertions: 0 });
    expect(cell.wer.microRate).toBeCloseTo(0.1, 12);
    expect(cell.coverage).toMatchObject({ received: 5, answered: 4, abstained: 1, abstentionsByReason: { error: 1 } });
    expect(cell.entityPreservation).toMatchObject({ reported: true, numerator: 4, denominator: 4 });
    expect(cell.negation.accuracy).toMatchObject({ reported: true, numerator: 3, denominator: 4 });
    expect(cell.negation.negated).toMatchObject({ total: 2, flips: 1 });
    expect(cell.abstentionRate.value).toBeCloseTo(0.2, 12);
  });
});

describe("WER report pipeline: freeze gate and integrity failures are loud", () => {
  it("silences every cell when no freeze manifest is supplied", () => {
    const report: any = buildWerReport({
      corpora: { en: enDoc },
      hypotheses: rowsFor(10, enDoc.scripts.slice(0, 4)),
      minimums: LOWERED,
      bootstrapResamples: 10,
    });
    expect(report.cells[0].reported).toBe(false);
    expect(report.cells[0].gate.reasons).toContain("missing_freeze_manifest");
    expect(report.provenance.freeze).toMatchObject({ present: false, status: "missing_freeze_manifest" });
    expect(report.cells[0].wer).not.toHaveProperty("microRate");
  });

  it("throws on a corpus hash mismatch against the freeze manifest", () => {
    const { manifest } = freezeEnCorpus();
    expect(() =>
      assertCorpusMatchesFreeze(manifest, { en: "0".repeat(64) }, ["en"]),
    ).toThrow(/freeze hash mismatch for corpus "scripts-en\.json"/);
    expect(() =>
      buildWerReport({
        corpora: { en: enDoc },
        hypotheses: rowsFor(10, enDoc.scripts.slice(0, 2)),
        freezeManifest: manifest,
        corpusHashes: { en: "f".repeat(64) },
        bootstrapResamples: 10,
      }),
    ).toThrow(/freeze hash mismatch/);
    expect(() => assertCorpusMatchesFreeze(manifest, {}, ["hi"])).toThrow(/does not list corpus file "scripts-hi\.json"/);
  });

  it("throws when the freeze directory itself was tampered with", () => {
    const { outputDir } = freezeEnCorpus();
    writeFileSync(join(outputDir, "scripts-en.json"), `${readFileSync(join(outputDir, "scripts-en.json"), "utf8")}tampered`);
    expect(() =>
      buildWerReport({
        corpora: { en: enDoc },
        hypotheses: rowsFor(10, enDoc.scripts.slice(0, 2)),
        freezeDir: outputDir,
        corpusHashes: { en: enSha },
        bootstrapResamples: 10,
      }),
    ).toThrow(/freeze verification failed/);
    expect(existsSync(join(outputDir, FREEZE_MANIFEST_NAME))).toBe(true);
  });

  it("throws on duplicate utterances, unknown ids, out-of-order rows, and pooled/mismatched tags", () => {
    const base = { corpora: { en: enDoc }, hypotheses: [] as any[], minimums: LOWERED, bootstrapResamples: 0 };
    const row = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      languageTag: "en",
      snrDb: 10,
      hypothesis: "I have chest pain.",
      speakerId: "spk-01",
      ...extra,
    });
    expect(() => buildWerReport({ ...base, hypotheses: [row("en-wer-001"), row("en-wer-001")] })).toThrow(/duplicate hypothesis utterance/);
    expect(() => buildWerReport({ ...base, hypotheses: [row("en-wer-999")] })).toThrow(/unknown hypothesis id "en-wer-999"/);
    expect(() => buildWerReport({ ...base, hypotheses: [row("en-wer-002"), row("en-wer-001")] })).toThrow(/out of reference order/);
    expect(() => buildWerReport({ ...base, hypotheses: { en: [row("en-wer-001", { languageTag: "hi" })] } })).toThrow(/does not match corpus languageTag "en"/);
    expect(() => buildWerReport({ ...base, hypotheses: [row("en-wer-001", { languageTag: "hi" })] })).toThrow(/no corpus was supplied for it/);
    expect(() => buildWerReport({ ...base, hypotheses: [row("en-wer-001", { languageTag: "hi/hi-Latn" })] })).toThrow(/refusing pooled languageTag/);
    expect(() =>
      buildWerReport({ corpora: { "hi/hi-Latn": enDoc } as any, hypotheses: [], minimums: LOWERED }),
    ).toThrow(/refusing pooled languageTag/);
  });
});

describe("WER report CLI (evaluation/wer/run.mjs)", () => {
  const runCli = (...args: string[]) =>
    spawnSync(process.execPath, [resolve(root, "evaluation/wer/run.mjs"), ...args], { encoding: "utf8" });

  it("writes JSON + markdown reports for a lowered-gate run, then fails loud on a tampered freeze", () => {
    const { outputDir } = freezeEnCorpus();
    const work = makeTemp("wer-cli-");
    const hypPath = join(work, "transcripts-en.jsonl");
    const rows = [...rowsFor(10, enDoc.scripts.slice(0, 6)), { id: "en-wer-001", languageTag: "en", snrDb: 0, hypothesis: "I have chest pain.", speakerId: "spk-01" }];
    writeFileSync(hypPath, `${rows.map((r: any) => JSON.stringify(r)).join("\n")}\n`);
    const outJson = join(work, "wer-report.json");
    const outMd = join(work, "wer-report.md");
    const loweredFlags = [
      "--min-utterances", "4", "--min-base-scripts", "4", "--min-speakers", "2",
      "--min-ref-words", "10", "--min-token-opportunities", "2", "--bootstrap", "50",
    ];
    const ok = runCli("--freeze-dir", outputDir, "--hyp-en", hypPath, "--out", outJson, "--markdown", outMd, ...loweredFlags);
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ cells: 2, reportedCells: 1, silencedCells: 1 });
    const report = JSON.parse(readFileSync(outJson, "utf8"));
    expect(report.schemaVersion).toBe("WER-REPORT-1");
    expect(report.provenance.freeze.present).toBe(true);
    expect(report.provenance.corpora.en.sha256).toBe(enSha);
    const markdown = readFileSync(outMd, "utf8");
    expect(markdown).toContain("en | 10 dB");
    expect(markdown).toContain(INSUFFICIENT);
    const silentRow = markdown.split("\n").find((line: string) => line.startsWith("| en | 0 dB |"));
    expect(silentRow).toContain(INSUFFICIENT);
    expect(silentRow).not.toContain("%");

    writeFileSync(join(outputDir, "scripts-en.json"), "tampered");
    const refusedOut = join(work, "should-not-exist.json");
    const bad = runCli("--freeze-dir", outputDir, "--hyp-en", hypPath, "--out", refusedOut, ...loweredFlags);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/wer-report: freeze verification failed/);
    expect(existsSync(refusedOut)).toBe(false);
  });

  it("exits 2 with usage when no hypothesis file is given", () => {
    const bad = runCli("--freeze-dir", makeTemp("wer-cli-empty-"));
    expect(bad.status).toBe(2);
    expect(bad.stderr).toMatch(/usage:/);
  });
});
