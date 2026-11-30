import { spawn } from "node:child_process";
function run(command, env = {}) { return new Promise((resolve) => { const child = spawn(command, { stdio: "inherit", shell: true, env: { ...process.env, ...env } }); child.on("exit", (code) => resolve(code ?? 1)); }); }
const build = await run("npm run build", { VITE_DESIGN_GALLERY: "true", VITE_DEMO_MODE: "true" });
if (build !== 0) process.exit(build);
process.exitCode = await run("npx playwright test --config tests/e2e/playwright.config.ts", { VITE_DESIGN_GALLERY: "true", VITE_DEMO_MODE: "true" });
