import { mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createApp } from "./app.js";
import { ConfigError, loadConfig, loadDotEnv } from "./config.js";
import { JsonFileCaseStore, MemoryCaseStore, type CaseStore } from "./store/case-store.js";
import { SqliteCaseStore } from "./store/sqlite-case-store.js";
import { createFhirStoreFromEnv } from "./providers/fhir-store.js";
import { SqliteFhirStore } from "./providers/sqlite-fhir-store.js";
import { installAirGap } from "./clinic/air-gap.js";
import { loadClinicConfig } from "./clinic/config.js";
import { ClinicAccounts } from "./clinic/identity.js";
import { runClinicPreflight } from "./clinic/preflight.js";
import { ReceiptStore } from "./clinic/receipts.js";
import { ClinicRuntime } from "./clinic/runtime.js";

// apps/api/src and apps/api/dist are both three levels below the repository root.
const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const initialClinic = loadClinicConfig(process.env, repoRoot);
if (initialClinic.enabled) {
  // The box owns its own .env. Load it before the repository file so the box wins.
  loadDotEnv(pathToFileURL(join(initialClinic.dir, ".env")));
}
loadDotEnv(new URL("../../../.env", import.meta.url));

let clinic: ReturnType<typeof loadClinicConfig>;
let config: ReturnType<typeof loadConfig>;
try {
  clinic = loadClinicConfig(process.env, repoRoot);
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

if (clinic.enabled && clinic.airGapped) {
  installAirGap();
}

let store: CaseStore;
try {
  if (clinic.enabled) {
    mkdirSync(join(clinic.dir, "data"), { recursive: true, mode: 0o700 });
  }
  const database = clinic.enabled
    ? resolve(clinic.dir, "data", "sancho.db")
    : resolve(config.sqlitePath);
  store =
    clinic.enabled || config.caseStore === "sqlite"
      ? new SqliteCaseStore(database)
      : config.caseStore === "json" || config.caseStore === "file"
        ? new JsonFileCaseStore(pathToFileURL(join(config.dataDir, "cases.json")))
        : new MemoryCaseStore();
} catch (error) {
  // The store error names the problem only. It never includes the file contents.
  console.error(error instanceof Error ? error.message : "case store could not start");
  process.exit(1);
}

// The FHIR store lives beside the case store and is opened the same way. It is local by construction: the box is
// air-gapped, so a hosted FHIR server would be unreachable. That deployment decision stays open (docs/fhir-store-
// decision.md); the selected store is a port implementation, not a second API shape.
let fhirStore: ReturnType<typeof createFhirStoreFromEnv> = null;
if (clinic.enabled) {
  try {
    fhirStore = createFhirStoreFromEnv({}, { clinicDatabasePath: resolve(clinic.dir, "data", "fhir.db") });
  } catch (error) {
    console.error(error instanceof Error ? error.message : "FHIR store could not start");
    process.exit(1);
  }
}

if (clinic.enabled) {
  try {
    runClinicPreflight({
      dir: clinic.dir,
      minFreeBytes: clinic.minFreeBytes,
      store: store instanceof SqliteCaseStore ? store : undefined,
      fhirStore: fhirStore instanceof SqliteFhirStore ? fhirStore : undefined,
      jwtSecret: process.env.AUTH_JWT_SECRET,
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : "clinic preflight failed");
    process.exit(1);
  }
}

const clinicRuntime = clinic.enabled
  ? new ClinicRuntime({
      directory: clinic.dir,
      organizationId: clinic.organizationId,
      airGapped: clinic.airGapped,
      minFreeBytes: clinic.minFreeBytes,
      accounts: new ClinicAccounts(join(clinic.dir, "accounts")),
      receipts: new ReceiptStore(join(clinic.dir, "receipts")),
      auth: {
        jwtSecret: process.env.AUTH_JWT_SECRET ?? "",
        jwtIssuer: config.authJwtIssuer,
      },
    })
  : undefined;

const app = createApp(
  {
    demoMode: config.demoMode,
    webOrigin: config.webOrigin,
    jwtSecret: process.env.AUTH_JWT_SECRET,
    jwtIssuer: config.authJwtIssuer,
    providerMode: config.providerMode,
    openrouterKey: process.env.OPENROUTER_API_KEY,
    // The voice lane remains unavailable until the red-flag pack and prompts
    // have qualified clinical review. It cannot be enabled by environment config.
    livekit: null,
    trustedClinicianKeys: trustedClinicianKeys(),
    clinic: clinicRuntime,
  },
  {
    sarvamKey: process.env.SARVAM_API_KEY,
    smallestKey: process.env.SMALLEST_API_KEY,
    whisperApiKey: process.env.WHISPER_API_KEY,
    whisperApiUrl: process.env.WHISPER_API_URL,
    openrouterKey: process.env.OPENROUTER_API_KEY,
    store,
    fhirStore: fhirStore ?? undefined,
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
if (clinic.enabled) {
  console.log(
    `Clinic box: ${clinic.dir} (${clinic.airGapped ? "air-gapped" : "connected"}, store sqlite)`,
  );
}
