import { z } from "zod";
import { CoreValidationError } from "../errors.js";
import codeSystemData from "./data/code-systems.json" with { type: "json" };

/**
 * Terminology licence register and code-system catalog.
 *
 * The register is metadata only: it records each code system's authority,
 * licence terms, source URL, required attribution text and whether any codes
 * may be redistributed in this repository. Licensed code systems (SNOMED CT,
 * LOINC, ICD-10, ICD-11, UCUM) ship no content; only the local clean-room
 * fixture system may bundle codes.
 */

const TERMINOLOGY_URI = /^(?:https?:\/\/|urn:)[^\s]+$/i;

export const RegistrationStatus = z.enum([
  "licensed",
  "attribution_required",
  "registration_required",
  "unverified",
]);
export type RegistrationStatus = z.infer<typeof RegistrationStatus>;

export const TerminologyCodeSystem = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    name: z.string().min(1),
    system: z.string().regex(TERMINOLOGY_URI),
    authority: z.string().min(1),
    licence: z.string().min(1),
    licenceUrl: z.string().regex(TERMINOLOGY_URI),
    sourceUrl: z.string().regex(TERMINOLOGY_URI),
    registrationStatus: RegistrationStatus,
    redistributionAllowed: z.boolean(),
    maxBundledCodes: z.number().int().nonnegative(),
    requiredAttribution: z.string().min(1),
    bundledContent: z.boolean(),
  })
  .superRefine((entry, context) => {
    if (!entry.redistributionAllowed && entry.maxBundledCodes !== 0) {
      context.addIssue({
        code: "custom",
        message: "redistribution not allowed but maxBundledCodes is non-zero",
        path: ["maxBundledCodes"],
      });
    }
    if (entry.redistributionAllowed && entry.maxBundledCodes < 1) {
      context.addIssue({
        code: "custom",
        message: "redistribution allowed but maxBundledCodes is zero",
        path: ["maxBundledCodes"],
      });
    }
    if (entry.bundledContent && !entry.redistributionAllowed) {
      context.addIssue({
        code: "custom",
        message: "bundled content requires redistributionAllowed",
        path: ["bundledContent"],
      });
    }
  });
export type TerminologyCodeSystem = z.infer<typeof TerminologyCodeSystem>;

const RegisterData = z.array(TerminologyCodeSystem).superRefine((entries, context) => {
  const ids = new Set<string>();
  const systems = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    if (ids.has(entry.id)) {
      context.addIssue({ code: "custom", message: "duplicate code system id", path: [index, "id"] });
    }
    ids.add(entry.id);
    if (systems.has(entry.system)) {
      context.addIssue({ code: "custom", message: "duplicate code system URI", path: [index, "system"] });
    }
    systems.add(entry.system);
  }
});

/** Validates raw terminology register data. Throws `CoreValidationError` with a fixed message. */
export function loadTerminologyRegister(raw: unknown): readonly TerminologyCodeSystem[] {
  const result = RegisterData.safeParse(raw);
  if (!result.success) {
    throw new CoreValidationError("Terminology register");
  }
  return result.data;
}

export const bundledTerminologyRegister: readonly TerminologyCodeSystem[] =
  loadTerminologyRegister(codeSystemData);

/** Finds a code system by register id or FHIR system URI. */
export function findCodeSystem(
  register: readonly TerminologyCodeSystem[],
  idOrSystem: string,
): TerminologyCodeSystem | undefined {
  return register.find((entry) => entry.id === idOrSystem || entry.system === idOrSystem);
}

/** Finds a code system by its FHIR system URI. */
export function codeSystemBySystem(
  register: readonly TerminologyCodeSystem[],
  system: string,
): TerminologyCodeSystem | undefined {
  return register.find((entry) => entry.system === system);
}

/** Returns the required attribution text for a code system id or URI, or undefined when unknown. */
export function attributionFor(
  register: readonly TerminologyCodeSystem[],
  idOrSystem: string,
): string | undefined {
  return findCodeSystem(register, idOrSystem)?.requiredAttribution;
}
