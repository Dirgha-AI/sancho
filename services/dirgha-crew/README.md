# dirgha-crew

The governed four-agent workflow on **Google ADK for Python**, plus the offline,
model-free runner the eval suite uses.

Graph: `frontline_voice` → `safety_supervisor` → `privacy_redaction` → `clinical_brief`.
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
| `dirgha_crew/tools.py` | Governed tool dispatch; every call goes through the gate |
| `dirgha_crew/agents.py` | The four ADK agents and the `governance_gate` callback |
| `dirgha_crew/runner.py` | Offline runner: same tools, no model, no key, no network |
| `tests/` | Parity, tool-boundary, runner, and eval tests |
| `../../evals/adk/` | Refusal-probe dataset |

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

`runner.run_offline(...)` exercises the privacy → brief stages and adjudicates each
proposed action against the gate, with no model and no key. A live Gemini model is a
configuration change (`GEMINI_TEXT_MODEL`), not a separate code path.

## Not done yet

- The `adk eval` trajectory suite against a live model (needs a key).
- Sequential live orchestration of the four agents: `root_agent` is currently the terminal brief agent (`agents.py`), so the four-agent graph is definitions + gate + offline tools, not a wired live chain.
- The red-flag, privacy/injection and OCR eval datasets beyond the refusal probes.
- The MCP tool server exposing `dirgha`, `lokahi`, `arniko`, `fhir_export`.
- Live voice binding: the voice lane is disabled pending clinical review.
