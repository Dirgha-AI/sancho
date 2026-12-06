/**
 * Offline-first finale run: the whole intake -> red-flag -> brief -> sign ->
 * receipt path on the bundled fixtures, with outbound network calls refused.
 *
 * The server is exercised in-process through Hono, so no port is opened and no
 * provider key is read. Every ASR answer comes from `fixtures/api/asr`; every
 * extraction from `fixtures/api/extract`. If anything reaches for the network,
 * the guard throws and the run fails.
 *
 *   npm run demo:offline            # proof transcript, exits 0
 *   npm run demo:offline -- --serve # same proof, then serve the app on :8787
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp } from "../apps/api/dist/app.js";
import { MemoryCaseStore } from "../apps/api/dist/store/case-store.js";
import {
  CaseRecord,
  bundledRedFlagPack,
  compileBrief,
  createConsentId,
  createUuidV4,
  evaluateRedFlags,
  routeRedFlags,
} from "../packages/core/dist/index.js";
import { canonicalise, verifyReceipt, verifyReceiptBinding } from "../packages/governance/dist/index.js";
import {
  APPROVAL_RECEIPT_POLICY,
  approvalReceiptPayload,
} from "../apps/api/dist/governance/receipt-issuance.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const audio = readFileSync(new URL("../fixtures/synthetic/audio/case-01.wav", import.meta.url));
const at = "2026-12-05T08:00:00.000Z";

const line = (text) => console.log(text);
const step = (label) => line(`\n[offline] ${label}`);

line("============================================================");
line("  OFFLINE DEMO — bundled fixtures only · network refused");
line("  No API key · no model call · no audio leaves this machine");
line("============================================================");

// Clear any key the shell happens to carry, so live providers cannot be built.
for (const key of [
  "SARVAM_API_KEY",
  "SMALLEST_API_KEY",
  "WHISPER_API_KEY",
  "WHISPER_API_URL",
  "WISPRFLOW_API_KEY",
  "WISPRFLOW_API_URL",
  "OPENROUTER_API_KEY",
  "HEYGEN_API_KEY",
]) {
  delete process.env[key];
}
process.env.DEMO_MODE = "true";
process.env.PROVIDER_MODE = "demo";

let networkAttempts = 0;
globalThis.fetch = async (input) => {
  networkAttempts += 1;
  throw new Error(`offline demo: refused network call to ${String(input)}`);
};

const store = new MemoryCaseStore();
const app = createApp({ demoMode: true, providerMode: "demo" }, { store });

async function request(path, body) {
  const response = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await response.json();
  if (!response.ok) {
    throw new Error(`${path} -> ${response.status} ${JSON.stringify(json)}`);
  }
  return json;
}

async function read(path) {
  const response = await app.request(path, { method: "GET" });
  const json = await response.json();
  if (!response.ok) throw new Error(`${path} -> ${response.status} ${JSON.stringify(json)}`);
  return json;
}

/** A synthetic case with the one consent the gateway requires. */
async function seedCase(languageTag, script, tier) {
  const consentId = createConsentId();
  const id = createUuidV4();
  await request("/v1/cases", {
    id,
    createdAtISO: at,
    languagesSpoken: [languageTag],
    scriptsObserved: [script],
    capabilityAtCapture: tier,
    facts: [],
    consents: [{ id: consentId, kind: "cloud_processing", granted: true, recordedAtISO: at, language: languageTag }],
    answers: [],
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState: "not_screened",
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [],
    auditEvents: [],
  });
  return { id, consentId };
}

// --- Beat 1: a Hinglish speaker reports chest pain ---------------------------
step("1/6  speech to text: Hinglish, fixture asr-hi-latn-01");
const emergencyCase = await seedCase("hi-Latn", "Latn", "voice_no_tts");
const emergencyAsr = await request("/v1/asr", {
  consentId: emergencyCase.consentId,
  caseId: emergencyCase.id,
  languageTag: "hi-Latn",
  audioBase64: audio.toString("base64"),
  fixtureId: "asr-hi-latn-01",
});
line(`      transcript: ${emergencyAsr.result.transcript}`);
line(`      provenance: ${emergencyAsr.provenance.provider} / ${emergencyAsr.provenance.model}`);

// --- Beat 2: the deterministic screen runs before any model call -------------
step("2/6  red-flag screen: plain rules, no model, no network");
const emergencyFlags = evaluateRedFlags({
  language: "hi-Latn",
  languagesSpoken: ["hi-Latn"],
  transcript: emergencyAsr.result.transcript,
  answers: { q_breathing: "no", q_chest_pain: "yes" },
  pack: bundledRedFlagPack,
});
const emergencyRoute = routeRedFlags(emergencyFlags);
line(`      state: ${emergencyFlags.state}`);
line(`      evidence: ${JSON.stringify(emergencyFlags.evidence)}`);
line(`      route: ${emergencyRoute.action}${emergencyRoute.dialTarget ? ` -> ${emergencyRoute.dialTarget}` : ""}`);
if (emergencyRoute.action !== "emergency") {
  throw new Error("offline demo: the chest-pain answer did not route to emergency");
}
line("      STOP: no extraction, no chat, no model call on this case");

// --- Beat 3: a routine Hindi speaker -----------------------------------------
step("3/6  speech to text: Hindi, fixture asr-hi-01");
const routineCase = await seedCase("hi", "Deva", "full_voice");
const asr = await request("/v1/asr", {
  consentId: routineCase.consentId,
  caseId: routineCase.id,
  languageTag: "hi",
  audioBase64: audio.toString("base64"),
  fixtureId: "asr-hi-01",
});
line(`      transcript: ${asr.result.transcript}`);
line(`      provenance: ${asr.provenance.provider} / ${asr.provenance.model}`);

step("4/6  deterministic screen: no red flag triggered");
const routineFlags = evaluateRedFlags({
  language: "hi",
  languagesSpoken: ["hi"],
  transcript: asr.result.transcript,
  answers: { q_breathing: "no", q_chest_pain: "no" },
  pack: bundledRedFlagPack,
});
const routineRoute = routeRedFlags(routineFlags);
line(`      state: ${routineFlags.state} (the bundled pack is machine-drafted, so it never says 'safe')`);
line(`      route: ${routineRoute.action}`);

step("5/6  extraction and clinician brief, with the patient's own words");
const answerId = createUuidV4();
const extraction = await request("/v1/extract", {
  consentId: routineCase.consentId,
  caseId: routineCase.id,
  languageTag: "hi",
  transcript: asr.result.transcript,
  answerId,
  fixtureId: "extract-hi-01",
});
for (const fact of extraction.result.facts) {
  line(`      fact ${fact.key} = "${fact.value}"  quote="${fact.originalText}"`);
}

const record = CaseRecord.parse({
  id: routineCase.id,
  createdAtISO: at,
  languageDetected: "hi",
  languagesSpoken: ["hi"],
  scriptsObserved: ["Deva"],
  capabilityAtCapture: "full_voice",
  facts: extraction.result.facts,
  consents: [
    { id: routineCase.consentId, kind: "cloud_processing", granted: true, recordedAtISO: at, language: "hi" },
  ],
  answers: [
    {
      questionId: "symptom",
      answer: "missing",
      transcriptOriginal: asr.result.transcript,
      transcriptStatus: "done",
    },
  ],
  transcriptOriginal: asr.result.transcript,
  translationStatus: "not_requested",
  ocrCandidates: [],
  redFlagState: routineFlags.state,
  redFlagEvidence: [...routineFlags.evidence],
  clinicianStatus: "needs_review",
  prescriptions: [],
  provenance: [
    { stage: "asr", provider: asr.provenance.provider, model: asr.provenance.model },
    { stage: "extract", provider: extraction.provenance.provider, model: extraction.provenance.model },
  ],
  auditEvents: [],
});
await request("/v1/cases", record);

const brief = compileBrief(record, []);
line(`      brief transcript quote: "${brief.evidence.transcript?.original}"`);
line(
  `      brief facts: ${JSON.stringify(
    brief.reportedFacts.map((fact) => ({
      key: fact.key,
      value: fact.value,
      sourceQuote: fact.originalText,
      language: fact.language,
      label: fact.draftLabel,
    })),
    null,
    2,
  )}`,
);
line(`      unknowns: ${JSON.stringify(brief.unknowns)}`);

step("6/6  the clinician signs, then the receipt verifies offline");
const prescription = await request(`/v1/cases/${routineCase.id}/approve`, {
  prescription: {
    id: createUuidV4(),
    medicineName: "SYNTH-A",
    strength: "500 mg",
    dose: "1 tablet",
    frequency: "once daily",
    duration: "7 days",
    schedule: { timesOfDay: ["08:00"], startDate: "2026-12-05", durationDays: 7 },
    patientLanguage: "hi",
    instructionText: "एक गोली रोज़ सुबह लें।",
    instructionReview: "machine_draft",
    acknowledgedUnreviewed: true,
  },
});
const approved = await read(`/v1/cases/${routineCase.id}`);
line(`      clinician: ${prescription.clinicianId}`);
line(`      approvedAt: ${prescription.approvedAtISO}`);
line(`      case status: ${approved.clinicianStatus}`);

// The receipt is issued by the approval endpoint and persisted with the case:
// the copy returned by approve and the copy served by GET /receipt must be the same.
const signed = prescription.receipt;
const served = await read(`/v1/cases/${routineCase.id}/receipt`);
line(`      receipt served from GET /receipt matches approve: ${canonicalise(signed) === canonicalise(served)}`);
const storedPrescription = approved.prescriptions[0];
if (storedPrescription === undefined) {
  throw new Error("offline demo: the approved case stores no prescription");
}
const payload = approvalReceiptPayload(routineCase.id, storedPrescription);
const policy = APPROVAL_RECEIPT_POLICY;
line(`      receipt verified offline: ${verifyReceipt(signed)}`);
line(`      receipt binds payload and policy: ${verifyReceiptBinding(signed, payload, policy)}`);
const tampered = {
  ...signed,
  receipt: { ...signed.receipt, actor: { ...signed.receipt.actor, id: `${signed.receipt.actor.id}x` } },
};
line(`      one byte changed, receipt verified: ${verifyReceipt(tampered)}`);
if (
  canonicalise(signed) !== canonicalise(served) ||
  !verifyReceipt(signed) ||
  !verifyReceiptBinding(signed, payload, policy) ||
  verifyReceipt(tampered)
) {
  throw new Error("offline demo: receipt verification did not behave as expected");
}

line(`\n[offline] network attempts: ${networkAttempts}`);
if (networkAttempts !== 0) throw new Error("offline demo: a provider reached for the network");

const webDist = `${root}apps/web/dist/index.html`;
if (!existsSync(webDist)) {
  line("[offline] web build not found; run `npm run build` for the visual flow");
}

if (process.argv.includes("--serve")) {
  line("\n[offline] serving the app on http://127.0.0.1:8787/?offline=1");
  line("[offline] the offline banner is the visible label; press Ctrl+C to stop");
  const child = spawn(process.execPath, [`${root}apps/api/dist/server.js`], {
    cwd: root,
    env: { ...process.env, DEMO_MODE: "true", PROVIDER_MODE: "demo", CASE_STORE: "memory", API_PORT: "8787", HOST: "127.0.0.1" },
    stdio: "inherit",
  });
  child.on("exit", (code) => process.exit(code ?? 0));
} else {
  line("[offline] PASS — the flow completed with zero network calls");
}
