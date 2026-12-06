# dirgha-crew

The governed four-agent workflow on **Google ADK for Python**, plus the offline,
model-free runner the eval suite uses.

Graph: `frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`,
run in that order by a Google ADK `SequentialAgent` exposed as `root_agent`
(`dirgha_crew` in `agents.py`).
Every tool call passes `governance_gate`, a `before_tool_callback` that applies
**Rule 14** before the tool runs. The tool functions also route through
`tools.call_tool`, so the gate holds even if an agent is ever wired without the
callback.

## Why Python

`hackathon-win-plan.md` and `FINDINGS.md` close the crew as Python ADK on Gemini
Enterprise Agent Runtime, because `adk deploy`/`adk eval` are Python-only in
documented form and Agent Engine is Python-only. Governance stays TypeScript
(`packages/governance`); the crew holds Python twins of it, checked by shared parity
corpora. See `docs/decisions/0001-governance-boundary.md`.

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
| `tests/` | Parity, tool-boundary, runner, safety, FHIR, and eval tests |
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

- The `adk eval` trajectory suite against a live model (needs a key).
- Live verification of the SequentialAgent chain against a model (the wiring and gate are tested offline; no key in CI).
- The MCP tool server exposing `dirgha`, `lokahi`, `arniko`, `fhir_export`.
- Live voice binding: the voice lane is disabled pending clinical review.
