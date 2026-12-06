# dirgha-crew

Part of **Sancho × Dirgha** (Build with Google Gemini — Problem Statement 03:
Multilingual Healthcare Intake). The governed four-agent workflow on
**Google ADK for Python**, plus the offline, model-free runner the eval suite
uses, an MCP stdio tool server, an HTTP bridge for the Node gateway, and a
container image for Docker / Cloud Run deployment.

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
| `dirgha_crew/runner.py` | Offline runner: screen first, emergency short-circuit, same tools, no model, no key, no network |
| `dirgha_crew/mcp_server.py` | MCP tool server (JSON-RPC 2.0 over stdin/stdout, stdlib only); every `tools/call` routes through `tools.call_tool`, so Rule 14 gating still applies and approval-required actions without a verified clinician approval fail closed |
| `dirgha_crew/http_server.py` | HTTP bridge (stdlib only): `GET /health`, `POST /v1/crew/run` (offline crew run as JSON), `POST /v1/tools/call` (same Rule 14 gate); approval/trust anchors are server configuration only, never accepted from the payload |
| `Dockerfile` | Sidecar container image (`python:3.12-slim`, unprivileged `dirgha` user, port `8100`, runs `dirgha_crew.http_server`); no credentials baked in — deploy alongside the gateway on Cloud Run (`deploy/cloudrun-sancho.yaml`) or Docker/Kubernetes |
| `tests/` | Parity, tool-boundary, runner, safety, FHIR, MCP/HTTP server, and eval tests |
| `../../evals/adk/` | Refusal, privacy, red-flag, FHIR, injection, and DPDP eval datasets |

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
on), `POST /v1/crew/run` (`runner.run_offline(...)` as structured JSON), and
`POST /v1/tools/call` (`tools.call_tool(...)` behind the same gate). Nothing
bypasses `tools.call_tool`, and trust anchors are server configuration only —
never accepted from the request payload. The gateway calls this sidecar via
`POST /v1/crew/run` (`apps/api/src/routes/crew.ts`) only when `DIRGHA_CREW_URL`
is configured, behind rate limiting, tenant auth, and `requireCloudConsent`;
when unset it fails closed with `provider_unconfigured` and calls nothing.

The `Dockerfile` packages this HTTP sidecar as an unprivileged container on
port `8100` (build from the repository root:
`docker build -f services/dirgha-crew/Dockerfile -t sancho-dirgha-crew .`).
Deploy it as a second Cloud Run service alongside the gateway
(`deploy/cloudrun-sancho.yaml`) or in the same Docker/Kubernetes network; no
credentials are baked into the image.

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
- Live verification of the SequentialAgent chain against a deployed model (the wiring and gate are tested offline; no key in CI).
- Clinical validation on real clinic populations and native-speaker review to promote the bundled `machine_draft` packs (including `ta`/`ar` drafts) beyond fail-closed `unclear`.
- Live voice binding: the voice lane is disabled pending clinical review.
