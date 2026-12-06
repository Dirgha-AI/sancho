import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import type { SigningKeyPair } from "@sancho/governance";
import { createApp } from "./app.js";
import { ConfigError, loadConfig, loadDotEnv } from "./config.js";
import { signingKeyPairFromPrivateKeyPem } from "./governance/receipt-issuance.js";
import { JsonFileCaseStore, MemoryCaseStore, type CaseStore } from "./store/case-store.js";
import { SqliteCaseStore } from "./store/sqlite-case-store.js";

// apps/api/src and apps/api/dist are both three levels below the repository root.
loadDotEnv(new URL("../../../.env", import.meta.url));

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

/** Reads the trusted clinician public keys from the environment. A blank or invalid value yields no trusted keys. */
function trustedClinicianKeys(): string[] {
  const raw = (process.env.CLINICIAN_TRUSTED_KEYS ?? "").trim();
  if (raw === "") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Reads the receipt signing key from the environment. Unset means the app generates an ephemeral pair.
 * An invalid value fails startup closed here, rather than failing the first approval request.
 */
function receiptSigningKeyPair(): SigningKeyPair | undefined {
  const raw = process.env.RECEIPT_SIGNING_PRIVATE_KEY_PEM;
  if (raw === undefined || raw.trim() === "") return undefined;
  try {
    return signingKeyPairFromPrivateKeyPem(raw);
  } catch {
    console.error("RECEIPT_SIGNING_PRIVATE_KEY_PEM must be a valid Ed25519 private key");
    process.exit(1);
  }
}

const receiptSigningKeys = receiptSigningKeyPair();
if (receiptSigningKeys === undefined) {
  console.log(
    "Receipt signing uses an ephemeral key for this process; set RECEIPT_SIGNING_PRIVATE_KEY_PEM to pin it.",
  );
}

let store: CaseStore;
try {
  // DATABASE_URL was already validated in loadConfig. This build ships no PostgreSQL
  // driver, so selecting postgres must fail closed here rather than silently fall
  // back to a memory or file store. Embedders supply a pool through AppDeps instead.
  if (config.caseStore === "postgres") {
    throw new Error(
      "CASE_STORE=postgres requires a PostgreSQL pool configured by the embedding application; this server build has no PostgreSQL driver",
    );
  }
  store =
    config.caseStore === "sqlite"
      ? new SqliteCaseStore(resolve(config.sqlitePath))
      : config.caseStore === "json" || config.caseStore === "file"
        ? new JsonFileCaseStore(pathToFileURL(join(config.dataDir, "cases.json")))
        : new MemoryCaseStore();
} catch (error) {
  // The store error names the problem only. It never includes the file contents.
  console.error(error instanceof Error ? error.message : "case store could not start");
  process.exit(1);
}

// CMEK claims envelope protection, so enabling it without a KMS provider refuses
// to start instead of silently storing payloads unencrypted. Embedders wire a
// KMS provider or CmekManager through AppDeps (see createApp).
if (config.cmekEnabled) {
  console.error(
    "SANCHO_CMEK_ENABLED requires a KMS provider; none is configured in this server build",
  );
  process.exit(1);
}

const app = createApp(
  {
    demoMode: config.demoMode,
    webOrigin: config.webOrigin,
    jwtSecret: process.env.AUTH_JWT_SECRET,
    jwtIssuer: config.authJwtIssuer,
    providerMode: config.providerMode,
    openrouterKey: process.env.OPENROUTER_API_KEY,
    geminiKey: process.env.GEMINI_API_KEY,
    geminiModel: config.geminiModel,
    dirghaCrewUrl: config.dirghaCrewUrl,
    // The voice lane remains unavailable until the red-flag pack and prompts
    // have qualified clinical review. It cannot be enabled by environment config.
    livekit: null,
    trustedClinicianKeys: trustedClinicianKeys(),
    receiptSigningKeyPair: receiptSigningKeys,
  },
  {
    sarvamKey: process.env.SARVAM_API_KEY,
    smallestKey: process.env.SMALLEST_API_KEY,
    whisperApiKey: process.env.WHISPER_API_KEY,
    whisperApiUrl: process.env.WHISPER_API_URL,
    wisprflowKey: process.env.WISPRFLOW_API_KEY,
    wisprflowApiUrl: process.env.WISPRFLOW_API_URL,
    openrouterKey: process.env.OPENROUTER_API_KEY,
    geminiKey: process.env.GEMINI_API_KEY,
    geminiModel: config.geminiModel,
    dirghaCrewUrl: config.dirghaCrewUrl,
    store,
    logSink: (line) => console.log(line),
  },
);

// Serve the built web app from the same origin when it exists, so a single
// container (Docker / production) serves both the UI and the /v1 API. In dev the
// web runs on Vite with a /v1 proxy and apps/web/dist is absent, so this is skipped.
// The path is the same from apps/api/src and apps/api/dist: two levels up to apps/, then web/dist.
const webDist = fileURLToPath(new URL("../../web/dist/", import.meta.url));
let indexHtml: string | null = null;
try {
  indexHtml = readFileSync(join(webDist, "index.html"), "utf8");
} catch {
  indexHtml = null;
}
if (indexHtml !== null) {
  const shell = indexHtml;
  app.use("*", serveStatic({ root: webDist }));
  // Client-side routes (e.g. /intake, /clinician) fall back to the SPA shell.
  // Unknown /v1 paths still return the JSON 404 from createApp.
  app.get("*", (c) => (c.req.path.startsWith("/v1/") ? c.notFound() : c.html(shell)));
}

const hostname = process.env.HOST ?? "127.0.0.1";
serve({
  fetch: app.fetch,
  hostname,
  port: config.apiPort,
});

console.log(
  `Sancho API listening on ${hostname}:${config.apiPort} (demo mode ${config.demoMode ? "on" : "off"})`,
);
