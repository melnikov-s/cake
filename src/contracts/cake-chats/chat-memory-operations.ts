import { Schema } from "effect";
import { ProjectTodo, ProjectTodoCreate } from "../projects/project-todos";
import { exactlyOne } from "../serialization/exactly-one";
import { CHAT_TOPIC_TITLE_MAX, ChatSubjectId, ChatTopicId } from "./chat-memory";

/** Agent requests and results for project and permanent chat memory. */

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
/** Names a saved message: `m` for the dialogue, `a` between agents, with its row there. */
const messageId = Schema.String.check(Schema.isPattern(/^[ma]\d{1,15}$/));
export const savedMessageId = (kind: "m" | "a", row: number) => `${kind}${String(row)}`;
/** `agent` is a message between this agent and another one. */
export const memoryRoles = ["user", "assistant", "agent"] as const;
export type MemoryRole = (typeof memoryRoles)[number];
const roles = Schema.optionalKey(
  Schema.Array(Schema.Literals(memoryRoles))
    .check(Schema.isMinLength(1), Schema.isUnique())
    .annotate({
      description:
        "Only messages by these: user, assistant (you), agent (from or to another agent)",
    }),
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

export const ShowResult = Schema.Struct({
  todoId: Schema.optionalKey(todoId),
  topicId: Schema.optionalKey(ChatTopicId),
}).check(exactlyOne("todoId", "topicId"));

export const NoResult = Schema.Struct({});

export const MemoryRenameTopic = Schema.Struct({ topicId: ChatTopicId, title: topicTitle });
export interface MemoryRenameTopic extends Schema.Schema.Type<typeof MemoryRenameTopic> {}

export const MemoryLink = Schema.Struct({ messageId, subjectId: ChatSubjectId });
export interface MemoryLink extends Schema.Schema.Type<typeof MemoryLink> {}
export const MemoryRelated = Schema.Struct({ messageId, project });
export interface MemoryRelated extends Schema.Schema.Type<typeof MemoryRelated> {}
export const MemoryOutline = Schema.Struct({
  project,
  subjectId: Schema.optionalKey(ChatSubjectId),
});
export interface MemoryOutline extends Schema.Schema.Type<typeof MemoryOutline> {}
export const MemoryHealth = Schema.Struct({ project, sessionId: Schema.optionalKey(id) });
export interface MemoryHealth extends Schema.Schema.Type<typeof MemoryHealth> {}

export const PromoteTopic = Schema.Struct({
  topicId: Schema.optionalKey(ChatTopicId),
  todoId: Schema.optionalKey(todoId),
  title: Schema.optionalKey(ProjectTodoCreate.fields.title),
}).check(exactlyOne("todoId", "title"));
export interface PromoteTopic extends Schema.Schema.Type<typeof PromoteTopic> {}

export const EXCERPT_WORDS = 16;
export const MemorySearch = Schema.Struct({
  query: Schema.NonEmptyString.check(Schema.isMaxLength(1_000)).annotate({
    description: 'Words, "exact phrase", +required, -excluded, begin*',
  }),
  roles,
  subjectId: Schema.optionalKey(ChatSubjectId),
  project,
  ...MemoryPeriod.fields,
  limit: limit(50),
  excerptWords: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(4), Schema.isLessThanOrEqualTo(64)).annotate({
      description: `Length of each excerpt, ${EXCERPT_WORDS} by default`,
    }),
  ),
});
export interface MemorySearch extends Schema.Schema.Type<typeof MemorySearch> {}

export const MemoryDiscussed = Schema.Struct({ project, ...MemoryPeriod.fields });
export interface MemoryDiscussed extends Schema.Schema.Type<typeof MemoryDiscussed> {}

export const MemoryRead = Schema.Struct({
  project,
  sourceRef: Schema.optionalKey(
    id.annotate({ description: "A session or subagent link from memory.outline, with subjectId" }),
  ),
  sessionId: Schema.optionalKey(
    id.annotate({ description: "Only messages from this source, with subjectId" }),
  ),
  subjectId: Schema.optionalKey(ChatSubjectId),
  roles,
  before: Schema.optionalKey(id),
  limit: limit(100),
  messageId: Schema.optionalKey(
    messageId.annotate({ description: "One message in full, with its ref" }),
  ),
  offset: Schema.optionalKey(count.annotate({ description: "Only with messageId" })),
  maxChars: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(50),
      Schema.isLessThanOrEqualTo(20_000),
    ).annotate({ description: "Length at which each message is cut" }),
  ),
}).check(exactlyOne("subjectId", "messageId"));
export interface MemoryRead extends Schema.Schema.Type<typeof MemoryRead> {}

/** What a query can read, by table and column, as its help describes it. */
export const memoryTables = {
  messages: {
    id: "for memory.read {messageId}",
    role: "user, assistant or agent. agent is a message between you and another agent, never the user",
    at: "YYYY-MM-DD HH:MM:SS in the user's time zone",
    text: "empty if missing is withheld",
    attached: "the user's comments on selected text, and the names of attachments",
    original: "what the user said, if Cake corrected dictation mistakes in text or attached",
    subject_id: "subjects.id",
    turn_id: "shared by a user message and its replies. For memory.set-subject",
    interim: "1 if the assistant said it on the way to its reply",
    chat: "the project or Cake Chat it was said in",
    ref: "for sessions.read and links",
    direction: "sent or received, for role agent",
    agent: "title of the other agent",
    agent_link: "link to the other agent",
    missing:
      "withheld if saved without its text, which is at ref, summary if it is only its beginning",
  },
  subjects: { id: "", kind: "todo or topic", title: "", state: "open or done, for a to-do" },
  messages_fts: { text: "", attached: "", original: "" },
} as const;

export const MEMORY_QUERY_CHARS = 8_000;
export const MemoryQuery = Schema.Struct({
  sql: Schema.NonEmptyString.check(Schema.isMaxLength(10_000)).annotate({
    description: "One SELECT, for SQLite",
  }),
  project,
  maxChars: Schema.optionalKey(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(100),
      Schema.isLessThanOrEqualTo(40_000),
    ).annotate({ description: `Size of the result, ${MEMORY_QUERY_CHARS} by default` }),
  ),
});
export interface MemoryQuery extends Schema.Schema.Type<typeof MemoryQuery> {}

export const MemoryQueryResult = Schema.Struct({
  searched: Schema.String,
  timeZone: Schema.String,
  columns: Schema.Array(Schema.String),
  rows: Schema.Array(Schema.Array(Schema.Union([Schema.String, Schema.Finite, Schema.Null]))),
  /** What was cut off, and how to get it. */
  notice: Schema.optionalKey(Schema.String),
});
export interface MemoryQueryResult extends Schema.Schema.Type<typeof MemoryQueryResult> {}

const MEMORY_QUOTE_CHARS = 600;
const MemoryQuestion = Schema.Struct({
  question: Schema.NonEmptyString.check(Schema.isMaxLength(2_000)),
  context: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(2_000)).annotate({
      description: "Why it matters, and what you know already",
    }),
  ),
  project,
  ...MemoryPeriod.fields,
});
interface MemoryQuestion extends Schema.Schema.Type<typeof MemoryQuestion> {}
export const MemoryRecall = Schema.Struct({
  ...MemoryQuestion.fields,
  background: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "true returns at once, and the answer arrives later as its own message",
    }),
  ),
});
export interface MemoryRecall extends Schema.Schema.Type<typeof MemoryRecall> {}
/** A question that is answered in the background, also after a restart of Cake. */
export const MemoryLookup = Schema.Struct({
  question: MemoryQuestion,
  /** The turns that asked. Their messages are the question, not evidence. */
  turnIds: Schema.Array(Schema.String),
});
export interface MemoryLookup extends Schema.Schema.Type<typeof MemoryLookup> {}

const finding = (maximum: number, description: string) =>
  Schema.String.check(Schema.isMaxLength(maximum)).annotate({ description });
/** What the temporary searcher hands in. Cake checks each quote before anyone else sees it. */
export const MemoryFindings = Schema.Struct({
  answer: Schema.NonEmptyString.check(Schema.isMaxLength(1_500)).annotate({
    description: "A few sentences. Begin with what holds now",
  }),
  quotes: Schema.Array(
    Schema.Struct({
      messageId,
      quote: Schema.NonEmptyString.check(Schema.isMaxLength(MEMORY_QUOTE_CHARS)).annotate({
        description: "Copied from that message, without changes or omissions",
      }),
    }),
  )
    .check(Schema.isMaxLength(8))
    .annotate({ description: "One for every claim of the answer. Empty if you found nothing" }),
  changed: finding(
    600,
    "What was said or planned before, if that was corrected or decided differently later: from what, to what, when. Empty if nothing changed",
  ),
  unsure: finding(
    600,
    "What you could not find, or are not sure of. Empty if the messages answer everything",
  ),
});
export interface MemoryFindings extends Schema.Schema.Type<typeof MemoryFindings> {}

/** Dates are text in the user's time zone, because an agent reads them. */
export const MemorySubject = Schema.Struct({
  /** A to-do's or a topic's. Agents read that of a to-do in its short form. */
  id: Schema.String,
  kind: Schema.Literals(["todo", "topic"]),
  title: Schema.String,
  state: Schema.optionalKey(Schema.Literals(["open", "done"])),
  needsAttention: Schema.optionalKey(Schema.Boolean),
  created: Schema.String,
  lastDiscussed: Schema.optionalKey(Schema.String),
});
export interface MemorySubject extends Schema.Schema.Type<typeof MemorySubject> {}

export const MemoryRelatedResult = Schema.Struct({ subjects: Schema.Array(MemorySubject) });
export interface MemoryRelatedResult extends Schema.Schema.Type<typeof MemoryRelatedResult> {}
export const MemoryOutlineResult = Schema.Struct({
  subjects: Schema.Array(
    Schema.Struct({ ...MemorySubject.fields, refs: Schema.Array(Schema.String) }),
  ),
});
export interface MemoryOutlineResult extends Schema.Schema.Type<typeof MemoryOutlineResult> {}
const healthReport = Schema.Struct({
  sessionId: id,
  title: Schema.String,
  integration: Schema.String,
  status: Schema.Literals(["verified", "gap", "unknown"]),
  checkpoint: Schema.String,
  fingerprint: Schema.String,
});
export const MemoryHealthResult = Schema.Union([
  healthReport,
  Schema.Struct({ reports: Schema.Array(healthReport) }),
]);
export type MemoryHealthResult = typeof MemoryHealthResult.Type;

const messageFields = {
  /** For memory.read {messageId}. */
  id: messageId,
  at: Schema.String,
  /** The source session title, or a different permanent chat. */
  chat: Schema.optionalKey(Schema.String),
};
const dialogueFields = {
  ...messageFields,
  role: Schema.Literals(["user", "assistant"]),
};
const agent = Schema.optionalKey(Schema.Struct({ title: Schema.String, link: Schema.String }));
const agentMessageFields = {
  ...messageFields,
  /** Between this agent and another. Never the user. */
  role: Schema.Literal("agent"),
  /** The other agent: `from` if it wrote this, `to` if this chat's agent did. */
  from: agent,
  to: agent,
};
/** Names a turn for memory.set-subject. On a reply only if the user message is not listed. */
const turnId = Schema.optionalKey(Schema.String);
export const MemoryMessage = Schema.Struct({
  ...dialogueFields,
  turnId,
  /** For sessions.read and for links. Without one, the session is named instead. */
  ref: Schema.optionalKey(Schema.String),
  sessionId: Schema.optionalKey(Schema.String),
  text: Schema.String,
  /** The user's comments on text they selected, and the names of what they attached. */
  attached: Schema.optionalKey(Schema.String),
  /** What the user said before Cake corrected it. Only for a message that is read alone. */
  original: Schema.optionalKey(Schema.String),
  /** Set instead of `original` on a page of messages. */
  corrected: Schema.optionalKey(Schema.Literal(true)),
  /** Length of the whole message, if `text` or `attached` is only its beginning. */
  totalChars: Schema.optionalKey(count),
});
export interface MemoryMessage extends Schema.Schema.Type<typeof MemoryMessage> {}

export const MemoryAgentMessage = Schema.Struct({
  ...agentMessageFields,
  /** The turn that received it. */
  turnId,
  ref: Schema.String,
  missing: Schema.optionalKey(Schema.Literals(["withheld", "summary"])),
  text: Schema.String,
  totalChars: Schema.optionalKey(count),
  /** How many earlier messages on this page say the same, and are left out. */
  repeats: Schema.optionalKey(count),
  /** The reply to it, if this page does not list it. */
  answer: Schema.optionalKey(
    Schema.Struct({
      id: messageId,
      ref: Schema.optionalKey(Schema.String),
      text: Schema.String,
      totalChars: Schema.optionalKey(count),
    }),
  ),
});
export interface MemoryAgentMessage extends Schema.Schema.Type<typeof MemoryAgentMessage> {}

const match = {
  excerpt: Schema.String,
  /** How many worse matches say the same, and are left out. */
  repeats: Schema.optionalKey(count),
};
export const MemorySearchResult = Schema.Struct({
  searched: Schema.String,
  timeZone: Schema.String,
  /** How the query was read, if it had more than words. */
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  excluded: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Best match first, also within a subject. */
  subjects: Schema.Array(
    Schema.Struct({
      ...MemorySubject.fields,
      matches: Schema.Array(
        Schema.Union([
          Schema.Struct({ ...dialogueFields, ...match }),
          Schema.Struct({ ...agentMessageFields, ...match }),
        ]),
      ),
    }),
  ),
  /** There are other matches than these. */
  more: Schema.optionalKey(Schema.Literal(true)),
});
export interface MemorySearchResult extends Schema.Schema.Type<typeof MemorySearchResult> {}

const quote = {
  subject: Schema.String,
  /** Exactly as it is in the message. */
  quote: Schema.String,
  ref: Schema.optionalKey(Schema.String),
  sessionId: Schema.optionalKey(Schema.String),
};
export const MemoryRecallResult = Schema.Struct({
  searched: Schema.String,
  timeZone: Schema.String,
  answer: MemoryFindings.fields.answer,
  changed: Schema.optionalKey(MemoryFindings.fields.changed),
  unsure: Schema.optionalKey(MemoryFindings.fields.unsure),
  /** Oldest first. */
  quotes: Schema.Array(
    Schema.Union([
      Schema.Struct({ ...dialogueFields, ...quote }),
      Schema.Struct({ ...agentMessageFields, ...quote }),
    ]),
  ),
  /** Quotes that are not in the message they were said to be from, and are left out. */
  rejected: Schema.optionalKey(count),
  lookups: count,
  seconds: count,
});
export interface MemoryRecallResult extends Schema.Schema.Type<typeof MemoryRecallResult> {}
export const MemoryRecallStarted = Schema.Struct({
  status: Schema.Literal("started"),
  /** Stops it with subagents.abort. */
  handleId: Schema.String,
});
export interface MemoryRecallStarted extends Schema.Schema.Type<typeof MemoryRecallStarted> {}
export const MemoryRecallOutcome = Schema.Union([MemoryRecallResult, MemoryRecallStarted]);
export type MemoryRecallOutcome = typeof MemoryRecallOutcome.Type;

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
  /** Only when reading one message. */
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

/** The to-do that started work belongs to. */
type WorkTodo = {
  readonly id: string;
  readonly title: string;
  /** Cake made it for this work. */
  readonly isNew: boolean;
};

/** A message that a Cake operation just gave to another agent. */
export interface SentWork extends StartedWork {
  readonly toolCallId: string;
  /** The Pi message that made the call. */
  readonly assistantEntryId?: string;
}

/** Memory commands shared by sessions and permanent chats. */
export interface SessionMemoryControl {
  link(input: MemoryLink, signal: AbortSignal): Promise<MemoryLink>;
  related(input: MemoryRelated, signal: AbortSignal): Promise<MemoryRelatedResult>;
  outline(input: MemoryOutline, signal: AbortSignal): Promise<MemoryOutlineResult>;
  health(input: MemoryHealth, signal: AbortSignal): Promise<MemoryHealthResult>;
  setSubject(input: MemorySetSubject, signal: AbortSignal): Promise<MemorySubject>;
  renameTopic(input: MemoryRenameTopic, signal: AbortSignal): Promise<MemorySubject>;
  search(input: MemorySearch, signal: AbortSignal): Promise<MemorySearchResult>;
  discussed(input: MemoryDiscussed, signal: AbortSignal): Promise<MemoryDiscussedResult>;
  read(input: MemoryRead, signal: AbortSignal): Promise<MemoryReadResult>;
  query(input: MemoryQuery, signal: AbortSignal): Promise<MemoryQueryResult>;
}

export type MemoryReads = Pick<SessionMemoryControl, "search" | "query" | "discussed" | "read">;

export interface ChatMemoryControl extends SessionMemoryControl {
  promoteTopic(input: PromoteTopic, signal: AbortSignal): Promise<PromoteTopicResult>;
  recall(
    input: MemoryRecall,
    signal: AbortSignal,
    toolCallId: string,
  ): Promise<MemoryRecallOutcome>;
  /** The to-do of the current message, if a new session could join it. */
  currentTodoFor(
    workspacePath: string,
    signal: AbortSignal,
  ): Promise<Pick<ProjectTodo, "id" | "title" | "state"> | undefined>;
  /** The user spoke the current message, so work it starts reports back unless asked otherwise. */
  voiceTurn?(): boolean;
  /** Files the current message under the to-do of the work it led to, and returns that to-do: null
   * if the work has none, undefined if it did not start or cannot be looked up. Never fails the work. */
  fileWork(work: StartedWork, signal: AbortSignal): Promise<WorkTodo | null | undefined>;
  /** Saves what the agent said to another agent. Never fails the work, nor stops with it. */
  recordSent(work: SentWork): Promise<void>;
  /** Shows the rest of the current background turn in the chat. Fails if its result does not
   * belong to the to-do or topic that the user discusses now. */
  showResult(subjectId: string, signal: AbortSignal): Promise<void>;
  /** What the current turn neither shows nor flags is only progress, so Cake need not ask about it. */
  noResult?(): void;
}
