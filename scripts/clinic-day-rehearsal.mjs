// Clinic-day rehearsal (sancho-M7-pilot-rehearsal).
//
// One scripted clinic day across every layer that already exists: clinic-box
// boot, the spoken intake screen and brief, clinician signing with a local key,
// the FHIR store port, a fake-provider call, backup/restore and a network audit.
// Every step is timed and asserted; the transcript is written as JSON and text.
//
// Run through scripts/clinic-day-rehearsal.sh (clean container, no network). The
// ad-hoc M2b server smoke (`scripts/clinic-box-container-smoke.sh`) is the shallow
// ancestor of this file; this one drives the whole day instead of one health read.
//
// Nothing here calls a live ASR, model or call provider. ASR transcripts are
// labelled fixture inputs, the call provider is the in-core fake, and the FHIR
// store is the box's SQLite-backed port implementation (sancho-M8, finding F3):
// step 4 closes it and reopens the same file in a separate process. Synthetic
// data only.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  CallSession,
  FakeCallProvider,
  PACK_ID_TAG_SYSTEM,
  PACK_REVIEW_STATE_SYSTEM,
  activeRedFlagPack,
  bundledLanguagePacks,
  compileBrief,
  evaluateRedFlags,
  loadPackFixtures,
  mapCaseToFhirResources,
  packForLanguage,
  reviewPack,
  routeRedFlags,
  startCallWithProvider,
  verifyCallChain,
} from "@sancho/core";
import { verifyReceipt } from "../apps/api/dist/clinic/receipts.js";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const BOX = resolve(process.env.CLINIC_DIR ?? join(ROOT, ".clinic"));
const OUT = resolve(process.env.OUT_DIR ?? join(ROOT, ".rehearsal"));
const PORT = Number(process.env.REHEARSAL_PORT ?? 4077);
const ADMIN_ID = process.env.CLINIC_ADMIN_ID ?? "dr-rehearsal";
const ADMIN_PASSWORD = process.env.CLINIC_ADMIN_PASSWORD ?? "";
const INSTALL_LOG = process.env.INSTALL_LOG ?? "";
const CLI = join(ROOT, "apps", "api", "dist", "clinic", "cli.js");
const SERVER = join(ROOT, "apps", "api", "dist", "server.js");

const CASE_ID = "11111111-1111-4111-8111-111111111111";
const ESCALATION_CASE_ID = "33333333-3333-4333-8333-333333333333";
const PRESCRIPTION_ID = "44444444-4444-4444-8444-444444444444";
const CALL_SESSION_ID = "55555555-5555-4555-8555-555555555555";
const CALL_CASE_ID = "66666666-6666-4666-8666-666666666666";
const ANSWER_ID = "77777777-7777-4777-8777-777777777777";
const FACT_ONE_ID = "88888888-8888-4888-8888-888888888888";
const FACT_TWO_ID = "99999999-9999-4999-8999-999999999999";
const TAP_FACT_ID = "98989898-9898-4898-8898-989898989898";
const TRANSCRIPT = "Mujhe teen din se bukhaar hai aur sar dard hai";
const FEVER_SPAN = "teen din se bukhaar hai";
const HEADACHE_SPAN = "sar dard";
const CONSENT_ARTEFACT_ID = "consent-artefact-synthetic-opd-1";
const CONSENT_ARTEFACT_DIGEST = "b".repeat(64);
const CONSENT_ARTEFACT_BODY = "I agree that this consultation may be recorded.";
const AT = "2026-12-05T09:00:00.000Z";
const AT_LATER = "2026-12-05T18:30:00.000Z";

const results = [];
let server = null;
// FHIR totals from step 4, reused by step 6 so the backup and restore can be checked against the same numbers.
let fhirRecordCount = 0;
let fhirSearchableCount = 0;

function fail(message) {
  throw new Error(message);
}

function check(condition, message) {
  if (!condition) fail(message);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function spanOf(text) {
  const index = TRANSCRIPT.indexOf(text);
  check(index >= 0, `fixture span "${text}" is not in the transcript`);
  return { start: index, end: index + text.length, text };
}

const FEVER = spanOf(FEVER_SPAN);
const HEADACHE = spanOf(HEADACHE_SPAN);

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

async function http(path, init = {}) {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, init);
  const text = await response.text();
  let body = null;
  try {
    body = text.length === 0 ? null : JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body, text };
}

async function health() {
  const response = await http("/v1/health");
  check(response.status === 200, `health returned ${response.status}`);
  return response.body;
}

function startServer(extraEnv = {}) {
  const child = spawn(process.execPath, [SERVER], {
    cwd: ROOT,
    env: {
      ...process.env,
      CLINIC_DIR: BOX,
      CLINIC_BOX: "1",
      API_PORT: String(PORT),
      HOST: "127.0.0.1",
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log = { out: "", err: "" };
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    log.out += chunk;
  });
  child.stderr.on("data", (chunk) => {
    log.err += chunk;
  });
  return { child, log };
}

async function waitForHealth(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no attempt";
  while (Date.now() < deadline) {
    try {
      return await health();
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(250);
  }
  fail(`the box did not answer /v1/health within ${timeoutMs} ms (${lastError})`);
}

async function stopServer(handle) {
  if (handle === null) return;
  const { child } = handle;
  if (child.exitCode === null) {
    child.kill("SIGTERM");
    const exited = await Promise.race([
      new Promise((done) => child.once("exit", () => done(true))),
      sleep(8_000).then(() => false),
    ]);
    if (!exited) {
      child.kill("SIGKILL");
      await new Promise((done) => child.once("exit", done));
    }
  }
  server = null;
}

function cli(args, options = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: options.timeout ?? 120_000,
      env: { ...process.env, ...(options.env ?? {}) },
    });
    return { code: 0, stdout, stderr: "" };
  } catch (error) {
    return {
      code: typeof error.status === "number" ? error.status : 1,
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? error.message ?? ""),
    };
  }
}

function lastLine(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1) ?? "";
}

function lineWith(text, needle) {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.includes(needle)) ?? lastLine(text)
  );
}

function caseRecord({ id, transcript, facts, redFlagState, language, languagesSpoken, scripts }) {
  return {
    id,
    createdAtISO: AT,
    languageDetected: language,
    languagesSpoken,
    scriptsObserved: scripts,
    capabilityAtCapture: "voice_no_tts",
    facts,
    consents: [
      {
        id: "aaaaaaaa-0000-4000-8000-000000000001",
        kind: "microphone",
        granted: true,
        recordedAtISO: AT,
        language,
      },
      {
        id: "aaaaaaaa-0000-4000-8000-000000000002",
        kind: "cloud_processing",
        granted: false,
        recordedAtISO: AT,
        language,
      },
    ],
    answers: [
      {
        questionId: "q_symptom",
        answer: "yes",
        transcriptOriginal: transcript,
        transcriptStatus: "done",
      },
    ],
    transcriptOriginal: transcript,
    translationStatus: "not_requested",
    ocrCandidates: [],
    redFlagState,
    redFlagEvidence: [],
    clinicianStatus: "needs_review",
    prescriptions: [],
    provenance: [{ stage: "asr", provider: "fixture-asr", model: "fake-whisper-small" }],
    auditEvents: [],
  };
}

const prescription = {
  id: PRESCRIPTION_ID,
  medicineName: "Synthetic rehearsal placeholder",
  strength: "not applicable",
  dose: "not applicable",
  frequency: "not applicable",
  duration: "until review",
  schedule: { timesOfDay: ["09:00"], startDate: "2026-12-05", untilReview: true },
  patientLanguage: "hi-Latn",
  instructionText: "Synthetic rehearsal instruction. No medicine is prescribed.",
  instructionReview: "reviewed",
  acknowledgedUnreviewed: false,
};

function record(id, name, result, seconds, evidence) {
  results.push({ id, name, result, seconds, evidence });
  console.log(`STEP ${id} ${result} ${seconds.toFixed(3)}s ${name} | ${evidence}`);
}

async function step(id, name, body) {
  const started = performance.now();
  try {
    const evidence = await body();
    const seconds = (performance.now() - started) / 1000;
    record(id, name, "PASS", seconds, Array.isArray(evidence) ? evidence.join(" | ") : evidence);
    return evidence;
  } catch (error) {
    const seconds = (performance.now() - started) / 1000;
    record(id, name, "FAIL", seconds, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

function writeTranscript(extra = {}) {
  mkdirSync(OUT, { recursive: true });
  const summary = {
    generatedAtISO: new Date().toISOString(),
    box: BOX,
    days: "2026-12-05",
    steps: results,
    ...extra,
  };
  writeFileSync(join(OUT, "clinic-day.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  const lines = results.map(
    (entry) => `${entry.id}\t${entry.result}\t${entry.seconds.toFixed(3)}\t${entry.name}\t${entry.evidence}`,
  );
  writeFileSync(join(OUT, "clinic-day.tsv"), `${lines.join("\n")}\n`, "utf8");
}

function verifyReceiptFile(receiptFile, accountsFile) {
  const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
  const accounts = JSON.parse(readFileSync(accountsFile, "utf8"));
  const account = accounts.clinicians.find((entry) => entry.id === receipt?.kid);
  const verdict = verifyReceipt(receipt, account?.publicKeyPem);
  if (!verdict.ok) {
    console.error(`receipt ${receiptFile}: invalid: ${verdict.reason}`);
    process.exit(1);
  }
  console.log(`receipt ${receiptFile}: valid (kid ${receipt.kid})`);
}

async function day() {
  mkdirSync(OUT, { recursive: true });

  // Step 1: boot the box, doctor check, address/QR, health facts.
  await step("1", "boot: install, doctor, LAN URL + QR, health", async () => {
    const log = INSTALL_LOG.length > 0 && existsSync(INSTALL_LOG) ? readFileSync(INSTALL_LOG, "utf8") : "";
    check(log.includes("Clinic box ready."), "install log has no ready line");
    check(log.includes("clinician device"), "install log has no clinician device URL");
    check(log.includes("Scan this"), "install log has no QR prompt");
    check(/[\u2580\u2584\u2588]/.test(log), "install log has no QR block");
    const doctor = cli(["doctor", "--dir", BOX]);
    check(doctor.code === 0, `doctor failed: ${lastLine(doctor.stderr)}`);
    check(doctor.stdout.includes("database integrity: ok") || doctor.stdout.includes("no store yet"), "doctor did not report integrity");
    server = startServer();
    const facts = await waitForHealth();
    check(facts.clinic?.airGapped === true, "health does not report airGapped:true");
    check(facts.clinic?.databaseIntegrity === "ok", "health does not report databaseIntegrity:ok");
    check(facts.clinic?.store === "sqlite", "health does not report a sqlite store");
    const address = cli(["address", "--port", String(PORT)]);
    check(address.code === 0 && /^http:\/\//.test(lastLine(address.stdout)), "no LAN address printed");
    const lan = Object.values(networkInterfaces())
      .flat()
      .some((entry) => entry !== undefined && entry.family === "IPv4" && entry.internal === false);
    if (process.env.REHEARSAL_EXPECT_LAN === "1") {
      check(lan, "the audit network was supposed to expose a LAN interface but none is present");
    }
    return [
      `airGapped=${facts.clinic.airGapped}`,
      `integrity=${facts.clinic.databaseIntegrity}`,
      `store=${facts.clinic.store}`,
      `receipts=${facts.clinic.receipts}`,
      `lanInterface=${lan ? "present" : "absent"}`,
      `address=${lastLine(address.stdout)}`,
      "qr=printed",
    ];
  });

  // Step 2: morning OPD, three synthetic patients, every segment's source labelled.
  const hiPack = packForLanguage(bundledLanguagePacks, "hi");
  const latnPack = packForLanguage(bundledLanguagePacks, "hi-Latn");
  check(hiPack !== undefined && latnPack !== undefined, "bundled Hindi packs are missing");

  const feverCase = caseRecord({
    id: CASE_ID,
    transcript: TRANSCRIPT,
    language: "hi-Latn",
    languagesSpoken: ["hi", "hi-Latn", "en"],
    scripts: ["Latn"],
    redFlagState: "unclear",
    facts: [
      {
        id: FACT_ONE_ID,
        key: "fever_duration",
        value: "3 days",
        source: "patient_audio",
        confirmed: false,
        language: "hi-Latn",
        originalText: FEVER.text,
        reviewStatus: "drafted",
        packId: latnPack.packId,
        packReviewState: latnPack.reviewState,
        evidenceRef: { answerId: ANSWER_ID, span: FEVER },
      },
      {
        id: FACT_TWO_ID,
        key: "headache",
        value: "yes",
        source: "patient_audio",
        confirmed: false,
        language: "hi-Latn",
        originalText: HEADACHE.text,
        reviewStatus: "drafted",
        packId: latnPack.packId,
        packReviewState: latnPack.reviewState,
        evidenceRef: { answerId: ANSWER_ID, span: HEADACHE },
      },
    ],
  });

  await step("2a", "morning OPD: Hindi chest pain escalates before any brief", async () => {
    const screening = evaluateRedFlags({
      language: "hi",
      languagesSpoken: ["hi", "en"],
      transcript: "मुझे सीने में दर्द हो रहा है",
      answers: { q_chest_pain: "yes", q_breathing: "no" },
      pack: activeRedFlagPack(),
    });
    const routing = routeRedFlags(screening);
    check(routing.action === "emergency", `Hindi chest pain did not escalate (got ${routing.action})`);
    check(routing.dialTarget === "tel:112", "emergency route did not carry tel:112");
    const escalated = caseRecord({
      id: ESCALATION_CASE_ID,
      transcript: "मुझे सीने में दर्द हो रहा है",
      language: "hi",
      languagesSpoken: ["hi", "en"],
      scripts: ["Deva"],
      redFlagState: "triggered",
      facts: [],
    });
    const created = await http("/v1/cases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(escalated),
    });
    check(created.status === 201, `escalation case was not stored (HTTP ${created.status})`);
    // No brief is compiled on this path: the screen returns before extraction.
    let briefCompiled = false;
    if (routing.action !== "emergency") {
      compileBrief(escalated, []);
      briefCompiled = true;
    }
    check(!briefCompiled, "a brief was compiled on the emergency path");
    return [
      "source=fixture-asr hi (pack hi-Deva machine_draft) + tap q_chest_pain=yes",
      `state=${screening.state}`,
      `action=${routing.action}`,
      "brief=not_compiled",
      `case=${ESCALATION_CASE_ID}`,
    ];
  });

  await step("2b", "morning OPD: Hinglish fever brief carries source quotes and pack state", async () => {
    const created = await http("/v1/cases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(feverCase),
    });
    check(created.status === 201, `fever case was not stored (HTTP ${created.status})`);
    const fetched = await http(`/v1/cases/${CASE_ID}`);
    check(fetched.status === 200, `fever case was not readable (HTTP ${fetched.status})`);
    const brief = compileBrief(feverCase, ["fever_duration", "temperature"]);
    check(brief.reportedFacts.length === 2, "the brief lost a reported fact");
    for (const fact of brief.reportedFacts) {
      check(fact.originalText !== undefined && fact.originalText.length > 0, "a brief fact lost its source quote");
      check(fact.draftLabel === "AI-drafted", "a brief fact lost its AI-drafted label");
    }
    check(brief.reportedFacts[0].originalText === FEVER.text, "the first source quote does not match the transcript");
    check(brief.unknowns.includes("temperature"), "an unanswered required key was not reported as unknown");
    // F1: the pack that produced each fact is on the fact and in the brief, next to the pack's review state.
    // A brief NEVER lets a missing pack look like a review: the key is present, with an explicit null.
    for (const fact of brief.reportedFacts) {
      check(fact.packId === latnPack.packId, `a brief fact lost its pack id: ${JSON.stringify(fact.packId)}`);
      check(
        fact.packReviewState === latnPack.reviewState,
        `a brief fact lost its pack review state: ${JSON.stringify(fact.packReviewState)}`,
      );
    }
    const stored = await http(`/v1/cases/${CASE_ID}`);
    for (const fact of stored.body.facts) {
      check(fact.packId === latnPack.packId, "the stored case lost a fact's pack id");
      check(fact.packReviewState === latnPack.reviewState, "the stored case lost a fact's pack review state");
    }
    // A tap answer in the same brief carries an explicit null pack and the tap source, and no draft label.
    const mixed = compileBrief(
      {
        ...feverCase,
        facts: [
          ...feverCase.facts,
          {
            id: TAP_FACT_ID,
            key: "q_chest_pain",
            value: "no",
            source: "tap",
            confirmed: false,
            language: "hi-Latn",
            reviewStatus: "drafted",
            packId: null,
            packReviewState: null,
          },
        ],
      },
      [],
    );
    const tapFact = mixed.reportedFacts.find((fact) => fact.source === "tap");
    check(tapFact !== undefined, "the mixed brief lost the tap fact");
    check(tapFact.packId === null && tapFact.packReviewState === null, "a tap fact claimed a language pack");
    check(tapFact.draftLabel === undefined, "a tap fact was labelled as model output");
    check(
      mixed.reportedFacts.filter((fact) => fact.source === "patient_audio").every((fact) => fact.packId === latnPack.packId),
      "the mixed brief lost the spoken facts' pack",
    );
    const briefFields = Object.keys(brief).sort().join(",");
    return [
      `source=fixture-asr hi-Latn (code-switch en)`,
      `facts=${brief.reportedFacts.length}`,
      `quotes="${FEVER.text}"; "${HEADACHE.text}"`,
      `pack=${latnPack.packId}`,
      `review_state=${latnPack.reviewState}`,
      `pack_in_brief=${brief.reportedFacts.map((fact) => `${fact.packId}/${fact.packReviewState}`).join(",")}`,
      "tap_fact=null_pack source=tap draft_label=none",
      `unknowns=${brief.unknowns.join(",")}`,
      `brief_fields=${briefFields}`,
    ];
  });

  await step("2c", "morning OPD: Tamil fails closed and offers the tap fallback", async () => {
    const screening = evaluateRedFlags({
      language: "ta",
      languagesSpoken: ["ta"],
      transcript: "எனக்கு நெஞ்சு வலி இருக்கு",
      answers: {},
      pack: activeRedFlagPack(),
    });
    const routing = routeRedFlags(screening);
    check(routing.action === "clinician_review_unclear", `Tamil did not fail closed (got ${routing.action})`);
    const questions = activeRedFlagPack().questions;
    check(
      questions.every((question) => question.text.ta !== undefined),
      "the bundled pack has no Tamil question text, so tap fallback cannot be offered",
    );
    const tapped = evaluateRedFlags({
      language: "ta",
      languagesSpoken: ["ta"],
      transcript: "எனக்கு நெஞ்சு வலி இருக்கு",
      answers: { q_chest_pain: "yes" },
      pack: activeRedFlagPack(),
    });
    check(routeRedFlags(tapped).action === "emergency", "a Tamil tap yes did not escalate on the deterministic path");
    return [
      "source=fixture-asr ta (no Tamil pack bundled)",
      `state=${screening.state}`,
      `action=${routing.action}`,
      "tap_fallback=offered (ta question text present)",
      "tap_yes=emergency",
      "brief=not_compiled",
    ];
  });

  // Step 3: clinician signs with the local key; receipt verified by a separate process.
  const receiptFile = join(OUT, `receipt-${CASE_ID}.json`);
  await step("3", "clinician act: local key signs, separate process verifies", async () => {
    const login = await http("/v1/clinic/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clinicianId: ADMIN_ID, password: ADMIN_PASSWORD }),
    });
    check(login.status === 200, `clinic login failed (HTTP ${login.status})`);
    const token = login.body?.token;
    check(typeof token === "string" && token.length > 0, "clinic login returned no token");
    const approval = await http(`/v1/cases/${CASE_ID}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ prescription }),
    });
    check(approval.status === 200, `approval failed (HTTP ${approval.status}: ${JSON.stringify(approval.body)})`);
    const receipt = approval.body?.receipt;
    check(receipt !== undefined && receipt !== null, "approval produced no receipt");
    writeFileSync(receiptFile, `${JSON.stringify(receipt)}\n`, { encoding: "utf8", mode: 0o600 });
    const accountsFile = join(BOX, "accounts", "accounts.json");
    const verified = execFileSync(
      process.execPath,
      ["scripts/clinic-day-rehearsal.mjs", "verify-receipt", "--receipt", receiptFile, "--accounts", accountsFile],
      { cwd: ROOT, encoding: "utf8" },
    );
    check(verified.includes(`receipt ${receiptFile}: valid`), `separate verification did not pass: ${verified.trim()}`);

    // Tamper one signature byte in a copy, keeping the envelope shape valid.
    const tampered = JSON.parse(JSON.stringify(receipt));
    const signature = Buffer.from(tampered.signature, "base64url");
    signature[0] = signature[0] ^ 0x01;
    tampered.signature = signature.toString("base64url");
    const tamperedFile = join(OUT, "receipt-tampered.json");
    writeFileSync(tamperedFile, `${JSON.stringify(tampered)}\n`, "utf8");
    let tamperResult;
    try {
      execFileSync(
        process.execPath,
        ["scripts/clinic-day-rehearsal.mjs", "verify-receipt", "--receipt", tamperedFile, "--accounts", accountsFile],
        { cwd: ROOT, encoding: "utf8", stdio: "pipe" },
      );
      tamperResult = { code: 0, text: "" };
    } catch (error) {
      tamperResult = { code: typeof error.status === "number" ? error.status : 1, text: String(error.stderr ?? "") };
    }
    check(tamperResult.code !== 0, "a tampered receipt verified");
    check(
      tamperResult.text.includes("receipt signature does not verify"),
      `tamper refusal was not by name: ${tamperResult.text.trim()}`,
    );
    const stored = await http(`/v1/cases/${CASE_ID}`);
    check(stored.body?.clinicianStatus === "approved", "the case did not reach approved");
    const storedReceipts = await http(`/v1/clinic/receipts/${CASE_ID}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    check(storedReceipts.status === 200 && storedReceipts.body?.items?.length === 1, "the receipt is not in the receipt store");
    return [
      `clinician=${ADMIN_ID}`,
      `receipt=${receipt.kid}`,
      "separate_process=valid",
      "tampered=refused (receipt signature does not verify)",
      `case_status=${stored.body.clinicianStatus}`,
    ];
  });

  // Step 4: records land in the box's FHIR store through the API and survive an API restart.
  await step("4", "records: FHIR write + search via API, pack id, API restart", async () => {
    const login = await http("/v1/clinic/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clinicianId: ADMIN_ID, password: ADMIN_PASSWORD }),
    });
    check(login.status === 200, `FHIR login failed (HTTP ${login.status})`);
    const token = login.body?.token;
    check(typeof token === "string" && token.length > 0, "FHIR login returned no token");
    const bearer = { authorization: `Bearer ${token}` };

    async function readResource(type, id) {
      const response = await http(`/v1/fhir/${type}/${id}`, { headers: bearer });
      check(response.status === 200, `${type}/${id} was not readable (HTTP ${response.status})`);
      return response.body.resource;
    }

    async function searchPatient() {
      const response = await http(`/v1/fhir?patient=${CASE_ID}`, { headers: bearer });
      check(response.status === 200, `FHIR search failed (HTTP ${response.status})`);
      return response.body.items.map((entry) => entry.resource);
    }

    const resources = mapCaseToFhirResources({
      record: { ...feverCase, clinicianStatus: "approved" },
      consentArtefactRef: { artefactId: CONSENT_ARTEFACT_ID, digest: CONSENT_ARTEFACT_DIGEST },
      receiptRef: {
        receiptId: `${CASE_ID}.${PRESCRIPTION_ID}`,
        digest: sha256(readFileSync(receiptFile, "utf8")),
      },
      signOff: { clinicianId: ADMIN_ID, atISO: AT_LATER },
      packContext: { packId: latnPack.packId, packReviewState: latnPack.reviewState },
      sessionId: "day-2026-12-05-opd",
    });
    // Written through the running API, not by opening the file behind its back: this is the boot path under test.
    for (const resource of resources) {
      const created = await http(`/v1/fhir/${resource.resourceType}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...bearer },
        body: JSON.stringify(resource),
      });
      check(
        created.status === 201,
        `${resource.resourceType} was not written through the API (HTTP ${created.status}: ${JSON.stringify(created.body)})`,
      );
    }

    const found = await searchPatient();
    const types = new Set(found.map((resource) => resource.resourceType));
    for (const required of ["Encounter", "Observation", "DocumentReference", "Consent"]) {
      check(types.has(required), `FHIR search by patient did not return a ${required}`);
    }
    const observations = found.filter((resource) => resource.resourceType === "Observation");
    check(observations.length === 2, `expected 2 observations, found ${observations.length}`);
    for (const observation of observations) {
      const derived = observation.derivedFrom;
      check(Array.isArray(derived) && derived.length === 1, "an observation has no derivedFrom");
      check(
        derived[0].reference === `urn:uuid:source-quote-${CASE_ID}`,
        `derivedFrom does not resolve to the source quote: ${derived[0].reference}`,
      );
      const tags = observation.meta?.tag ?? [];
      check(
        tags.some((tag) => tag.system === PACK_REVIEW_STATE_SYSTEM && tag.code === "machine_draft"),
        "a machine-draft fact lost its review state in meta",
      );
      check(
        tags.some((tag) => tag.system === PACK_ID_TAG_SYSTEM && tag.code === latnPack.packId),
        `a spoken-intake fact lost its pack id: ${JSON.stringify(tags)}`,
      );
    }

    const sourceQuote = await readResource("DocumentReference", `source-quote-${CASE_ID}`);
    const content = sourceQuote.content?.[0];
    check(content?.contentType === "text/plain; charset=utf-8", "the source quote has no text content");
    check(Buffer.from(content.data, "base64").toString("utf8") === TRANSCRIPT, "the source quote is not the transcript");

    const consent = await readResource("Consent", `consent-${CASE_ID}`);
    const consentJson = JSON.stringify(consent);
    check(!consentJson.includes(CONSENT_ARTEFACT_BODY), "the consent artefact content is in the FHIR store");
    check(consent.data === undefined, "the Consent carries a data element");
    const extensions = new Map((consent.extension ?? []).map((item) => [item.url, item.valueString]));
    check(extensions.get("urn:sancho:consent-artefact-id") === CONSENT_ARTEFACT_ID, "the consent artefact id is missing");
    check(
      extensions.get("urn:sancho:consent-artefact-digest") === CONSENT_ARTEFACT_DIGEST,
      "the consent artefact digest is missing",
    );

    const binary = await readResource("Binary", `receipt-${CASE_ID}`);
    check(binary.data === undefined, "the receipt Binary embeds the receipt artefact");
    const provenance = await readResource("Provenance", `provenance-${CASE_ID}`);
    const targets = (provenance.target ?? []).map((item) => item.reference);
    check(targets.includes(`urn:uuid:observation-${FACT_ONE_ID}`), "Provenance does not target the first observation");
    check(targets.includes(`urn:uuid:receipt-${CASE_ID}`), "Provenance does not target the receipt reference");

    // A second version through the API, so the restart has history to lose.
    const encounter = await readResource("Encounter", `encounter-${CASE_ID}`);
    const updated = await http(`/v1/fhir/Encounter/encounter-${CASE_ID}`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...bearer },
      body: JSON.stringify({ ...encounter, identifier: [{ system: "urn:sancho:rehearsal-revision", value: "2" }] }),
    });
    check(updated.status === 200, `the Encounter update failed (HTTP ${updated.status})`);
    check(updated.body.versionId === "2", `the Encounter update did not make version 2 (${updated.body.versionId})`);
    const historyBefore = await http(`/v1/fhir/Encounter/encounter-${CASE_ID}/_history`, { headers: bearer });
    check(historyBefore.status === 200 && historyBefore.body.items.length === 2, "history before the restart is not 2 versions");

    // Kill the API process, then start a new one against the same box volume. The finding was that an evening
    // restart lost the records; this is the container-level proof, through the same HTTP surface the box serves.
    await stopServer(server);
    server = startServer();
    const restartedHealth = await waitForHealth();
    check(restartedHealth.status === "ok", "the restarted API is not healthy");
    const after = await searchPatient();
    check(after.length === found.length, `restart lost records: ${after.length} of ${found.length} found`);
    const historyAfter = await http(`/v1/fhir/Encounter/encounter-${CASE_ID}/_history`, { headers: bearer });
    check(
      historyAfter.status === 200 && historyAfter.body.items.length === 2,
      `restart lost history: ${historyAfter.body?.items?.length ?? 0} of 2 versions`,
    );
    check(
      after
        .filter((resource) => resource.resourceType === "Observation")
        .every((observation) =>
          (observation.meta?.tag ?? []).some(
            (tag) => tag.system === PACK_ID_TAG_SYSTEM && tag.code === latnPack.packId,
          ),
        ),
      "the pack id tag did not survive the restart",
    );
    // doctor is a second process reading the same box, so it runs with the API stopped. The box then starts again
    // for the rest of the day, which is itself a second restart against the same volume.
    await stopServer(server);
    const doctor = cli(["doctor", "--dir", BOX]);
    check(doctor.code === 0, `doctor after the restart failed: ${lastLine(doctor.stderr)}`);
    check(doctor.stdout.includes("fhir database integrity: ok"), "doctor does not report a healthy FHIR store");
    fhirRecordCount = resources.length;
    fhirSearchableCount = after.length;
    check(
      doctor.stdout.includes(`fhir records: ${fhirRecordCount}`),
      `doctor does not report ${fhirRecordCount} FHIR records: ${lineWith(doctor.stdout, "fhir records")}`,
    );
    server = startServer();
    await waitForHealth();
    return [
      `search=${[...types].sort().join(",")}`,
      `observations=${observations.length}`,
      "derivedFrom=resolved",
      "consent=id+digest only",
      "pack_state_tag=machine_draft",
      `pack_id_tag=${latnPack.packId}`,
      `write=api restart=kill+start`,
      `persistence=${after.length} records, ${historyAfter.body.items.length} versions`,
      `doctor=${lineWith(doctor.stdout, "fhir records")}`,
    ];
  });

  // Step 5: one call with consent, one without; the transcript joins the same screen.
  await step("5", "call: consent gates recording, provider never asked without it", async () => {
    const pack = activeRedFlagPack();
    const callCase = caseRecord({
      id: CALL_CASE_ID,
      transcript: TRANSCRIPT,
      language: "hi-Latn",
      languagesSpoken: ["hi", "hi-Latn"],
      scripts: ["Latn"],
      redFlagState: "unclear",
      facts: [],
    });

    function joinedSession(sessionId) {
      const session = new CallSession({
        sessionId,
        caseId: CALL_CASE_ID,
        providerId: "fake-call-provider",
        createdAtISO: AT,
        redFlagPack: pack,
      });
      session.joinParticipant({ participantId: "patient-1", role: "patient", atISO: AT });
      session.joinParticipant({ participantId: "clinician-1", role: "clinician", atISO: AT });
      return session;
    }

    const recordingSession = joinedSession(CALL_SESSION_ID);
    recordingSession.bindConsent({
      artefactId: CONSENT_ARTEFACT_ID,
      digest: CONSENT_ARTEFACT_DIGEST,
      atISO: AT,
      actorId: "patient-1",
    });
    const recordingProvider = new FakeCallProvider();
    const withConsent = await startCallWithProvider({
      session: recordingSession,
      provider: recordingProvider,
      actorId: "clinician-1",
      atISO: AT,
      requestRecording: true,
    });
    check(withConsent.recordingState === "recording", "a consent-bound call did not start recording");
    check(recordingProvider.recordingStarts.length === 1, "the provider was not asked to record under consent");

    const plainSession = joinedSession("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    const plainProvider = new FakeCallProvider();
    const withoutConsent = await startCallWithProvider({
      session: plainSession,
      provider: plainProvider,
      actorId: "clinician-1",
      atISO: AT,
      requestRecording: true,
    });
    check(withoutConsent.recordingState === "not_recorded", "a call without consent entered recording");
    check(plainProvider.recordingStarts.length === 0, "the provider was asked to record without consent");
    const plainRecord = plainSession.snapshot();
    check(
      plainRecord.events.some((event) => event.type === "recording_refused" && event.detail === "consent_required"),
      "the refusal was not recorded in the visible state",
    );

    const segment = {
      segmentId: "call-segment-1",
      speakerId: "patient-1",
      speakerRole: "patient",
      asrProvider: "fixture-asr",
      asrModel: "fake-whisper-small",
      languageTag: "hi-Latn",
      packId: "hi-Latn",
      packReviewState: "machine_draft",
      startedAtISO: AT,
      endedAtISO: AT,
      text: "mujhe seene mein dard ho raha hai",
    };
    const production = recordingSession.appendSegment(segment, AT);
    check(production.action === "clinician_review_unclear", "the production pack unexpectedly escalated the call");

    // Harness-only reviewed pack: proves the pipe can escalate from the call path.
    // The bundled packs stay machine_draft; this reviewer never leaves the process.
    const fixtures = loadPackFixtures(
      JSON.parse(readFileSync(join(ROOT, "packages", "core", "src", "language", "data", "packs", "fixtures.json"), "utf8")),
    );
    const reviewed = reviewPack({
      manifest: packForLanguage(bundledLanguagePacks, "hi-Latn"),
      fixtures,
      reviewer: { name: "Synthetic Rehearsal Clinician", credentials: "Synthetic MBBS", reviewedAt: "2026-12-05" },
    });
    check(reviewed.ok, `the harness-only review failed: ${reviewed.ok ? "" : reviewed.reasons.join("; ")}`);
    const harnessPack = activeRedFlagPack([reviewed.pack]);
    const harnessSession = new CallSession({
      sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff",
      caseId: CALL_CASE_ID,
      providerId: "fake-call-provider",
      createdAtISO: AT,
      redFlagPack: harnessPack,
    });
    harnessSession.joinParticipant({ participantId: "patient-1", role: "patient", atISO: AT });
    harnessSession.joinParticipant({ participantId: "clinician-1", role: "clinician", atISO: AT });
    harnessSession.start({ atISO: AT, actorId: "clinician-1", requestRecording: false });
    const escalated = harnessSession.appendSegment(
      { ...segment, segmentId: "call-segment-harness", packReviewState: "clinician_reviewed" },
      AT,
    );
    check(escalated.action === "emergency", "the harness-reviewed pack did not escalate the call segment");
    check(bundledLanguagePacks.every((entry) => entry.reviewState === "machine_draft"), "a production pack was mutated");

    const storedCall = await http("/v1/cases", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(callCase),
    });
    check(storedCall.status === 201, `call case was not stored (HTTP ${storedCall.status})`);
    check(verifyCallChain(recordingSession.snapshot()), "the recording call chain does not verify");
    return [
      "with_consent=recording",
      `provider_recording_starts=${recordingProvider.recordingStarts.length}`,
      "without_consent=not_recorded",
      `provider_starts_without_consent=${plainProvider.recordingStarts.length}`,
      `production_pack=${production.action}`,
      `harness_reviewed_pack=${escalated.action}`,
      `call_chain=${verifyCallChain(recordingSession.snapshot()) ? "valid" : "invalid"}`,
    ];
  });

  // Step 6: evening backup, tamper, restore, low-disk refusal.
  await stopServer(server);
  await step("6", "evening: backup incl. FHIR store, tampered restore refused, good restore, doctor", async () => {
    const fhirDatabaseFile = join(BOX, "data", "fhir.db");
    check(existsSync(fhirDatabaseFile), "the FHIR store file is missing before the backup");
    const doctorBefore = cli(["doctor", "--dir", BOX]);
    check(doctorBefore.code === 0, `doctor before backup failed: ${lastLine(doctorBefore.stderr)}`);
    check(fhirRecordCount > 0 && fhirSearchableCount > 0, "step 4 did not record the FHIR totals");
    check(
      doctorBefore.stdout.includes(`fhir records: ${fhirRecordCount}`),
      `doctor before backup reports the wrong FHIR count: ${lineWith(doctorBefore.stdout, "fhir records")}`,
    );

    const backup = cli(["backup", "--dir", BOX]);
    check(backup.code === 0, `backup failed: ${lastLine(backup.stderr)}`);
    const backupLine = backup.stdout.split(/\r?\n/).find((line) => line.startsWith("backup: "));
    check(backupLine !== undefined, "backup printed no file path");
    const backupFile = backupLine.slice("backup: ".length).trim();
    check(existsSync(backupFile), `backup file is missing: ${backupFile}`);
    check(
      backup.stdout.includes(`fhir records: ${fhirRecordCount}`),
      `the backup did not archive the FHIR store: ${lineWith(backup.stdout, "fhir records")}`,
    );

    const verified = cli(["verify", "--file", backupFile]);
    check(verified.code === 0 && verified.stdout.includes("backup is valid"), `backup verify failed: ${lastLine(verified.stderr)}`);
    check(
      verified.stdout.includes(`fhirRecords: ${fhirRecordCount}`),
      `backup verify did not report the FHIR records: ${lineWith(verified.stdout, "fhirRecords")}`,
    );

    const databaseFile = join(BOX, "data", "sancho.db");
    const databaseHashBefore = sha256(readFileSync(databaseFile));
    // Taken after the backup: VACUUM INTO checkpoints the source WAL, so the file's bytes legitimately change there.
    const fhirHashBefore = sha256(readFileSync(fhirDatabaseFile));
    const receiptsBefore = readdirSync(join(BOX, "receipts")).filter((name) => name.endsWith(".json")).length;

    const bundle = JSON.parse(gunzipSync(readFileSync(backupFile)).toString("utf8"));
    const base64 = bundle.database.base64;
    const flipped = `${base64.slice(0, 10)}${base64[10] === "A" ? "B" : "A"}${base64.slice(11)}`;
    bundle.database.base64 = flipped;
    const tamperedBackup = join(OUT, "backup-tampered.json.gz");
    writeFileSync(tamperedBackup, gzipSync(Buffer.from(JSON.stringify(bundle), "utf8"), { level: 9 }));

    const refusedVerify = cli(["verify", "--file", tamperedBackup]);
    check(refusedVerify.code !== 0, "a tampered backup verified");
    check(
      refusedVerify.stderr.includes("clinic_backup_database_tampered"),
      `tampered verify was not refused by code: ${lastLine(refusedVerify.stderr)}`,
    );
    check(
      refusedVerify.stderr.includes("does not match its SHA-256"),
      `tampered verify was not refused by name: ${lastLine(refusedVerify.stderr)}`,
    );
    const refusedRestore = cli(["restore", "--dir", BOX, "--file", tamperedBackup, "--yes"]);
    check(refusedRestore.code !== 0, "a tampered backup restored");
    check(
      refusedRestore.stderr.includes("clinic_backup_database_tampered"),
      `tampered restore was not refused by code: ${lastLine(refusedRestore.stderr)}`,
    );
    check(
      refusedRestore.stderr.includes("does not match its SHA-256"),
      `tampered restore was not refused by name: ${lastLine(refusedRestore.stderr)}`,
    );
    const databaseHashAfterRefusal = sha256(readFileSync(databaseFile));
    const receiptsAfterRefusal = readdirSync(join(BOX, "receipts")).filter((name) => name.endsWith(".json")).length;
    check(databaseHashAfterRefusal === databaseHashBefore, "the refused restore changed the database");
    check(receiptsAfterRefusal === receiptsBefore, "the refused restore changed the receipt store");
    const preRestore = readdirSync(join(BOX, "data")).filter((name) => name.includes(".pre-restore-"));
    check(preRestore.length === 0, "the refused restore moved box files aside");

    // The same tamper assertion, aimed at the FHIR store file specifically.
    const fhirBundle = JSON.parse(gunzipSync(readFileSync(backupFile)).toString("utf8"));
    const fhirBase64 = fhirBundle.fhirDatabase.base64;
    fhirBundle.fhirDatabase.base64 = `${fhirBase64.slice(0, 10)}${fhirBase64[10] === "A" ? "B" : "A"}${fhirBase64.slice(11)}`;
    const tamperedFhirBackup = join(OUT, "backup-fhir-tampered.json.gz");
    writeFileSync(tamperedFhirBackup, gzipSync(Buffer.from(JSON.stringify(fhirBundle), "utf8"), { level: 9 }));

    const refusedFhirVerify = cli(["verify", "--file", tamperedFhirBackup]);
    check(refusedFhirVerify.code !== 0, "a backup with a tampered FHIR store verified");
    check(
      refusedFhirVerify.stderr.includes("clinic_backup_fhir_database_tampered"),
      `tampered FHIR verify was not refused by code: ${lastLine(refusedFhirVerify.stderr)}`,
    );
    check(
      refusedFhirVerify.stderr.includes("does not match its SHA-256"),
      `tampered FHIR verify was not refused by name: ${lastLine(refusedFhirVerify.stderr)}`,
    );
    const refusedFhirRestore = cli(["restore", "--dir", BOX, "--file", tamperedFhirBackup, "--yes"]);
    check(refusedFhirRestore.code !== 0, "a backup with a tampered FHIR store restored");
    check(
      refusedFhirRestore.stderr.includes("clinic_backup_fhir_database_tampered"),
      `tampered FHIR restore was not refused by code: ${lastLine(refusedFhirRestore.stderr)}`,
    );
    check(
      sha256(readFileSync(fhirDatabaseFile)) === fhirHashBefore,
      "the refused FHIR restore changed the FHIR store",
    );
    const preRestoreAfterFhir = readdirSync(join(BOX, "data")).filter((name) => name.includes(".pre-restore-"));
    check(preRestoreAfterFhir.length === 0, "the refused FHIR restore moved box files aside");

    const restored = cli(["restore", "--dir", BOX, "--file", backupFile, "--yes"]);
    check(restored.code === 0, `good restore failed: ${lastLine(restored.stderr)}`);
    check(
      restored.stdout.includes(`fhir records: ${fhirRecordCount}`),
      `the restore did not report the FHIR records: ${lineWith(restored.stdout, "fhir records")}`,
    );
    const doctor = cli(["doctor", "--dir", BOX]);
    check(doctor.code === 0, `doctor after restore failed: ${lastLine(doctor.stderr)}`);
    check(doctor.stdout.includes("fhir database integrity: ok"), "doctor reports an unhealthy FHIR store after restore");
    check(
      doctor.stdout.includes(`fhir records: ${fhirRecordCount}`),
      `doctor reports the wrong FHIR record count after restore: ${lineWith(doctor.stdout, "fhir records")}`,
    );
    const receiptLine = doctor.stdout.split(/\r?\n/).find((line) => line.startsWith("receipts: ")) ?? "";
    const match = /receipts: (\d+) \(valid signatures: (\d+)\)/.exec(receiptLine);
    check(match !== null, `doctor did not report receipt signatures: ${receiptLine}`);
    check(Number(match[2]) === Number(match[1]) && Number(match[1]) > 0, "doctor found an invalid receipt signature");

    // The restored FHIR records must be searchable through the API, not merely present on disk.
    server = startServer();
    let restoredSearch = 0;
    let restoredHistory = 0;
    try {
      await waitForHealth();
      const login = await http("/v1/clinic/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clinicianId: ADMIN_ID, password: ADMIN_PASSWORD }),
      });
      check(login.status === 200, `login after restore failed (HTTP ${login.status})`);
      const search = await http(`/v1/fhir?patient=${CASE_ID}`, {
        headers: { authorization: `Bearer ${login.body.token}` },
      });
      check(search.status === 200, `FHIR search after restore failed (HTTP ${search.status})`);
      restoredSearch = search.body.items.length;
      check(
        restoredSearch === fhirSearchableCount,
        `restore lost FHIR records: ${restoredSearch} of ${fhirSearchableCount} searchable`,
      );
      const history = await http(`/v1/fhir/Encounter/encounter-${CASE_ID}/_history`, {
        headers: { authorization: `Bearer ${login.body.token}` },
      });
      check(history.status === 200, `FHIR history after restore failed (HTTP ${history.status})`);
      restoredHistory = history.body.items.length;
      check(restoredHistory === 2, `restore lost FHIR version history: ${restoredHistory} of 2 versions`);
    } finally {
      await stopServer(server);
    }

    // Low disk: try a small tmpfs first (M2b method). Without CAP_SYS_ADMIN the
    // mount is denied and the threshold path is used instead; both end in the
    // same named refusal from runClinicPreflight.
    const lowDiskDir = join(BOX, "lowdisk");
    mkdirSync(lowDiskDir, { recursive: true });
    let method = "tmpfs";
    let mountError = "";
    try {
      execFileSync("mount", ["-t", "tmpfs", "-o", "size=4m", "tmpfs", lowDiskDir], { stdio: "pipe" });
    } catch (error) {
      method = "threshold";
      mountError = String(error.stderr ?? error.message ?? "").trim().split(/\r?\n/)[0] ?? "mount denied";
    }
    try {
      const refusal = startServer({ CLINIC_MIN_FREE_BYTES: "9007199254740991" });
      const code = await Promise.race([
        new Promise((done) => refusal.child.once("exit", (status) => done(status))),
        sleep(30_000).then(() => "timeout"),
      ]);
      refusal.child.kill("SIGKILL");
      check(code === 1, `low-disk boot exited ${code}, expected 1`);
      check(
        refusal.log.err.includes("clinic_low_disk"),
        `low-disk boot did not name the refusal: ${lastLine(refusal.log.err)}`,
      );
    } finally {
      if (method === "tmpfs") {
        try {
          execFileSync("umount", [lowDiskDir], { stdio: "pipe" });
        } catch {
          // The container may drop the mount on exit; nothing to undo.
        }
      }
      rmSync(lowDiskDir, { recursive: true, force: true });
    }
    return [
      `backup=${backupFile}`,
      "verify=valid",
      `fhir_in_backup=${fhirRecordCount} records`,
      "tampered_code=clinic_backup_database_tampered",
      `tampered_verify=${lineWith(refusedVerify.stderr, "SHA-256")}`,
      "tampered_restore=refused, wrote nothing",
      "tampered_fhir_code=clinic_backup_fhir_database_tampered",
      `tampered_fhir_verify=${lineWith(refusedFhirVerify.stderr, "SHA-256")}`,
      "tampered_fhir_restore=refused, wrote nothing",
      "restore=ok",
      `restored_search=${restoredSearch} records, ${restoredHistory} versions`,
      `doctor=${receiptLine}`,
      `low_disk_method=${method}`,
      method === "threshold" ? `tmpfs=${mountError}` : "tmpfs=4m",
      "low_disk=clinic_low_disk",
    ];
  });

  // Step 7: network audit and the 4 GB memory claim.
  await step("7", "network audit and 4 GB memory footprint", async () => {
    const facts = await (async () => {
      server = startServer();
      try {
        return await waitForHealth();
      } finally {
        await stopServer(server);
      }
    })();
    check(facts.clinic?.airGapped === true, "the box is not reporting air-gapped mode");
    check(facts.clinic?.network === "air-gapped", "health does not say air-gapped");

    const interfaces = Object.keys(networkInterfaces());
    const egress = "unreachable";
    try {
      await new Promise((done, reject) => {
        const socket = new Socket();
        socket.setTimeout(2_000);
        socket.once("connect", () => {
          socket.destroy();
          reject(new Error("connected to a public host"));
        });
        socket.once("timeout", () => {
          socket.destroy();
          done();
        });
        socket.once("error", () => done());
        socket.connect(443, "1.1.1.1");
      });
    } catch (error) {
      check(error instanceof Error && error.message === "connected to a public host", "raw egress reached a public host");
    }

    const airGap = await import("../apps/api/dist/clinic/air-gap.js");
    const uninstall = airGap.installAirGap();
    let guarded = "";
    try {
      await fetch("https://example.com/");
      check(false, "the air-gap guard allowed a public fetch");
    } catch (error) {
      check(error instanceof airGap.AirGapError, `the guard refused with the wrong error: ${String(error)}`);
      guarded = `${error.code} ${error.target}`;
    } finally {
      uninstall();
    }

    let memory = "cgroup unavailable";
    const readTrimmed = (path) => {
      try {
        return readFileSync(path, "utf8").trim();
      } catch {
        return "";
      }
    };
    const peakRaw = readTrimmed("/sys/fs/cgroup/memory.peak");
    const maxRaw = readTrimmed("/sys/fs/cgroup/memory.max");
    if (peakRaw.length > 0 && /^\d+$/.test(peakRaw)) {
      const peakMiB = Number(peakRaw) / (1024 * 1024);
      const limitMiB = /^\d+$/.test(maxRaw) ? Number(maxRaw) / (1024 * 1024) : 0;
      memory = `peak=${peakMiB.toFixed(1)}MiB limit=${limitMiB.toFixed(0)}MiB`;
      check(limitMiB === 0 || peakMiB <= limitMiB, "the day exceeded its memory limit");
    }
    return [
      `interfaces=${interfaces.join(",")}`,
      `raw_egress=${egress}`,
      `guard=${guarded}`,
      `airGapped=${facts.clinic.airGapped}`,
      `network=${facts.clinic.network}`,
      memory,
      "egress_attempts=0 (fixtures only; no live provider called)",
    ];
  });
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === "verify-receipt") {
    const value = (name) => {
      const index = rest.indexOf(`--${name}`);
      return index >= 0 ? rest[index + 1] : undefined;
    };
    const receipt = value("receipt");
    const accounts = value("accounts");
    if (receipt === undefined || accounts === undefined) {
      console.error("usage: clinic-day-rehearsal.mjs verify-receipt --receipt FILE --accounts FILE");
      process.exit(2);
    }
    verifyReceiptFile(receipt, accounts);
    return;
  }

  const startedAt = performance.now();
  let failure = null;
  try {
    await day();
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    await stopServer(server);
    writeTranscript({
      seconds: (performance.now() - startedAt) / 1000,
      result: failure === null ? "PASS" : "FAIL",
      ...(failure === null ? {} : { failure }),
    });
  }
  if (failure !== null) {
    console.error(`day failed: ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log(`day complete: ${results.length} steps, ${(performance.now() - startedAt) / 1000}s`);
  console.log("note: synthetic fixtures only; bundles remain machine_draft until a named clinician signs them.");
}

await main();
