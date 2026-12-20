import { ReviewStatus } from "@sancho/core/language/registry";
import { z } from "zod";
import en from "./strings/en.json";

/** Clinical text kinds. Each one maps to one review flag in the language registry (global-language steering). */
export const CLINICAL_KINDS = ["consent", "redFlag", "medicine"] as const;
export type ClinicalKind = (typeof CLINICAL_KINDS)[number];

/** Dotted keys such as `choice.yes` or `tier.voice_no_tts`. */
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

/** Native-reviewer sign-off required before a clinical entry can be marked `reviewed`. */
const SignoffSchema = z.strictObject({
  reviewer: z.string().trim().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const CatalogEntrySchema = z
  .strictObject({
    text: z.string(),
    review: ReviewStatus,
    clinical: z.enum(CLINICAL_KINDS).nullable(),
    signoff: SignoffSchema.optional(),
  })
  .superRefine((entry, context) => {
    if (entry.review === "missing" && entry.text !== "") {
      context.addIssue({ code: "custom", message: "a missing entry has no text", path: ["text"] });
    }
    if (entry.review !== "missing" && entry.text === "") {
      context.addIssue({ code: "custom", message: "an entry with text needs a review status", path: ["text"] });
    }
    if (entry.signoff !== undefined && entry.review !== "reviewed") {
      context.addIssue({ code: "custom", message: "sign-off requires a reviewed entry", path: ["signoff"] });
    }
  });

const CatalogSchema = z.record(z.string().regex(KEY_PATTERN), CatalogEntrySchema);

export type CatalogEntry = z.infer<typeof CatalogEntrySchema>;
export type Catalog = Readonly<Record<string, CatalogEntry>>;

/** Every key the app can ask for. Typed from the English catalog, which defines the key set. */
export type StringKey = keyof typeof en;

/**
 * Validates one language's string catalog. The error names the tag only. It never echoes a string value,
 * because catalogs can hold clinical text.
 */
export function parseCatalog(tag: string, raw: unknown): Catalog {
  const result = CatalogSchema.safeParse(raw);
  if (!result.success) {
    throw new Error(`string catalog ${tag} is invalid`);
  }
  return result.data;
}
