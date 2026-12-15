# Verifier throughput - evidence items per second

Measures how fast the offline evidence-pack verifier
(`verifyLabEvidencePack`, `apps/api/src/lab/evidence-pack.ts`) checks one
fixed, signed pack. Recorded as evidence items per second (items/s) - a
CPU microbenchmark, not a claim about the Lab engine, the HTTP route, or
the security of Ed25519.

**Measured baseline: not recorded yet.** Fill the field at the bottom from
a run on your machine.

## Fixture map (exact and deterministic)

The map is the built-in synthetic corpus (`SYNTHETIC_CORPUS`,
`apps/api/src/lab/corpus.ts`: 7 fictional entries) replicated 10 times:

- 70 claims, one cited source each -> **140 evidence items per
  verification** (one claim or one source counts as one item).
- Claim ids are unique (`claim-<replica>-<index>`); every claim cites a
  real corpus id, so no claim is downgraded to model synthesis.
- The pack is built once per run, signed with a fresh Ed25519 key pair,
  and verified once before timing. If that first verification is invalid
  the command aborts - a fast rejection must never be timed as a pass.

## Command

Prerequisite: dependencies installed (`npm ci`) and the API workspace
built (`npm run build -w apps/api`), because the command imports
`apps/api/dist/lab/*`.

```bash
cd /root/sancho-final   # or your checkout root
node --input-type=module <<'EOF'
import { performance } from "node:perf_hooks";
import { buildLabEvidencePack, verifyLabEvidencePack } from "./apps/api/dist/lab/index.js";
import { SYNTHETIC_CORPUS } from "./apps/api/dist/lab/corpus.js";
import { generateSigningKeyPair } from "@sancho/governance";

// Fixture map: the 7-entry synthetic corpus map, replicated 10x -> 70 claims, 70 sources.
const REPLICAS = 10;
const VERIFICATIONS_PER_ROUND = 500;
const ROUNDS = 5;

const keyPair = generateSigningKeyPair();
const claims = Array.from({ length: REPLICAS }, (_, r) =>
  SYNTHETIC_CORPUS.map((entry, i) => ({
    id: `claim-${r}-${i}`,
    claim: entry.claimText,
    grade: entry.grade,
    status: "supported",
    citations: [entry.id],
    counterexamples: [...entry.counterexamples],
  })),
).flat();
const brief = { briefId: "perf-fixture", caseRef: `subject:${"0".repeat(64)}`, status: "released", claims };
const pack = buildLabEvidencePack({
  brief,
  corpus: SYNTHETIC_CORPUS,
  caseId: "case-synthetic-perf",
  tenantId: "org-synthetic-perf",
  consentDigest: "0".repeat(64),
  at: "2026-12-15T00:00:00.000Z",
  keyPair,
});

const first = verifyLabEvidencePack(pack, keyPair.publicKeyPem);
if (!first.valid) throw new Error(`fixture pack does not verify: ${first.errors.join("; ")}`);

const itemsPerVerification = pack.claims.reduce((n, claim) => n + 1 + claim.sources.length, 0);
for (let i = 0; i < 50; i++) verifyLabEvidencePack(pack, keyPair.publicKeyPem); // warm-up

const rates = [];
for (let round = 0; round < ROUNDS; round++) {
  const start = performance.now();
  for (let i = 0; i < VERIFICATIONS_PER_ROUND; i++) verifyLabEvidencePack(pack, keyPair.publicKeyPem);
  const seconds = (performance.now() - start) / 1000;
  rates.push((VERIFICATIONS_PER_ROUND * itemsPerVerification) / seconds);
}
rates.sort((a, b) => a - b);
console.log(`evidence items per verification: ${itemsPerVerification}`);
console.log(`items/sec per round: ${rates.map((r) => r.toFixed(0)).join(", ")}`);
console.log(`median items/sec: ${rates[Math.floor(rates.length / 2)].toFixed(0)}`);
console.log(`node ${process.version}`);
EOF
```

## Protocol

- 50 warm-up verifications, discarded.
- 5 rounds x 500 verifications; items/s per round = 500 x 140 / seconds.
- Report the median of the 5 rounds and the per-round spread. A single
  round is noise; do not quote it.
- Record: median items/s, the rounds, Node version (`process.version`),
  CPU model, date and commit.

## Measured baseline

| Date | Commit | Node | CPU | Median items/s | Round spread | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| _(empty - measured baseline not recorded yet)_ | | | | | | |

What this does not measure: pack building, signing, disk or network I/O,
the HTTP route, or browser JavaScript engines. Do not turn it into a p95 -
it is a throughput number with a spread.
