import { z } from "zod";
import { CoreValidationError } from "./errors.js";
import questionData from "../data/questions.json" with { type: "json" };
export const QUESTION_GROUPS = ["red_flag", "complaint", "duration", "medicines", "allergies"] as const;
export type QuestionGroup = (typeof QUESTION_GROUPS)[number];
export const QuestionSpecSchema = z.strictObject({ id: z.string().min(1), group: z.enum(QUESTION_GROUPS), answer: z.enum(["yes_no", "open"]), order: z.number().int().nonnegative(), promptKey: z.string().min(1) });
export type QuestionSpec = z.infer<typeof QuestionSpecSchema>;
const SetSchema = z.array(QuestionSpecSchema).min(1);
export function loadQuestionSet(raw: unknown): readonly QuestionSpec[] { const parsed = SetSchema.safeParse(raw); if (!parsed.success) throw new CoreValidationError("Question set"); const rank = new Map(QUESTION_GROUPS.map((group, index) => [group, index])); return [...parsed.data].sort((a, b) => rank.get(a.group)! - rank.get(b.group)! || a.order - b.order || a.id.localeCompare(b.id)); }
export const bundledQuestionSet: readonly QuestionSpec[] = loadQuestionSet(questionData);
