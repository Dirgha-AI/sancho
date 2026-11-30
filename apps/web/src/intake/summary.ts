import type { IntakeAnswer } from "./machine";
export type AnswerRecord = IntakeAnswer;
export type SummaryStatus = "saved_on_phone" | "waiting_for_network" | "sent_to_clinician";
export function summaryStatus(queueState: "local_only" | "queued" | "sent" | "rejected"): SummaryStatus { return queueState === "sent" ? "sent_to_clinician" : queueState === "queued" ? "waiting_for_network" : "saved_on_phone"; }
export function waitingAnswers(answers: readonly AnswerRecord[]): readonly string[] { return answers.filter((answer) => answer.transcriptStatus === "waiting" || answer.transcriptStatus === "failed").map((answer) => answer.questionId); }
