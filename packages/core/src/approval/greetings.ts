import { z } from "zod";
import { CoreValidationError } from "../errors.js";
import { ReviewStatus } from "../language/registry.js";
import { normaliseLanguageTag } from "../language/tags.js";
import { NonEmpty } from "../case/primitives.js";
import greetingData from "./data/greetings.json" with { type: "json" };

const GreetingTable = z.record(
  NonEmpty.refine((tag) => normaliseLanguageTag(tag) === tag, "must be canonical"),
  z.strictObject({ text: NonEmpty, review: ReviewStatus }),
);
export type GreetingTable = z.infer<typeof GreetingTable>;

/**
 * A greeting that has been reviewed for its language. Only `reviewedGreeting` creates this value, so reminder code
 * cannot add unreviewed text by accident.
 */
export interface ReviewedGreeting {
  readonly language: string;
  readonly text: string;
}

export function loadGreetings(raw: unknown): GreetingTable {
  const result = GreetingTable.safeParse(raw);
  if (!result.success) {
    throw new CoreValidationError("Greeting table");
  }
  return result.data;
}

/**
 * Greetings that `reviewedGreeting` created. The set is module-private, so only that function adds to it. A caller that
 * builds the same shape by hand is not in the set and is refused by `buildReminder`.
 */
const issuedGreetings = new WeakSet<ReviewedGreeting>();

/** Returns the reviewed greeting for an exact canonical language, or undefined when none is reviewed. */
export function reviewedGreeting(table: GreetingTable, language: string): ReviewedGreeting | undefined {
  const canonical = normaliseLanguageTag(language);
  const entry = table[canonical];
  if (entry === undefined || entry.review !== "reviewed") {
    return undefined;
  }
  const greeting: ReviewedGreeting = { language: canonical, text: entry.text };
  issuedGreetings.add(greeting);
  return greeting;
}

/** True only for a greeting that `reviewedGreeting` created in this module. */
export function isReviewedGreeting(value: unknown): value is ReviewedGreeting {
  return typeof value === "object" && value !== null && issuedGreetings.has(value as ReviewedGreeting);
}

/** The greeting table bundled with the package. No entry is reviewed yet, so no greeting is spoken or shown. */
export const bundledGreetings: GreetingTable = loadGreetings(greetingData);
