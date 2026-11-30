import { z } from "zod";
import { NonEmpty } from "../case/primitives.js";

/** The answer a patient or caregiver gave to one configured red-flag question. */
export const RedFlagAnswer = z.enum(["yes", "no", "unsure", "unparseable", "missing"]);
export type RedFlagAnswer = z.infer<typeof RedFlagAnswer>;

/** The screening state stored on a case. `not_screened` is the state before any screen runs. */
export const RedFlagState = z.enum(["triggered", "negative_by_explicit_answer", "unclear", "not_screened"]);
export type RedFlagState = z.infer<typeof RedFlagState>;

/** The reason for a state: a question ID, or a phrase with its character offsets in the original transcript. */
export const RedFlagEvidence = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("question"), questionId: NonEmpty }),
  z.strictObject({
    kind: z.literal("phrase"),
    matchedText: z.string(),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  }),
]);
export type RedFlagEvidence = z.infer<typeof RedFlagEvidence>;
