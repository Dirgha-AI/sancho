/**
 * Demo Scene 5: the server gate refusing an unsigned clinician approval.
 *
 * Start the API with trusted clinician keys, then run this. The first request creates
 * a synthetic case; the second replays the approval with the signature stripped and
 * prints the refusal, which is the beat the demo shows.
 *
 *   CLINICIAN_TRUSTED_KEYS='["<pem>"]' DEMO_MODE=true npm run dev   # or the api server
 *   node scripts/demo-approval-refusal.mjs
 *
 * With no trusted keys configured the API accepts the approval (the demo path), so
 * this prints 200 and says so rather than pretending to refuse.
 */

const base = process.env.API_BASE ?? "http://127.0.0.1:8787";
const CASE_ID = "10000000-0000-4000-8000-0000000000aa";
const CONSENT_ID = "10000000-0000-4000-8000-0000000000bb";
const now = new Date().toISOString();

const record = {
  id: CASE_ID,
  createdAtISO: now,
  languagesSpoken: ["en"],
  scriptsObserved: ["Latn"],
  capabilityAtCapture: "full_voice",
  facts: [],
  consents: [{ id: CONSENT_ID, kind: "cloud_processing", granted: true, recordedAtISO: now, language: "en" }],
  answers: [],
  translationStatus: "not_requested",
  ocrCandidates: [],
  redFlagState: "not_screened",
  redFlagEvidence: [],
  clinicianStatus: "needs_review",
  prescriptions: [],
  provenance: [],
  auditEvents: [],
};

const prescription = {
  id: CASE_ID,
  clinicianId: "clinician-demo",
  approvedAtISO: now,
  medicineName: "SYNTH-A",
  strength: "500 mg",
  dose: "1 tablet",
  frequency: "once a day",
  duration: "7 days",
  schedule: { timesOfDay: ["08:00"], startDate: now.slice(0, 10), durationDays: 7 },
  patientLanguage: "en",
  instructionText: "Take one tablet each morning.",
  instructionReview: "reviewed",
  acknowledgedUnreviewed: false,
};

const post = (path, body) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const created = await post("/v1/cases", record);
console.log(`create case: ${created.status}`);

const refused = await post(`/v1/cases/${CASE_ID}/approve`, { prescription });
const body = await refused.json().catch(() => ({}));
console.log(`approval without a signature: ${refused.status} ${JSON.stringify(body)}`);

if (refused.status === 403 && body?.error?.code === "approval_signature_invalid") {
  console.log("\nGate refused the stripped approval, as intended.");
} else if (refused.status === 200) {
  console.log("\nNo trusted clinician keys are configured, so the demo path accepted it.");
} else {
  process.exitCode = 1;
}
