import { Schema } from "effect";

/** One choice controls both the result obligation and parent admission. */
export const ResultDelivery = Schema.Literals(["reply", "notification", "ignore"]);
export type ResultDelivery = typeof ResultDelivery.Type;

/** One result that several requests asked for goes out the way the most demanding one chose.
 * A request saved without a choice is from before there was one, and was owed a reply. */
export const strongestResultDelivery = (
  choices: ReadonlyArray<ResultDelivery | undefined>,
): ResultDelivery =>
  choices.some((choice) => choice === undefined || choice === "reply")
    ? "reply"
    : choices.includes("notification")
      ? "notification"
      : "ignore";

/** Shared reply-vs-notification choice for Project Session results and private subagents. */
export const replyOrNotificationRule =
  "Choose reply at launch for owed answers/dependent actions; notification for background review. Reply is asynchronous, needs no fresh approval and never means waiting.";

export const resultDeliveryBehavior = {
  reply: "Automatic parent continuation after active work.",
  notification: "Automatic batched parent notice.",
  ignore: "No automatic result owed; report blockers.",
} satisfies Record<ResultDelivery, string>;

export const resultDeliveryGuidance = `Default: notification. ${replyOrNotificationRule} Completion return is separate from outbound delivery. reply queues a non-interrupting continuation; notification batches at user input/within 5 minutes; ignore owes no result. Completion is automatic: no duplicate sessions.reply/wake-up. Board completion does not clear reply obligations; questions/blockers remain immediate.`;

/** Storage/transcript migration only. New callers supply just resultDelivery. */
export function migrateResultDelivery(input: {
  readonly resultDelivery?: ResultDelivery;
  readonly continuation?: "none" | "resume";
  readonly reportPolicy?: "digest" | "interrupt";
  readonly report?: "digest" | "interrupt" | "silent";
  readonly expectsResponse?: boolean;
}): ResultDelivery {
  if (input.resultDelivery) return input.resultDelivery;
  if (input.continuation) return input.continuation === "resume" ? "reply" : "notification";
  const report = input.reportPolicy ?? input.report;
  if (report)
    return report === "interrupt" ? "reply" : report === "digest" ? "notification" : "ignore";
  return input.expectsResponse === false ? "ignore" : "reply";
}
