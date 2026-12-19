import { z } from "zod";
import { CoreValidationError } from "../errors.js";
import { buildCodeableConcept, type FhirCodeableConcept } from "./coding.js";
import {
  bundledTerminologyRegister,
  findCodeSystem,
  type TerminologyCodeSystem,
} from "./register.js";
import localSubsetData from "./data/local-display-terms.subset.json" with { type: "json" };

export const TERMINOLOGY_SUBSET_FORMAT = "sancho-terminology-subset@1" as const;

/**
 * Offline cached terminology subset.
 *
 * A subset is a small, locally cached list of codes and display terms. The
 * loader is fail-closed: the code system must be in the licence register, the
 * register must allow redistribution, the declared attribution must match the
 * register's required attribution text, the entry count must stay within the
 * register's cap and codes must be unique. The schema is strict, so extra
 * fields (for example a patient name or note) are rejected rather than stored.
 */

export const CachedSubsetEntry = z.strictObject({
  code: z.string().min(1),
  display: z.string().min(1),
  factKey: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
});
export type CachedSubsetEntry = z.infer<typeof CachedSubsetEntry>;

const SubsetFile = z
  .strictObject({
    format: z.literal(TERMINOLOGY_SUBSET_FORMAT),
    fixture: z.boolean(),
    cleanRoom: z.boolean(),
    label: z.string().min(1),
    codeSystemId: z.string().min(1),
    source: z.string().min(1),
    licence: z.string().min(1),
    attribution: z.string().min(1),
    redistributionAllowed: z.boolean(),
    entries: z.array(CachedSubsetEntry).min(1),
  })
  .superRefine((subset, context) => {
    const seen = new Set<string>();
    for (const [index, entry] of subset.entries.entries()) {
      if (seen.has(entry.code)) {
        context.addIssue({ code: "custom", message: "duplicate code", path: [index, "code"] });
      }
      seen.add(entry.code);
    }
  });

export interface CachedSubset {
  readonly format: typeof TERMINOLOGY_SUBSET_FORMAT;
  readonly fixture: boolean;
  readonly cleanRoom: boolean;
  readonly label: string;
  readonly codeSystemId: string;
  readonly codeSystem: TerminologyCodeSystem;
  readonly source: string;
  readonly licence: string;
  readonly attribution: string;
  readonly redistributionAllowed: true;
  readonly entries: readonly CachedSubsetEntry[];
}

/**
 * Validates raw cached subset JSON against the licence register and returns a
 * typed subset carrying the code system metadata and required attribution.
 * Throws `CoreValidationError` with a fixed message on any violation.
 */
export function loadCachedSubset(
  raw: unknown,
  register: readonly TerminologyCodeSystem[] = bundledTerminologyRegister,
): CachedSubset {
  const parsed = SubsetFile.safeParse(raw);
  if (!parsed.success) {
    throw new CoreValidationError("Terminology subset");
  }
  const data = parsed.data;
  const codeSystem = findCodeSystem(register, data.codeSystemId);
  if (codeSystem === undefined) {
    throw new CoreValidationError("Terminology subset");
  }
  if (!codeSystem.redistributionAllowed || !data.redistributionAllowed) {
    throw new CoreValidationError("Terminology subset");
  }
  if (data.entries.length > codeSystem.maxBundledCodes) {
    throw new CoreValidationError("Terminology subset");
  }
  if (data.attribution !== codeSystem.requiredAttribution) {
    throw new CoreValidationError("Terminology subset");
  }
  return {
    format: data.format,
    fixture: data.fixture,
    cleanRoom: data.cleanRoom,
    label: data.label,
    codeSystemId: codeSystem.id,
    codeSystem,
    source: data.source,
    licence: data.licence,
    attribution: codeSystem.requiredAttribution,
    redistributionAllowed: true,
    entries: data.entries,
  };
}

/** Bundled clean-room local display-term fixture (synthetic terms, not clinical terminology). */
export const bundledLocalSubset: CachedSubset = loadCachedSubset(
  localSubsetData,
  bundledTerminologyRegister,
);

/** Case-insensitive search over the cached subset's code, display and fact key. */
export function searchCachedSubset(
  subset: CachedSubset,
  query: string,
  limit = 20,
): readonly CachedSubsetEntry[] {
  const needle = query.trim().toLowerCase();
  const max = Math.max(0, Math.floor(limit));
  const matches =
    needle === ""
      ? subset.entries
      : subset.entries.filter((entry) => {
          return (
            entry.code.toLowerCase().includes(needle) ||
            entry.display.toLowerCase().includes(needle) ||
            (entry.factKey !== undefined && entry.factKey.toLowerCase().includes(needle))
          );
        });
  return matches.slice(0, max);
}

/** Maps a local intake fact key to a cached subset entry; unknown keys fail closed (undefined). */
export function mapFactKeyToCode(
  subset: CachedSubset,
  factKey: string,
): CachedSubsetEntry | undefined {
  return subset.entries.find((entry) => entry.factKey === factKey);
}

/** Builds the FHIR CodeableConcept for one cached subset entry via the licence-registered catalog. */
export function codeableConceptForEntry(
  subset: CachedSubset,
  entry: CachedSubsetEntry,
  register: readonly TerminologyCodeSystem[] = bundledTerminologyRegister,
): FhirCodeableConcept {
  return buildCodeableConcept(
    {
      codings: [
        {
          system: subset.codeSystem.system,
          code: entry.code,
          display: entry.display,
        },
      ],
    },
    register,
  );
}
