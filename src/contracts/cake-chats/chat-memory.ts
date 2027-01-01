import { Schema } from "effect";
import { ChatSubjectId, ChatTopicId } from "./project-chat-topic";
export { ChatSubjectId, ChatTopicId, isChatTopicId } from "./project-chat-topic";
import { SessionChatConfiguration } from "../conversations/conversation-data";

/**
 * Memory of the permanent chats: the dialogue, the subjects it is filed under and the ordinary
 * sessions that produced it. A subject is a to-do or a topic. To-dos stay in their own storage,
 * so memory knows only their IDs; topics exist only here.
 */
const TodoId = Schema.String.check(Schema.isUUID(4));

const identity = Schema.NonEmptyString.check(Schema.isMaxLength(256));
const epochMillis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const CHAT_TOPIC_TITLE_MAX = 160;
const title = Schema.NonEmptyString.check(Schema.isMaxLength(CHAT_TOPIC_TITLE_MAX));

/** Where a message goes. A to-do names the permanent chat whose list owns it. */
export const ChatSubjectTarget = Schema.TaggedUnion({
  Todo: { id: TodoId, chatId: identity },
  Topic: { id: ChatTopicId },
  /** An ID makes creating it repeatable, for example when importing old topics. */
  NewTopic: { title, id: Schema.optionalKey(ChatTopicId) },
});
export type ChatSubjectTarget = typeof ChatSubjectTarget.Type;

/** Both dates come from the subject's messages. */
export const ChatSubject = Schema.Struct({
  id: ChatSubjectId,
  kind: Schema.Literals(["todo", "topic"]),
  /** The permanent chat it belongs to. For a to-do, the one whose list owns it. */
  chatId: identity,
  /** Topics only. A to-do's title lives in its list. */
  title: Schema.optionalKey(Schema.String),
  firstMessageAt: epochMillis,
  lastMessageAt: epochMillis,
  messageCount: Schema.Int,
});
export interface ChatSubject extends Schema.Schema.Type<typeof ChatSubject> {}

/** A subject as agents and the interface see it. */
export const ChatSubjectView = Schema.Struct({
  id: ChatSubjectId,
  kind: Schema.Literals(["todo", "topic"]),
  title: Schema.String,
  /** To-dos only. */
  state: Schema.optionalKey(Schema.Literals(["open", "done"])),
  needsAttention: Schema.optionalKey(Schema.Boolean),
  createdAt: epochMillis,
  /** Absent for a to-do that has no messages. */
  lastDiscussedAt: Schema.optionalKey(epochMillis),
});
export interface ChatSubjectView extends Schema.Schema.Type<typeof ChatSubjectView> {}

/** Most recently discussed first. */
export const ChatSubjects = Schema.Struct({
  subjects: Schema.Array(ChatSubjectView),
  more: Schema.Boolean,
});
export interface ChatSubjects extends Schema.Schema.Type<typeof ChatSubjects> {}

/** An ordinary session a permanent chat runs or ran on, oldest first. The last one is current. */
export const ChatSource = Schema.Struct({
  sessionId: identity,
  chatId: identity,
  sideChatId: Schema.optionalKey(identity),
  integration: identity,
  startedAt: epochMillis,
  /** Why it was started. */
  reason: Schema.Literals([
    "first",
    "model-changed",
    "cache-expired",
    "context-limit",
    "instructions-closed",
    "voice-entered",
    "voice-left",
    "fork",
    "import",
  ]),
});
export interface ChatSource extends Schema.Schema.Type<typeof ChatSource> {}

/** What a source session was started with. */
export const ChatSourceSetup = Schema.Struct({
  /** Everything Cake adds to the system prompt. Sending other text loses the prompt cache. */
  instructions: Schema.String,
  /** The parts of it that can change while the session lives, by name. */
  guidance: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  configuration: Schema.optionalKey(SessionChatConfiguration),
  /** It has the instructions for voice mode. */
  voice: Schema.optionalKey(Schema.Literal(true)),
  /** Set when it finishes a reply. Its first message repeats that turn's request. */
  continues: Schema.optionalKey(identity),
});
export interface ChatSourceSetup extends Schema.Schema.Type<typeof ChatSourceSetup> {}

export const ChatMessage = Schema.Struct({
  sourceTitle: Schema.optionalKey(Schema.String),
  id: Schema.Int,
  /**
   * Names the message in its chat, however often it is saved. A user message uses its turn ID,
   * because it is saved before the session has given it an ID of its own.
   */
  key: identity,
  chatId: identity,
  /** Set while the message belongs to a side chat that has not been merged. */
  sideChatId: Schema.optionalKey(identity),
  role: Schema.Literals(["user", "assistant"]),
  /** What the user typed or the agent said. The interface shows only this. */
  text: Schema.String,
  /** User messages only: comments on selected text, and the names of attachments. For agents. */
  attached: Schema.optionalKey(Schema.String),
  /** User messages only: what they said before Cake cleaned it up. Found by search, and for agents. */
  original: Schema.optionalKey(Schema.String),
  createdAt: epochMillis,
  turnId: Schema.optionalKey(identity),
  sourceSessionId: identity,
  /** ID in the source session, and in `cake://session/<chat>?message=<id>` links. */
  messageId: Schema.optionalKey(identity),
  /** What the agent said on the way to its reply, or before it was stopped. No fork starts here. */
  interim: Schema.optionalKey(Schema.Literal(true)),
  subjectId: ChatSubjectId,
});
export interface ChatMessage extends Schema.Schema.Type<typeof ChatMessage> {}

export interface ChatMessageSave extends Omit<ChatMessage, "id" | "subjectId"> {
  readonly subject:
    | ChatSubjectTarget
    /** Where the rest of its turn is by now, which the agent may have moved. */
    | { readonly _tag: "SameTurn"; readonly otherwise: ChatSubjectTarget };
}

/** Newest messages first between pages, oldest first inside a page. */
export const ChatMessagePage = Schema.Struct({
  /** An open linked visit was moved since it loaded. Restart paging at the new subject. */
  redirectedSubjectId: Schema.optionalKey(ChatSubjectId),
  messages: Schema.Array(ChatMessage),
  /** Pass as `before` to read older messages. */
  before: Schema.optionalKey(Schema.String),
});
export interface ChatMessagePage extends Schema.Schema.Type<typeof ChatMessagePage> {}

/**
 * What the agent of a permanent chat and another agent said to each other. Kept apart from the
 * dialogue, so that nothing can take it for the user's words or for something they discussed.
 */
export const AgentMessage = Schema.Struct({
  id: Schema.Int,
  /** Names the communication in its chat, however it arrives and however often. */
  key: identity,
  chatId: identity,
  sideChatId: Schema.optionalKey(identity),
  /** By the agent of the permanent chat, or from the other one. */
  direction: Schema.Literals(["sent", "received"]),
  /** A link to the other agent's session or subagent, and its title at the time. */
  agent: identity,
  agentTitle: Schema.NonEmptyString,
  text: Schema.String,
  /** `withheld`: saved without its text, which is still at `ref`. `summary`: `text` is only its beginning. */
  missing: Schema.optionalKey(Schema.Literals(["withheld", "summary"])),
  createdAt: epochMillis,
  /** The turn of the permanent chat that sent or received it. */
  turnId: Schema.optionalKey(identity),
  sourceSessionId: identity,
  /** A link to the original. */
  ref: identity,
  subjectId: ChatSubjectId,
});
export interface AgentMessage extends Schema.Schema.Type<typeof AgentMessage> {}

export interface AgentMessageSave extends Omit<AgentMessage, "id" | "subjectId"> {
  /** The to-do of the other agent. Without one, the message stays with its turn. */
  readonly todo?: ChatSubjectTarget;
  /** For a turn that has no subject yet. */
  readonly otherwise: ChatSubjectTarget;
}

export interface AgentMessageMatch {
  readonly message: AgentMessage;
  readonly excerpt: string;
}

/** A page of a subject with what agents said to each other, oldest first. */
export interface ChatRecordPage {
  readonly records: readonly (
    | { readonly _tag: "Dialogue"; readonly message: ChatMessage }
    | { readonly _tag: "Agent"; readonly message: AgentMessage }
  )[];
  readonly before?: string;
}

/** Something that happened beside a permanent chat, such as the merge of a side chat. Its agent
 * reads it with the next message, and its transcript shows it at `createdAt`. */
export const ChatNote = Schema.Struct({
  /** Names the note in its chat, so that adding it again changes nothing. */
  key: identity,
  chatId: identity,
  createdAt: epochMillis,
  /** What the user sees. */
  title: Schema.NonEmptyString,
  detail: Schema.optionalKey(Schema.String),
  /** What the agent reads. */
  text: Schema.NonEmptyString,
  /** The user message that carried it to the agent. Absent while it waits for one. */
  turnId: Schema.optionalKey(identity),
});
export interface ChatNote extends Schema.Schema.Type<typeof ChatNote> {}

export interface ChatNoteSave extends Omit<ChatNote, "turnId"> {
  /** To-dos created in a side chat that this note reports. They are not reported again. */
  readonly todoIds?: readonly string[];
}

export const ChatMemoryMatch = Schema.Struct({
  message: ChatMessage,
  /** The words around the match, not the whole message. */
  excerpt: Schema.String,
});
export interface ChatMemoryMatch extends Schema.Schema.Type<typeof ChatMemoryMatch> {}

export class ChatMemoryError extends Schema.TaggedError<ChatMemoryError>()("ChatMemoryError", {
  operation: Schema.String,
  message: Schema.String,
}) {}
