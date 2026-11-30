import { existsSync, readFileSync } from "node:fs";
export const MANDATORY_PROPERTY_SPECS = ["02", "05", "07", "08"];
export function parsePropertyDefs(designs) {
  const defs = [];
  for (const { spec, source } of designs) for (const match of source.matchAll(/\*\*Property (\d+)\.\*\*([\s\S]*?)(?=\n\*\*Property \d+\.\*\*|\n##|$)/g)) {
    const id = `S${spec} P${match[1]}`; const body = match[2].replace(/\s+/g, " ").trim();
    const req = [...body.matchAll(/Requirements\s+(\d+(?:\.\d+)?)/gi)].map((match) => `R${match[1]}`);
    defs.push({ id, spec, text: body.replace(/_Validates:.*$/i, "").trim(), requirements: req });
  }
  return defs;
}
export function selectClaimedProperties(defs, titles) {
  const claimed = new Set();
  for (const title of titles) for (const match of title.matchAll(/\bS(\d{2}) P(\d+)\b/g)) claimed.add(`S${match[1]} P${match[2]}`);
  return defs.map((def) => ({ ...def, claimed: claimed.has(def.id) }));
}
export function sanitiseError(message) { return String(message).split("\n", 1)[0].slice(0, 200); }
export function renderPerf(records) {
  const value = (x) => x === null || x === undefined ? "missing" : String(x);
  return `# Performance\n\n| Route | Load ms | LCP ms | JS heap bytes | Transfer gzip bytes |\n|---|---:|---:|---:|---:|\n${records.map((r) => `| ${r.route} | ${value(r.loadMs)} | ${value(r.lcpMs)} | ${value(r.jsHeapBytes)} | ${value(r.transferGzipBytes)} |`).join("\n")}\n`;
}
export function renderTestReport(input) {
  const gateRows = input.gates.map((g) => `| ${g.step} | ${g.result} | ${g.exitCode ?? "missing"} |`).join("\n");
  const propertyRows = input.properties.map((p) => `| ${p.id} | ${p.requirements.join(", ") || "none"} | ${p.result} |`).join("\n");
  const failures = input.e2e.filter((x) => x.result === "fail").map((x) => `- **${x.title}**: ${sanitiseError(x.error ?? "failed")}`).join("\n") || "- None recorded.";
  const e2eRows = input.e2e.map((x) => `| ${x.title} | ${x.requirements.join(", ") || "untagged"} | ${x.result} |`).join("\n") || "| None | none | not run |";
  return `# Sancho test report\n\n- Date (UTC): ${input.date}\n- Commit: ${input.commit}\n- Dirty: ${input.dirty === null ? "unknown" : input.dirty}\n\n## Gates\n\n| Step | Result | Exit code |\n|---|---|---:|\n${gateRows || "| None | not run | missing |"}\n\n## Properties\n\n| ID | Requirements | Result |\n|---|---|---|\n${propertyRows || "| None | none | not run |"}\n\n## End-to-end and accessibility\n\n| Test | Requirements | Result |\n|---|---|---|\n${e2eRows}\n\n## Performance\n\nSee [perf.md](perf.md).\n\n## Failures\n\n${failures}\n\n## Known gaps\n\n${input.knownGaps.map((x) => `- ${x}`).join("\n") || "- None recorded."}\n\n## Checked by hand\n\n${input.byHand.map((x) => `- ${x}`).join("\n") || "- None recorded."}\n`;
}
export function readJson(path, fallback) { return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : fallback; }
