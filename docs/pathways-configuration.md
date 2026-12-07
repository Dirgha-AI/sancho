# Intake pathways as configuration (design, post-freeze implementation)

Status: **design only.** No behaviour change in this document. Intake
pathways are currently hardcoded in `apps/web/src/intake/pathways.ts`;
this design moves them to versioned configuration so clinic programmes
can adapt questions without a code change — after the Dec 10 freeze.

## Why

- Different programmes (dental, physio, maternal) need different intake
  questions; today each change is a code release.
- The pathway set is part of the certified configuration: TwinSight
  certificates bind a config hash, so pathway changes must be visible to
  certification (see `docs/certification.md`).

## Proposed config shape (draft)

```json
{
  "version": 1,
  "pathways": [
    {
      "id": "general-intake-v1",
      "questions": [
        {
          "id": "q_chest_pain",
          "field": "q_chest_pain",
          "type": "yes_no",
          "redFlagField": true,
          "textKeys": { "hi": "…", "en": "…" }
        }
      ]
    }
  ]
}
```

## Non-negotiable constraints

1. **Red-flag field ids are a contract with `@sancho/core`.**
   `evaluateRedFlags` consumes structured fields (e.g. `q_chest_pain`);
   config may not rename, remove, or retype them. Startup validates the
   config and **fails closed** on unknown/missing red-flag fields,
   duplicate question ids, or missing locale text for a shipped locale.
2. **Review status stays explicit.** Text provided at `machine_draft`
   renders and behaves as machine_draft everywhere (unreviewed packs fail
   closed to `unclear`; never matched as emergency phrases). Expert
   review flips status per locale in the language registry, not by
   editing copy silently.
3. **Config digest joins the certificate.** The exact pathways config
   object is part of the certified configuration hash; changing a
   question re-triggers certification. No silent question edits in a
   certified deployment.
4. **Synthetic/demo pathways stay labelled.** Demo fixtures keep
   `synthetic: true` semantics regardless of pathway config.

## Migration plan (post-freeze)

1. Extract current `pathways.ts` verbatim into `pathways.json`; add a
   parity test asserting old-code vs config-driven rendering of every
   pathway/question (byte-identical questions, order, and field ids).
2. Load config at web build time (bundled default) with an optional
   server-fetched override behind the same validation; invalid override
   → fall back to bundled config + visible warning, never to empty.
3. Include `pathways` object in the certified config export used by
   `twinsight certify --config …`.
4. Only then: programme-specific pathway packs as separate versioned
   files, reviewed like code.

## Explicitly out of scope

- Free-text question authoring by non-developers (admin UI) — later.
- Conditional branching beyond current pathway shapes — needs its own
  design + safety review; red-flag fields stay unconditional.
