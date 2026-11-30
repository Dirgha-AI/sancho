import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { GATE_STEPS } from "./lib/gates.mjs";
const outcomes = []; let exitCode = 0;
function runStep(step) { console.log(`\n== gate: ${step.name} ==`); const started = Date.now(); return new Promise((resolve) => { const child = spawn(`${step.command} ${step.args.join(" ")}`, { stdio: "inherit", shell: true }); child.on("error", () => resolve(1)); child.on("exit", (code) => { const result = code ?? 1; outcomes.push({ step: step.name, result: result === 0 ? "pass" : "fail", exitCode: result, durationMs: Date.now() - started }); resolve(result); }); }); }
for (const step of GATE_STEPS) { const code = await runStep(step); if (code !== 0) { exitCode = code; break; } }
const records = GATE_STEPS.map((step, index) => outcomes[index] ?? { step: step.name, result: "not_run", exitCode: null, durationMs: null });
mkdirSync("tests/results", { recursive: true }); writeFileSync("tests/results/gates.json", JSON.stringify({ startedAt: new Date().toISOString(), gates: records }, null, 2));
const report = spawn("npm run report", { stdio: "inherit", shell: true }); const reportCode = await new Promise((resolve) => { report.on("exit", (code) => resolve(code ?? 1)); });
if (reportCode !== 0 && exitCode === 0) exitCode = reportCode;
process.exitCode = exitCode;
