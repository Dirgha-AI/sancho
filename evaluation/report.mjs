// Publish-or-silence report emitter (E6 T5).
//
// Renders per-stratum metrics (Wilson CIs from T1-T3 `computeMetrics`) plus
// the run-provenance block as markdown + JSON. The gate is per estimate:
// any estimate whose denominator is below `minimumN` (default 30) - which
// includes every zero denominator - is rendered as
// "insufficient - not reported" with NO rate, interval, or numerator. Only
// the denominator itself is retained, so the reason for silence is auditable.
// Counts that would leak a suppressed numerator (per-cell confusion, per-case
// rows) are omitted whenever any estimate in the cell is gated.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { computeMetrics } from "./metrics.mjs";

export const REPORT_SCHEMA_VERSION = "E11-REPORT-1";
export const DEFAULT_MINIMUM_N = 30;
export const INSUFFICIENT = "insufficient - not reported";

function resolveMinimumN(options) {
  const minimumN = options.minimumN ?? options.minDenominator ?? DEFAULT_MINIMUM_N;
  if (!Number.isInteger(minimumN) || minimumN < 1) {
    throw new Error(`report: minimumN must be a positive integer, got ${minimumN}`);
  }
  return minimumN;
}

function isEstimateLike(value) {
  return value !== null && typeof value === "object" && Number.isInteger(value.denominator);
}

/**
 * Apply the publish-or-silence gate to one Wilson estimate object.
 * Reported estimates pass through with `reported: true`; gated estimates
 * carry only denominator/minimumN/status/reason - no value, bounds, or
 * numerator (number-shaped silence would still leak the suppressed result).
 */
export function gateEstimate(estimate, minimumN) {
  if (!isEstimateLike(estimate)) {
    throw new Error("report: gateEstimate expects a Wilson estimate with an integer denominator");
  }
  const gate = resolveMinimumN({ minimumN });
  if (estimate.denominator === 0 || estimate.value === null || estimate.value === undefined || estimate.denominator < gate) {
    return {
      method: estimate.method ?? "wilson_score",
      confidenceLevel: estimate.confidenceLevel ?? 0.95,
      denominator: estimate.denominator,
      minimumN: gate,
      status: "insufficient",
      reported: false,
      reason: INSUFFICIENT,
      cause: estimate.denominator === 0 ? "zero_denominator" : "below_minimum_n",
    };
  }
  return { ...estimate, minimumN: gate, reported: true };
}

function gateStratumCell(cell, minimumN) {
  const estimates = {};
  let reported = 0;
  let suppressed = 0;
  for (const [name, estimate] of Object.entries(cell.estimates ?? {})) {
    const gated = gateEstimate(estimate, minimumN);
    estimates[name] = gated;
    if (gated.reported) reported += 1; else suppressed += 1;
  }
  return {
    languageTag: cell.languageTag,
    stratum: cell.stratum,
    denominators: cell.denominators,
    // Confusion counts contain suppressed numerators; publish them only
    // when every estimate in the cell cleared the gate.
    ...(suppressed === 0 ? { confusion: cell.confusion } : {}),
    estimates,
    reportedEstimates: reported,
    suppressedEstimates: suppressed,
  };
}

function gatePack(packReport, minimumN) {
  if (!packReport) return null;
  const strata = (packReport.strata ?? []).map((cell) => gateStratumCell(cell, minimumN));
  const legacy = {};
  for (const [name, estimate] of Object.entries(packReport.legacyPooledEstimates ?? {})) {
    legacy[name] = gateEstimate(estimate, minimumN);
  }
  return {
    pack: packReport.pack ?? null,
    packReview: packReport.packReview ?? null,
    status: packReport.status ?? null,
    denominators: packReport.denominators ?? null,
    strata,
    gatedLegacyPooledEstimates: legacy,
    reportedEstimates: strata.reduce((sum, cell) => sum + cell.reportedEstimates, 0),
    suppressedEstimates: strata.reduce((sum, cell) => sum + cell.suppressedEstimates, 0),
  };
}

function gateExtraction(extraction, minimumN) {
  if (!extraction) return null;
  const byLanguage = {};
  for (const [languageTag, row] of Object.entries(extraction.byLanguage ?? {})) {
    byLanguage[languageTag] = {
      cases: row.cases,
      precision: gateEstimate(row.precision, minimumN),
      recall: gateEstimate(row.recall, minimumN),
    };
  }
  return {
    status: extraction.status ?? null,
    precision: isEstimateLike(extraction.denominators?.precision) ? gateEstimate(extraction.denominators.precision, minimumN) : null,
    recall: isEstimateLike(extraction.denominators?.recall) ? gateEstimate(extraction.denominators.recall, minimumN) : null,
    byLanguage,
    // Span counts are a numerator/denominator pair like any estimate:
    // publish `exact` only when the checked denominator clears the gate.
    spanIntegrity:
      extraction.spanIntegrity && extraction.spanIntegrity.checked >= minimumN
        ? extraction.spanIntegrity
        : {
            checked: extraction.spanIntegrity?.checked ?? 0,
            minimumN,
            status: "insufficient",
            reported: false,
            reason: INSUFFICIENT,
          },
  };
}

function gateMedicine(medicine, minimumN) {
  if (!medicine) return null;
  const rest = { ...medicine };
  delete rest.perCase;
  delete rest.rate;
  delete rest.preserved;
  delete rest.numerator;
  if (isEstimateLike(medicine.rateEstimate)) {
    return { ...rest, rateEstimate: gateEstimate(medicine.rateEstimate, minimumN) };
  }
  return {
    ...rest,
    rateEstimate: {
      denominator: medicine.denominator ?? medicine.evaluable ?? 0,
      minimumN,
      status: "insufficient",
      reported: false,
      reason: INSUFFICIENT,
      cause: (medicine.denominator ?? medicine.evaluable ?? 0) === 0 ? "zero_denominator" : "below_minimum_n",
    },
  };
}

/**
 * Build the gated report object (JSON-ready) from a `computeMetrics` result.
 * Options: {minimumN?, freezeManifest?}. `perCase` rows are never copied:
 * they would publish outcome-by-outcome numbers the gate exists to silence.
 */
export function buildReport(metrics, options = {}) {
  if (metrics === null || typeof metrics !== "object") {
    throw new Error("report: buildReport expects a computeMetrics result object");
  }
  const minimumN = resolveMinimumN(options);
  const packs = {
    shippedPack: gatePack(metrics.redFlags?.shippedPack, minimumN),
    reviewedHarnessPack: gatePack(metrics.redFlags?.reviewedHarnessPack, minimumN),
  };
  const suppressedEstimates =
    (packs.shippedPack?.suppressedEstimates ?? 0) + (packs.reviewedHarnessPack?.suppressedEstimates ?? 0);
  const reportedEstimates =
    (packs.shippedPack?.reportedEstimates ?? 0) + (packs.reviewedHarnessPack?.reportedEstimates ?? 0);
  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    status: metrics.status ?? "scaffold_pending_collection",
    synthetic: metrics.synthetic ?? null,
    containsPHI: metrics.containsPHI ?? null,
    note: metrics.note ?? "Metrics describe the synthetic fixture set only. They are not clinical accuracy claims.",
    gate: {
      minimumN,
      rule: `publish-or-silence: estimates with denominator below minimumN=${minimumN} (including zero denominators) render as "${INSUFFICIENT}" with no rate, interval, or numerator`,
    },
    provenance: metrics.runProvenance ?? null,
    runProvenance: metrics.runProvenance ?? null,
    freeze: options.freezeManifest ?? null,
    packs,
    extraction: gateExtraction(metrics.extraction, minimumN),
    medicinePreservation: gateMedicine(metrics.medicinePreservation, minimumN),
    summary: {
      strataCells: (packs.shippedPack?.strata.length ?? 0) + (packs.reviewedHarnessPack?.strata.length ?? 0),
      reportedEstimates,
      suppressedEstimates,
    },
  };
}

const pct = (value) => `${(value * 100).toFixed(1)}%`;
const ciText = (estimate) => `[${pct(estimate.lower)}, ${pct(estimate.upper)}] Wilson ${Math.round(estimate.confidenceLevel * 100)}%`;

function estimateRow(languageTag, stratum, name, estimate) {
  if (!estimate.reported) {
    return `| ${languageTag} | ${stratum} | ${name} | -/${estimate.denominator} | ${INSUFFICIENT} |`;
  }
  return `| ${languageTag} | ${stratum} | ${name} | ${estimate.numerator}/${estimate.denominator} | ${pct(estimate.value)} ${ciText(estimate)} |`;
}

export function renderMarkdownReport(report) {
  const lines = [];
  lines.push("# E11 evaluation report (synthetic fixtures)");
  lines.push("");
  lines.push(`- Status: \`${report.status}\``);
  lines.push(`- Synthetic: ${report.synthetic} · containsPHI: ${report.containsPHI}`);
  lines.push(`- Gate: ${report.gate.rule}`);
  lines.push("");
  const provenance = report.provenance ?? {};
  lines.push("## Provenance");
  lines.push("");
  lines.push(`- Harness version: ${provenance.harnessVersion ?? "not_supplied"}`);
  lines.push(`- Commit SHA: ${provenance.commitSha ?? "not_supplied"} (${provenance.commitShaStatus ?? "not_supplied"})`);
  lines.push(`- Schema version: ${provenance.schemaVersion ?? "not_supplied"}`);
  lines.push(`- Fixture manifest SHA-256: ${provenance.fixtureManifestSha256 ?? "not_supplied"}`);
  for (const [name, pack] of Object.entries(provenance.packs ?? {})) {
    lines.push(`- Pack ${name}: review=${pack.packReview}, version=${pack.version ?? "not_present_in_pack"}, sha256=${pack.packSha256}`);
  }
  if (report.freeze) {
    const freeze = report.freeze;
    lines.push(`- Frozen case set: ${freeze.caseSetVersion} · pack=${freeze.packVersion ?? "not_present_in_pack"} · commit=${freeze.commitSha} · frozenAt=${freeze.frozenAt ?? freeze.timestamp} · caseSetSha256=${freeze.caseSetSha256 ?? freeze.manifestDigest}`);
    lines.push(`- Frozen exclusions: ${freeze.exclusionsCount ?? (freeze.exclusions?.length ?? 0)}`);
  }
  lines.push("");
  lines.push("## Red-flag strata (per languageTag x stratum, never pooled)");
  lines.push("");
  for (const [packName, pack] of Object.entries(report.packs ?? {})) {
    if (!pack) continue;
    lines.push(`### ${packName} (packReview: ${pack.packReview})`);
    lines.push("");
    lines.push("| languageTag | stratum | estimate | numerator/denominator | result |");
    lines.push("|---|---|---|---|---|");
    if (pack.strata.length === 0) {
      lines.push("| - | - | - | - | no strata |");
    }
    for (const cell of pack.strata) {
      for (const [name, estimate] of Object.entries(cell.estimates)) {
        lines.push(estimateRow(cell.languageTag, cell.stratum, name, estimate));
      }
    }
    lines.push("");
  }
  lines.push("## Extraction by language");
  lines.push("");
  lines.push("| languageTag | estimate | numerator/denominator | result |");
  lines.push("|---|---|---|---|");
  const byLanguage = report.extraction?.byLanguage ?? {};
  const languageTags = Object.keys(byLanguage).sort();
  if (languageTags.length === 0) lines.push("| - | - | - | no extraction rows |");
  for (const languageTag of languageTags) {
    for (const name of ["precision", "recall"]) {
      const estimate = byLanguage[languageTag][name];
      if (!estimate.reported) {
        lines.push(`| ${languageTag} | ${name} | -/${estimate.denominator} | ${INSUFFICIENT} |`);
      } else {
        lines.push(`| ${languageTag} | ${name} | ${estimate.numerator}/${estimate.denominator} | ${pct(estimate.value)} ${ciText(estimate)} |`);
      }
    }
  }
  lines.push("");
  lines.push("Cells below the minimum denominator render as \"insufficient - not reported\": no rate, interval, or numerator is published for them. Status remains `scaffold_pending_collection`; nothing here is a clinical claim.");
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderJsonReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}

// CLI:
//   node evaluation/report.mjs [--commit-sha <sha>] [--minimum-n 30]
//     [--json <path>] [--markdown <path>] [--out-dir <dir>] [--freeze-manifest <path>]
// With no output flags, markdown is printed to stdout.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const argv = process.argv.slice(2);
    const flagValue = (name) => {
      const index = argv.indexOf(name);
      return index !== -1 ? argv[index + 1] : undefined;
    };
    const minimumRaw = flagValue("--minimum-n");
    const freezePath = flagValue("--freeze-manifest");
    const freezeManifest = freezePath === undefined ? undefined : JSON.parse(readFileSync(path.resolve(freezePath), "utf8"));
    const metrics = computeMetrics(undefined, { commitSha: flagValue("--commit-sha") });
    const report = buildReport(metrics, {
      minimumN: minimumRaw === undefined ? undefined : Number(minimumRaw),
      freezeManifest,
    });
    const writeTo = (target, contents) => {
      const resolved = path.resolve(target);
      mkdirSync(path.dirname(resolved), { recursive: true });
      writeFileSync(resolved, contents);
    };
    const outDir = flagValue("--out-dir");
    const jsonPath = flagValue("--json") ?? (outDir === undefined ? undefined : path.join(outDir, "report.json"));
    const mdPath = flagValue("--markdown") ?? (outDir === undefined ? undefined : path.join(outDir, "report.md"));
    if (jsonPath !== undefined) writeTo(jsonPath, renderJsonReport(report));
    if (mdPath !== undefined) writeTo(mdPath, renderMarkdownReport(report));
    if (jsonPath === undefined && mdPath === undefined) {
      process.stdout.write(renderMarkdownReport(report));
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
