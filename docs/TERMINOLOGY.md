# Terminology and coding

Sancho ships a **licence register and code-system catalog** for clinical
terminologies, a fail-closed licence gate, an offline cached-subset loader, a
FHIR R4 coding builder, and a clinician coding picker. It does **not** ship
licensed terminology content (SNOMED CT, LOINC, ICD-10, ICD-11 or UCUM
catalogues). The only bundled codes are a small, clearly labelled clean-room
local display-term fixture used by tests and the offline demo.

## Licence register and code-system catalog

The register lives at `packages/core/src/terminology/data/code-systems.json`
and is validated by `loadTerminologyRegister` in
`packages/core/src/terminology/register.ts`. Every entry records:

- `id` and FHIR `system` URI
- `authority`, `licence`, `licenceUrl` and `sourceUrl`
- `registrationStatus` (`licensed`, `attribution_required`,
  `registration_required` or `unverified`)
- `redistributionAllowed` and `maxBundledCodes`
- `requiredAttribution` (the exact attribution text a cached subset must carry)
- `bundledContent` (true only for the local clean-room fixture)

| Code system | FHIR system URI | Licence / terms | Redistribution in this repo | Source |
|---|---|---|---|---|
| SNOMED CT | `http://snomed.info/sct` | SNOMED CT Affiliate Licence via NRCeS / MLDS registration, annual usage reporting and sublicence terms | Not allowed; metadata only (`maxBundledCodes: 0`) | [NRCeS FAQ](https://www.nrces.in/faqs) |
| LOINC | `http://loinc.org` | LOINC License; attribution required, no modification of LOINC terms | Allowed with required attribution, capped at 5 codes | [LOINC licence](https://loinc.org/kb/license) |
| ICD-10 | `http://hl7.org/fhir/sid/icd-10` | WHO ICD-10 Licence; terms vary by use and require registration or authorisation | Not allowed; metadata only (`maxBundledCodes: 0`) | [WHO ICD-10 licensing FAQ](https://cdn.who.int/media/docs/default-source/publishing-policies/copyright/who-faq-licensing-icd-10.pdf) |
| ICD-11 | `http://id.who.int/icd/release/11/mms` | CC BY-ND 3.0 IGO (WHO ICD-11 Licence); no adaptation or translation without permission | Not allowed; metadata only (`maxBundledCodes: 0`) | [WHO ICD-11 licence](https://icd.who.int/en/docs/ICD11-license.pdf) |
| UCUM | `http://unitsofmeasure.org` | UCUM Licence; terms flagged `unverified` until confirmed before any redistribution | Not allowed; metadata only (`maxBundledCodes: 0`) | [UCUM](https://ucum.org/) |
| Local clean-room fixture | `urn:sancho:terminology:local-fixture` | Apache-2.0 (Sancho repository fixture) | Allowed; synthetic display terms only, capped at 16 entries | Repository fixture |

Required attribution text (also shown in the clinician coding picker):

- **SNOMED CT:** SNOMED CT is a registered trademark of SNOMED International.
  No SNOMED CT content is bundled; use requires NRCeS/MLDS affiliate
  registration, annual usage reporting and sublicence terms.
- **LOINC:** This product includes material from LOINC, copyright Regenstrief
  Institute, Inc. LOINC is a registered trademark of Regenstrief Institute,
  Inc. See https://loinc.org/kb/license.
- **ICD-10:** ICD-10 is maintained by the World Health Organization. No ICD-10
  content is bundled; use and redistribution are subject to WHO ICD-10 licence
  terms.
- **ICD-11:** ICD-11 is copyright World Health Organization, licensed under
  CC BY-ND 3.0 IGO. No adaptation or translation without permission; no ICD-11
  content is bundled.
- **UCUM:** UCUM is maintained by Regenstrief Institute, Inc. Only the UCUM
  system URI and unit codes already emitted in FHIR payloads are used; no
  UCUM catalogue content is bundled.
- **Local fixture:** Local clean-room display-term fixture for Sancho tests;
  synthetic terms, not a clinical terminology.

## Licence gate

`npm run terminology:gate` runs `scripts/terminology-licence-gate.mjs`. It
reads the register and every other JSON file under
`packages/core/src/terminology/data`, `fixtures/terminology` and
`apps/web/public/terminology`, then fails when bundled content:

- lacks `licence`, `attribution`, `source`, `redistributionAllowed` or
  `codeSystemId` metadata;
- is not labelled `fixture: true` and `cleanRoom: true`;
- targets a code system missing from the register or whose register entry has
  `redistributionAllowed: false`;
- has attribution text that differs from the register's
  `requiredAttribution`;
- exceeds the register's `maxBundledCodes` cap;
- contains duplicate codes, unexpected top-level/entry fields, or an
  incomplete register entry.

## Offline cached subset and mappings

`loadCachedSubset` (`packages/core/src/terminology/subset.ts`) validates cached
subset JSON with a strict schema: unknown fields (for example a patient name)
are rejected, not stored. The loader requires the code system to be
registered, redistribution to be allowed by both register and subset, the
attribution text to match the register exactly, unique codes and an entry count
within `maxBundledCodes`.

The bundled subset at
`packages/core/src/terminology/data/local-display-terms.subset.json` is a
clean-room local display-term fixture with five synthetic entries mapping
local intake fact keys (`fever`, `cough`, `chest_pain`, `headache`,
`diarrhoea`) to local codes. `searchCachedSubset` filters by code, display or
fact key; `mapFactKeyToCode` fails closed (`undefined`) on unknown keys.
Subsets contain no patient data and are PHI-free by test.

## FHIR coding builder

`buildCoding` and `buildCodeableConcept` (`packages/core/src/terminology/coding.ts`)
build FHIR R4 codings only from systems in the licence register. Unknown
systems, empty or malformed codes and invalid displays fail closed with a
fixed `CoreValidationError` message that never includes the rejected value.

```ts
import { buildCodeableConcept, codeableConceptForEntry, bundledLocalSubset } from "@sancho/core";

const concept = buildCodeableConcept({
  codings: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }],
  text: "Heart rate",
});

const entry = bundledLocalSubset.entries[0]!;
const fromSubset = codeableConceptForEntry(bundledLocalSubset, entry);
```

## Clinician coding picker

`apps/web/src/clinician/screens/CodingPicker.tsx` provides search and select
over an offline cached subset, backed by the pure keyboard/state reducer in
`apps/web/src/clinician/model/codingPicker.ts`:

- WAI-ARIA combobox/listbox semantics: `role="combobox"`, `aria-expanded`,
  `aria-controls`, `aria-activedescendant`, `aria-autocomplete="list"`,
  labelled input and `role="option"` entries with `aria-selected`.
- Keyboard support: ArrowDown/ArrowUp move (wrapping), Home/End jump, Enter
  selects, Escape closes; mouse selection is also supported.
- Shows an "Offline cached subset" badge, the subset label and the code
  system's required attribution text.
- Emits the selected code as a FHIR R4 `CodeableConcept` through the catalog
  (`codeableConceptForSelection`).

## Verification

```bash
npm run terminology:gate
npx vitest run --config packages/core/vitest.config.ts packages/core/test/terminology.test.ts
npx vitest run --config apps/web/vite.config.ts apps/web/src/clinician/model/codingPicker.test.ts apps/web/src/clinician/screens/CodingPicker.test.tsx
npx vitest run --config vitest.config.mjs scripts/test/terminology-licence-gate.test.mjs
npm run typecheck -w packages/core
npm run typecheck -w apps/web
```

## Honest limits

- No licensed clinical terminology content is bundled. SNOMED CT, ICD-10,
  ICD-11 and UCUM entries are metadata only; LOINC allows an attributed
  operator-cached subset capped at 5 codes, and none is shipped.
- There is no live terminology server, no concept-map equivalence claims and
  no diagnosis coding. Clinicians confirm every code; mappings are local
  display-term fixtures only.
- UCUM licence terms are marked `unverified`; confirm them before
  redistributing any UCUM content beyond the system URI and units already
  present in FHIR payloads.
- Clinician coding strings are English defaults in this slice; localized
  catalogs are a follow-up.
