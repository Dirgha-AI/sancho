import { readFileSync } from "node:fs";
import { summariseGates } from "./lib/report.mjs";

const target = "tests/results/gates.json";
let record;
try {
  record = JSON.parse(readFileSync(target, "utf8"));
} catch {
  console.error(`report: ${target} is missing or unreadable; run npm run gates first`);
  process.exitCode = 1;
  process.exit();
}

const { lines, failed } = summariseGates(record);
console.log("\nGate summary:");
for (const line of lines) {
  console.log(`  ${line}`);
}
if (failed.length > 0) {
  console.error(`\n${failed.length} gate(s) did not pass: ${failed.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log("\nAll gates passed.");
}
