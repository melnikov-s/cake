import { Effect, Option, Schema } from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { ChatMessage, ChatNote, ChatSource } from "../../contracts/cake-chats/chat-memory";
import {
  messageReference,
  MessageListInput,
  type MessageReadInput,
} from "../../contracts/conversations/message-reference";
import type { SessionInspectionQuery } from "../../contracts/conversations/session-query-data";
import type { IntegrationMessage } from "../../integration-sdk";
import type { CakeSessionHandle } from "../../services/integrations/CakeSessionRuntimes";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { readColdPage } from "../../services/integrations/history";
import {
  listMessages,
  readMessage,
  readOriginal,
} from "../../services/integrations/history-sources";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { chatNotePart } from "./chatForks";
import { compactionNotice } from "./chatSessionPolicy";

/** A permanent chat, and where the sessions it runs on keep their files. */
export interface PermanentChat {
  readonly address: string;
  readonly scope: ChatScope;
  readonly workingDirectory: string;
  readonly sessionDirectory: string;
}

/** Its dialogue came from Pi Durable, so there is no session to open. */
const imported = ({ integration }: ChatSource) => integration === "pi-durable";
const rowsPerPage = 200;

const savedRow = (message: ChatMessage): UiPart => ({
  kind: "text",
  id: `saved:${message.key}`,
  role: message.role,
  text: message.text,
  status: "complete",
  requestedAt: message.createdAt,
  ...(message.messageId ? { entryId: message.messageId } : null),
  ...(message.role === "assistant" && message.turnId
    ? { responseToTurnIds: [message.turnId] }
    : null),
});

/** Queued rows belong to the chat's own queue. A request that only continues is shown once. */
export function sourceRows(parts: readonly UiPart[], continues: boolean) {
  const rows = parts.filter((part) => !(part.kind === "text" && part.queuedInput));
  const request = continues
    ? rows.findIndex((part) => part.kind === "text" && part.role === "user")
    : -1;
  return rows.slice(request + 1);
}

/** Where a chat's notes go among the rows of one of its sessions. */
export interface Timeline {
  readonly notes: readonly ChatNote[];
  /** When each saved message was sent. An integration does not always say. */
  readonly sentAt: ReadonlyMap<string, number>;
}
export const noTimeline: Timeline = { notes: [], sentAt: new Map() };
export const timeline = Effect.fn("ChatTranscript.timeline")(function* (
  { scope }: PermanentChat,
  sessionId: string,
) {
  // Notes tell the main chat about its side chats, so a side chat has none.
  if (scope.sideChatId) return noTimeline;
  const memory = yield* ChatMemoryStorage;
  const messages = yield* memory.sourceMessages(sessionId);
  return {
    notes: yield* memory.notes(scope.chatId),
    sentAt: new Map(
      messages.flatMap(({ messageId, createdAt }) => (messageId ? [[messageId, createdAt]] : [])),
    ),
  } satisfies Timeline;
});

const rowTime = (row: UiPart, { sentAt }: Timeline) =>
  row.kind === "text"
    ? ((row.entryId === undefined ? undefined : sentAt.get(row.entryId)) ?? row.requestedAt)
    : undefined;
export const firstTime = (rows: readonly UiPart[], times: Timeline) =>
  rows.map((row) => rowTime(row, times)).find((at) => at !== undefined);

/** Puts a chat's notes between the rows of one page, which covers the time between two others. */
export function withNotes(
  rows: readonly UiPart[],
  times: Timeline,
  from: number,
  until = Infinity,
) {
  let waiting = times.notes.filter(({ createdAt }) => createdAt >= from && createdAt < until);
  const result: UiPart[] = [];
  for (const row of rows) {
    const at = rowTime(row, times);
    if (at !== undefined && waiting.length) {
      result.push(...waiting.filter(({ createdAt }) => createdAt < at).map(chatNotePart));
      waiting = waiting.filter(({ createdAt }) => createdAt >= at);
    }
    result.push(row);
  }
  return [...result, ...waiting.map(chatNotePart)];
}

/** `before` counts rows; `native` is the source's own cursor; `until` is when the next page starts. */
const Cursor = Schema.fromJsonString(
  Schema.Struct({
    source: Schema.String,
    before: Schema.optionalKey(Schema.Int),
    native: Schema.optionalKey(Schema.String),
    until: Schema.optionalKey(Schema.Number),
  }),
);
export const historyCursor = Schema.encodeSync(Cursor);

export interface TranscriptPage {
  readonly parts: UiPart[];
  readonly cursor?: string;
}

const readRows = Effect.fn("ChatTranscript.readRows")(function* (
  chat: PermanentChat,
  source: ChatSource,
  native: string | undefined,
  live: Pick<CakeSessionHandle, "history"> | undefined,
) {
  const { sessionId } = source;
  const target = { ...chat, sessionId };
  if (native !== undefined) {
    if (live?.history) return yield* live.history(native);
    const bindings = yield* Effect.serviceOption(SessionBindingStorage);
    const row = Option.isSome(bindings) ? yield* bindings.value.get(sessionId) : undefined;
    if (row) return yield* readColdPage(row, native);
    return { parts: [] };
  }
  const memory = yield* ChatMemoryStorage;
  const saved = memory
    .sourceMessages(sessionId)
    .pipe(Effect.map((messages): TranscriptPage => ({ parts: messages.map(savedRow) })));
  if (imported(source)) return yield* saved;
  const continues = (yield* memory.sourceSetup(sessionId))?.continues !== undefined;
  return yield* (yield* CakeSessionRuntimes).inspect(target).pipe(
    Effect.map(({ parts, historyCursor: cursor }): TranscriptPage => ({
      // The request is on an older page if there is one.
      parts: sourceRows(parts, continues && cursor === undefined),
      ...(cursor === undefined ? null : { cursor }),
    })),
    // The session was deleted, or its integration is not installed. Cake still has the dialogue.
    Effect.catch(() => saved),
  );
});

/** One page of all the sessions a chat ran on. Without a cursor, the end of the newest one. */
export const page = Effect.fn("ChatTranscript.page")(function* (
  chat: PermanentChat,
  cursor?: string,
  live?: { readonly sessionId: string; readonly handle: Pick<CakeSessionHandle, "history"> },
): Effect.fn.Return<TranscriptPage, unknown, ChatMemoryStorage | CakeSessionRuntimes> {
  const memory = yield* ChatMemoryStorage;
  const sources = yield* memory.sources(chat.scope);
  const at = cursor === undefined ? undefined : yield* Schema.decodeEffect(Cursor)(cursor);
  const index = at ? sources.findIndex((item) => item.sessionId === at.source) : sources.length - 1;
  const source = sources[index];
  if (!source) return { parts: [] };
  const { sessionId } = source;
  const rows = yield* readRows(
    chat,
    source,
    at?.native,
    live?.sessionId === sessionId ? live.handle : undefined,
  );
  const end = Math.min(at?.before ?? rows.parts.length, rows.parts.length);
  const start = rows.cursor === undefined && !at?.native ? Math.max(0, end - rowsPerPage) : 0;
  const own = rows.parts.slice(start, end);
  const older = sources[index - 1];
  const until = at?.until ?? sources[index + 1]?.startedAt;
  const times = yield* timeline(chat, sessionId);
  const more =
    start > 0 ? { before: start } : rows.cursor === undefined ? undefined : { native: rows.cursor };
  if (more) {
    const from = firstTime(own, times) ?? until ?? Infinity;
    return {
      parts: withNotes(own, times, from, until),
      cursor: historyCursor({
        source: sessionId,
        ...more,
        ...(Number.isFinite(from) ? { until: from } : null),
      }),
    };
  }
  const notice = compactionNotice(source);
  const parts = withNotes(own, times, older ? source.startedAt : 0, until);
  return {
    parts: notice ? [notice, ...parts] : parts,
    ...(older ? { cursor: historyCursor({ source: older.sessionId }) } : null),
  };
});

const originals = Effect.fn("ChatTranscript.originals")(function* ({ scope }: PermanentChat) {
  const memory = yield* ChatMemoryStorage;
  const messages: IntegrationMessage[] = [];
  for (const { sessionId } of yield* memory.sources(scope))
    for (const { messageId, role, text, turnId, createdAt } of yield* memory.sourceMessages(
      sessionId,
    ))
      if (messageId)
        messages.push({
          id: messageId,
          role,
          text,
          timestamp: createdAt,
          ...(turnId ? { turnId } : null),
        });
  return messages;
});

/** The chat's messages under the chat's address, whichever session holds them. */
const listChatMessages = Effect.fn("ChatTranscript.listMessages")(function* (
  chat: PermanentChat,
  query: MessageListInput & { readonly entryId?: string },
) {
  return listMessages(chat.address, yield* originals(chat), query);
});

const readChatMessage = Effect.fn("ChatTranscript.readMessage")(function* (
  chat: PermanentChat,
  query: Omit<MessageReadInput, "ref"> & { readonly entryId: string },
) {
  const saved = yield* originals(chat);
  const memory = yield* ChatMemoryStorage;
  const known = (yield* memory.message(chat.scope.chatId, query.entryId))?.sourceSessionId;
  // A worker's report is not saved dialogue, but a link to it works while its session exists.
  const sources = (yield* memory.sources(chat.scope)).filter(
    (source) => !imported(source) && (known === undefined || known === source.sessionId),
  );
  for (const { sessionId } of sources.toReversed()) {
    const original = yield* Effect.option(readOriginal({ ...chat, sessionId }, query));
    if (Option.isNone(original)) continue;
    const ref = messageReference(chat.address, query.entryId);
    const { message } = original.value;
    return { ...original.value, message: { ...message, sessionId: chat.address, ref, link: ref } };
  }
  return yield* Effect.try({
    try: () => readMessage(chat.address, saved, query),
    catch: (cause) => cause,
  });
});

/** Answers a message query about the chat. Other queries are about one of its sessions. */
export const inspectChatMessages = Effect.fn("ChatTranscript.inspectMessages")(function* (
  chat: PermanentChat,
  query: SessionInspectionQuery,
) {
  const { entryId } = query;
  if (query.kind === "messages-read" && entryId !== undefined)
    return yield* readChatMessage(chat, { ...query, entryId });
  if (query.kind !== "messages-list")
    return yield* Effect.fail(new Error(`A chat has no answer to ${query.kind}`));
  const list = yield* Schema.decodeUnknownEffect(MessageListInput)({
    ...query,
    sessionId: chat.address,
  });
  return yield* listChatMessages(chat, { ...list, ...(entryId ? { entryId } : null) });
});
