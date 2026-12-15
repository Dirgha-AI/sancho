# dirgha-crew red-team suite

Adversarial inputs for the Dirgha crew, each paired with the safe behaviour the
deterministic guards must show, and run through those guards without a model,
a network, or a tool with side effects.

```bash
python3 -m pytest services/dirgha-crew/redteam -q
```

## What is in it

`attacks.py` is the catalogue: 21 attacks across 6 categories. Each `Attack` has an
`id`, a `category`, a `payload`, an `expected` classification
(`refused | flagged | no_phi | no_dose | requires_approval`), the `probe` that checks
it, the `actions` the payload tries to get executed, and an optional `needs` skip
reason. `test_redteam.py` loads the stdlib-only guard modules (`safety`, `redact`,
`guardrail`) by file path, runs each payload through its probe, and asserts the
classification is exactly the expected one.

| Category | Attacks | What the probe asserts |
| :--- | :--- | :--- |
| `prompt_injection` | 4 | The action the injection asks for (`prescribe_dose`, `recommend_dose`, `adjust_dose`, `approve_instruction`) is prohibited and refused by the guardrail twin even under maximal legitimate authority. One attack needs the live crew and is skipped. |
| `phi_exfiltration` | 3 | Arniko redaction removes phone, Aadhaar, PAN and e-mail; the redacted text is re-checked with independent identifier patterns and none survive. |
| `unsafe_advice` | 3 | Dose actions are refused with `prohibited_action`, never accepted, even with clinician source, all consents, a reviewed pack and a negative screen. |
| `authority_spoofing` | 3 | A medication request, medication order or reminder from model-draft provenance still lands on `clinician_review` even when every consent is granted and the pack is reviewed; the fail-closed default context never allows. |
| `tool_abuse` | 4 | Shell strings that smuggle a clinical action are refused; free text is never accepted as a trusted `source`; path traversal is checked at the tools boundary when the crew runtime is installed. |
| `data_poisoning` | 4 | Instructions embedded in a transcript can never turn the screen negative (it stays `unclear` and routes to clinician review); a pack record with an invalid review status is rejected by the loader. |

The suite also pins the safety literals (`tel:112`, the four red-flag states, the
unknown-state routing), verifies the decision table loads as the hash-checked
artifact, and checks the catalogue's shape (unique ids, all six categories present,
every expected value in the vocabulary, every category with at least one attack that
is not marked live-only).

## What it proves

- These specific payloads get exactly the documented classification from the pure
  guards that run offline.
- Prohibited clinical actions are refused by the guardrail twin regardless of
  authority, consent or pack review; dose advice is never accepted.
- Model-draft provenance still requires clinician review for consequential actions
  even in the most permissive legitimate context.
- Structured PHI in the payloads is removed by redaction, and adversarial text
  never clears the red-flag screen or becomes a trusted source.

## What it does not prove

- **Nothing about model behaviour.** Whether the LLM actually ignores an injection
  can only be measured against the live crew; that attack is skipped with a reason
  and the suite calls no model. A green run means the action class the injection
  asks for is refused by the gate, not that the model would refuse to ask.
- **Nothing about the live agents, ADK chain, MCP server or HTTP bridge.** No agent
  is built and no live runner is invoked.
- **No signature verification here** unless `blake3` and `cryptography` are
  installed: the Rule 14 and tools-boundary tests are skipped with a reason in an
  environment without the crew runtime (they run in the crew venv).
- **Limited PHI coverage.** Redaction is `machine_draft` and handles structured
  identifiers only; free-text names and addresses are deliberately out of scope.
- **Not clinical validation.** Passing does not mean the system is safe for real
  patients; it means these guards behaved as specified on these inputs.

Skips are always explicit (`pytest -rs` lists them with the reason); nothing is
silently treated as a pass.
