import { Schema, Struct } from "effect";
import { ChatSubjectId } from "../cake-chats/project-chat-topic";
import { AgentUpdate } from "./agent-update";
import { ReviewChatContext } from "../reviews/review-chat-context";
import { SessionReport } from "../cake-chats/session-report";
import { OriginalInput } from "./original-input";
import { PassiveNotice, passiveNoticeContext } from "./passive-notice";
import { WidgetMessage } from "../widgets/widget-message";

/** Application provenance, supplied by admission code, never inferred from message text. */
export const InternalInput = Schema.TaggedUnion({
  UserWithReminders: {
    text: Schema.String,
    notices: Schema.Array(PassiveNotice),
    updates: Schema.optionalKey(Schema.Array(AgentUpdate)),
    /** Reference reports are carried in their own reminder, not the passive-notice suffix. */
    reportNotices: Schema.optionalKey(Schema.Array(PassiveNotice)),
    /** What the session digest in the text sums up, for a permanent chat's memory only. */
    sessionReports: Schema.optionalKey(Schema.Array(SessionReport)),
    /** Exact human input before application reminders were added. */
    userText: Schema.optionalKey(Schema.String),
    /** What the person said before Cake cleaned it up. */
    original: Schema.optionalKey(OriginalInput),
    /** The user sent it from a widget that wrote it in Markdown. */
    widgetMessage: Schema.optionalKey(WidgetMessage),
    selectedTodoId: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isUUID(4)))),
    /** What was open in the chat when the person sent it. */
    openSubjectId: Schema.optionalKey(ChatSubjectId),
    reviewContext: Schema.optionalKey(ReviewChatContext),
  },
  /** Timer-delivered batch of deferred updates; carries no user text. */
  UpdateBatch: {
    notices: Schema.Array(PassiveNotice),
    updates: Schema.optionalKey(Schema.Array(AgentUpdate)),
    reportNotices: Schema.optionalKey(Schema.Array(PassiveNotice)),
    sessionReports: Schema.optionalKey(Schema.Array(SessionReport)),
    /** The sessions whose auto-merge outcome is in the digest. No agent said it, so it is no report. */
    autoMergeSessionIds: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Cake asks what became of reports from these agents, which the last reply left unseen. */
    unseenAgents: Schema.optionalKey(Schema.Array(Schema.String)),
  },
  /** The user asked to discuss the composer pick; there are no held reports. */
  RecommendedTodo: {
    todoId: Schema.String,
    title: Schema.String,
    /** Why it was recommended. */
    reason: Schema.optionalKey(Schema.String),
    /** The turn it starts, which the interface scrolls to. */
    turnId: Schema.optionalKey(Schema.String),
  },
  ResumeDiscussion: {
    subjectId: ChatSubjectId,
    title: Schema.String,
    reason: Schema.String,
    turnId: Schema.String,
  },
  /** The user opened one to-do's attention; carries that to-do's held reports. */
  AttentionItem: {
    todoId: Schema.String,
    title: Schema.String,
    /** Why it needed attention. */
    reason: Schema.optionalKey(Schema.String),
    /** The turn it starts, which the interface scrolls to. */
    turnId: Schema.optionalKey(Schema.String),
    updates: Schema.optionalKey(Schema.Array(AgentUpdate)),
    reportNotices: Schema.optionalKey(Schema.Array(PassiveNotice)),
  },
  AgentUpdate: {
    update: AgentUpdate,
  },
  WorkboardDelivery: {
    boardId: Schema.String,
    sequences: Schema.Array(Schema.Int.check(Schema.isGreaterThan(0))),
  },
  /** A background worker's final result, queued for its parent like any other input. */
  SubagentCompletion: {
    details: Schema.Json,
  },
});
export type InternalInput = Schema.Schema.Type<typeof InternalInput>;

/** The origin of a message that has nothing from Cake but its original. */
export const cleanedInput = (
  text: string,
  original: OriginalInput | undefined,
): InternalInput | undefined =>
  original && { _tag: "UserWithReminders", text, notices: [], userText: text, original };
export const originalInputOf = (internal: InternalInput | undefined) =>
  internal?._tag === "UserWithReminders" ? internal.original : undefined;
export const widgetMessageOf = (internal: InternalInput | undefined) =>
  internal?._tag === "UserWithReminders" ? internal.widgetMessage : undefined;

/** Title of the transcript row for a Workboard delivery. */
export const workboardDeliveryTitle = "Workboard";

/** The user opened a subject from the chat. Its text is a prompt for the agent only. */
export const OpenedSubject = Schema.Union([
  InternalInput.cases.AttentionItem,
  InternalInput.cases.RecommendedTodo,
  InternalInput.cases.ResumeDiscussion,
]);
export type OpenedSubject = typeof OpenedSubject.Type;
export const isOpenedSubject = (origin: InternalInput | undefined): origin is OpenedSubject =>
  origin?._tag === "AttentionItem" ||
  origin?._tag === "RecommendedTodo" ||
  origin?._tag === "ResumeDiscussion";
export const openedSubjectId = (origin: OpenedSubject) =>
  origin._tag === "ResumeDiscussion" ? origin.subjectId : origin.todoId;

/** The session that answers has the digest, so its transcript needs no second copy. */
export function withoutSessionReports(origin: InternalInput): InternalInput {
  if (origin._tag === "UserWithReminders") return Struct.omit(origin, ["sessionReports"]);
  if (origin._tag === "UpdateBatch")
    return Struct.omit(origin, ["sessionReports", "autoMergeSessionIds"]);
  return origin;
}

export function withoutPassiveNotices(text: string, origin?: InternalInput): string {
  if (origin?._tag !== "UserWithReminders" && origin?._tag !== "UpdateBatch") return text;
  if (!origin.notices.length) return text;
  const suffix = `\n\n${passiveNoticeContext(origin.notices)}`;
  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}
