import { Effect, Option, Schema } from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { OpenedSubject } from "../../contracts/conversations/internal-input";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import type { ChatMessage, ChatNote, ChatSource } from "../../contracts/cake-chats/chat-memory";
import {
  cakeChatSideChatParentId,
  isCakeChatSessionId,
  isMemorySideChatId,
  taskDiscussionPartId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { ChatSectionIndex } from "../../contracts/cake-chats/chat-sections";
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
import {
  openedSubjectPart,
  passiveNoticeParts,
} from "../../services/pi/runtime/internal-input-projection";
import { referenceNotificationsTitle } from "../../services/pi/runtime/session-context-reminders";
import {
  ChatMemoryStorage,
  type ChatPlacement,
  type ChatScope,
  type SavedReport,
  type BackgroundTurn,
} from "../../services/storage/ChatMemoryStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { chatNotePart } from "./chatForks";
import { compactionNotice } from "./chatSessionPolicy";

/** The chat an address names, or undefined for an ordinary session and a Durable side chat. */
export function chatScope(address: string): ChatScope | undefined {
  if (isCakeChatSessionId(address)) return { chatId: address };
  const chatId = cakeChatSideChatParentId(address);
  return chatId !== undefined && isMemorySideChatId(address)
    ? { chatId, sideChatId: address }
    : undefined;
}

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

export const savedRow = (message: ChatMessage): UiPart => ({
  kind: "text",
  id: `saved:${message.key}`,
  role: message.role,
  text: message.text,
  status: "complete",
  requestedAt: message.createdAt,
  ...(message.original === undefined ? null : { original: { text: message.original } }),
  ...(message.messageId ? { entryId: message.messageId } : null),
  ...(message.role === "assistant" && message.turnId
    ? { responseToTurnIds: [message.turnId] }
    : null),
});

type BackgroundTurns = ReadonlyMap<string, BackgroundTurn>;

/** A reply of a background turn can also answer what the user sent meanwhile. */
function isQuietReply(messages: readonly ChatMessage[], backgroundTurns: BackgroundTurns) {
  const asked = messages.filter(({ role }) => role === "user");
  return ({ role, turnId, createdAt }: ChatMessage) => {
    const turn = turnId === undefined ? undefined : backgroundTurns.get(turnId);
    return (
      role === "assistant" &&
      turn !== undefined &&
      !(turn.shownAt !== undefined && createdAt >= turn.shownAt) &&
      !asked.some(
        (user) =>
          user.turnId === turnId ||
          (user.createdAt >= turn.receivedAt && user.createdAt <= createdAt),
      )
    );
  };
}

/**
 * The saved dialogue of a session that is gone. Its reports are gone too, so memory says which
 * replies were background turns.
 */
export const savedRows = (
  messages: readonly ChatMessage[],
  backgroundTurns: BackgroundTurns,
): UiPart[] => {
  const isQuiet = isQuietReply(messages, backgroundTurns);
  return messages.map((message) => {
    const row = savedRow(message);
    return row.kind === "text" && isQuiet(message) ? { ...row, quietTurn: true } : row;
  });
};

/** A worker's report is a message in a permanent chat, not a note about the session. */
export function reportMessage(part: UiPart): UiPart {
  if (part.kind !== "context" || !part.subagentReport) return part;
  const { id, text, subagentReport } = part;
  const entryId = /^entry-(.+)-custom$/.exec(id)?.[1];
  return {
    id,
    kind: "text",
    role: "user",
    text,
    status: "complete",
    renderAs: "markdown",
    subagentReport,
    ...(entryId ? { entryId } : null),
  };
}

/** What the user attached to a message. A message with nothing else has no row of its own. */
export const isAttachedRow = ({ kind }: UiPart) => kind === "attachment" || kind === "annotation";

/** Queued rows belong to the chat's own queue. A request that only continues is shown once. */
export function sourceRows(parts: readonly UiPart[], continues: boolean) {
  const rows = parts
    .filter((part) => !(part.kind === "text" && part.queuedInput))
    .map(reportMessage);
  const request = continues ? rows.findIndex((row) => isUserRow(row) || isAttachedRow(row)) : -1;
  if (request < 0) return rows;
  const rest = rows.slice(request + 1);
  const next = rest.findIndex((row) => !isAttachedRow(row));
  return next < 0 ? [] : rest.slice(next);
}

/** The subject of a row, as the transcript shows it. A to-do's title comes from its list. */
type SubjectLabel = Pick<Extract<UiPart, { kind: "text" }>, "taskTodoId" | "topic">;

const subjectLabel = ({ id, kind, title }: ChatPlacement["subject"]): SubjectLabel =>
  kind === "todo"
    ? { taskTodoId: id }
    : { taskTodoId: null, topic: { id, ...(title ? { title } : null) } };

/** What chat memory knows about the rows of one of its sessions. */
export interface Timeline {
  readonly notes: readonly ChatNote[];
  /** When each saved message was sent. An integration does not always say. */
  readonly sentAt: ReadonlyMap<string, number>;
  readonly subjects: {
    readonly byMessage: ReadonlyMap<string, SubjectLabel>;
    readonly byTurn: ReadonlyMap<string, SubjectLabel>;
  };
  /** The turns that the user started by opening a to-do. */
  readonly opened: ReadonlyMap<string, OpenedTurn>;
  /** The turns that a subagent's report started. */
  readonly reports: ReadonlyMap<string, SavedReport>;
  /** The saved replies of background turns. */
  readonly quiet: ReadonlySet<string>;
}
/** The other fields are missing for a turn from before Cake saved what was opened. */
type OpenedTurn = OpenedSubject | { readonly _tag?: undefined; readonly todoId: string };
export const noTimeline: Timeline = {
  notes: [],
  sentAt: new Map(),
  subjects: { byMessage: new Map(), byTurn: new Map() },
  opened: new Map(),
  reports: new Map(),
  quiet: new Set(),
};
/** A side chat shows every turn. */
const backgroundTurns = Effect.fn("ChatTranscript.backgroundTurns")(function* (scope: ChatScope) {
  const none: BackgroundTurns = new Map();
  return scope.sideChatId ? none : yield* (yield* ChatMemoryStorage).backgroundTurns(scope.chatId);
});
/** Whether the chat shows this saved reply, and not only the one line of a background turn. */
export const isShown = Effect.fn("ChatTranscript.isShown")(function* (
  scope: ChatScope,
  message: ChatMessage,
) {
  const messages = yield* (yield* ChatMemoryStorage).sourceMessages(message.sourceSessionId);
  return !isQuietReply(messages, yield* backgroundTurns(scope))(message);
});
/** The same for what the agent says in these turns, which are still running. */
export const showsReplies = Effect.fn("ChatTranscript.showsReplies")(function* (
  scope: ChatScope,
  turnIds: readonly string[],
) {
  const background = yield* backgroundTurns(scope);
  return (
    !turnIds.length ||
    turnIds.some((id) => {
      const turn = background.get(id);
      return !turn || turn.shownAt !== undefined;
    })
  );
});
export const timeline = Effect.fn("ChatTranscript.timeline")(function* (
  { scope }: PermanentChat,
  sessionId: string,
) {
  const memory = yield* ChatMemoryStorage;
  const messages = yield* memory.sourceMessages(sessionId);
  const known = new Map(
    (yield* memory.subjects(
      [...new Set(messages.map(({ subjectId }) => subjectId))],
      scope.sideChatId,
    )).map((subject) => [subject.id, subjectLabel(subject)]),
  );
  const byMessage = new Map<string, SubjectLabel>();
  // A forked side chat starts with the main chat's messages, under their own IDs.
  if (scope.sideChatId)
    for (const { messageId, subject } of yield* memory.placements({ chatId: scope.chatId }))
      byMessage.set(messageId, subjectLabel(subject));
  const byTurn = new Map<string, SubjectLabel>();
  for (const { role, messageId, turnId, subjectId } of messages) {
    const label = known.get(subjectId);
    if (!label) continue;
    if (messageId) byMessage.set(messageId, label);
    if (turnId && (role === "user" || !byTurn.has(turnId))) byTurn.set(turnId, label);
  }
  const isQuiet = isQuietReply(messages, yield* backgroundTurns(scope));
  return {
    quiet: new Set(
      messages.flatMap((message) =>
        message.messageId && isQuiet(message) ? [message.messageId] : [],
      ),
    ),
    // Notes tell the main chat about its side chats, so a side chat has none.
    notes: scope.sideChatId ? [] : yield* memory.notes(scope.chatId),
    subjects: { byMessage, byTurn },
    opened: new Map(
      (yield* memory.openedTurns(scope.chatId)).flatMap(({ turnId, todoId, opened }) => {
        const turn = opened ?? (todoId === undefined ? undefined : { todoId });
        return turn ? [[turnId, turn] as const] : [];
      }),
    ),
    reports: new Map(
      (yield* memory.subagentReports(sessionId)).map((report) => [report.turnId, report]),
    ),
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

/**
 * A page can start in the middle of a turn, whose input is on the page before it. Marks what the
 * agent says there if it is a background turn, so that the page shows it like the whole turn.
 */
export function withQuietStart(rows: readonly UiPart[], { quiet, sentAt }: Timeline): UiPart[] {
  const input = rows.findIndex(isUserRow);
  const end = input < 0 ? rows.length : input;
  let isQuiet = false;
  const start = rows
    .slice(0, end)
    .toReversed()
    .map((row): UiPart => {
      if (row.kind !== "text") return row;
      // Memory has only the last reply of a turn. What the agent said before it goes with it.
      if (row.entryId !== undefined && sentAt.has(row.entryId)) isQuiet = quiet.has(row.entryId);
      return isQuiet ? { ...row, quietTurn: true } : row;
    });
  return [...start.toReversed(), ...rows.slice(end)];
}

const isUserRow = (row: UiPart) => row.kind === "text" && row.role === "user";
/** Written by the user or by the chat's agent, not a report or a scheduled message. */
const isDialogueRow = (row: UiPart) =>
  row.kind === "text" &&
  !(row.crossSession || row.subagentReport || row.agentSource || row.scheduled);
const labelOf = (row: UiPart, { subjects }: Timeline, waiting: ReadonlyMap<string, string>) => {
  if (row.kind === "context" && row.topic) return { topic: row.topic };
  if (row.kind === "context" && row.taskTodoId) return { taskTodoId: row.taskTodoId };
  if (row.kind !== "text") return undefined;
  const own = row.entryId === undefined ? undefined : subjects.byMessage.get(row.entryId);
  if (own) return own;
  const turnId =
    row.role === "assistant"
      ? row.responseToTurnIds?.find((id) => subjects.byTurn.has(id))
      : (row.queuedInput?.turnId ?? waiting.get(row.id));
  return turnId === undefined ? undefined : subjects.byTurn.get(turnId);
};

/**
 * Puts the subject on each message. Memory keeps the last reply of a turn, so what the agent said
 * before it goes with the turn's other messages. `waiting` names the turns of messages that the
 * session has not finished yet, by row.
 */
export function withSubjects(
  rows: readonly UiPart[],
  times: Timeline,
  waiting: ReadonlyMap<string, string> = new Map(),
): UiPart[] {
  const labels = rows.map((row) => labelOf(row, times, waiting));
  const starts = rows.flatMap((row, index) => (index === 0 || isUserRow(row) ? [index] : []));
  let last: SubjectLabel | undefined;
  return starts.flatMap((start, turn) => {
    const known = labels.slice(start, starts[turn + 1]);
    const label = known.find((item) => item !== undefined) ?? last;
    last = known.findLast((item) => item !== undefined) ?? last;
    return rows.slice(start, starts[turn + 1]).map((row, offset): UiPart => {
      const own = known[offset] ?? (isDialogueRow(row) ? label : undefined);
      if (!own || row.kind !== "text") return row;
      const { topic: _topic, taskTodoId: _todo, ...rest } = row;
      return { ...rest, ...own };
    });
  });
}

/**
 * An integration's session names the subagent of a report only since Cake keeps session cards
 * for them. For an older report the chat's memory still knows it.
 */
const withSavedReports = (rows: readonly UiPart[], { reports }: Pick<Timeline, "reports">) =>
  rows.map((row): UiPart => {
    if (row.kind !== "text" || row.role !== "user" || row.subagentReport) return row;
    const report = row.turnId === undefined ? undefined : reports.get(row.turnId);
    return report
      ? {
          ...row,
          text: report.text,
          renderAs: "markdown",
          agentSource: { title: report.agentTitle, href: report.agent },
        }
      : row;
  });

/**
 * An integration shows everything it was sent, so an opened to-do appears there as a message with
 * its prompt for the agent. The chat shows what the user did, and the reports held for it.
 */
function withOpenedSubjects(
  rows: readonly UiPart[],
  { opened }: Pick<Timeline, "opened">,
  waiting: ReadonlyMap<string, string>,
): UiPart[] {
  const shown: UiPart[] = [];
  for (const row of rows) {
    const turnId =
      row.kind === "text" && row.role === "user" ? (row.turnId ?? waiting.get(row.id)) : undefined;
    const turn = turnId === undefined ? undefined : opened.get(turnId);
    if (row.kind !== "text" || turnId === undefined || !turn) {
      shown.push(row);
      continue;
    }
    const id = taskDiscussionPartId(turnId);
    if (turn._tag) {
      // The same reports, as the agent got them.
      const last = shown.at(-1);
      if (last?.kind === "context" && last.title === referenceNotificationsTitle) shown.pop();
      shown.push(
        ...passiveNoticeParts(turn, turnId).map((part) =>
          part.kind === "text" ? { ...part, entryId: row.entryId } : part,
        ),
        openedSubjectPart(turn, id),
      );
    } else
      shown.push({
        id,
        kind: "context",
        title: "You opened a to-do",
        text: "",
        taskTodoId: turn.todoId,
      });
  }
  return shown;
}

/** The rows of one of the chat's sessions, with what the chat's memory knows about them. */
export const withMemory = (
  rows: readonly UiPart[],
  times: Timeline,
  waiting: ReadonlyMap<string, string> = new Map(),
) =>
  withOpenedSubjects(withSubjects(withSavedReports(rows, times), times, waiting), times, waiting);

/** `before` counts rows; `native` is the source's own cursor; `until` is when the next page starts.
 * `at` names a message to show, and `from` counts the rows of the whole source, for a page that is
 * read on its own instead of backwards from the end. */
const Cursor = Schema.fromJsonString(
  Schema.Struct({
    source: Schema.String,
    before: Schema.optionalKey(Schema.Int),
    native: Schema.optionalKey(Schema.String),
    at: Schema.optionalKey(Schema.String),
    from: Schema.optionalKey(Schema.Int),
    whole: Schema.optionalKey(Schema.Literal(true)),
    until: Schema.optionalKey(Schema.Number),
  }),
);
export const historyCursor = Schema.encodeSync(Cursor);

interface TranscriptPage {
  readonly parts: UiPart[];
  readonly cursor?: string;
  /** The page after this one. Only for a page that is read on its own. */
  readonly newerCursor?: string;
}

/** An integration can answer for a deleted session with nothing but a notice about it. */
export const isGone = (parts: readonly UiPart[], cursor: string | undefined) =>
  cursor === undefined && parts.every(({ kind }) => kind === "notice");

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
  const saved = Effect.all([memory.sourceMessages(sessionId), backgroundTurns(chat.scope)]).pipe(
    Effect.map((saved): TranscriptPage => ({ parts: savedRows(...saved) })),
  );
  if (imported(source)) return yield* saved;
  const continues = (yield* memory.sourceSetup(sessionId))?.continues !== undefined;
  const kept = yield* (yield* CakeSessionRuntimes).inspect(target).pipe(
    Effect.map(({ parts, historyCursor: cursor }): TranscriptPage | undefined =>
      isGone(parts, cursor)
        ? undefined
        : {
            // The request is on an older page if there is one.
            parts: sourceRows(parts, continues && cursor === undefined),
            ...(cursor === undefined ? null : { cursor }),
          },
    ),
    // Its integration is not installed, or cannot read it.
    Effect.catch(() => Effect.succeed(undefined)),
  );
  // Cake still has the dialogue of a session that is gone.
  return kept ?? (yield* saved);
});

/** Rows shown before a message that the user jumps to. */
const rowsBefore = 20;
/** Reads a source from its start, which its context limit keeps short enough. */
const readWhole = Effect.fn("ChatTranscript.readWhole")(function* (
  chat: PermanentChat,
  source: ChatSource,
  live: Pick<CakeSessionHandle, "history"> | undefined,
) {
  let page = yield* readRows(chat, source, undefined, live);
  let parts = page.parts;
  while (page.cursor !== undefined) {
    const { cursor } = page;
    page = yield* readRows(chat, source, cursor, live);
    if (page.cursor === cursor) break;
    const known = new Set(parts.map(({ id }) => id));
    parts = [...page.parts.filter(({ id }) => !known.has(id)), ...parts];
  }
  if (parts === page.parts) return parts;
  // A page of its own cannot tell whether the request is on an older one.
  const continues =
    !imported(source) &&
    (yield* (yield* ChatMemoryStorage).sourceSetup(source.sessionId))?.continues !== undefined;
  return sourceRows(parts, continues);
});

/** A page around a message, or before or after such a page. */
const windowPage = Effect.fn("ChatTranscript.windowPage")(function* (
  chat: PermanentChat,
  sources: readonly ChatSource[],
  index: number,
  { at, from, before }: typeof Cursor.Type,
  live: Pick<CakeSessionHandle, "history"> | undefined,
) {
  const source = sources[index]!;
  const { sessionId } = source;
  const times = yield* timeline(chat, sessionId);
  const rows = withMemory(yield* readWhole(chat, source, live), times);
  const found =
    at === undefined ? -1 : rows.findIndex((row) => row.kind === "text" && row.entryId === at);
  if (at !== undefined && found < 0)
    return yield* new CakeChatError({
      operation: "readPage",
      message: "This message is no longer in the chat's history",
    });
  const start = Math.max(
    0,
    from ?? (before === undefined ? found - rowsBefore : before - rowsPerPage),
  );
  const end = Math.min(rows.length, before ?? start + rowsPerPage);
  const own = withQuietStart(rows.slice(start, end), times);
  const next = sources[index + 1];
  const previous = sources[index - 1];
  const notice = start === 0 ? compactionNotice(source) : undefined;
  const parts = withNotes(
    own,
    times,
    start > 0 ? (firstTime(own, times) ?? Infinity) : previous ? source.startedAt : 0,
    end < rows.length ? firstTime(rows.slice(end), times) : next?.startedAt,
  );
  const cursor =
    start > 0
      ? historyCursor({ source: sessionId, whole: true, before: start })
      : previous && historyCursor({ source: previous.sessionId });
  const newerCursor =
    end < rows.length
      ? historyCursor({ source: sessionId, from: end })
      : next && historyCursor({ source: next.sessionId, from: 0 });
  return {
    parts: notice ? [notice, ...parts] : parts,
    ...(cursor ? { cursor } : null),
    ...(newerCursor ? { newerCursor } : null),
  } satisfies TranscriptPage;
});

/** One page of all the sessions a chat ran on. Without a cursor, the end of the newest one. */
export const page = Effect.fn("ChatTranscript.page")(function* (
  chat: PermanentChat,
  cursor?: string,
  live?: { readonly sessionId: string; readonly handle: Pick<CakeSessionHandle, "history"> },
) {
  const memory = yield* ChatMemoryStorage;
  const sources = yield* memory.sources(chat.scope);
  const at = cursor === undefined ? undefined : yield* Schema.decodeEffect(Cursor)(cursor);
  const index = at ? sources.findIndex((item) => item.sessionId === at.source) : sources.length - 1;
  const source = sources[index];
  if (!source) return { parts: [] };
  const { sessionId } = source;
  const handle = live?.sessionId === sessionId ? live.handle : undefined;
  if (at?.at !== undefined || at?.from !== undefined || at?.whole)
    return yield* windowPage(chat, sources, index, at, handle);
  const rows = yield* readRows(chat, source, at?.native, handle);
  const times = yield* timeline(chat, sessionId);
  const all = withMemory(rows.parts, times);
  const end = Math.min(at?.before ?? all.length, all.length);
  const start = rows.cursor === undefined && !at?.native ? Math.max(0, end - rowsPerPage) : 0;
  const older = sources[index - 1];
  const until = at?.until ?? sources[index + 1]?.startedAt;
  const own = withQuietStart(all.slice(start, end), times);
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

/** Where every saved message of a chat is filed. */
export const chatSections = Effect.fn("ChatTranscript.sections")(function* (scope: ChatScope) {
  const placements = yield* (yield* ChatMemoryStorage).placements(scope);
  return {
    messages: placements.map(({ messageId: id, sourceSessionId, subject }, index) => ({
      id,
      ...(subject.kind === "todo"
        ? { todoId: subject.id }
        : { topic: { id: subject.id, ...(subject.title ? { title: subject.title } : null) } }),
      ...(placements[index - 1]?.subject.id === subject.id
        ? null
        : { cursor: historyCursor({ source: sourceSessionId, at: id }) }),
    })),
  } satisfies ChatSectionIndex;
});

/** With `named`, the user message of that turn has the turn as its ID. */
const originals = Effect.fn("ChatTranscript.originals")(function* (
  { scope }: PermanentChat,
  named?: string,
) {
  const memory = yield* ChatMemoryStorage;
  const messages: IntegrationMessage[] = [];
  for (const { sessionId } of yield* memory.sources(scope))
    for (const { messageId, role, text, turnId, createdAt } of yield* memory.sourceMessages(
      sessionId,
    )) {
      const id = role === "user" && named !== undefined && turnId === named ? named : messageId;
      if (id)
        messages.push({
          id,
          role,
          text,
          timestamp: createdAt,
          ...(turnId ? { turnId } : null),
        });
    }
  return messages;
});

/** The chat's messages under the chat's address, whichever session holds them. */
const listChatMessages = Effect.fn("ChatTranscript.listMessages")(function* (
  chat: PermanentChat,
  query: MessageListInput & { readonly entryId?: string },
) {
  return listMessages(chat.address, yield* originals(chat, query.entryId), query);
});

const readChatMessage = Effect.fn("ChatTranscript.readMessage")(function* (
  chat: PermanentChat,
  query: Omit<MessageReadInput, "ref"> & { readonly entryId: string },
) {
  const saved = yield* originals(chat, query.entryId);
  const memory = yield* ChatMemoryStorage;
  const message = yield* memory.message(chat.scope.chatId, query.entryId);
  const known = message?.sourceSessionId;
  const entryId = message?.messageId ?? query.entryId;
  // A worker's report is not saved dialogue, but a link to it works while its session exists.
  const sources = (yield* memory.sources(chat.scope)).filter(
    (source) => !imported(source) && (known === undefined || known === source.sessionId),
  );
  for (const { sessionId } of sources.toReversed()) {
    const original = yield* Effect.option(
      readOriginal({ ...chat, sessionId }, { ...query, entryId }),
    );
    if (Option.isNone(original)) continue;
    const ref = messageReference(chat.address, query.entryId);
    return {
      ...original.value,
      message: { ...original.value.message, sessionId: chat.address, ref, link: ref },
    };
  }
  return yield* Effect.try({
    try: () => readMessage(chat.address, saved, query),
    catch: (cause) =>
      new CakeChatError({
        operation: "readMessage",
        message: cause instanceof Error ? cause.message : String(cause),
      }),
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
    return yield* new CakeChatError({
      operation: "inspectMessages",
      message: `A chat has no answer to ${query.kind}`,
    });
  const list = yield* Schema.decodeUnknownEffect(MessageListInput)({
    ...query,
    sessionId: chat.address,
  });
  return yield* listChatMessages(chat, { ...list, ...(entryId ? { entryId } : null) });
});
