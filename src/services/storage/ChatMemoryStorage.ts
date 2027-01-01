import {
  erased,
  aliasDelivered,
  alreadyCaptured,
  makeProjectMemory,
  projectMemorySchema,
  type SessionCapture,
  type SessionHealth,
  nextId,
  belongsTo,
  projectFilter,
} from "./projectMemory";
export type { SessionCapture, SessionHealth } from "./projectMemory";
import { makeDiscussedTodos } from "./discussedTodos";
import {
  isPermanentChatId,
  isProjectChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { parseSessionLink, sessionLink } from "../../contracts/conversations/message-reference";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  PubSub,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import type { ChatGuidance } from "../../contracts/cake-chats/chat-context";
import {
  AgentMessage,
  CHAT_TOPIC_TITLE_MAX,
  ChatMemoryError,
  ChatMessage,
  ChatNote,
  ChatSource,
  ChatSourceSetup,
  ChatSubject,
  isChatTopicId,
  type AgentMessageMatch,
  type AgentMessageSave,
  type ChatMemoryMatch,
  type ChatMessagePage,
  type ChatMessageSave,
  type ChatNoteSave,
  type ChatRecordPage,
  type ChatSubjectTarget,
} from "../../contracts/cake-chats/chat-memory";
import { EphemeralInstruction } from "../../contracts/cake-chats/ephemeral-instructions";
import {
  EXCERPT_WORDS,
  memoryRoles,
  type MemoryRole,
} from "../../contracts/cake-chats/chat-memory-operations";
import { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { OpenedSubject } from "../../contracts/conversations/internal-input";
import { textSearch } from "../../utils/text-search-query";
import { runMemorySql, type MemorySqlRequest, type MemorySqlRows } from "./chatMemorySql";

/** Dialogue that belongs to a side chat until it is merged, or to the chat itself. */
export type SideChatScope = ChatScope & { readonly sideChatId: string };
export interface ChatScope {
  readonly projectChatId?: string;
  readonly permanentOnly?: boolean;
  readonly chatId: string;
  readonly sideChatId?: string;
}
interface Period {
  /** Inclusive, in milliseconds since the epoch. */
  readonly from: number;
  /** Exclusive. */
  readonly to: number;
}

interface MemoryTextSearch {
  readonly scope: ChatScope;
  /** As `textSearch` reads it. */
  readonly query: string;
  readonly subjectId?: string;
  readonly period?: Period;
  readonly excerptWords?: number;
  readonly limit: number;
}

/** A turn that the user started by opening a to-do instead of writing. */
/** A turn that a session or subagent started, not the user. */
export interface BackgroundTurn {
  readonly receivedAt: number;
  /** When the agent began to show its result in the chat. */
  readonly shownAt?: number;
}

export interface OpenedTurn {
  readonly turnId: string;
  /** The to-do it is filed under now. A turn can also move to a topic. */
  readonly todoId?: string;
  /** What was opened. Turns from before Cake saved this have none. */
  readonly opened?: OpenedSubject;
}

const SavedReport = Schema.Struct({
  turnId: Schema.String,
  agent: Schema.String,
  agentTitle: Schema.String,
  text: Schema.String,
});
export type SavedReport = typeof SavedReport.Type;

export interface ChatPlacement {
  readonly messageId: string;
  readonly sourceSessionId: string;
  readonly subject: Pick<ChatSubject, "id" | "kind" | "title">;
}

interface ChatActivity {
  readonly messageCount: number;
  readonly firstMessageAt: number;
  readonly lastMessageAt: number;
}

type Result<A> = Effect.Effect<A, ChatMemoryError>;

/**
 * The only copy of permanent chat dialogue that Cake owns. User and assistant text, what the user
 * attached to it, and what the agent and other agents said to each other: tool calls and reasoning
 * stay in the source sessions. Policy (what to save, when to start a new session, who may read)
 * belongs to the domain.
 *
 * Reads about a chat cover its own messages, and messages that any permanent chat filed under
 * one of its to-dos. Only a side chat itself can see its dialogue until it is merged.
 */
export class ChatMemoryStorage extends Context.Service<
  ChatMemoryStorage,
  {
    readonly capture: (batch: SessionCapture) => Result<void>;
    readonly health: (scope: ChatScope, sessionId?: string) => Result<readonly SessionHealth[]>;
    /** Public dialogue and messages sent to this predecessor, never the whole subject. */
    readonly handoffRecords: (
      projectChatId: string,
      sessionId: string,
    ) => Result<ChatRecordPage["records"]>;
    readonly sessionTopicTitle: (
      chatId: string,
      subjectId: string,
      chain: readonly string[],
    ) => Result<string | undefined>;
    readonly retiredSessionSubject: (
      chatId: string,
      id: string,
      sessionId: string,
      integration: string,
      at: number,
    ) => Result<string>;
    readonly deleteTodo: (
      chatId: string,
      todoId: string,
      erase: boolean,
      title: string,
      delegated?: readonly string[],
      deletedAt?: number,
    ) => Result<void>;
    readonly latestTurn: (scope: ChatScope) => Result<string | undefined>;
    readonly link: (
      scope: ChatScope,
      messageId: string,
      subjectId: string,
      todoChatId?: string,
    ) => Result<void>;
    readonly related: (scope: ChatScope, messageId: string) => Result<readonly string[]>;
    readonly outline: (
      scope: ChatScope,
      subjectId?: string,
    ) => Result<readonly { subjectId: string; source: string }[]>;
    /** Records the session a chat or side chat runs on now. Repeating it changes nothing. */
    readonly startSource: (source: ChatSource, setup?: ChatSourceSetup) => Result<void>;
    /** What the session was started with, to open it again with the same prompt. */
    readonly sourceSetup: (sessionId: string) => Result<ChatSourceSetup | undefined>;
    /** What a running session has been told since it started, so that a restart remembers it. */
    readonly saveGuidance: (sessionId: string, guidance: ChatGuidance) => Result<void>;
    /** The reply that a session was started to finish, or undefined if it never got the request. */
    readonly saveContinues: (sessionId: string, turnId: string | undefined) => Result<void>;
    /** The model chosen for a chat, which its next message uses. */
    readonly chooseConfiguration: (
      scope: ChatScope,
      configuration: SessionChatConfiguration,
    ) => Result<void>;
    readonly chosenConfiguration: (
      scope: ChatScope,
    ) => Result<SessionChatConfiguration | undefined>;
    /** The skills and temporary instructions of a chat or side chat, oldest first. Closed ones stay
     * until its agent's context is without them. */
    readonly ephemeralInstructions: (scope: ChatScope) => Result<readonly EphemeralInstruction[]>;
    /** Whether its agent was last told that the user has a to-do or topic open. */
    readonly toldOpen: (scope: ChatScope) => Result<boolean>;
    readonly saveToldOpen: (scope: ChatScope, open: boolean) => Result<void>;
    /** Changes them in one step, and returns them as they are then. */
    readonly changeEphemeralInstructions: (
      scope: ChatScope,
      change: (items: readonly EphemeralInstruction[]) => readonly EphemeralInstruction[],
    ) => Result<readonly EphemeralInstruction[]>;
    /** Oldest first. The last one is current. */
    readonly sources: (scope: ChatScope) => Result<readonly ChatSource[]>;
    readonly source: (sessionId: string) => Result<ChatSource | undefined>;
    /** The session behind every chat and side chat, now and before. */
    readonly sourceIds: () => Result<readonly string[]>;
    /**
     * Saves messages in one step. Saving a key again only adds what was still unknown, so a
     * retry neither duplicates a message nor undoes a later move to another subject. The session
     * that gave a message its ID is the one it belongs to, also if another one accepted it.
     */
    readonly save: (messages: readonly ChatMessageSave[]) => Result<void>;
    /** Removes messages that no session received, because they were refused or withdrawn. */
    readonly forget: (chatId: string, keys: readonly string[]) => Result<void>;
    /** Adds a chat's earlier dialogue in one step, and its model unless one was chosen since. Does
     * nothing if this source was added before. */
    readonly importSource: (
      source: ChatSource,
      messages: readonly ChatMessageSave[],
      configuration?: SessionChatConfiguration,
    ) => Result<void>;
    /** Saves what agents said to each other. Saving a key again only replaces a missing text. */
    readonly saveAgentMessages: (messages: readonly AgentMessageSave[]) => Result<void>;
    /** Files a turn before or while it has messages, so that later ones follow. `opened` means that
     * the user chose this subject, which makes it the chat's current one. */
    readonly placeTurn: (
      scope: ChatScope,
      turn: { readonly id: string; readonly at: number; readonly opened?: OpenedSubject },
      subject: ChatSubjectTarget,
    ) => Result<ChatSubject>;
    readonly openedTurns: (chatId: string) => Result<readonly OpenedTurn[]>;
    readonly saveShownTurns: (
      scope: ChatScope,
      turnIds: readonly string[],
      at: number,
    ) => Result<void>;
    /** Turns that sessions or subagents started, by turn ID. */
    readonly backgroundTurns: (chatId: string) => Result<ReadonlyMap<string, BackgroundTurn>>;
    /** When this report reached the chat. If only its original is saved, when that was written. */
    readonly reportedAt: (
      chatId: string,
      report: { readonly id: string; readonly ref?: string },
    ) => Result<number | undefined>;
    /** Whether a turn showed what this agent sent since then. */
    readonly wasShown: (agent: string, since: number) => Result<boolean>;
    /** Remembers which of the user's turns these agents work for. Work that a background turn
     * starts is for the turn that its report was about, if the user still discussed that. */
    readonly saveStartedWork: (
      chatId: string,
      turnIds: readonly string[],
      agents: readonly string[],
    ) => Result<void>;
    /** Remembers which of these reports are about what the user discusses now: their agent was
     * started there, or works for that to-do. Call when they arrive, before the agent files them. */
    readonly saveCurrentReports: (
      chatId: string,
      turnId: string,
      reports: readonly { readonly agent: string; readonly todoId?: string }[],
    ) => Result<void>;
    /** Remembers that this turn is about reports whose text an earlier turn already saved. */
    readonly saveCapturedReports: (
      chatId: string,
      turnId: string,
      agents: readonly string[],
      at: number,
    ) => Result<void>;
    /** The agents of those reports, unless the user has gone on to another subject. */
    readonly currentReporters: (
      chatId: string,
      turnIds: readonly string[],
    ) => Result<readonly string[]>;
    /** Messages in a session that were nothing but a subagent's report, each with its turn. */
    readonly subagentReports: (sourceSessionId: string) => Result<readonly SavedReport[]>;
    /** Moves whole turns, with the replies saved so far. A topic left without messages is gone. */
    readonly file: (
      scope: ChatScope,
      turnIds: readonly string[],
      subject: ChatSubjectTarget,
    ) => Result<ChatSubject>;
    readonly convertedTopic: (chatId: string, topicId: string) => Result<string | undefined>;
    readonly pendingTopicMoves: () => Result<
      readonly { chatId: string; topicId: string; todoId: string }[]
    >;
    readonly acknowledgeTopicMove: (topicId: string) => Result<void>;
    /** Moves every message of a topic, for example when it becomes a to-do. */
    readonly moveTopic: (topicId: string, subject: ChatSubjectTarget) => Result<ChatSubject>;
    readonly renameTopic: (topicId: string, title: string) => Result<void>;
    /** Indexed lookups, never transcript text. A recommendation can only cite the chat's own recent dialogue. */
    readonly interruptedSubject: (
      chatId: string,
      subjectId: string,
      since: number,
    ) => Result<{ at: number; title?: string } | undefined>;
    readonly discussionSubjects: (
      chatId: string,
      ids: readonly string[],
    ) => Result<{ current: string | undefined; existing: ReadonlySet<string> }>;
    /** Where the newest user message went, or the to-do that the user opened since. A reply to a
     * worker does not change it. A new side chat starts with its parent's. */
    readonly currentSubject: (scope: ChatScope) => Result<ChatSubject | undefined>;
    readonly subjects: (
      ids: readonly string[],
      sideChatId?: string,
    ) => Result<readonly ChatSubject[]>;
    /** Newest first. Merging a side chat counts as discussing its subjects. */
    readonly recentSubjects: (scope: ChatScope, limit: number) => Result<readonly ChatSubject[]>;
    /** Subjects with messages in the period. Their dates and count cover the period only. */
    readonly subjectsDiscussed: (
      scope: ChatScope,
      period: Period,
    ) => Result<readonly ChatSubject[]>;
    /** Best match first. */
    readonly search: (
      input: MemoryTextSearch & { readonly role?: ChatMessage["role"] },
    ) => Result<readonly ChatMemoryMatch[]>;
    /** The newest messages of a subject, or those before a page already read. */
    readonly subjectMessages: (input: {
      readonly chatId?: string;
      readonly subjectId: string;
      readonly sideChatId?: string;
      readonly before?: string;
      readonly limit: number;
      /** Only for prompt excerpts. Normal history reads return the original text. */
      readonly maxTextChars?: number;
    }) => Result<ChatMessagePage>;
    /** The same with what agents said to each other. */
    readonly subjectRecords: (input: {
      readonly sessionId?: string;
      readonly projectChatId?: string;
      /** All by default. */
      readonly roles?: readonly MemoryRole[];
      readonly subjectId: string;
      readonly sideChatId?: string;
      readonly before?: string;
      readonly limit: number;
    }) => Result<ChatRecordPage>;
    /** The end of the chat's own conversation, newest first. Side chats have one of their own, and
     * a merged one does not become part of this. */
    readonly latestMessages: (input: {
      readonly scope: ChatScope;
      readonly role?: ChatMessage["role"];
      readonly exceptTurnIds: readonly string[];
      readonly limit: number;
    }) => Result<readonly ChatMessage[]>;
    /** Best match first. */
    readonly searchAgentMessages: (input: MemoryTextSearch) => Result<readonly AgentMessageMatch[]>;
    readonly agentMessage: (
      id: number,
      sideChatId?: string,
      projectChatId?: string,
    ) => Result<AgentMessage | undefined>;
    readonly dialogueMessage: (
      id: number,
      sideChatId?: string,
      projectChatId?: string,
    ) => Result<ChatMessage | undefined>;
    /** Every subject that holds a message of this memory, also only between agents. */
    readonly subjectIds: (scope: ChatScope) => Result<readonly string[]>;
    /** Runs one SELECT in isolation. Only Cake SQL reads the memory database. */
    readonly query: (scope: ChatScope, request: MemorySqlRequest) => Result<MemorySqlRows>;
    /** What the chat's agent sent with the message of this link. */
    readonly sentMessage: (ref: string, sideChatId?: string) => Result<AgentMessage | undefined>;
    /** The last title under which the chat knew this agent. */
    readonly agentTitle: (chatId: string, agent: string) => Result<string | undefined>;
    /** Those of these subjects that hold messages between agents, but no dialogue. */
    readonly undiscussedSubjects: (
      ids: readonly string[],
      sideChatId?: string,
    ) => Result<readonly ChatSubject[]>;
    /** The final reply of each of these turns that has one. */
    readonly replies: (
      chatId: string,
      turnIds: readonly string[],
      sideChatId?: string,
    ) => Result<readonly ChatMessage[]>;
    /** By the ID from its session or, for a user message, by its turn, which it has from the start. */
    readonly message: (chatId: string, messageId: string) => Result<ChatMessage | undefined>;
    /** The user messages of these turns, oldest first. An automatic input is not one. */
    readonly userMessages: (
      scope: ChatScope,
      turnIds: readonly string[],
    ) => Result<readonly ChatMessage[]>;
    /** Those of these turns that have a message. */
    readonly turns: (scope: ChatScope, turnIds: readonly string[]) => Result<readonly string[]>;
    /** Saved dialogue of a session, to show when the session itself is gone. */
    readonly sourceMessages: (sessionId: string) => Result<readonly ChatMessage[]>;
    /** Every message in any permanent chat, also between agents, whose text contains this. */
    readonly textsContaining: (text: string) => Result<readonly string[]>;
    /** The subject of every message that its session gave an ID, over all sessions of the chat or
     * side chat, oldest first. */
    readonly placements: (scope: ChatScope) => Result<readonly ChatPlacement[]>;
    /** Undefined before the first message. */
    readonly activity: (scope: ChatScope) => Result<ChatActivity | undefined>;
    /** The dialogue a side chat has not merged yet, oldest first. */
    readonly sideChatMessages: (scope: SideChatScope) => Result<readonly ChatMessage[]>;
    /** Adds a side chat's dialogue to its chat, with the note that says so. Returns the subjects
     * it touched. */
    readonly mergeSideChat: (
      scope: SideChatScope,
      mergedAt: number,
      note?: ChatNoteSave,
    ) => Result<readonly ChatSubject[]>;
    /** Remembers that a to-do was created in a side chat, until a note reports it. */
    readonly addSideChatTodo: (scope: SideChatScope, todoId: string) => Result<void>;
    /** To-dos that no note has reported yet, oldest first. */
    readonly sideChatTodos: (scope: SideChatScope) => Result<readonly string[]>;
    readonly addNote: (note: ChatNoteSave) => Result<void>;
    /** Every note of a chat, oldest first. */
    readonly notes: (chatId: string) => Result<readonly ChatNote[]>;
    /** Those its agent has not read yet. */
    readonly pendingNotes: (chatId: string) => Result<readonly ChatNote[]>;
    /** Records the user message that carried them. */
    readonly notesCarried: (
      chatId: string,
      keys: readonly string[],
      turnId: string,
    ) => Result<void>;
    /** Emits once subscribed, then after each change to the dialogue, subjects or notes that a
     * chat or one of its side chats shows. Without an ID it reports every chat. Bursts are merged. */
    readonly changes: (chatId?: string) => Stream.Stream<void>;
    /** The to-dos for which `subjectMessages` has any, now and whenever that changes. */
    readonly discussedTodos: () => Stream.Stream<ReadonlySet<string>, ChatMemoryError>;
  }
>()("cake/services/storage/ChatMemoryStorage") {}

export const CHAT_MEMORY_DATABASE = "chat-memory.sqlite";
const version = 13;
const topicMovesSchema = `CREATE TABLE IF NOT EXISTS pending_topic_moves(
  topic TEXT PRIMARY KEY, chat TEXT NOT NULL, todo TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS converted_topics(
  topic TEXT PRIMARY KEY, target TEXT NOT NULL REFERENCES subjects(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS converted_targets ON converted_topics(target);
INSERT OR IGNORE INTO converted_topics SELECT topic,todo FROM pending_topic_moves JOIN subjects ON id=todo AND chat_id=chat;`;
/** Version 3 added what the user opened, whose text in the session is only a prompt. */
const openedTodoSchema = "ALTER TABLE turn_subjects ADD COLUMN opened_todo TEXT;";
/** Version 8 added which background turns showed a result in the chat, and since when. */
const shownTurnsSchema = `CREATE TABLE IF NOT EXISTS shown_turns (
  chat_id TEXT NOT NULL, turn_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, turn_id)
) STRICT;`;
/** Version 9 added these. They name turns and not subjects, so that filing a turn moves its work. */
const reportedWorkSchema = `CREATE TABLE IF NOT EXISTS started_work (
  chat_id TEXT NOT NULL, agent TEXT NOT NULL, user_turn_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, agent)
) STRICT;
CREATE TABLE IF NOT EXISTS current_reports (
  chat_id TEXT NOT NULL, turn_id TEXT NOT NULL, agent TEXT NOT NULL, user_turn_id TEXT NOT NULL,
  PRIMARY KEY (chat_id, turn_id, agent)
) STRICT;`;
/** Version 10 added which turns brought a report that was already saved under its worker. */
const capturedReportsSchema = `CREATE TABLE IF NOT EXISTS captured_reports (
  chat_id TEXT NOT NULL, turn_id TEXT NOT NULL, agent TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, turn_id, agent)
) STRICT;`;
/** Version 11 added the skills and temporary instructions of each chat and side chat. */
const ephemeralInstructionsSchema = `CREATE TABLE IF NOT EXISTS ephemeral_instructions (
  address TEXT PRIMARY KEY, items TEXT NOT NULL
) STRICT;`;
/** Version 12 replaced end times. One that had passed had closed its item, as if the user had. */
const withoutEndTimes = `UPDATE ephemeral_instructions SET items = (
  SELECT json_group_array(json(CASE
    WHEN value ->> 'closedBy' IS NULL AND value ->> 'endsAt' <= unixepoch('subsec') * 1000
    THEN json_set(json_remove(value, '$.endsAt'), '$.closedBy', 'user')
    ELSE json_remove(value, '$.endsAt') END) ORDER BY key)
  FROM json_each(items)
) WHERE items LIKE '%"endsAt"%';`;
/** Version 13 added the chats whose agent was last told that the user has a subject open. */
const toldOpenSchema = `CREATE TABLE IF NOT EXISTS told_open (address TEXT PRIMARY KEY) STRICT;`;
/** Version 2 added these. Nothing that version 1 saved changes. */
const agentMessageSchema = `
  CREATE TABLE agent_messages (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL, chat_id TEXT NOT NULL, side_chat_id TEXT,
    direction TEXT NOT NULL CHECK (direction IN ('sent', 'received')),
    agent TEXT NOT NULL, agent_title TEXT NOT NULL, text TEXT NOT NULL,
    missing TEXT CHECK (missing IN ('withheld', 'summary')),
    created_at INTEGER NOT NULL, turn_id TEXT,
    source_session_id TEXT NOT NULL REFERENCES sources(session_id), ref TEXT NOT NULL,
    subject_id TEXT NOT NULL REFERENCES subjects(id),
    follows_turn INTEGER NOT NULL CHECK (follows_turn IN (0, 1)), UNIQUE (chat_id, key)
  ) STRICT;
  CREATE INDEX agent_messages_by_subject ON agent_messages(subject_id, created_at);
  CREATE INDEX agent_messages_by_turn ON agent_messages(chat_id, turn_id);
  CREATE INDEX agent_messages_by_agent ON agent_messages(chat_id, agent);
  CREATE VIRTUAL TABLE agent_message_text USING fts5(
    text, content='agent_messages', content_rowid='id', tokenize='unicode61'
  );
  CREATE TRIGGER agent_messages_added AFTER INSERT ON agent_messages BEGIN
    INSERT INTO agent_message_text(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER agent_messages_changed AFTER UPDATE OF text ON agent_messages BEGIN
    INSERT INTO agent_message_text(agent_message_text, rowid, text)
      VALUES ('delete', old.id, old.text);
    INSERT INTO agent_message_text(rowid, text) VALUES (new.id, new.text);
  END;`;
const schema = `
  CREATE TABLE sources (
    session_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, side_chat_id TEXT,
    integration TEXT NOT NULL, started_at INTEGER NOT NULL, reason TEXT NOT NULL, setup TEXT
  ) STRICT;
  CREATE INDEX sources_by_chat ON sources(chat_id, side_chat_id);
  CREATE TABLE chosen_configurations (
    address TEXT PRIMARY KEY, configuration TEXT NOT NULL
  ) STRICT;
  CREATE TABLE subjects (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('todo', 'topic')),
    chat_id TEXT NOT NULL, title TEXT, CHECK ((kind = 'topic') = (title IS NOT NULL))
  ) STRICT;
  CREATE INDEX subjects_by_chat ON subjects(chat_id);
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL, chat_id TEXT NOT NULL, side_chat_id TEXT,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), text TEXT NOT NULL,
    created_at INTEGER NOT NULL, merged_at INTEGER, turn_id TEXT,
    source_session_id TEXT NOT NULL REFERENCES sources(session_id), message_id TEXT,
    interim INTEGER CHECK (interim = 1), subject_id TEXT NOT NULL REFERENCES subjects(id), UNIQUE (chat_id, key)
  ) STRICT;
  CREATE INDEX messages_by_chat ON messages(chat_id, created_at);
  CREATE INDEX messages_by_subject ON messages(subject_id, created_at);
  CREATE INDEX messages_by_source ON messages(source_session_id);
  CREATE INDEX messages_by_link ON messages(chat_id, message_id);
  CREATE INDEX messages_by_turn ON messages(chat_id, turn_id);
  CREATE TABLE turn_subjects (
    chat_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    subject_id TEXT NOT NULL REFERENCES subjects(id), opened INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, turn_id)
  ) STRICT;
  CREATE INDEX turn_subjects_by_subject ON turn_subjects(subject_id);
  CREATE VIRTUAL TABLE message_text USING fts5(
    text, content='messages', content_rowid='id', tokenize='unicode61'
  );
  CREATE TRIGGER messages_added AFTER INSERT ON messages BEGIN
    INSERT INTO message_text(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER messages_removed AFTER DELETE ON messages BEGIN
    INSERT INTO message_text(message_text, rowid, text) VALUES ('delete', old.id, old.text);
  END;
  CREATE TRIGGER messages_changed AFTER UPDATE OF text ON messages BEGIN
    INSERT INTO message_text(message_text, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO message_text(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TABLE notes (
    id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, key TEXT NOT NULL, created_at INTEGER NOT NULL,
    title TEXT NOT NULL, detail TEXT, text TEXT NOT NULL, turn_id TEXT, UNIQUE (chat_id, key)
  ) STRICT;
  CREATE TABLE side_chat_todos (
    id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, side_chat_id TEXT NOT NULL,
    todo_id TEXT NOT NULL UNIQUE, reported INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX messages_by_side_chat ON messages(side_chat_id) WHERE side_chat_id IS NOT NULL;`;

function openDatabase(path: string) {
  const db = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    const saved = Number(db.prepare("PRAGMA user_version").get()?.user_version);
    if (saved > version) throw new Error("It was saved by a newer version of Cake");
    if (saved < version)
      db.exec(
        `BEGIN IMMEDIATE; ${saved === 0 ? schema : ""} ${saved < 2 ? agentMessageSchema : ""}
         ${saved < 3 ? openedTodoSchema : ""} ${projectMemorySchema} ${topicMovesSchema} ${shownTurnsSchema} ${reportedWorkSchema} ${capturedReportsSchema} ${ephemeralInstructionsSchema} ${toldOpenSchema} ${saved < 12 ? withoutEndTimes : ""} PRAGMA user_version = ${version}; COMMIT;`,
      );
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Columns that are null when absent, so that a row decodes as its contract. */
const present = (row: Record<string, SQLOutputValue>) =>
  Object.fromEntries(
    Object.entries(row).flatMap(([name, value]) =>
      value === null ? [] : [[name, name === "interim" ? value === 1 : value]],
    ),
  );
const decodeSubject = Schema.decodeUnknownSync(ChatSubject);
const decodeSource = Schema.decodeUnknownSync(ChatSource);
const decodeActivity = Schema.decodeUnknownSync(
  Schema.Struct({
    messageCount: Schema.Int,
    firstMessageAt: Schema.Int,
    lastMessageAt: Schema.Int,
  }),
);
const decodeSetup = Schema.decodeUnknownSync(Schema.fromJsonString(ChatSourceSetup));
const decodeEphemeralInstructions = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(EphemeralInstruction)),
);
const decodeConfiguration = Schema.decodeUnknownSync(
  Schema.fromJsonString(SessionChatConfiguration),
);
/** Stands between a user message's words and what was attached, in one column with one index. */
const divider = "\n\u001e\n";
/** Stands before what the user said first. Last in the same column, so that search finds both. */
const originalDivider = "\n\u001d\n";
const withoutDividers = (text: string) =>
  text.replaceAll(divider, "\n\n").replaceAll(originalDivider, "\n\n");
const savedText = ({
  role,
  text,
  attached,
  original,
}: Pick<ChatMessage, "role" | "text" | "attached" | "original">) =>
  role === "user"
    ? [
        withoutDividers(text),
        ...(attached ? [divider, attached.replaceAll(originalDivider, "\n\n")] : []),
        ...(original ? [originalDivider, withoutDividers(original)] : []),
      ].join("")
    : text;
const decodeRow = Schema.decodeUnknownSync(ChatMessage);
function decodeMessage(row: Record<string, SQLOutputValue | boolean>): ChatMessage {
  const message = decodeRow(row);
  if (message.role !== "user") return message;
  const [sent = "", original] = message.text.split(originalDivider);
  const at = sent.indexOf(divider);
  return {
    ...message,
    text: at < 0 ? sent : sent.slice(0, at),
    ...(at < 0 ? null : { attached: sent.slice(at + divider.length) }),
    ...(original === undefined ? null : { original }),
  };
}
const decodeAgentMessage = Schema.decodeUnknownSync(AgentMessage);
const OpenedSubjectJson = Schema.fromJsonString(OpenedSubject);
const encodeOpenedSubject = Schema.encodeSync(OpenedSubjectJson);
const decodeOpenedSubject = Schema.decodeUnknownOption(OpenedSubjectJson);
const decodeSavedReport = Schema.decodeUnknownSync(SavedReport);
const decodeOpenedTurn = Schema.decodeUnknownSync(
  Schema.Struct({
    turnId: Schema.String,
    todoId: Schema.optionalKey(Schema.String),
    opened: Schema.optionalKey(Schema.String),
  }),
);
const decodeNote = Schema.decodeUnknownSync(ChatNote);
const decodePlacement = Schema.decodeUnknownSync(
  Schema.Struct({
    messageId: Schema.String,
    sourceSessionId: Schema.String,
    id: ChatSubject.fields.id,
    kind: ChatSubject.fields.kind,
    title: ChatSubject.fields.title,
  }),
);
const decodeId = Schema.decodeUnknownSync(
  Schema.UndefinedOr(Schema.Struct({ id: ChatSubject.fields.id })),
);

const sourceColumns = `session_id AS sessionId, chat_id AS chatId, side_chat_id AS sideChatId,
  integration, started_at AS startedAt, reason`;
const dialogueColumns = (
  text: string,
) => `m.id, m.key, m.chat_id AS chatId, m.side_chat_id AS sideChatId, m.role, ${text} AS text,
  m.created_at AS createdAt, m.turn_id AS turnId, m.source_session_id AS sourceSessionId,
  (SELECT title FROM project_sources WHERE session_id=m.source_session_id) AS sourceTitle,
  m.message_id AS messageId, m.interim, m.subject_id AS subjectId`;
const messageColumns = dialogueColumns("m.text");
const agentMessageColumns = `m.id, m.key, m.chat_id AS chatId, m.side_chat_id AS sideChatId,
  m.direction, m.agent, m.agent_title AS agentTitle, m.text, m.missing, m.created_at AS createdAt,
  m.turn_id AS turnId, m.source_session_id AS sourceSessionId, m.ref, m.subject_id AS subjectId`;
const subjectColumns = `s.id, s.kind, s.chat_id AS chatId, s.title,
  min(m.created_at) AS firstMessageAt, max(m.created_at) AS lastMessageAt,
  count(*) AS messageCount`;
const noteColumns = `key, chat_id AS chatId, created_at AS createdAt, title, detail, text,
  turn_id AS turnId`;
const joined = "messages m JOIN subjects s ON s.id = m.subject_id";
const filed = `messages m JOIN subjects s ON ${belongsTo("m", "s.id")}`;
/** Takes the side chat that reads, or null. */
const visible = "(m.side_chat_id IS NULL OR m.side_chat_id = ?)";
const inMemory = `${visible} AND (m.chat_id = ? OR s.chat_id = ?) AND ${projectFilter} AND (?=0 OR NOT EXISTS(SELECT 1 FROM project_sources WHERE session_id=m.source_session_id))`;
const memoryOf = ({ chatId, sideChatId, projectChatId, permanentOnly }: ChatScope) =>
  [
    sideChatId ?? null,
    chatId,
    chatId,
    projectChatId ?? null,
    projectChatId ?? null,
    permanentOnly ? 1 : 0,
  ] satisfies SQLInputValue[];
/**
 * Everything that `query` can reach: the messages that the searches above can find, without a text
 * that Cake withholds. Changing what a chat may see means changing `inMemory`, for all of them.
 */
const queryRows = (scope: ChatScope, exceptTurnIds: readonly string[]) => {
  const originalAt = `iif(m.role = 'user', instr(m.text, '${originalDivider}'), 0)`;
  const sent = `iif(${originalAt}, substr(m.text, 1, ${originalAt} - 1), m.text)`;
  const attachedAt = `iif(m.role = 'user', instr(${sent}, '${divider}'), 0)`;
  const listed = `${inMemory}
    AND (m.turn_id IS NULL OR m.turn_id NOT IN (SELECT value FROM json_each(?)))`;
  const values = [...memoryOf(scope), JSON.stringify(exceptTurnIds)];
  const agents = "agent_messages m JOIN subjects s ON s.id = m.subject_id";
  return {
    // Only keys pass through the chronological sort. No text expressions in either arm.
    sql: `SELECT 'm' || m.id AS id, m.subject_id, m.turn_id, m.created_at
      FROM ${joined} WHERE ${listed}
      UNION ALL SELECT 'a' || m.id, m.subject_id, m.turn_id, m.created_at
      FROM ${agents} WHERE ${listed} ORDER BY created_at`,
    values,
    // Recheck visibility even for point reads. Never rely on the caller supplying a visible id.
    messageText: `SELECT
        iif(${attachedAt}, substr(${sent}, 1, ${attachedAt} - 1), ${sent}) AS text,
        iif(${attachedAt}, substr(${sent}, ${attachedAt} + ${divider.length}), NULL) AS attached,
        iif(${originalAt}, substr(m.text, ${originalAt} + ${originalDivider.length}), NULL) AS original
      FROM ${joined} WHERE m.id = ? AND ${listed}`,
    agentText: `SELECT iif(m.missing = 'withheld', '', m.text) AS text
      FROM ${agents} WHERE m.id = ? AND ${listed}`,
    message: `SELECT m.role, m.interim, m.chat_id, m.message_id, m.created_at,
        (SELECT title FROM project_sources WHERE session_id=m.source_session_id) AS source_title
      FROM ${joined} WHERE m.id = ? AND ${listed}`,
    agent: `SELECT 'agent' AS role,
        m.chat_id, m.ref, m.direction, m.agent_title AS agent, m.agent AS agent_link, m.missing, m.created_at
      FROM ${agents} WHERE m.id = ? AND ${listed}`,
  };
};
const newestFirst = "max(coalesce(m.merged_at, m.created_at)) DESC, max(m.id) DESC";

const recordCursorPattern = /^(\d+)-([01])-(\d+)$/;
function readRecordCursor(cursor: string) {
  const [, at, agent, id] = recordCursorPattern.exec(cursor) ?? [];
  if (at === undefined || agent === undefined || id === undefined)
    throw new Error("Unknown page cursor");
  return [Number(at), Number(agent), Number(id)] as const;
}
const cursorPattern = /^(\d+)-(\d+)$/;
function readCursor(cursor: string) {
  const [, at, id] = cursorPattern.exec(cursor) ?? [];
  if (at === undefined || id === undefined) throw new Error("Unknown page cursor");
  return [Number(at), Number(id)] as const;
}

const newTopicId = () => `topic-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
/** A stable topic ID for something that already had an identity elsewhere. */
export const derivedTopicId = (...identity: readonly string[]) =>
  `topic-${createHash("sha256").update(identity.join("\0")).digest("hex").slice(0, 12)}`;

function makeOperations(db: DatabaseSync) {
  const all = (sql: string, ...values: SQLInputValue[]) =>
    db
      .prepare(sql)
      .all(...values)
      .map(present);
  const transaction = <A>(write: () => A) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const ephemeralInstructions = ({ chatId, sideChatId }: ChatScope) => {
    const saved = db
      .prepare("SELECT items FROM ephemeral_instructions WHERE address = ?")
      .get(sideChatId ?? chatId);
    return saved ? decodeEphemeralInstructions(saved.items) : [];
  };
  const inScope = ({ chatId, sideChatId }: ChatScope) =>
    [chatId, sideChatId ?? null] satisfies SQLInputValue[];

  const subjects = (ids: readonly string[], sideChatId?: string) =>
    all(
      `SELECT ${subjectColumns} FROM ${filed}
       WHERE ${visible} AND s.id IN (SELECT value FROM json_each(?))
       GROUP BY s.id ORDER BY ${newestFirst}`,
      sideChatId ?? null,
      JSON.stringify(ids),
    ).map((row) => decodeSubject(row));
  const requireSubject = (id: string, sideChatId?: string) => {
    const [subject] = subjects([id], sideChatId);
    if (!subject) throw new Error(`Unknown subject ${id}`);
    return subject;
  };
  /** Must run in the transaction that files a message under it. */
  const resolveTarget = (address: string, target: ChatSubjectTarget) => {
    const project = db
      .prepare("SELECT project FROM project_sources WHERE session_id=?")
      .get(address)?.project;
    const chatId = String(project ?? address);
    if (project && target._tag === "Todo" && target.chatId !== chatId)
      throw new Error("Outside this project");
    switch (target._tag) {
      case "Todo": {
        const retired = db
          .prepare("SELECT replacement FROM retired_todos WHERE id=?")
          .get(target.id);
        if (retired?.replacement) return String(retired.replacement);
        if (retired) throw new Error("Deleted to-do");
        db.prepare(
          "INSERT INTO subjects(id, kind, chat_id) VALUES (?, 'todo', ?) ON CONFLICT(id) DO NOTHING",
        ).run(target.id, target.chatId);
        if (
          db.prepare("SELECT chat_id FROM subjects WHERE id=?").get(target.id)?.chat_id !==
          target.chatId
        )
          throw new Error("Outside this project");
        return target.id;
      }
      case "NewTopic": {
        const id = target.id ?? newTopicId();
        const title = target.title.trim().slice(0, CHAT_TOPIC_TITLE_MAX);
        if (!title) throw new Error("A new topic needs a title");
        db.prepare(
          "INSERT INTO subjects(id, kind, chat_id, title) VALUES (?, 'topic', ?, ?) ON CONFLICT(id) DO NOTHING",
        ).run(id, chatId, title);
        return id;
      }
      case "Topic": {
        const known = db.prepare("SELECT chat_id FROM subjects WHERE id = ?").get(target.id);
        if (known?.chat_id !== chatId) throw new Error(`Unknown topic ${target.id} in this chat`);
        return target.id;
      }
    }
  };
  const dropEmptyTopics = () =>
    db
      .prepare(
        `DELETE FROM subjects WHERE kind = 'topic'
           AND NOT EXISTS (SELECT 1 FROM messages WHERE subject_id = subjects.id)
           AND NOT EXISTS (SELECT 1 FROM agent_messages WHERE subject_id = subjects.id)
           AND NOT EXISTS (SELECT 1 FROM turn_subjects WHERE subject_id = subjects.id)
           AND NOT EXISTS (SELECT 1 FROM record_links WHERE subject_id=subjects.id)
           AND NOT EXISTS (SELECT 1 FROM project_sources WHERE origin=subjects.id)
           AND NOT EXISTS (SELECT 1 FROM retired_todos WHERE replacement=subjects.id)`,
      )
      .run();
  /** The user's newest turn. They can start one without a message, by opening a to-do. */
  const newestTurn = (scope: ChatScope) => {
    const row = db
      .prepare(
        `SELECT subject_id AS id, turn_id FROM messages m WHERE chat_id = ? AND side_chat_id IS ?
           AND merged_at IS NULL
           AND (role = 'user' OR EXISTS (
             SELECT 1 FROM turn_subjects opened WHERE opened.chat_id = m.chat_id
               AND opened.turn_id = m.turn_id AND opened.opened = 1))
         ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(...inScope(scope));
    return row && { subjectId: String(row.id), turnId: row.turn_id };
  };
  const currentId = (scope: ChatScope) =>
    (newestTurn(scope) ?? newestTurn({ chatId: scope.chatId }))?.subjectId;
  /** Where the rest of the turn is, if it has a subject yet. */
  const turnSubject = (scope: ChatScope, turnId: string | undefined) => {
    const { chatId } = scope;
    const sibling = db
      .prepare(
        `SELECT subject_id AS id FROM messages WHERE chat_id = ? AND side_chat_id IS ? AND turn_id = ?
         ORDER BY id DESC LIMIT 1`,
      )
      .get(...inScope(scope), turnId ?? null);
    const placed = db
      .prepare("SELECT subject_id AS id FROM turn_subjects WHERE chat_id = ? AND turn_id = ?")
      .get(chatId, turnId ?? null);
    const follower = db
      .prepare(
        `SELECT subject_id AS id FROM agent_messages WHERE chat_id = ? AND side_chat_id IS ?
           AND turn_id = ? AND follows_turn = 1 ORDER BY id DESC LIMIT 1`,
      )
      .get(...inScope(scope), turnId ?? null);
    return decodeId(sibling)?.id ?? decodeId(placed)?.id ?? decodeId(follower)?.id;
  };
  const messageSubject = (message: ChatMessageSave) => {
    const { subject, chatId, turnId } = message;
    return subject._tag === "SameTurn"
      ? (turnSubject(message, turnId) ?? resolveTarget(chatId, subject.otherwise))
      : resolveTarget(chatId, subject);
  };
  /** Messages between agents that have no to-do of their own go where their turn goes. */
  const moveFollowers = (scope: ChatScope, turnIds: readonly string[], subjectId: string) =>
    db
      .prepare(
        `UPDATE agent_messages SET subject_id = ? WHERE chat_id = ? AND side_chat_id IS ?
           AND follows_turn = 1 AND turn_id IN (SELECT value FROM json_each(?))`,
      )
      .run(subjectId, ...inScope(scope), JSON.stringify(turnIds));
  /** Must run in a transaction: the note and what it reports go together. */
  const insertNote = ({ key, chatId, createdAt, title, detail, text, todoIds }: ChatNoteSave) => {
    db.prepare(
      `INSERT INTO notes(key, chat_id, created_at, title, detail, text) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(chat_id, key) DO NOTHING`,
    ).run(key, chatId, createdAt, title, detail ?? null, text);
    db.prepare(
      "UPDATE side_chat_todos SET reported = 1 WHERE todo_id IN (SELECT value FROM json_each(?))",
    ).run(JSON.stringify(todoIds ?? []));
  };

  const addSource = (source: ChatSource, setup?: ChatSourceSetup) =>
    db
      .prepare(
        "INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING",
      )
      .run(
        source.sessionId,
        ...inScope(source),
        source.integration,
        source.startedAt,
        source.reason,
        setup === undefined ? null : JSON.stringify(setup),
      );
  const saveMessages = (messages: readonly ChatMessageSave[]) => {
    for (const message of messages) {
      if (erased(db, "messages", message.chatId, message.key)) continue;
      const added = db
        .prepare(
          `UPDATE messages SET
             source_session_id = iif(message_id IS NULL AND ? IS NOT NULL, ?, source_session_id),
             message_id = coalesce(message_id, ?), turn_id = coalesce(turn_id, ?),
             interim = iif(?, interim, NULL),
             text = iif(role = 'user', ?, text)
           WHERE chat_id = ? AND key = ?`,
        )
        .run(
          message.messageId ?? null,
          message.sourceSessionId,
          message.messageId ?? null,
          message.turnId ?? null,
          message.interim ? 1 : 0,
          savedText(message),
          message.chatId,
          message.key,
        );
      if (added.changes) continue;
      db.prepare(
        `INSERT INTO messages(id,key, chat_id, side_chat_id, role, text, created_at, turn_id,
           source_session_id, message_id, interim, subject_id)
         VALUES (${nextId("messages")},?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        message.key,
        ...inScope(message),
        message.role,
        savedText(message),
        message.createdAt,
        message.turnId ?? null,
        message.sourceSessionId,
        message.messageId ?? null,
        message.interim ? 1 : null,
        messageSubject(message),
      );
    }
  };

  const saveAgents = (messages: readonly AgentMessageSave[]) => {
    for (const message of messages) {
      if (alreadyCaptured(db, message)) {
        // The words are saved once, but the chat still has to know what started this turn.
        const { chatId, sideChatId, direction, turnId, agent, createdAt } = message;
        if (direction === "received" && turnId && !sideChatId && isPermanentChatId(chatId))
          db.prepare("INSERT INTO captured_reports VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(
            chatId,
            turnId,
            agent,
            createdAt,
          );
        continue;
      }
      const known = db
        .prepare("SELECT 1 FROM agent_messages WHERE chat_id = ? AND key = ?")
        .get(message.chatId, message.key);
      if (known) {
        if (message.missing) continue;
        db.prepare(
          `UPDATE agent_messages SET text = ?, ref = ?, missing = NULL
               WHERE chat_id = ? AND key = ? AND missing IS NOT NULL`,
        ).run(message.text, message.ref, message.chatId, message.key);
        continue;
      }
      const { chatId, turnId, todo, otherwise } = message;
      const subjectId = todo
        ? resolveTarget(chatId, todo)
        : (turnSubject(message, turnId) ?? resolveTarget(chatId, otherwise));
      const inserted = db
        .prepare(
          `INSERT INTO agent_messages(id,key, chat_id, side_chat_id, direction, agent, agent_title,
               text, missing, created_at, turn_id, source_session_id, ref, subject_id, follows_turn)
             VALUES (${nextId("agent_messages")},?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.key,
          ...inScope(message),
          message.direction,
          message.agent,
          message.agentTitle,
          message.text,
          message.missing ?? null,
          message.createdAt,
          turnId ?? null,
          message.sourceSessionId,
          message.ref,
          subjectId,
          todo ? 0 : 1,
        );
      aliasDelivered(db, message, inserted.lastInsertRowid, subjectId);
    }
  };
  const project = makeProjectMemory(db, {
    transaction,
    resolveTarget,
    currentId,
    turnSubject,
    saveAgents,
    topic: derivedTopicId,
    savedText,
  });
  const discussed = makeDiscussedTodos(db);
  return {
    ...project,
    discussedTodos: discussed.current,
    discussedTodosChanged: discussed.changed,
    handoffRecords(projectChatId: string, sessionId: string): ChatRecordPage["records"] {
      // Delivery may already be indexed by the sending Project Chat. Match the
      // recipient, not the sender's transcript or the other work on its to-do.
      const agent = sessionLink(sessionId);
      const records = new Map<string, ChatRecordPage["records"][number]>();
      for (const order of ["ASC LIMIT 1", "DESC LIMIT 64"]) {
        for (const row of all(
          `SELECT ${messageColumns} FROM messages m
           WHERE m.chat_id=? AND m.source_session_id=? AND m.side_chat_id IS NULL AND ${projectFilter}
           ORDER BY m.created_at ${order}`,
          sessionId,
          sessionId,
          projectChatId,
          projectChatId,
        ))
          records.set(`m${row.id}`, { _tag: "Dialogue", message: decodeMessage(row) });
        for (const row of all(
          `SELECT ${agentMessageColumns} FROM agent_messages m
           WHERE m.chat_id IN (?,?) AND m.agent=? AND m.direction='sent'
             AND m.side_chat_id IS NULL AND m.missing IS NULL AND ${projectFilter}
           ORDER BY m.created_at ${order}`,
          projectChatId,
          sessionId,
          agent,
          projectChatId,
          projectChatId,
        ))
          records.set(`a${row.id}`, { _tag: "Agent", message: decodeAgentMessage(row) });
      }
      return [...records.values()];
    },
    // A replacement can be empty. Never expose it via the ordinary message
    // index or authorize a private session's topic as a public one.
    sessionTopicTitle(chatId: string, subjectId: string, chain: readonly string[]) {
      const row = db
        .prepare(`SELECT title FROM subjects WHERE chat_id=? AND id=? AND kind='topic' AND (
        EXISTS(SELECT 1 FROM project_sources p JOIN sources s USING(session_id)
          WHERE p.project=? AND p.origin=subjects.id AND s.side_chat_id IS NULL AND p.session_id IN (SELECT value FROM json_each(?)))
        OR EXISTS(SELECT 1 FROM retired_todos WHERE replacement=subjects.id))`)
        .get(chatId, subjectId, chatId, JSON.stringify(chain));
      return row?.title ? String(row.title) : undefined;
    },
    startSource(source: ChatSource, setup?: ChatSourceSetup) {
      addSource(source, setup);
    },
    sourceSetup(sessionId: string) {
      const saved = db.prepare("SELECT setup FROM sources WHERE session_id = ?").get(sessionId);
      return saved?.setup ? decodeSetup(saved.setup) : undefined;
    },
    saveGuidance(sessionId: string, guidance: ChatGuidance) {
      db.prepare(
        "UPDATE sources SET setup = json_set(setup, '$.guidance', json(?)) WHERE session_id = ?",
      ).run(JSON.stringify(guidance), sessionId);
    },
    saveContinues(sessionId: string, turnId: string | undefined) {
      if (turnId === undefined)
        db.prepare(
          "UPDATE sources SET setup = json_remove(setup, '$.continues') WHERE session_id = ?",
        ).run(sessionId);
      else
        db.prepare(
          "UPDATE sources SET setup = json_set(setup, '$.continues', ?) WHERE session_id = ?",
        ).run(turnId, sessionId);
    },
    chooseConfiguration(
      { chatId, sideChatId }: ChatScope,
      configuration: SessionChatConfiguration,
    ) {
      db.prepare(
        `INSERT INTO chosen_configurations VALUES (?, ?)
         ON CONFLICT(address) DO UPDATE SET configuration = excluded.configuration`,
      ).run(sideChatId ?? chatId, JSON.stringify(configuration));
    },
    chosenConfiguration({ chatId, sideChatId }: ChatScope) {
      const saved = db
        .prepare("SELECT configuration FROM chosen_configurations WHERE address = ?")
        .get(sideChatId ?? chatId);
      return saved ? decodeConfiguration(saved.configuration) : undefined;
    },
    toldOpen: ({ chatId, sideChatId }: ChatScope) =>
      db.prepare("SELECT 1 FROM told_open WHERE address = ?").get(sideChatId ?? chatId) !==
      undefined,
    saveToldOpen({ chatId, sideChatId }: ChatScope, open: boolean) {
      db.prepare(
        open
          ? "INSERT OR IGNORE INTO told_open VALUES (?)"
          : "DELETE FROM told_open WHERE address = ?",
      ).run(sideChatId ?? chatId);
    },
    ephemeralInstructions,
    changeEphemeralInstructions: (
      scope: ChatScope,
      change: Parameters<ChatMemoryStorage["Service"]["changeEphemeralInstructions"]>[1],
    ) =>
      transaction(() => {
        const items = change(ephemeralInstructions(scope));
        db.prepare(
          `INSERT INTO ephemeral_instructions VALUES (?, ?)
           ON CONFLICT(address) DO UPDATE SET items = excluded.items`,
        ).run(scope.sideChatId ?? scope.chatId, JSON.stringify(items));
        return items;
      }),
    forget: (chatId: string, keys: readonly string[]) =>
      transaction(() => {
        db.prepare(
          "DELETE FROM messages WHERE chat_id = ? AND key IN (SELECT value FROM json_each(?))",
        ).run(chatId, JSON.stringify(keys));
        dropEmptyTopics();
      }),
    sources: (scope: ChatScope) =>
      all(
        `SELECT ${sourceColumns} FROM sources WHERE reason!='project' AND chat_id = ? AND side_chat_id IS ? ORDER BY started_at, rowid`,
        ...inScope(scope),
      ).map((row) => decodeSource(row)),
    source: (sessionId: string) =>
      all(
        `SELECT ${sourceColumns} FROM sources WHERE reason!='project' AND session_id = ?`,
        sessionId,
      ).map((row) => decodeSource(row))[0],
    sourceIds: () =>
      all("SELECT session_id FROM sources WHERE reason!='project'").map(({ session_id }) =>
        String(session_id),
      ),
    save: (messages: readonly ChatMessageSave[]) => transaction(() => saveMessages(messages)),
    saveAgentMessages: (messages: readonly AgentMessageSave[]) =>
      transaction(() => saveAgents(messages)),
    importSource: (
      source: ChatSource,
      messages: readonly ChatMessageSave[],
      configuration?: SessionChatConfiguration,
    ) =>
      transaction(() => {
        if (!addSource(source).changes) return;
        saveMessages(messages);
        if (configuration)
          db.prepare(
            "INSERT INTO chosen_configurations VALUES (?, ?) ON CONFLICT(address) DO NOTHING",
          ).run(source.sideChatId ?? source.chatId, JSON.stringify(configuration));
      }),
    placeTurn: (
      scope: ChatScope,
      { id: turnId, at, opened }: Parameters<ChatMemoryStorage["Service"]["placeTurn"]>[1],
      target: ChatSubjectTarget,
    ) =>
      transaction(() => {
        const id = resolveTarget(scope.chatId, target);
        db.prepare(
          `INSERT INTO turn_subjects(chat_id, turn_id, subject_id, opened, opened_todo)
             VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(chat_id, turn_id) DO UPDATE SET subject_id = excluded.subject_id`,
        ).run(
          scope.chatId,
          turnId,
          id,
          opened ? 1 : 0,
          opened ? encodeOpenedSubject(opened) : null,
        );
        db.prepare(
          "UPDATE messages SET subject_id = ? WHERE chat_id = ? AND side_chat_id IS ? AND turn_id = ?",
        ).run(id, ...inScope(scope), turnId);
        moveFollowers(scope, [turnId], id);
        dropEmptyTopics();
        const [subject] = subjects([id], scope.sideChatId);
        if (subject) return subject;
        const [empty] = all(
          "SELECT id, kind, chat_id AS chatId, title FROM subjects WHERE id = ?",
          id,
        );
        return decodeSubject({ ...empty, firstMessageAt: at, lastMessageAt: at, messageCount: 0 });
      }),
    saveShownTurns({ chatId }: ChatScope, turnIds: readonly string[], at: number) {
      db.prepare(
        `INSERT INTO shown_turns SELECT ?, value, ? FROM json_each(?) WHERE true
         ON CONFLICT(chat_id, turn_id) DO NOTHING`,
      ).run(chatId, at, JSON.stringify(turnIds));
    },
    backgroundTurns(chatId: string): ReadonlyMap<string, BackgroundTurn> {
      const turns = new Map<string, BackgroundTurn>();
      for (const row of all(
        `SELECT m.turn_id, m.agent, m.created_at, s.created_at AS shown_at
         FROM (
           SELECT chat_id, turn_id, agent, created_at FROM agent_messages
           WHERE side_chat_id IS NULL AND direction = 'received' AND turn_id IS NOT NULL
           UNION ALL SELECT chat_id, turn_id, agent, created_at FROM captured_reports
         ) m LEFT JOIN shown_turns s ON s.chat_id = m.chat_id AND s.turn_id = m.turn_id
         WHERE m.chat_id = ?
           AND NOT EXISTS (SELECT 1 FROM turn_subjects opened WHERE opened.chat_id = m.chat_id
             AND opened.turn_id = m.turn_id AND opened.opened = 1)
         ORDER BY m.created_at`,
        chatId,
      )) {
        const turnId = String(row.turn_id);
        const sender = parseSessionLink(String(row.agent))?.sessionId;
        // Another permanent chat asks for the user, and a lookup is saved under the chat itself.
        if (turns.has(turnId) || (sender && isPermanentChatId(sender))) continue;
        turns.set(turnId, {
          receivedAt: Number(row.created_at),
          ...(row.shown_at === undefined ? null : { shownAt: Number(row.shown_at) }),
        });
      }
      return turns;
    },
    reportedAt(chatId: string, { id, ref }: { readonly id: string; readonly ref?: string }) {
      const row =
        db
          .prepare(
            `SELECT created_at FROM agent_messages
             WHERE direction = 'received' AND chat_id = ? AND key = ?`,
          )
          .get(chatId, id) ??
        db
          .prepare(
            `SELECT min(created_at) AS created_at FROM agent_messages
             WHERE direction = 'received' AND ref = ? AND instr(ref, '?message=') > 0
             HAVING count(*) > 0`,
          )
          .get(ref ?? null);
      return row ? Number(row.created_at) : undefined;
    },
    wasShown: (agent: string, since: number) =>
      db
        .prepare(
          `SELECT 1 FROM (
             SELECT chat_id, turn_id, agent, created_at FROM agent_messages
             WHERE direction = 'received'
             UNION ALL SELECT chat_id, turn_id, agent, created_at FROM captured_reports
           ) m JOIN shown_turns s ON s.chat_id = m.chat_id AND s.turn_id = m.turn_id
           WHERE m.agent = ? AND m.created_at >= ? LIMIT 1`,
        )
        .get(agent, since) !== undefined,
    saveStartedWork(chatId: string, turnIds: readonly string[], agents: readonly string[]) {
      const among = "chat_id = ? AND turn_id IN (SELECT value FROM json_each(?))";
      const first = (sql: string) => db.prepare(sql).get(chatId, JSON.stringify(turnIds));
      const turn =
        first(`SELECT turn_id AS id FROM messages WHERE ${among} AND side_chat_id IS NULL
          AND role = 'user' ORDER BY created_at DESC, id DESC LIMIT 1`) ??
        first(`SELECT turn_id AS id FROM turn_subjects WHERE ${among} AND opened = 1 LIMIT 1`) ??
        first(`SELECT user_turn_id AS id FROM current_reports WHERE ${among} LIMIT 1`);
      if (!turn) return;
      db.prepare(
        `INSERT INTO started_work SELECT ?, value, ? FROM json_each(?) WHERE true
         ON CONFLICT(chat_id, agent) DO UPDATE SET user_turn_id = excluded.user_turn_id`,
      ).run(chatId, String(turn.id), JSON.stringify(agents));
    },
    saveCurrentReports: (
      chatId: string,
      turnId: string,
      reports: Parameters<ChatMemoryStorage["Service"]["saveCurrentReports"]>[2],
    ) =>
      transaction(() => {
        const newest = newestTurn({ chatId });
        if (!newest?.turnId) return;
        for (const { agent, todoId } of reports) {
          const work = db
            .prepare("SELECT user_turn_id AS id FROM started_work WHERE chat_id = ? AND agent = ?")
            .get(chatId, agent);
          const startedUnder = work && turnSubject({ chatId }, String(work.id));
          if (todoId !== newest.subjectId && startedUnder !== newest.subjectId) continue;
          db.prepare("INSERT INTO current_reports VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(
            chatId,
            turnId,
            agent,
            String(newest.turnId),
          );
        }
      }),
    saveCapturedReports(chatId: string, turnId: string, agents: readonly string[], at: number) {
      db.prepare(
        `INSERT INTO captured_reports SELECT ?, ?, value, ? FROM json_each(?) WHERE true
         ON CONFLICT DO NOTHING`,
      ).run(chatId, turnId, at, JSON.stringify(agents));
    },
    currentReporters(chatId: string, turnIds: readonly string[]) {
      const current = currentId({ chatId });
      return all(
        `SELECT agent, user_turn_id FROM current_reports
         WHERE chat_id = ? AND turn_id IN (SELECT value FROM json_each(?))`,
        chatId,
        JSON.stringify(turnIds),
      ).flatMap((row) =>
        turnSubject({ chatId }, String(row.user_turn_id)) === current ? [String(row.agent)] : [],
      );
    },
    openedTurns: (chatId: string): readonly OpenedTurn[] =>
      all(
        `SELECT t.turn_id AS turnId, t.opened_todo AS opened,
           CASE s.kind WHEN 'todo' THEN s.id END AS todoId
         FROM turn_subjects t JOIN subjects s ON s.id = t.subject_id
         WHERE t.chat_id = ? AND t.opened = 1`,
        chatId,
      ).map((row) => {
        const { opened, ...turn } = decodeOpenedTurn(row);
        const saved = Option.getOrUndefined(decodeOpenedSubject(opened));
        return { ...turn, ...(saved ? { opened: saved } : null) };
      }),
    // Such a report is saved under the ID of its turn. Reports that came with something else are
    // saved under their own. A report with several answers is left out: each is a message of its
    // own, and the last one alone must not stand for all of them.
    subagentReports: (sourceSessionId: string): readonly SavedReport[] =>
      all(
        `SELECT m.turn_id AS turnId, m.agent, m.agent_title AS agentTitle, m.text
         FROM sources s JOIN agent_messages m
           ON m.chat_id = s.chat_id AND m.turn_id IS NOT NULL AND m.source_session_id = s.session_id
         WHERE s.session_id = ? AND m.direction = 'received' AND m.key = m.turn_id
           AND m.agent LIKE 'cake://subagent/%'
           AND NOT EXISTS (SELECT 1 FROM agent_messages other WHERE other.chat_id = m.chat_id
             AND other.turn_id = m.turn_id AND other.key LIKE m.turn_id || ':%')`,
        sourceSessionId,
      ).map((row) => decodeSavedReport(row)),
    file: (scope: ChatScope, turnIds: readonly string[], target: ChatSubjectTarget) =>
      transaction(() => {
        const id = resolveTarget(scope.chatId, target);
        const { changes } = db
          .prepare(
            `UPDATE messages SET subject_id = ? WHERE chat_id = ? AND side_chat_id IS ?
               AND turn_id IN (SELECT value FROM json_each(?))`,
          )
          .run(id, ...inScope(scope), JSON.stringify(turnIds));
        if (!changes) throw new Error("There is no such message in this chat");
        db.prepare(
          `UPDATE turn_subjects SET subject_id = ? WHERE chat_id = ?
             AND turn_id IN (SELECT value FROM json_each(?))`,
        ).run(id, scope.chatId, JSON.stringify(turnIds));
        moveFollowers(scope, turnIds, id);
        dropEmptyTopics();
        return requireSubject(id, scope.sideChatId);
      }),
    // Drafts can outlive the family-update receipt. Resolve only inside the
    // owning project, and never let an alias shadow a newly present topic.
    convertedTopic(chatId: string, topicId: string) {
      const row = db
        .prepare(`SELECT target FROM converted_topics JOIN subjects ON id=target
        WHERE topic=? AND chat_id=? AND NOT EXISTS(SELECT 1 FROM subjects WHERE id=topic)`)
        .get(topicId, chatId);
      return row ? String(row.target) : undefined;
    },
    pendingTopicMoves: () =>
      all("SELECT topic,chat,todo FROM pending_topic_moves").map((row) => ({
        chatId: String(row.chat),
        topicId: String(row.topic),
        todoId: String(row.todo),
      })),
    acknowledgeTopicMove(topicId: string) {
      db.prepare("DELETE FROM pending_topic_moves WHERE topic=?").run(topicId);
    },
    moveTopic: (topicId: string, target: ChatSubjectTarget) =>
      transaction(() => {
        if (!isChatTopicId(topicId)) throw new Error("Only a topic can be moved");
        const topic = requireSubject(topicId);
        const id = resolveTarget(topic.chatId, target);
        // Commit the instruction with the move, before the old topic disappears.
        if (target._tag === "Todo" && isProjectChatSessionId(topic.chatId)) {
          if (target.chatId !== topic.chatId || id !== target.id)
            throw new Error("To-do outside this project or retired");
          db.prepare("INSERT OR REPLACE INTO converted_topics VALUES(?,?)").run(topicId, id);
          db.prepare("INSERT INTO pending_topic_moves VALUES(?,?,?)").run(
            topicId,
            topic.chatId,
            id,
          );
        }
        if (id !== topicId) project.moveLinks(topicId, id);
        for (const table of ["messages", "agent_messages", "turn_subjects"])
          db.prepare(`UPDATE ${table} SET subject_id = ? WHERE subject_id = ?`).run(id, topicId);
        dropEmptyTopics();
        return requireSubject(id);
      }),
    renameTopic(topicId: string, title: string) {
      const next = title.trim().slice(0, CHAT_TOPIC_TITLE_MAX);
      if (!next) throw new Error("A topic needs a title");
      const { changes } = db
        .prepare("UPDATE subjects SET title = ? WHERE id = ? AND kind = 'topic'")
        .run(next, topicId);
      if (!changes) throw new Error(`Unknown topic ${topicId}`);
    },
    /** The chats with messages under a subject. */
    subjectChats: (id: string): readonly string[] =>
      all("SELECT DISTINCT chat_id AS chatId FROM messages WHERE subject_id = ?", id).map((row) =>
        String(row.chatId),
      ),
    interruptedSubject(chatId: string, subjectId: string, since: number) {
      if (currentId({ chatId }) === subjectId) return undefined;
      // A worker's update, a side chat and another project's messages cannot renew the window.
      const row = db
        .prepare(`SELECT m.created_at AS at, s.title FROM messages m
        JOIN subjects s ON s.id = m.subject_id
        WHERE s.id = ? AND s.chat_id = ? AND m.chat_id = ? AND m.side_chat_id IS NULL
          AND m.merged_at IS NULL AND m.created_at > ?
          AND (m.role = 'user' OR EXISTS (SELECT 1 FROM turn_subjects t
            WHERE t.chat_id = m.chat_id AND t.turn_id = m.turn_id AND t.opened = 1))
        ORDER BY m.created_at DESC, m.id DESC LIMIT 1`)
        .get(subjectId, chatId, chatId, since);
      return row && { at: Number(row.at), ...(row.title ? { title: String(row.title) } : null) };
    },
    discussionSubjects(chatId: string, ids: readonly string[]) {
      const existing =
        ids.length === 0
          ? []
          : all(
              "SELECT id FROM subjects WHERE chat_id = ? AND id IN (SELECT value FROM json_each(?))",
              chatId,
              JSON.stringify(ids),
            );
      return {
        current: currentId({ chatId }),
        existing: new Set(existing.map((row) => String(row.id))),
      };
    },
    currentSubject(scope: ChatScope) {
      const id = currentId(scope);
      return id === undefined ? undefined : requireSubject(id, scope.sideChatId);
    },
    subjects,
    recentSubjects: (scope: ChatScope, limit: number) =>
      all(
        `SELECT ${subjectColumns} FROM ${joined} WHERE ${inMemory}
         GROUP BY s.id ORDER BY ${newestFirst} LIMIT ?`,
        ...memoryOf(scope),
        limit,
      ).map((row) => decodeSubject(row)),
    subjectsDiscussed: (scope: ChatScope, { from, to }: Period) =>
      all(
        `SELECT ${subjectColumns} FROM ${joined}
         WHERE ${inMemory} AND m.created_at >= ? AND m.created_at < ?
         GROUP BY s.id ORDER BY max(m.created_at) DESC, max(m.id) DESC`,
        ...memoryOf(scope),
        from,
        to,
      ).map((row) => decodeSubject(row)),
    search({
      scope,
      query,
      role,
      subjectId,
      period,
      excerptWords = EXCERPT_WORDS,
      limit,
    }: Parameters<ChatMemoryStorage["Service"]["search"]>[0]): readonly ChatMemoryMatch[] {
      const { expression } = textSearch(query);
      if (!expression) return [];
      return all(
        `SELECT ${messageColumns}, snippet(message_text, 0, '', '', '…', ?) AS excerpt
         FROM message_text JOIN messages m ON m.id = message_text.rowid
           JOIN subjects s ON s.id = m.subject_id
         WHERE message_text MATCH ? AND ${inMemory} AND (? IS NULL OR m.role = ?)
           AND (? IS NULL OR ${belongsTo("m")}) AND m.created_at >= ? AND m.created_at < ?
         ORDER BY bm25(message_text), m.created_at DESC LIMIT ?`,
        excerptWords,
        expression,
        ...memoryOf(scope),
        role ?? null,
        role ?? null,
        subjectId ?? null,
        subjectId ?? null,
        subjectId ?? null,
        period?.from ?? 0,
        period?.to ?? Number.MAX_SAFE_INTEGER,
        limit,
      ).map(({ excerpt, ...row }) => ({
        message: decodeMessage(subjectId ? { ...row, subjectId } : row),
        excerpt: String(excerpt).replaceAll(divider, "\n").replaceAll(originalDivider, "\n").trim(),
      }));
    },
    subjectMessages({
      chatId,
      subjectId,
      sideChatId,
      before,
      limit,
      maxTextChars,
    }: Parameters<ChatMemoryStorage["Service"]["subjectMessages"]>[0]): ChatMessagePage {
      const [at, id] = before === undefined ? [Number.MAX_SAFE_INTEGER, 0] : readCursor(before);
      const rows = all(
        `SELECT ${maxTextChars === undefined ? messageColumns : dialogueColumns("substr(m.text,1,?)")} FROM messages m
         WHERE m.id IN (SELECT m.id FROM messages m
         WHERE ${visible} AND ${belongsTo("m")} AND (? IS NULL OR EXISTS(SELECT 1 FROM subjects WHERE id=? AND chat_id=?)) AND (m.created_at, m.id) < (?, ?)
         ORDER BY m.created_at DESC, m.id DESC LIMIT ?)
         ORDER BY m.created_at DESC, m.id DESC`,
        ...(maxTextChars === undefined ? [] : [maxTextChars]),
        sideChatId ?? null,
        subjectId,
        subjectId,
        chatId ?? null,
        subjectId,
        chatId ?? null,
        at,
        id,
        limit + 1,
      );
      const page = rows.slice(0, limit);
      const messages = page.map((row) => decodeMessage(row)).reverse();
      const oldest = page.at(-1);
      return {
        messages,
        ...(rows.length > limit && oldest
          ? { before: `${String(oldest.createdAt)}-${String(oldest.id)}` }
          : null),
      };
    },
    latestMessages: ({
      scope,
      role,
      exceptTurnIds,
      limit,
    }: Parameters<ChatMemoryStorage["Service"]["latestMessages"]>[0]): readonly ChatMessage[] =>
      all(
        `SELECT ${messageColumns} FROM messages m
         WHERE m.chat_id = ? AND m.side_chat_id IS ? AND m.merged_at IS NULL
           AND (? IS NULL OR m.role = ?)
           AND (m.turn_id IS NULL OR m.turn_id NOT IN (SELECT value FROM json_each(?)))
         ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
        ...inScope(scope),
        role ?? null,
        role ?? null,
        JSON.stringify(exceptTurnIds),
        limit,
      ).map((row) => decodeMessage(row)),
    searchAgentMessages({
      scope,
      query,
      subjectId,
      period,
      excerptWords = EXCERPT_WORDS,
      limit,
    }: Parameters<
      ChatMemoryStorage["Service"]["searchAgentMessages"]
    >[0]): readonly AgentMessageMatch[] {
      const { expression } = textSearch(query);
      if (!expression) return [];
      return all(
        `SELECT ${agentMessageColumns},
           snippet(agent_message_text, 0, '', '', '…', ?) AS excerpt
         FROM agent_message_text JOIN agent_messages m ON m.id = agent_message_text.rowid
           JOIN subjects s ON s.id = m.subject_id
         WHERE agent_message_text MATCH ? AND ${inMemory} AND (? IS NULL OR ${belongsTo("a")})
           AND m.created_at >= ? AND m.created_at < ?
         ORDER BY bm25(agent_message_text), m.created_at DESC LIMIT ?`,
        excerptWords,
        expression,
        ...memoryOf(scope),
        subjectId ?? null,
        subjectId ?? null,
        subjectId ?? null,
        period?.from ?? 0,
        period?.to ?? Number.MAX_SAFE_INTEGER,
        limit,
      ).map(({ excerpt, ...row }) => ({
        message: decodeAgentMessage(subjectId ? { ...row, subjectId } : row),
        excerpt: String(excerpt),
      }));
    },
    subjectRecords({
      projectChatId,
      sessionId,
      roles = memoryRoles,
      subjectId,
      sideChatId,
      before,
      limit,
    }: Parameters<ChatMemoryStorage["Service"]["subjectRecords"]>[0]): ChatRecordPage {
      const cursor =
        before === undefined ? [Number.MAX_SAFE_INTEGER, 0, 0] : readRecordCursor(before);
      const place = (agent: 0 | 1) =>
        `SELECT m.created_at AS at, ${agent} AS agent, m.id FROM ${agent ? "agent_messages" : "messages"} m
         WHERE ${visible} AND ${belongsTo(agent ? "a" : "m")} AND ${projectFilter}
           AND (? IS NULL OR m.chat_id=? OR ${agent ? "m.agent" : "NULL"} IN (?,?))
           AND ${agent ? "'agent'" : "m.role"} IN (SELECT value FROM json_each(?))`;
      const wanted = [
        sideChatId ?? null,
        subjectId,
        subjectId,
        projectChatId ?? null,
        projectChatId ?? null,
        sessionId ?? null,
        sessionId ?? null,
        sessionId ?? null,
        sessionId ? sessionLink(sessionId) : null,
        JSON.stringify(roles),
      ];
      const rows = all(
        `SELECT * FROM (${place(0)} UNION ALL ${place(1)}) WHERE (at, agent, id) < (?, ?, ?)
         ORDER BY at DESC, agent DESC, id DESC LIMIT ?`,
        ...wanted,
        ...wanted,
        ...cursor,
        limit + 1,
      );
      const page = rows.slice(0, limit);
      const oldest = page.at(-1);
      const records = page.toReversed().map(({ agent, id }) => {
        const [row = {}] = agent
          ? all(`SELECT ${agentMessageColumns} FROM agent_messages m WHERE m.id = ?`, Number(id))
          : all(`SELECT ${messageColumns} FROM messages m WHERE m.id = ?`, Number(id));
        return agent
          ? ({ _tag: "Agent", message: decodeAgentMessage(row) } as const)
          : ({ _tag: "Dialogue", message: decodeMessage(row) } as const);
      });
      return {
        records,
        ...(rows.length > limit && oldest
          ? { before: [oldest.at, oldest.agent, oldest.id].join("-") }
          : null),
      };
    },
    agentMessage: (id: number, sideChatId?: string, projectChatId?: string) =>
      all(
        `SELECT ${agentMessageColumns} FROM agent_messages m WHERE m.id = ? AND ${visible} AND ${projectFilter}`,
        id,
        sideChatId ?? null,
        projectChatId ?? null,
        projectChatId ?? null,
      ).map((row) => decodeAgentMessage(row))[0],
    dialogueMessage: (id: number, sideChatId?: string, projectChatId?: string) =>
      all(
        `SELECT ${messageColumns} FROM messages m WHERE m.id = ? AND ${visible} AND ${projectFilter}
         UNION ALL SELECT d.id,e.key,e.chat_id,m.side_chat_id,'assistant',m.text,d.created_at,d.turn_id,
          e.chat_id,p.title,e.key,d.interim,m.subject_id
         FROM dialogue_aliases d JOIN agent_messages m ON m.id=d.agent_id
         JOIN erased_records e ON e.kind='messages' AND e.id=d.id JOIN project_sources p ON p.session_id=e.chat_id
         WHERE d.id=? AND ${visible} AND ${projectFilter}`,
        id,
        sideChatId ?? null,
        projectChatId ?? null,
        projectChatId ?? null,
        id,
        sideChatId ?? null,
        projectChatId ?? null,
        projectChatId ?? null,
      ).map((row) => decodeMessage(row))[0],
    subjectIds: (scope: ChatScope): readonly string[] =>
      all(
        `SELECT s.id FROM ${filed} WHERE ${inMemory}
         UNION SELECT s.id FROM agent_messages m JOIN subjects s ON s.id = m.subject_id
         WHERE ${inMemory}`,
        ...memoryOf(scope),
        ...memoryOf(scope),
      ).map(({ id }) => String(id)),
    sentMessage: (ref: string, sideChatId?: string) =>
      all(
        `SELECT ${agentMessageColumns} FROM agent_messages m
         WHERE m.ref = ? AND m.direction = 'sent' AND ${visible} LIMIT 1`,
        ref,
        sideChatId ?? null,
      ).map((row) => decodeAgentMessage(row))[0],
    agentTitle(chatId: string, agent: string) {
      const row = db
        .prepare(
          `SELECT agent_title AS title FROM agent_messages WHERE chat_id = ? AND agent = ?
           ORDER BY id DESC LIMIT 1`,
        )
        .get(chatId, agent);
      return row ? String(row.title) : undefined;
    },
    undiscussedSubjects: (ids: readonly string[], sideChatId?: string) =>
      all(
        `SELECT ${subjectColumns} FROM agent_messages m JOIN subjects s ON s.id = m.subject_id
         WHERE ${visible} AND s.id IN (SELECT value FROM json_each(?))
           AND NOT EXISTS (SELECT 1 FROM messages d WHERE d.subject_id = s.id
             AND (d.side_chat_id IS NULL OR d.side_chat_id = ?))
         GROUP BY s.id`,
        sideChatId ?? null,
        JSON.stringify(ids),
        sideChatId ?? null,
      ).map((row) => decodeSubject(row)),
    replies: (chatId: string, turnIds: readonly string[], sideChatId?: string) =>
      all(
        `SELECT ${messageColumns} FROM messages m WHERE m.id IN (
           SELECT max(id) FROM messages WHERE chat_id = ? AND side_chat_id IS ? AND role = 'assistant'
             AND interim IS NULL AND turn_id IN (SELECT value FROM json_each(?))
           GROUP BY turn_id)`,
        chatId,
        sideChatId ?? null,
        JSON.stringify(turnIds),
      ).map((row) => decodeMessage(row)),
    message: (chatId: string, messageId: string) =>
      all(
        `SELECT ${messageColumns} FROM messages m WHERE m.chat_id = ?
           AND (m.message_id = ? OR (m.turn_id = ? AND m.role = 'user'))
         ORDER BY m.message_id IS ? DESC, m.id DESC LIMIT 1`,
        chatId,
        messageId,
        messageId,
        messageId,
      ).map((row) => decodeMessage(row))[0],
    userMessages: (scope: ChatScope, turnIds: readonly string[]) =>
      all(
        `SELECT ${messageColumns} FROM messages m WHERE m.chat_id = ? AND m.side_chat_id IS ?
           AND m.role = 'user' AND m.turn_id IN (SELECT value FROM json_each(?))
         ORDER BY m.created_at, m.id`,
        ...inScope(scope),
        JSON.stringify(turnIds),
      ).map((row) => decodeMessage(row)),
    turns: (scope: ChatScope, turnIds: readonly string[]): readonly string[] =>
      all(
        `SELECT DISTINCT turn_id AS turnId FROM messages WHERE chat_id = ? AND side_chat_id IS ?
           AND turn_id IN (SELECT value FROM json_each(?))`,
        ...inScope(scope),
        JSON.stringify(turnIds),
      ).map(({ turnId }) => String(turnId)),
    sourceMessages: (sessionId: string) =>
      all(
        `SELECT ${messageColumns} FROM messages m WHERE m.source_session_id = ?
         ORDER BY m.created_at, m.id`,
        sessionId,
      ).map((row) => decodeMessage(row)),
    textsContaining: (text: string) =>
      all(
        `SELECT text FROM messages WHERE instr(text, ?1)
         UNION ALL SELECT text FROM agent_messages WHERE instr(text, ?1)`,
        text,
      ).map(({ text }) => String(text)),
    placements: (scope: ChatScope): readonly ChatPlacement[] =>
      all(
        `SELECT m.message_id AS messageId, m.source_session_id AS sourceSessionId,
           s.id, s.kind, s.title
         FROM ${joined} JOIN sources o ON o.session_id = m.source_session_id
         WHERE o.chat_id = ? AND o.side_chat_id IS ? AND m.message_id IS NOT NULL
         ORDER BY o.started_at, o.session_id, m.created_at, m.id`,
        ...inScope(scope),
      ).map((row) => {
        const { messageId, sourceSessionId, ...subject } = decodePlacement(row);
        return { messageId, sourceSessionId, subject };
      }),
    activity(scope: ChatScope): ChatActivity | undefined {
      const row = db
        .prepare(
          `SELECT count(*) AS messageCount, min(created_at) AS firstMessageAt,
             max(created_at) AS lastMessageAt
           FROM messages WHERE chat_id = ? AND side_chat_id IS ?`,
        )
        .get(...inScope(scope));
      return row?.messageCount ? decodeActivity(row) : undefined;
    },
    sideChatMessages: (scope: SideChatScope) =>
      all(
        `SELECT ${messageColumns} FROM messages m WHERE m.chat_id = ? AND m.side_chat_id = ?
         ORDER BY m.created_at, m.id`,
        ...inScope(scope),
      ).map((row) => decodeMessage(row)),
    mergeSideChat: ({ chatId, sideChatId }: SideChatScope, mergedAt: number, note?: ChatNoteSave) =>
      transaction(() => {
        if (note) insertNote(note);
        const ids = all(
          "SELECT DISTINCT subject_id AS id FROM messages WHERE chat_id = ? AND side_chat_id = ?",
          chatId,
          sideChatId,
        ).map((row) => String(row.id));
        db.prepare(
          "UPDATE messages SET side_chat_id = NULL, merged_at = ? WHERE chat_id = ? AND side_chat_id = ?",
        ).run(mergedAt, chatId, sideChatId);
        db.prepare(
          "UPDATE agent_messages SET side_chat_id = NULL WHERE chat_id = ? AND side_chat_id = ?",
        ).run(chatId, sideChatId);
        return subjects(ids);
      }),
    addSideChatTodo(scope: SideChatScope, todoId: string) {
      db.prepare(
        "INSERT INTO side_chat_todos(chat_id, side_chat_id, todo_id) VALUES (?, ?, ?) ON CONFLICT(todo_id) DO NOTHING",
      ).run(...inScope(scope), todoId);
    },
    sideChatTodos: (scope: SideChatScope) =>
      all(
        "SELECT todo_id AS id FROM side_chat_todos WHERE chat_id = ? AND side_chat_id = ? AND NOT reported ORDER BY id",
        ...inScope(scope),
      ).map((row) => String(row.id)),
    addNote: (note: ChatNoteSave) => transaction(() => insertNote(note)),
    notes: (chatId: string) =>
      all(`SELECT ${noteColumns} FROM notes WHERE chat_id = ? ORDER BY created_at, id`, chatId).map(
        (row) => decodeNote(row),
      ),
    pendingNotes: (chatId: string) =>
      all(
        `SELECT ${noteColumns} FROM notes WHERE chat_id = ? AND turn_id IS NULL ORDER BY created_at, id`,
        chatId,
      ).map((row) => decodeNote(row)),
    notesCarried(chatId: string, keys: readonly string[], turnId: string) {
      db.prepare(
        `UPDATE notes SET turn_id = ? WHERE chat_id = ? AND turn_id IS NULL
           AND key IN (SELECT value FROM json_each(?))`,
      ).run(turnId, chatId, JSON.stringify(keys));
    },
  };
}

const failure = (operation: string) => (cause: unknown) =>
  new ChatMemoryError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** Each query is a process with its own SQLite heap. More of them have to wait. */
const QUERIES_AT_ONCE = 2;

export const makeChatMemoryStorageLive = (
  stateDirectory: string,
  /** Runs queries: the program that runs Cake, as Node. */
  { node = process.execPath }: { readonly node?: string } = {},
) =>
  Layer.effect(
    ChatMemoryStorage,
    Effect.gen(function* () {
      // A database that can't be opened must not stop Cake from starting. Every operation says why.
      const opened = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
            return openDatabase(join(stateDirectory, CHAT_MEMORY_DATABASE));
          },
          catch: failure("open"),
        }).pipe(
          Effect.tapError((error) => Effect.logError("Chat memory is unavailable", error)),
          Effect.result,
        ),
        (result) =>
          Effect.sync(() => {
            if (result._tag === "Success") result.success.close();
          }),
      );
      type Operations = ReturnType<typeof makeOperations>;
      const operations = opened._tag === "Success" ? makeOperations(opened.success) : undefined;
      const run =
        <Name extends keyof Operations>(name: Name) =>
        (...input: Parameters<Operations[Name]>) =>
          operations
            ? Effect.try({
                // SAFETY: the parameters are those of this very operation.
                try: () =>
                  (operations[name] as (...values: typeof input) => ReturnType<Operations[Name]>)(
                    ...input,
                  ),
                catch: failure(name),
              }).pipe(Effect.withSpan(`ChatMemoryStorage.${name}`))
            : Effect.fail(
                opened._tag === "Failure" ? opened.failure : failure(name)("Unavailable"),
              );
      const discussed = yield* SubscriptionRef.make<ReadonlySet<string>>(new Set());
      const readDiscussed = Effect.suspend(() => run("discussedTodos")()).pipe(
        Effect.flatMap((ids) =>
          Effect.flatMap(SubscriptionRef.get(discussed), (told) =>
            ids === told ? Effect.void : SubscriptionRef.set(discussed, ids),
          ),
        ),
      );
      /** A write is saved, whether or not its effect on `discussedTodos` can be read. */
      const effect =
        <Name extends keyof Operations>(name: Name) =>
        (...input: Parameters<Operations[Name]>) =>
          Effect.tap(run(name)(...input), () =>
            operations?.discussedTodosChanged()
              ? readDiscussed.pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("Could not update which to-dos have messages", error),
                  ),
                )
              : Effect.void,
          );
      const queries = yield* Semaphore.make(QUERIES_AT_ONCE);
      const changed = yield* PubSub.unbounded<string>();
      /** Reports the chats whose transcript the write can have changed. */
      const writing = <A>(write: Result<A>, chatIds: (result: A) => readonly string[]) =>
        Effect.tap(write, (result) =>
          Effect.sync(() => {
            for (const chatId of new Set(chatIds(result))) PubSub.publishUnsafe(changed, chatId);
          }),
        );
      const topicChats = (topicId: string) =>
        effect("subjectChats")(topicId).pipe(Effect.orElseSucceed((): readonly string[] => []));
      return ChatMemoryStorage.of({
        capture: effect("capture"),
        health: effect("health"),
        handoffRecords: effect("handoffRecords"),
        sessionTopicTitle: effect("sessionTopicTitle"),
        retiredSessionSubject: effect("retiredSessionSubject"),
        deleteTodo: Effect.fn("ChatMemoryStorage.deleteTodo")(
          (chatId, id, erase, title, delegated, deletedAt) =>
            Effect.flatMap(Clock.currentTimeMillis, (at) =>
              writing(
                effect("deleteTodo")(chatId, id, erase, title, deletedAt ?? at, delegated),
                () => [chatId],
              ),
            ),
        ),
        link: effect("link"),
        related: effect("related"),
        outline: effect("outline"),
        latestTurn: effect("latestTurn"),
        startSource: effect("startSource"),
        sources: effect("sources"),
        source: effect("source"),
        sourceIds: effect("sourceIds"),
        sourceSetup: effect("sourceSetup"),
        saveGuidance: effect("saveGuidance"),
        saveContinues: effect("saveContinues"),
        chooseConfiguration: effect("chooseConfiguration"),
        chosenConfiguration: effect("chosenConfiguration"),
        toldOpen: effect("toldOpen"),
        saveToldOpen: effect("saveToldOpen"),
        ephemeralInstructions: effect("ephemeralInstructions"),
        changeEphemeralInstructions: (scope, change) =>
          writing(effect("changeEphemeralInstructions")(scope, change), () => [scope.chatId]),
        changes: (chatId) =>
          Stream.unwrap(
            PubSub.subscribe(changed).pipe(
              Effect.map((subscription) =>
                Stream.concat(
                  Stream.succeed(undefined),
                  Stream.fromSubscription(subscription).pipe(
                    Stream.filter((id) => chatId === undefined || id === chatId),
                    Stream.map(() => undefined),
                  ),
                ),
              ),
            ),
          ).pipe(Stream.buffer({ capacity: 1, strategy: "sliding" })),
        discussedTodos: () =>
          Stream.unwrap(Effect.as(readDiscussed, SubscriptionRef.changes(discussed))),
        forget: (chatId, keys) => writing(effect("forget")(chatId, keys), () => [chatId]),
        save: (messages) =>
          writing(effect("save")(messages), () => messages.map(({ chatId }) => chatId)),
        importSource: (source, messages, configuration) =>
          writing(effect("importSource")(source, messages, configuration), () => [source.chatId]),
        placeTurn: (scope, turn, subject) =>
          writing(effect("placeTurn")(scope, turn, subject), () => [scope.chatId]),
        openedTurns: effect("openedTurns"),
        saveShownTurns: effect("saveShownTurns"),
        backgroundTurns: effect("backgroundTurns"),
        reportedAt: effect("reportedAt"),
        wasShown: effect("wasShown"),
        saveStartedWork: effect("saveStartedWork"),
        saveCurrentReports: effect("saveCurrentReports"),
        saveCapturedReports: effect("saveCapturedReports"),
        currentReporters: effect("currentReporters"),
        subagentReports: effect("subagentReports"),
        file: (scope, turnIds, subject) =>
          writing(effect("file")(scope, turnIds, subject), () => [scope.chatId]),
        convertedTopic: effect("convertedTopic"),
        pendingTopicMoves: effect("pendingTopicMoves"),
        acknowledgeTopicMove: effect("acknowledgeTopicMove"),
        // The topic is gone afterwards, so its chats are read first.
        moveTopic: (topicId, subject) =>
          Effect.flatMap(topicChats(topicId), (chatIds) =>
            writing(effect("moveTopic")(topicId, subject), () => chatIds),
          ),
        renameTopic: (topicId, title) =>
          Effect.flatMap(topicChats(topicId), (chatIds) =>
            writing(effect("renameTopic")(topicId, title), () => chatIds),
          ),
        interruptedSubject: effect("interruptedSubject"),
        discussionSubjects: effect("discussionSubjects"),
        currentSubject: effect("currentSubject"),
        subjects: effect("subjects"),
        recentSubjects: effect("recentSubjects"),
        subjectsDiscussed: effect("subjectsDiscussed"),
        search: effect("search"),
        subjectMessages: effect("subjectMessages"),
        latestMessages: effect("latestMessages"),
        saveAgentMessages: effect("saveAgentMessages"),
        subjectRecords: effect("subjectRecords"),
        searchAgentMessages: effect("searchAgentMessages"),
        agentMessage: effect("agentMessage"),
        dialogueMessage: effect("dialogueMessage"),
        subjectIds: effect("subjectIds"),
        query: Effect.fn("ChatMemoryStorage.query")((scope, request) =>
          opened._tag === "Failure"
            ? Effect.fail(opened.failure)
            : queries.withPermits(1)(
                runMemorySql(node, join(stateDirectory, CHAT_MEMORY_DATABASE), {
                  ...request,
                  rows: queryRows(scope, request.exceptTurnIds),
                }),
              ),
        ),
        sentMessage: effect("sentMessage"),
        agentTitle: effect("agentTitle"),
        undiscussedSubjects: effect("undiscussedSubjects"),
        replies: effect("replies"),
        message: effect("message"),
        userMessages: effect("userMessages"),
        turns: effect("turns"),
        sourceMessages: effect("sourceMessages"),
        textsContaining: effect("textsContaining"),
        placements: effect("placements"),
        activity: effect("activity"),
        sideChatMessages: effect("sideChatMessages"),
        mergeSideChat: (scope, mergedAt, note) =>
          writing(effect("mergeSideChat")(scope, mergedAt, note), () => [scope.chatId]),
        addSideChatTodo: effect("addSideChatTodo"),
        sideChatTodos: effect("sideChatTodos"),
        addNote: (note) => writing(effect("addNote")(note), () => [note.chatId]),
        notes: effect("notes"),
        pendingNotes: effect("pendingNotes"),
        notesCarried: effect("notesCarried"),
      });
    }),
  );
