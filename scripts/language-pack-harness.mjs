// Language-pack recall harness (sancho-M3-language-packs-v1).
//
// Runs the synthetic fixture suites (Hindi, Hinglish, code-switch) through the deterministic
// red-flag screen using a harness-only candidate pack, and prints per-category recall.
// The candidate marks lists reviewed inside the harness so the matcher pipe can be measured;
// production packs stay machine_draft until a named clinician signs them (H2). Fixture recall
// is not clinical evidence and no language is "supported" on this output alone.
//
// Usage (after `npm run build -w packages/core`): npm run packs:harness
// Exit 1 when any category is below the pack threshold.

import { readFileSync } from "node:fs";
import {
  assessConsentScript,
  bundledLanguagePacks,
  candidatePackForHarness,
  evaluatePackRecall,
  isLanguageSupported,
  loadPackFixtures,
  PACK_CATEGORIES,
} from "@sancho/core";

const fixturesUrl = new URL("../packages/core/src/language/data/packs/fixtures.json", import.meta.url);
const fixtures = loadPackFixtures(JSON.parse(readFileSync(fixturesUrl, "utf8")));
const candidate = candidatePackForHarness(bundledLanguagePacks);

let failed = false;
for (const suite of ["hi", "hi-Latn", "code-switch"]) {
  const suiteFixtures = fixtures.filter((fixture) => fixture.suite === suite);
  const result = evaluatePackRecall(candidate, suiteFixtures);
  console.log(`suite: ${suite}`);
  for (const category of PACK_CATEGORIES) {
    const { total, detected, recall } = result.categories[category];
    console.log(`  ${category}: recall ${recall.toFixed(3)} (${detected}/${total})`);
    if (recall < 0.95) failed = true;
  }
  console.log(`  negatives: false escalations ${result.negatives.falseEscalations}/${result.negatives.total}`);
  if (result.misses.length > 0) {
    console.log(`  misses: ${result.misses.join(", ")}`);
  }
}

for (const pack of bundledLanguagePacks) {
  const consent = assessConsentScript(pack.consentScript);
  console.log(
    `pack ${pack.packId}: reviewState=${pack.reviewState} threshold=${pack.recallThreshold} ` +
      `consent=${consent.ok ? "pass" : `fail (${consent.reasons.join("; ")})`} ` +
      `asr=${pack.asr.provider}:${pack.asr.model} liveVerification="${pack.asr.liveVerification}" ` +
      `supported=${isLanguageSupported(pack, fixtures)}`,
  );
}

console.log("note: synthetic fixtures only; packs remain machine_draft until clinician review (H2).");
process.exitCode = failed ? 1 : 0;
