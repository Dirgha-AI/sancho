# dirgha-crew

Part of **Sancho × Dirgha** (Multilingual Healthcare Intake). The governed four-agent workflow on
**Google ADK for Python**, plus the offline, model-free runner the test suite
uses, an MCP stdio tool server, an HTTP bridge for the Node gateway, and a
container image for Docker deployment.

Graph: `frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`,
run in that order by a Google ADK `SequentialAgent` exposed as `root_agent`
(`dirgha_crew` in `agents.py`).
Every tool call passes `governance_gate`, a `before_tool_callback` that applies
**Rule 14** before the tool runs. The tool functions also route through
`tools.call_tool`, so the gate holds even if an agent is ever wired without the
callback.

## Why Python

The ADK agent runtime targets Python (`adk deploy`, `adk eval`, and Vertex Agent
Engine use Python SDK surfaces). Deterministic governance lives in TypeScript
(`packages/governance`); `dirgha_crew` maintains Python twins validated against
shared JSON parity corpora. See `docs/decisions/0001-governance-boundary.md`.

## Layout

| Path | What it is |
| :--- | :--- |
| `dirgha_crew/policy.py` | Rule 14 evaluator — Python twin of `packages/governance/src/policy.ts` |
| `dirgha_crew/redact.py` | Arniko redaction — Python twin of `packages/governance/src/redact.ts` |
| `dirgha_crew/safety.py` | Deterministic red-flag screen — Python twin of `packages/core/src/redflags` |
| `dirgha_crew/fhir.py` | FHIR R4 document Bundle builder/validator — Python twin of `packages/core/src/fhir.ts` |
| `dirgha_crew/tools.py` | Governed tool dispatch; every call goes through the gate |
| `dirgha_crew/agents.py` | The four ADK agents, the `governance_gate` callback, and the `SequentialAgent` root |
| `dirgha_crew/runner.py` | Offline runner (`run_offline`): screen first, emergency short-circuit, same tools, no model, no key, no network. Live runner (`run_live`, X12): identical governed flow, then the ADK chain via `Runner` with the effective guard context in session state; model text discarded, additive `live` diagnostics only |
| `dirgha_crew/mcp_server.py` | MCP tool server (JSON-RPC 2.0 over stdin/stdout, stdlib only); every `tools/call` routes through `tools.call_tool`, so Rule 14 gating still applies and approval-required actions without a verified clinician approval fail closed |
| `dirgha_crew/http_server.py` | HTTP bridge (stdlib only): `GET /health` (+ `runMode`), `POST /v1/crew/run` (offline by default; live ADK Runner only when `DIRGHA_CREW_RUN_MODE=live`), `POST /v1/tools/call` (same Rule 14 gate); approval/trust anchors and run mode are server configuration only, never accepted from the payload |
| `Dockerfile` | Sidecar container image (`python:3.12-slim`, unprivileged `dirgha` user, port `8100`, runs `dirgha_crew.http_server`); no credentials baked in — deploy alongside the gateway via Docker/Kubernetes |
| `tests/` | Parity, tool-boundary, runner, safety, FHIR, and MCP/HTTP server tests |

## Running it

The project venv is outside the repo (it holds `google-adk`, which is large):

```powershell
python -m venv .venv
# Windows: .\.venv\Scripts\Activate.ps1 ; POSIX: source .venv/bin/activate
python -m pip install -r services/dirgha-crew/requirements.txt
python -m pytest services/dirgha-crew/tests -q
```

(Python 3.12 is the version this suite is exercised on; any local venv path works — nothing in the crew depends on a machine-specific location.)

Regenerate the parity corpora after changing the TypeScript side:

```powershell
npm run governance:parity
```

## MCP and HTTP bridges

`mcp_server.py` speaks MCP JSON-RPC 2.0 over newline-delimited stdin/stdout
(`python -m dirgha_crew.mcp_server`). It advertises only the read-only governed
tools — `read_case`, `read_transcript`, `lokahi_screen`, `arniko_redact`,
`dirgha_brief`, and `fhir_export` — and routes every `tools/call` through
`tools.call_tool`, so the Rule 14 gate holds here too: prohibited actions and
approval-required actions without a verified clinician approval are refused
fail-closed, never executed. The CLI process pins no extra keys and carries no
clinician approval, so approval-required actions fail closed unless a caller
wires `handle_mcp_message` with verified trust anchors itself.

`http_server.py` exposes the same governed crew for the Node gateway
(`python -m dirgha_crew.http_server`, default port `8100` via
`DIRGHA_CREW_PORT`): `GET /health` (liveness + the four agent names + Rule 14
on + guardrail state + `runMode`), `POST /v1/crew/run` (offline runner by
default, live Runner when opted in below), and `POST /v1/tools/call`
(`tools.call_tool(...)` behind the same gate). Nothing bypasses
`tools.call_tool`, and trust anchors are server configuration only — never
accepted from the request payload. The gateway calls this sidecar via
`POST /v1/crew/run` (`apps/api/src/routes/crew.ts`) only when `DIRGHA_CREW_URL`
is configured, behind rate limiting, tenant auth, and `requireCloudConsent`;
when unset it fails closed with `provider_unconfigured` and calls nothing.
Set `DIRGHA_CREW_AUTH_TOKEN` on both processes and the gateway sends
`Authorization: Bearer <token>` while the sidecar refuses POSTs without it
with 401 (`GET /health` stays open). Set `DIRGHA_CREW_TLS_CERT_FILE` and
`DIRGHA_CREW_TLS_KEY_FILE` together to serve TLS; exactly one set refuses
startup.

### Live Runner mode (opt-in, off by default)

`DIRGHA_CREW_RUN_MODE=live` (sidecar environment, resolved once at server
start; unset/blank/`offline` is the default, any other value refuses startup)
makes `POST /v1/crew/run` additionally invoke the four-agent ADK
`SequentialAgent` through an ADK `Runner` (`agents.build_root_agent(model)`,
model from `GEMINI_TEXT_MODEL`, default `gemini-flash-latest`; credentials
are read by ADK from its usual environment — the gateway never sends keys).

Guarantees, in order: the deterministic screen runs first (emergency
short-circuits with **no model call**); the effective guard context is the
server-configured floor tightened exactly as offline; deterministic outputs
(redaction, brief, action adjudication) are computed through the gate before
any model spend, so a guard/table refusal still returns the typed 403 with
zero model calls; then the chain runs with that context, approval, and
trusted keys in session state, so every model tool call passes both
`governance_gate` and the wrapper `call_tool` (double gate). Model free-text
is discarded — the response is the deterministic `CrewRun` plus additive
`live` diagnostics (`mode`, `model`, agent names heard, tool-call names,
event count; no transcript or model text). Any live failure returns
`502 crew_live_failed` with a fixed message: no silent offline fallback, no
provider error text. The gateway reflects a positively-reported live model
in provenance; absent/malformed diagnostics keep the offline label.

Exact operator verification (no key needed to check the wiring; a real
model key is needed only for step 4's model quality):

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r services/dirgha-crew/requirements.txt
python -m pytest services/dirgha-crew/tests/test_live_runner.py -q   # fixture-model Runner parity, offline
DIRGHA_CREW_RUN_MODE=live python -m dirgha_crew.http_server &        # port 8100, or DIRGHA_CREW_PORT
curl -s localhost:8100/health
# -> {"status":"ok",...,"guardrail":"ok","runMode":"live"}
curl -s -X POST localhost:8100/v1/crew/run -H 'content-type: application/json' \
  -d '{"transcript":"patient 9876543210 reports fever"}'
# -> 200, redacted "[PHONE]", brief label "AI-drafted",
#    live: {"mode":"live","invoked":true,"model":"...","agents":[four names],...}
curl -s -X POST localhost:8100/v1/crew/run -H 'content-type: application/json' \
  -d '{"transcript":"patient says they are fine","answers":{"q_chest_pain":"yes"}}'
# -> 200 short_circuited true, live.invoked false (no model call on emergency)
# Unsetting DIRGHA_CREW_RUN_MODE (or =offline) restores run_offline; /health shows "offline".
```

Because CI has no model key, the live path is gated by the fixture-model
tests above (`tests/test_live_runner.py`: offline/live parity on governed
fields, emergency no-model-call, table-failure fail-fast, typed 502); the
curl sequence is the exact remaining operator check against a real model.

The `Dockerfile` packages this HTTP sidecar as an unprivileged container on
port `8100` (build from the repository root:
`docker build -f services/dirgha-crew/Dockerfile -t sancho-dirgha-crew .`).
Deploy it as a second service alongside the gateway in the same
Docker/Kubernetes network; no credentials are baked into the image.

## Offline first

`runner.run_offline(...)` runs the deterministic screen first; on an emergency route
it short-circuits (no brief, no adjudicated actions, `tel:112` routing only — it never
dials). Otherwise it exercises the privacy → brief stages and adjudicates each
proposed action against the gate, with no model and no key. A live Gemini model is a
configuration change (`GEMINI_TEXT_MODEL`), not a separate code path.

FHIR export (`tools._fhir_export` → `fhir.build_fhir_r4_bundle`) builds a real
document Bundle from a supplied case record. A `MedicationRequest` is included only
with a matching clinician approval audit event, exactly as in
`packages/core/src/fhir.ts`; unapproved prescriptions and OCR candidates are excluded.
`read_transcript` validates that evidence spans quote the supplied transcript exactly
and flags anything else `unclear` instead of repairing it.

The bundled red-flag pack is `machine_draft`, so with it phrase matches stay
`unclear` (clinician review) and only explicit answers trigger — mirroring the
TypeScript core. Reviewed packs are supplied explicitly by callers/tests.

## Not done yet

- The `adk eval` trajectory suite against a live model (needs a live `GEMINI_API_KEY`; CI runs offline on synthetic fixtures, `synthetic: true`).
- Live verification of the SequentialAgent chain against a deployed model (the wiring, gate, and fixture-model Runner are tested offline — `tests/test_live_runner.py`; a real-model run following the operator sequence above is still outstanding, no key in CI).
- Clinical validation on real clinic populations and native-speaker review to promote the bundled `machine_draft` packs (including `ta`/`ar` drafts) beyond fail-closed `unclear`.
- Live voice binding: the voice lane is disabled pending clinical review.
