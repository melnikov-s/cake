import { Schema } from "effect";
import { ProjectTodo, ProjectTodoCreate } from "../projects/project-todos";
import { CHAT_TOPIC_TITLE_MAX, ChatSubjectId, ChatTopicId } from "./chat-memory";

/** What the agent of a permanent chat sends to and gets from its memory operations. */

const todoId = ProjectTodo.fields.id;
const topicTitle = Schema.NonEmptyString.check(Schema.isMaxLength(CHAT_TOPIC_TITLE_MAX)).annotate({
  description: "3-8 words that sum up the subject",
});
const id = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const limit = (maximum: number) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(maximum)),
  );
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const exactlyOne = (...keys: readonly string[]) =>
  Schema.makeFilter<object>(
    (input) =>
      keys.filter((key) => key in input).length === 1 || `Pass exactly one of ${keys.join(", ")}`,
  );

const project = Schema.optionalKey(
  Schema.NonEmptyString.annotate({
    description:
      "Name or path of a registered project, or cake-chat for global Cake Chat. A Project Chat may omit it for its own project",
  }),
);
const day = "today|yesterday|\\d{4}-\\d{2}-\\d{2}";
const time = Schema.String.check(Schema.isPattern(new RegExp(`^(${day}|${day}T\\d{2}:\\d{2})$`)));
export const MemoryPeriod = Schema.Struct({
  on: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(new RegExp(`^(${day})$`))).annotate({
      description: "One day: today, yesterday or YYYY-MM-DD, in the user's time zone",
    }),
  ),
  from: Schema.optionalKey(
    time.annotate({ description: "First day, or an exact YYYY-MM-DDTHH:mm" }),
  ),
  to: Schema.optionalKey(time.annotate({ description: "Last day, or an exact YYYY-MM-DDTHH:mm" })),
});
export interface MemoryPeriod extends Schema.Schema.Type<typeof MemoryPeriod> {}

export const MemorySetSubject = Schema.Struct({
  todoId: Schema.optionalKey(todoId),
  topicId: Schema.optionalKey(ChatTopicId),
  newTopic: Schema.optionalKey(topicTitle),
  turnIds: Schema.optionalKey(
    Schema.Array(id)
      .check(Schema.isMinLength(1), Schema.isMaxLength(200))
      .annotate({ description: "Earlier messages to move instead of the current one" }),
  ),
}).check(exactlyOne("todoId", "topicId", "newTopic"));
export interface MemorySetSubject extends Schema.Schema.Type<typeof MemorySetSubject> {}

export const MemoryRenameTopic = Schema.Struct({ topicId: ChatTopicId, title: topicTitle });
export interface MemoryRenameTopic extends Schema.Schema.Type<typeof MemoryRenameTopic> {}

export const PromoteTopic = Schema.Struct({
  topicId: Schema.optionalKey(ChatTopicId),
  todoId: Schema.optionalKey(todoId),
  title: Schema.optionalKey(ProjectTodoCreate.fields.title),
}).check(exactlyOne("todoId", "title"));
export interface PromoteTopic extends Schema.Schema.Type<typeof PromoteTopic> {}

export const MemorySearch = Schema.Struct({
  query: Schema.NonEmptyString.check(Schema.isMaxLength(1_000)),
  subjectId: Schema.optionalKey(ChatSubjectId),
  project,
  ...MemoryPeriod.fields,
  agentsOnly: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Only messages between agents, up to limit" }),
  ),
  limit: limit(50),
});
export interface MemorySearch extends Schema.Schema.Type<typeof MemorySearch> {}

export const MemoryDiscussed = Schema.Struct({ project, ...MemoryPeriod.fields });
export interface MemoryDiscussed extends Schema.Schema.Type<typeof MemoryDiscussed> {}

export const MemoryRead = Schema.Struct({
  subjectId: Schema.optionalKey(ChatSubjectId),
  before: Schema.optionalKey(id),
  limit: limit(100),
  agentMessageId: Schema.optionalKey(
    count.annotate({ description: "One message between agents, in full" }),
  ),
  offset: Schema.optionalKey(count.annotate({ description: "Only with agentMessageId" })),
}).check(exactlyOne("subjectId", "agentMessageId"));
export interface MemoryRead extends Schema.Schema.Type<typeof MemoryRead> {}

/** Dates are text in the user's time zone, because an agent reads them. */
export const MemorySubject = Schema.Struct({
  id: ChatSubjectId,
  kind: Schema.Literals(["todo", "topic"]),
  title: Schema.String,
  state: Schema.optionalKey(Schema.Literals(["open", "done"])),
  needsAttention: Schema.optionalKey(Schema.Boolean),
  created: Schema.String,
  lastDiscussed: Schema.optionalKey(Schema.String),
});
export interface MemorySubject extends Schema.Schema.Type<typeof MemorySubject> {}

const messageFields = {
  role: Schema.Literals(["user", "assistant"]),
  at: Schema.String,
  /** Names a turn for memory.set-subject. On a reply only if the user message is not listed. */
  turnId: Schema.optionalKey(Schema.String),
  /** For sessions.read and for links. Without one, the session is named instead. */
  ref: Schema.optionalKey(Schema.String),
  sessionId: Schema.optionalKey(Schema.String),
  /** The permanent chat it was said in, if that is not this one. */
  chat: Schema.optionalKey(Schema.String),
};
export const MemoryMessage = Schema.Struct({
  ...messageFields,
  text: Schema.String,
  /** The user's comments on text they selected, and the names of what they attached. */
  attached: Schema.optionalKey(Schema.String),
  /** Length of the whole message, if `text` or `attached` is only its beginning. */
  totalChars: Schema.optionalKey(count),
});
export interface MemoryMessage extends Schema.Schema.Type<typeof MemoryMessage> {}

const agent = Schema.optionalKey(Schema.Struct({ title: Schema.String, link: Schema.String }));
const agentMessageFields = {
  /** Between this agent and another. Never the user. */
  role: Schema.Literal("agent"),
  /** The other agent: `from` if it wrote this, `to` if this chat's agent did. */
  from: agent,
  to: agent,
  at: Schema.String,
  /** The turn that received it. */
  turnId: Schema.optionalKey(Schema.String),
  ref: Schema.String,
  chat: messageFields.chat,
  agentMessageId: count,
  missing: Schema.optionalKey(Schema.Literals(["withheld", "summary"])),
};
export const MemoryAgentMessage = Schema.Struct({
  ...agentMessageFields,
  text: Schema.String,
  totalChars: Schema.optionalKey(count),
  /** The reply to it, if this page does not list it. */
  answer: Schema.optionalKey(
    Schema.Struct({
      ref: Schema.optionalKey(Schema.String),
      text: Schema.String,
      totalChars: Schema.optionalKey(count),
    }),
  ),
});
export interface MemoryAgentMessage extends Schema.Schema.Type<typeof MemoryAgentMessage> {}

export const MemorySearchResult = Schema.Struct({
  searched: Schema.String,
  timeZone: Schema.String,
  matches: Schema.Array(
    Schema.Struct({ ...messageFields, subjectId: ChatSubjectId, excerpt: Schema.String }),
  ),
  /** Kept apart, so that long reports never take the place of what was said to or by the user. */
  agentMatches: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ ...agentMessageFields, subjectId: ChatSubjectId, excerpt: Schema.String }),
    ),
  ),
  subjects: Schema.Array(MemorySubject),
});
export interface MemorySearchResult extends Schema.Schema.Type<typeof MemorySearchResult> {}

export const MemoryDiscussedResult = Schema.Struct({
  searched: Schema.String,
  timeZone: Schema.String,
  subjects: Schema.Array(
    Schema.Struct({
      ...MemorySubject.fields,
      messagesInPeriod: count,
      lastInPeriod: Schema.String,
    }),
  ),
  /** Subjects left out of a long list. Narrow the period to see them. */
  omitted: Schema.optionalKey(count),
});
export interface MemoryDiscussedResult extends Schema.Schema.Type<typeof MemoryDiscussedResult> {}

export const MemoryReadResult = Schema.Struct({
  subject: MemorySubject,
  timeZone: Schema.String,
  /** Oldest first within the page. */
  messages: Schema.Array(Schema.Union([MemoryMessage, MemoryAgentMessage])),
  before: Schema.optionalKey(Schema.String),
  /** Only when reading one message between agents. */
  nextOffset: Schema.optionalKey(count),
});
export interface MemoryReadResult extends Schema.Schema.Type<typeof MemoryReadResult> {}

export const PromoteTopicResult = Schema.Struct({ todoId, messages: count });
export interface PromoteTopicResult extends Schema.Schema.Type<typeof PromoteTopicResult> {}

/** Work that a Cake operation just created or started, as it was asked for and answered. */
export interface StartedWork {
  readonly command: string;
  readonly input: Schema.JsonObject;
  readonly result: Schema.Json;
}

/** A message that a Cake operation just gave to another agent. */
export interface SentWork extends StartedWork {
  readonly toolCallId: string;
  /** The Pi message that made the call. */
  readonly assistantEntryId?: string;
}

/** One permanent chat's access to memory. It knows the chat and the message being answered. */
export interface ChatMemoryControl {
  setSubject(input: MemorySetSubject, signal: AbortSignal): Promise<MemorySubject>;
  renameTopic(input: MemoryRenameTopic, signal: AbortSignal): Promise<MemorySubject>;
  promoteTopic(input: PromoteTopic, signal: AbortSignal): Promise<PromoteTopicResult>;
  search(input: MemorySearch, signal: AbortSignal): Promise<MemorySearchResult>;
  discussed(input: MemoryDiscussed, signal: AbortSignal): Promise<MemoryDiscussedResult>;
  read(input: MemoryRead, signal: AbortSignal): Promise<MemoryReadResult>;
  /** The to-do a new session belongs to, if the agent named none. */
  todoForSession(workspacePath: string, signal: AbortSignal): Promise<string | undefined>;
  /** The user spoke the current message, so work it starts reports back unless asked otherwise. */
  voiceTurn?(): boolean;
  /** Files the current message under the to-do of the work it led to. Never fails the work. */
  fileWork(work: StartedWork, signal: AbortSignal): Promise<void>;
  /** Saves what the agent said to another agent. Never fails the work, nor stops with it. */
  recordSent(work: SentWork): Promise<void>;
}
