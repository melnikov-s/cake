import { Schema } from "effect";
import { MessageReference } from "../conversations/message-reference";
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
  limit: limit(50),
});
export interface MemorySearch extends Schema.Schema.Type<typeof MemorySearch> {}

export const MemoryDiscussed = Schema.Struct({ project, ...MemoryPeriod.fields });
export interface MemoryDiscussed extends Schema.Schema.Type<typeof MemoryDiscussed> {}

export const MemoryRead = Schema.Struct({
  subjectId: ChatSubjectId,
  before: Schema.optionalKey(id),
  limit: limit(100),
});
export interface MemoryRead extends Schema.Schema.Type<typeof MemoryRead> {}

export const MemorySource = Schema.Struct({
  ref: Schema.optionalKey(MessageReference),
  sessionId: Schema.optionalKey(id),
  before: Schema.optionalKey(id),
  after: Schema.optionalKey(id),
  itemId: Schema.optionalKey(id),
  offset: Schema.optionalKey(count),
  limit: limit(100),
}).check(exactlyOne("ref", "sessionId"));
export interface MemorySource extends Schema.Schema.Type<typeof MemorySource> {}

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
  /** For memory.source and for links. Without one, the session is named instead. */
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

export const MemorySearchResult = Schema.Struct({
  searched: Schema.String,
  timeZone: Schema.String,
  matches: Schema.Array(
    Schema.Struct({ ...messageFields, subjectId: ChatSubjectId, excerpt: Schema.String }),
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
  messages: Schema.Array(MemoryMessage),
  before: Schema.optionalKey(Schema.String),
});
export interface MemoryReadResult extends Schema.Schema.Type<typeof MemoryReadResult> {}

export const MemorySourceItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["user", "assistant", "reasoning", "tool", "note"]),
  tool: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.String),
  text: Schema.String,
  totalChars: Schema.optionalKey(count),
});
export interface MemorySourceItem extends Schema.Schema.Type<typeof MemorySourceItem> {}

export const MemorySourceResult = Schema.Struct({
  sessionId: Schema.String,
  integration: Schema.String,
  started: Schema.String,
  /** `saved-dialogue`: only what Cake saved, without tool calls and reasoning. */
  from: Schema.Literals(["session", "saved-dialogue"]),
  note: Schema.optionalKey(Schema.String),
  items: Schema.Array(MemorySourceItem),
  before: Schema.optionalKey(Schema.String),
  after: Schema.optionalKey(Schema.String),
  /** Only when reading one item. */
  nextOffset: Schema.optionalKey(count),
});
export interface MemorySourceResult extends Schema.Schema.Type<typeof MemorySourceResult> {}

export const PromoteTopicResult = Schema.Struct({ todoId, messages: count });
export interface PromoteTopicResult extends Schema.Schema.Type<typeof PromoteTopicResult> {}

/** Work that a Cake operation just created or started, as it was asked for and answered. */
export interface StartedWork {
  readonly command: string;
  readonly input: Schema.JsonObject;
  readonly result: Schema.Json;
}

/** One permanent chat's access to memory. It knows the chat and the message being answered. */
export interface ChatMemoryControl {
  setSubject(input: MemorySetSubject, signal: AbortSignal): Promise<MemorySubject>;
  renameTopic(input: MemoryRenameTopic, signal: AbortSignal): Promise<MemorySubject>;
  promoteTopic(input: PromoteTopic, signal: AbortSignal): Promise<PromoteTopicResult>;
  search(input: MemorySearch, signal: AbortSignal): Promise<MemorySearchResult>;
  discussed(input: MemoryDiscussed, signal: AbortSignal): Promise<MemoryDiscussedResult>;
  read(input: MemoryRead, signal: AbortSignal): Promise<MemoryReadResult>;
  source(input: MemorySource, signal: AbortSignal): Promise<MemorySourceResult>;
  /** The to-do a new session belongs to, if the agent named none. */
  todoForSession(workspacePath: string, signal: AbortSignal): Promise<string | undefined>;
  /** The user spoke the current message, so work it starts reports back unless asked otherwise. */
  voiceTurn?(): boolean;
  /** Files the current message under the to-do of the work it led to. Never fails the work. */
  fileWork(work: StartedWork, signal: AbortSignal): Promise<void>;
}
