import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { JsonValue, ToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Effect, Layer, type Schema } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  memorySideChatId,
} from "../../src/contracts/cake-chats/cake-chat-identity";
import type {
  ChatMessageSave,
  ChatSubjectTarget,
} from "../../src/contracts/cake-chats/chat-memory";
import type { InternalInput } from "../../src/contracts/conversations/internal-input";
import {
  appendForkDisplayProvenance,
  captureForkDisplayProvenance,
} from "../../src/services/pi/runtime/fork-display-provenance";
import {
  internalInputEntryType,
  isTopicHumanInput,
} from "../../src/services/pi/runtime/internal-input-projection";
import { projectConversationForkDisplay } from "../../src/services/pi/runtime/conversation-display-projection";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import {
  CHAT_MEMORY_DATABASE,
  ChatMemoryStorage,
  type ChatScope,
  makeChatMemoryStorageLive,
} from "../../src/services/storage/ChatMemoryStorage";
import {
  makeSessionBindingStorageLive,
  SessionBindingStorage,
} from "../../src/services/storage/SessionBindingStorage";
import { UNTITLED_TOPIC_TITLE } from "../../src/utils/topic-title";
import { fixtureAnswer } from "../fixtures/pi-model";

type PiMessage = Parameters<SessionManager["appendMessage"]>[0];
interface Subject {
  readonly todoId?: string;
  /** A new topic, or more of the one that has this title. */
  readonly topic?: string;
}
interface Entry extends Subject {
  readonly message: PiMessage;
  /** What Cake sent, for a message that is not the user's own. */
  readonly origin?: InternalInput;
}

export const asked = (text: string, timestamp: number, subject: Subject = {}): Entry => ({
  ...subject,
  message: { role: "user", content: text, timestamp },
});
export const replied = (text: string, timestamp: number): Entry => ({
  message: { ...fixtureAnswer(text), timestamp },
});

/**
 * Questions and answers in turn. Each question can name its subject: a to-do ID, a topic, or
 * `null` for no subject in particular. Without one it continues the last subject.
 */
export const dialogue = (
  texts: readonly string[],
  subjects: readonly (Subject | string | null | undefined)[] = [],
) =>
  texts.map((text, index) => {
    if (index % 2) return replied(text, index);
    const subject = subjects[index / 2];
    if (subject === null) return asked(text, index, { topic: UNTITLED_TOPIC_TITLE });
    return asked(text, index, typeof subject === "string" ? { todoId: subject } : subject);
  });

/** An assistant message that only calls a tool, and the tool's result. */
export const toolCalled = (
  id: string,
  name: string,
  input: ToolCall["arguments"],
  result: string,
  timestamp: number,
  { isError = false, details }: { readonly isError?: boolean; readonly details?: JsonValue } = {},
): Entry[] => [
  {
    message: {
      ...fixtureAnswer(""),
      content: [{ type: "toolCall", id, name, arguments: input }],
      stopReason: "toolUse",
      timestamp,
    },
  },
  {
    message: {
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      content: [{ type: "text", text: result }],
      ...(details === undefined ? null : { details }),
      isError,
      timestamp,
    },
  },
];

/** The report of a subagent, as Cake sends it to the chat that started the subagent. */
export const reported = (text: string, timestamp: number, details: Schema.Json): Entry => ({
  message: { role: "user", content: text, timestamp },
  origin: { _tag: "SubagentCompletion", details },
});

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const projectChatId = (project: string) => `project-chat:${hash(project)}`;

const words = ({ content }: { readonly content: unknown }) =>
  Array.isArray(content)
    ? content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n")
    : String(content);

interface Chat {
  /** Without a project it is global Cake Chat. */
  readonly project?: string;
  /** The home directory of the isolated app, if it is not this process's own. */
  readonly home?: string;
}
const chatPlace = (cakeHome: string, { project, home = homedir() }: Chat) => {
  const workingDirectory = project ?? home;
  const sessionDirectory = project
    ? join(cakeHome, "pi", "project-chats", hash(project))
    : join(cakeHome, "pi", "global-chat");
  return {
    chatId: project ? projectChatId(project) : CAKE_CHAT_SESSION_ID,
    workingDirectory,
    sessionDirectory,
    /** Pi keeps the files of each working directory apart. */
    directory: cakeWorkspaceSessionDirectory(workingDirectory, sessionDirectory),
  };
};

/** Reads or writes the chat memory of an app that is not running. */
export const withChatMemory = async <A, E>(
  cakeHome: string,
  use: (memory: ChatMemoryStorage["Service"]) => Effect.Effect<A, E>,
) => {
  const state = join(cakeHome, "state");
  await mkdir(state, { recursive: true });
  return Effect.runPromise(
    ChatMemoryStorage.pipe(
      Effect.flatMap(use),
      Effect.provide(makeChatMemoryStorageLive(state)),
      Effect.scoped,
    ),
  );
};

/**
 * Removes what was seeded for every permanent chat. A to-do belongs to one chat in memory, so a
 * fixture that moves its to-dos to another list starts without their old dialogue.
 */
export const clearPermanentChats = (cakeHome: string) =>
  Promise.all(
    [
      join(cakeHome, "pi", "project-chats"),
      join(cakeHome, "pi", "global-chat"),
      ...["", "-shm", "-wal"].map((end) => join(cakeHome, "state", CHAT_MEMORY_DATABASE + end)),
    ].map((path) => rm(path, { recursive: true, force: true })),
  );

const sessionFile = async (directory: string, sessionId: string) => {
  const name = (await readdir(directory)).find((file) => file.endsWith(`_${sessionId}.jsonl`));
  if (!name) throw new Error(`Missing the file of session ${sessionId}`);
  return join(directory, name);
};

/** Appends the messages to the session and its dialogue to chat memory. Returns the entry IDs. */
async function append(
  cakeHome: string,
  manager: SessionManager,
  scope: ChatScope,
  entries: readonly Entry[],
) {
  const { chatId } = scope;
  const sourceSessionId = manager.getSessionId();
  const topicId = (title: string) => `topic-${hash(`${chatId}\0${title}`).slice(0, 12)}`;
  const topic = (title: string): ChatMessageSave["subject"] => ({
    _tag: "NewTopic",
    id: topicId(title),
    title,
  });
  return withChatMemory(cakeHome, (memory) =>
    Effect.gen(function* () {
      const current = yield* memory.currentSubject(scope);
      let subject: ChatMessageSave["subject"] = !current
        ? topic(UNTITLED_TOPIC_TITLE)
        : current.kind === "todo"
          ? { _tag: "Todo", id: current.id, chatId }
          : { _tag: "Topic", id: current.id };
      let turnId = randomUUID();
      const saves: ChatMessageSave[] = [];
      const ids = entries.map(({ message, origin, ...next }) => {
        if (origin)
          manager.appendCustomEntry(internalInputEntryType, {
            timestamp: message.timestamp,
            origin,
          });
        const messageId = manager.appendMessage(message);
        if (message.role !== "user" && message.role !== "assistant") return messageId;
        const text = words(message);
        if (message.role === "user") {
          turnId = randomUUID();
          if (next.todoId) subject = { _tag: "Todo", id: next.todoId, chatId };
          else if (next.topic) subject = topic(next.topic);
          if (!isTopicHumanInput(text, origin)) return messageId;
        }
        if (text)
          saves.push({
            ...scope,
            key: message.role === "user" ? turnId : `${sourceSessionId}:${messageId}`,
            role: message.role,
            text,
            createdAt: message.timestamp,
            turnId,
            sourceSessionId,
            messageId,
            subject,
          });
        return messageId;
      });
      yield* memory.save(saves);
      const file = manager.getSessionFile();
      // Pi creates the file with the first answer; a fixture may have none.
      if (file && !existsSync(file))
        yield* Effect.promise(() =>
          writeFile(
            file,
            [manager.getHeader(), ...manager.getEntries()]
              .map((entry) => `${JSON.stringify(entry)}\n`)
              .join(""),
          ),
        );
      return ids;
    }),
  );
}

/**
 * Gives a permanent chat finished messages, as if Cake had run them: in the session it runs on,
 * and as dialogue in chat memory. A second call continues the same chat, in the same session unless
 * `rollover` starts its next one. Returns the entry IDs, which are also the message IDs, in the
 * given order.
 */
export async function seedPermanentChat(
  cakeHome: string,
  entries: readonly Entry[],
  { rollover = false, ...chat }: Chat & { readonly rollover?: boolean } = {},
) {
  const { chatId, workingDirectory, directory } = chatPlace(cakeHome, chat);
  const source = rollover
    ? undefined
    : (await withChatMemory(cakeHome, (memory) => memory.sources({ chatId }))).at(-1);
  const manager = source
    ? SessionManager.open(
        await sessionFile(directory, source.sessionId),
        directory,
        workingDirectory,
      )
    : SessionManager.create(workingDirectory, directory);
  const sessionId = manager.getSessionId();
  if (!source)
    await withChatMemory(cakeHome, (memory) =>
      memory.startSource({
        chatId,
        sessionId,
        integration: "pi",
        startedAt: entries[0]?.message.timestamp ?? 0,
        reason: rollover ? "context-limit" : "first",
      }),
    );
  return {
    chatId,
    sessionId,
    file: manager.getSessionFile()!,
    ids: await append(cakeHome, manager, { chatId }, entries),
  };
}

/** Opens a side chat at a message of a seeded chat, with its record in the parent's list. */
export async function seedPermanentSideChat(
  cakeHome: string,
  {
    at,
    recordId = randomUUID(),
    title,
    entries = [],
    record,
    ...chat
  }: Chat & {
    /** The entry ID of the parent's message. */
    readonly at: string;
    readonly recordId?: string;
    readonly title: string;
    readonly entries?: readonly Entry[];
    /** Fields of the saved record that differ from an ordinary open side chat. */
    readonly record?: object;
  },
) {
  const { chatId, workingDirectory, sessionDirectory, directory } = chatPlace(cakeHome, chat);
  const parent = (await withChatMemory(cakeHome, (memory) => memory.sources({ chatId }))).at(-1);
  if (!parent) throw new Error("Seed the parent chat first");
  const manager = SessionManager.open(
    await sessionFile(directory, parent.sessionId),
    directory,
    workingDirectory,
  );
  const provenance = captureForkDisplayProvenance(projectConversationForkDisplay(manager, at));
  manager.createBranchedSession(at);
  appendForkDisplayProvenance(manager, provenance);
  const sessionId = manager.getSessionId();
  const sideChatId = memorySideChatId(chatId);
  await withChatMemory(cakeHome, (memory) =>
    memory.startSource({
      chatId,
      sideChatId,
      sessionId,
      integration: "pi",
      startedAt: entries[0]?.message.timestamp ?? 0,
      reason: "fork",
    }),
  );
  await Effect.runPromise(
    SessionBindingStorage.pipe(
      Effect.flatMap((bindings) =>
        bindings.bind({
          sessionId,
          integration: "pi",
          nativeRef: sessionId,
          workingDirectory,
          sessionDirectory,
          createdAt: 0,
          fork: { readOnly: false, instructions: "", through: `entry-${at}-text` },
        }),
      ),
      Effect.provide(
        makeSessionBindingStorageLive(join(cakeHome, "state")).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    ),
  );
  const ids = await append(cakeHome, manager, { chatId, sideChatId }, entries);
  const records = join(cakeHome, "state", "reviews", hash(workingDirectory), hash(chatId));
  await mkdir(records, { recursive: true });
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(records, `${hash(recordId)}.json`),
    JSON.stringify({
      id: recordId,
      title,
      workspacePath: workingDirectory,
      sessionId: chatId,
      agentSessionId: sideChatId,
      anchor: {
        path: `session:${chatId}/message/${at}`,
        view: "message",
        messageId: at,
        entryId: at,
        start: { diffLine: 0 },
        end: { diffLine: 0 },
        selectedText: "",
        contextBefore: "",
        contextAfter: "",
        diff: "",
      },
      pendingComments: [],
      status: "open",
      createdAt: timestamp,
      updatedAt: timestamp,
      ...record,
    }),
  );
  return { sideChatId, sessionId, ids };
}
