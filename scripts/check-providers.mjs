import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Operator check for the real ASR/TTS/chat (and translate/OCR/extract/LID)
 * provider wiring — booleans only, never values.
 *
 * Mirrors `apps/api/src/providers/factory.ts` + `apps/api/src/server.ts`:
 * the server reads keys from its environment, passes them to `createApp`,
 * and the factory builds a provider slice only when the key is non-blank
 * (whitespace-only counts as unconfigured, exactly as the factory checks).
 * This script therefore reports presence per env var, never the value, and
 * never calls any provider.
 *
 * Names that look plausible but are NOT read by the standalone server are
 * deliberately absent: Nebius is read as `NEBIUS_API_TOKEN` (not the
 * provider-docs name `NEBIUS_API_KEY`), and there is no `HEYGEN_*` server
 * env var — HeyGen TTS rides the OpenRouter key, and the embedder-only
 * HeyGen slice is wired via `deps.heyGenKey`, not the environment.
 */

const PROVIDER_MODE_VALUES = new Set(["demo", "gemini", "sarvam", "whisper", "wisprflow"]);

/**
 * One row per provider slice `createProviders` can merge.
 * `requires` lists every env var that must be non-blank for the slice to
 * exist; `routes` are the gateway routes the slice can serve.
 */
export const PROVIDER_CHECKS = Object.freeze([
  Object.freeze({
    provider: "openrouter-chat",
    routes: Object.freeze(["chat"]),
    requires: Object.freeze(["OPENROUTER_API_KEY"]),
  }),
  Object.freeze({
    provider: "openrouter-asr",
    routes: Object.freeze(["asr"]),
    requires: Object.freeze(["OPENROUTER_API_KEY"]),
  }),
  Object.freeze({
    provider: "heygen-tts",
    routes: Object.freeze(["tts"]),
    requires: Object.freeze(["OPENROUTER_API_KEY"]),
  }),
  Object.freeze({
    provider: "elevenlabs-tts",
    routes: Object.freeze(["tts"]),
    requires: Object.freeze(["ELEVENLABS_API_KEY"]),
  }),
  Object.freeze({
    provider: "nebius-chat",
    routes: Object.freeze(["chat"]),
    requires: Object.freeze(["NEBIUS_API_TOKEN"]),
  }),
  Object.freeze({
    provider: "subq-chat",
    routes: Object.freeze(["chat"]),
    requires: Object.freeze(["SUBQ_API_KEY"]),
  }),
  Object.freeze({
    provider: "gemini",
    routes: Object.freeze(["ocr", "extract", "chat"]),
    requires: Object.freeze(["GEMINI_API_KEY"]),
  }),
  Object.freeze({
    provider: "sarvam",
    routes: Object.freeze(["asr", "translate", "tts", "lid", "ocr", "extract"]),
    requires: Object.freeze(["SARVAM_API_KEY"]),
  }),
  Object.freeze({
    provider: "smallest-tts",
    routes: Object.freeze(["tts"]),
    requires: Object.freeze(["SMALLEST_API_KEY"]),
  }),
  Object.freeze({
    provider: "whisper-asr",
    routes: Object.freeze(["asr"]),
    requires: Object.freeze(["WHISPER_API_KEY", "WHISPER_API_URL"]),
  }),
  Object.freeze({
    provider: "wisprflow-asr",
    routes: Object.freeze(["asr"]),
    requires: Object.freeze(["WISPRFLOW_API_KEY"]),
  }),
  Object.freeze({
    provider: "sancho-speech",
    routes: Object.freeze(["asr", "tts"]),
    requires: Object.freeze(["SANCHO_SPEECH_URL"]),
  }),
]);

function isPresent(env, name) {
  return (env[name] ?? "").trim().length > 0;
}

/** Effective provider mode, mirroring config.ts/factory.ts defaults. The raw value is an enum, never a secret. */
export function effectiveProviderMode(env) {
  const demoMode = (env.DEMO_MODE ?? "").trim().toLowerCase() === "true";
  const raw = (env.PROVIDER_MODE ?? "").trim().toLowerCase();
  if (PROVIDER_MODE_VALUES.has(raw)) return { providerMode: raw, providerModeValid: true, demoMode };
  if (raw !== "") return { providerMode: "invalid", providerModeValid: false, demoMode };
  return { providerMode: demoMode ? "demo" : "sarvam", providerModeValid: true, demoMode };
}

/**
 * Reports each provider slice as CONFIGURED/UNCONFIGURED from an env-like
 * object. The result holds booleans and env-var *names* only — a value from
 * `env` can never appear in it.
 */
export function checkProviders(env) {
  const { providerMode, providerModeValid, demoMode } = effectiveProviderMode(env);
  return {
    demoMode,
    providerMode,
    providerModeValid,
    providers: PROVIDER_CHECKS.map((check) => {
      const present = Object.fromEntries(check.requires.map((name) => [name, isPresent(env, name)]));
      return {
        provider: check.provider,
        routes: [...check.routes],
        env: [...check.requires],
        present,
        configured: check.requires.every((name) => present[name]),
        status: check.requires.every((name) => present[name]) ? "CONFIGURED" : "UNCONFIGURED",
      };
    }),
  };
}

/** One operator line per provider, plus a mode line. Names and statuses only. */
export function formatProviderChecks(report) {
  const lines = [
    `mode: demoMode=${report.demoMode} providerMode=${report.providerMode}${report.providerModeValid ? "" : " (invalid PROVIDER_MODE: server refuses to boot)"}`,
  ];
  for (const row of report.providers) {
    lines.push(`${row.provider} (${row.routes.join(",")}): ${row.status} [${row.env.join(", ")}]`);
  }
  return lines.join("\n");
}

/**
 * Parses env-file text into a Map of name -> value for internal presence
 * checks only. Callers must never print the values. Handles blank lines,
 * comments, `export ` prefixes and one pair of surrounding quotes.
 */
export function parseEnvFileValues(text) {
  const values = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const body = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const eq = body.indexOf("=");
    if (eq === -1) continue;
    const name = body.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    let value = body.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    values.set(name, value);
  }
  return values;
}

function usage() {
  return [
    "Usage: node scripts/check-providers.mjs [--env-file <path>] [--json]",
    "Reports each provider slice as CONFIGURED/UNCONFIGURED (booleans only, never values).",
    "Without --env-file the current process environment is checked.",
    "With --env-file, values in that file take precedence for keys it sets (e.g. /etc/sancho/sancho.env).",
  ].join("\n");
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  let envFile = undefined;
  let json = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--json") json = true;
    else if (args[i] === "--env-file") {
      envFile = args[i + 1];
      i += 1;
      if (envFile === undefined) {
        console.error(usage());
        process.exitCode = 2;
      }
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log(usage());
    } else {
      console.error(`unknown argument: ${args[i]}`);
      console.error(usage());
      process.exitCode = 2;
    }
  }
  if (process.exitCode !== 2) {
    let env = { ...process.env };
    if (envFile !== undefined) {
      let text;
      try {
        text = readFileSync(envFile, "utf8");
      } catch {
        console.error("check-providers: env file could not be read");
        process.exitCode = 1;
      }
      if (text !== undefined) env = { ...env, ...Object.fromEntries(parseEnvFileValues(text)) };
    }
    if (process.exitCode !== 1) {
      const report = checkProviders(env);
      console.log(json ? JSON.stringify(report, null, 2) : formatProviderChecks(report));
    }
  }
}
