import { Effect, Option } from "effect";
import type { ChatMessage, ChatSource } from "../../contracts/cake-chats/chat-memory";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import {
  messageReference,
  parseSessionLink,
} from "../../contracts/conversations/message-reference";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type {
  SessionActivityKind,
  SessionRead,
  SessionReadItem,
  SessionReadResult,
} from "../../contracts/conversations/session-read";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import {
  readSavedPage,
  sessionOrigin,
  type HistoryTarget,
} from "../../services/integrations/history";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { handoffChain } from "../../services/storage/sessionHandoffChain";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { attachedPartSummary } from "../../utils/attachment-summary";
import { chatSourceLocation } from "../cake-chats/cakeChatLocations";
import { chatStorage } from "../cake-chats/chatForks";
import { messageText } from "../cake-chats/chatMemory";
import { fitting, shorten } from "../cake-chats/chatMemoryRecall";
import { chatScope } from "../cake-chats/chatTranscript";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import * as sessionReferences from "../project-sessions/sessionReferences";

/** Reads what an integration saved of a session. Nothing here opens, wakes or changes one. */

const ITEMS = 30;
const ITEM_CHARS = 2_000;
const DIALOGUE_CHARS = 6_000;
const EXACT_CHARS = 20_000;

interface Item {
  readonly id: string;
  readonly kind: SessionReadItem["kind"];
  readonly text: string;
  readonly tool?: string;
  readonly state?: string;
  readonly messageId?: string;
}

const fail = (message: string) => new SessionChatError({ operation: "sessions.read", message });
const asError = (cause: unknown) =>
  cause instanceof SessionChatError
    ? cause
    : fail(cause instanceof Error ? cause.message : String(cause));

function toolText(part: Extract<UiPart, { kind: "tool" }>) {
  const calls = part.nestedCalls?.calls.map(
    ({ name, command, input, state }) =>
      `- ${[name, command].filter(Boolean).join(" ")} (${state}) ${input}`,
  );
  return [
    `Input:\n${part.input}`,
    ...(calls?.length ? [`Calls:\n${calls.join("\n")}`] : []),
    ...(part.diff ? [`Diff:\n${part.diff}`] : []),
    part.output === undefined ? "No text output was saved." : `Output:\n${part.output}`,
  ].join("\n");
}

function itemOf(part: UiPart): Item | undefined {
  const { id } = part;
  switch (part.kind) {
    case "text":
      return {
        id,
        kind: part.role,
        text: part.text,
        ...(part.entryId ? { messageId: part.entryId } : null),
      };
    case "reasoning":
      return { id, kind: "reasoning", text: part.text };
    case "tool":
      return {
        id,
        kind: "tool",
        tool: [part.name, part.command].filter(Boolean).join(" "),
        state: part.state,
        text: toolText(part),
      };
    case "command":
      return {
        id,
        kind: "tool",
        tool: "bash",
        state: part.state,
        text: `Input:\n${part.command}\nOutput:\n${part.output}`,
      };
    case "context":
      return { id, kind: "note", text: `${part.title}\n${part.text}` };
    case "skill":
      return { id, kind: "note", text: `Skill ${part.name}\n${part.content}` };
    case "notice":
      return { id, kind: "note", text: [part.title, part.detail].filter(Boolean).join("\n") };
    case "compaction":
      return { id, kind: "note", text: `Compaction\n${part.summary}` };
    case "annotation":
    case "attachment":
      return { id, kind: "note", text: attachedPartSummary(part) };
    default:
      return undefined;
  }
}

const savedItem = ({ key, role, messageId, ...message }: ChatMessage): Item => ({
  id: key,
  kind: role,
  text: messageText(message),
  ...(messageId ? { messageId } : null),
});

/** The rows a request is about, and where among them its page is. */
interface Selection {
  readonly input: SessionRead;
  readonly matches: (item: Item) => boolean;
  readonly messageId?: string;
}

const indexOf = (items: readonly Item[], id: string) => items.findIndex((item) => item.id === id);

/** A message starts its page with the user message it belongs to, so its tool calls follow. */
function turnStart(items: readonly Item[], messageId: string) {
  const at = items.findIndex((item) => item.messageId === messageId);
  if (at < 0) return undefined;
  const start = items.slice(0, at + 1).findLastIndex(({ kind }) => kind === "user");
  return { index: Math.max(start, 0), whole: start >= 0 };
}

/** Whether these rows, the newest of a session, settle the page and whether an older one exists. */
function settles(items: readonly Item[], { input, matches, messageId }: Selection) {
  const { itemId, before, after, last = ITEMS } = input;
  if (itemId) return indexOf(items, itemId) >= 0;
  if (after) return items.slice(0, indexOf(items, after) + 1).some(matches);
  if (messageId && !before) {
    const start = turnStart(items, messageId);
    return start?.whole === true && items.slice(0, start.index).some(matches);
  }
  const end = before ? indexOf(items, before) : items.length;
  return end >= 0 && items.slice(0, end).filter(matches).length > last;
}

/** Reads backwards from the end, and only as far as the request needs. */
const sessionRows = Effect.fn("SessionTranscripts.rows")(function* (
  target: HistoryTarget,
  selection: Selection,
) {
  let page = yield* readSavedPage(target);
  const { integration, omits } = page;
  let items = page.parts.flatMap((part) => itemOf(part) ?? []);
  while (page.cursor !== undefined && !settles(items, selection)) {
    const { cursor } = page;
    page = yield* readSavedPage(target, cursor);
    // A session that runs meanwhile can move the edge of a page.
    const known = new Set(items.map(({ id }) => id));
    const older = page.parts.flatMap((part) => itemOf(part) ?? []);
    items = [...older.filter(({ id }) => !known.has(id)), ...items];
    if (page.cursor === cursor) break;
  }
  return { integration, omits, items, incomplete: page.incomplete };
});

const present = ({ id, kind, tool, state, text }: Item): SessionReadItem => ({
  id,
  kind,
  ...(tool ? { tool } : null),
  ...(state ? { state } : null),
  ...shorten(text, kind === "user" || kind === "assistant" ? DIALOGUE_CHARS : ITEM_CHARS),
});

const pageOf = Effect.fnUntraced(function* (
  items: readonly Item[],
  { input, matches, messageId }: Selection,
) {
  const { itemId, offset = 0, before, after, last = ITEMS } = input;
  const position = Effect.fnUntraced(function* (id: string) {
    const index = indexOf(items, id);
    return index < 0 ? yield* fail(`This session has no item ${id}`) : index;
  });
  if (itemId) {
    const item = items[yield* position(itemId)];
    if (!item) return yield* fail(`This session has no item ${itemId}`);
    const text = item.text.slice(offset, offset + EXACT_CHARS);
    const end = offset + text.length;
    return {
      items: [{ ...present(item), text, totalChars: item.text.length }],
      ...(end < item.text.length ? { nextOffset: end } : null),
    };
  }
  const start = after
    ? (yield* position(after)) + 1
    : before || messageId === undefined
      ? undefined
      : turnStart(items, messageId)?.index;
  if (start !== undefined) {
    const following = items.slice(start).filter(matches);
    const next = following.slice(0, last).map(present);
    const window = next.slice(0, fitting(next.map(({ text }) => text.length).toReversed()));
    const [oldest] = window;
    const newest = window.at(-1);
    return {
      items: window,
      ...(oldest && items.slice(0, start).some(matches) ? { before: oldest.id } : null),
      ...(newest && window.length < following.length ? { after: newest.id } : null),
    };
  }
  const end = before ? yield* position(before) : items.length;
  const earlier = items.slice(0, end).filter(matches);
  const newest = earlier.slice(-last).map(present);
  const window = newest.slice(newest.length - fitting(newest.map(({ text }) => text.length)));
  const [oldest] = window;
  const latest = window.at(-1);
  return {
    items: window,
    ...(oldest && window.length < earlier.length ? { before: oldest.id } : null),
    ...(latest && items.slice(end).some(matches) ? { after: latest.id } : null),
  };
});

/** Another side chat's dialogue is private until it is merged, and so is the session behind it. */
const isVisible = (sideChatId: string | undefined, reader: ChatScope) =>
  sideChatId === undefined || sideChatId === reader.sideChatId;

/** A session that a permanent chat ran on, with the dialogue that Cake saved of it. */
interface ChatSession {
  readonly source: ChatSource;
  readonly dialogue: readonly ChatMessage[];
  readonly messageId?: string;
}

/**
 * The session behind a permanent chat or one of its messages, for a reader that may see it. Only
 * permanent chats may. Undefined if the ID has nothing to do with one.
 */
const findChatSession = Effect.fn("SessionTranscripts.findChatSession")(function* (
  reader: ChatScope | undefined,
  id: string,
  messageId?: string,
) {
  const address = chatScope(id);
  if (!reader) {
    if (!address) return undefined;
    return yield* fail(
      "Only permanent chats can read the sessions behind permanent chats. Use messages.list and messages.read for their dialogue",
    );
  }
  const storage = yield* chatStorage((address ?? reader).chatId).pipe(
    // Only a backend that runs permanent chats has their memory.
    Effect.catchTag("ChatForkUnavailable", () => Effect.succeed(undefined)),
  );
  if (!storage) return undefined;
  return yield* Effect.gen(function* () {
    const memory = yield* ChatMemoryStorage;
    const saved =
      address && messageId ? yield* memory.message(address.chatId, messageId) : undefined;
    // A message to another agent is a tool call, so its page starts with the turn that made it.
    const sent =
      address && messageId && !saved
        ? yield* memory.sentMessage(messageReference(id, messageId), reader.sideChatId)
        : undefined;
    const sourceSessionId = (saved ?? sent)?.sourceSessionId;
    if (
      address &&
      messageId &&
      (!sourceSessionId || (saved && !isVisible(saved.sideChatId, reader)))
    )
      return yield* fail("No saved message has this ref. Use one from memory.read {messageId}");
    const source = sourceSessionId
      ? yield* memory.source(sourceSessionId)
      : address
        ? (yield* memory.sources(address)).at(-1)
        : yield* memory.source(id);
    if (!source) return address ? yield* fail("This chat has not run on a session yet") : undefined;
    const dialogue = (yield* memory.sourceMessages(source.sessionId)).filter((item) =>
      isVisible(item.sideChatId, reader),
    );
    if (!isVisible(source.sideChatId, reader) && !dialogue.length)
      return yield* fail(`Unknown session ${id}`);
    const shown = sent
      ? dialogue.find((item) => item.messageId && item.turnId === sent.turnId)?.messageId
      : (saved?.messageId ?? messageId);
    return { source, dialogue, ...(shown ? { messageId: shown } : null) } satisfies ChatSession;
  }).pipe(Effect.provide(storage));
});

/** Where the integration keeps a chat's session, or why it has none. */
const chatTarget = Effect.fn("SessionTranscripts.chatTarget")(function* (source: ChatSource) {
  if (source.reason === "import")
    return { gone: "This dialogue was imported from Cake's previous chat storage" };
  const { sessionId } = source;
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const bound = Option.isSome(bindings) ? yield* bindings.value.get(sessionId) : undefined;
  if (bound?.deleted) return { gone: `${source.integration} no longer has this session` };
  const configuration = yield* Effect.serviceOption(CakeChatConfiguration);
  const location =
    bound ??
    (Option.isSome(configuration)
      ? yield* chatSourceLocation(configuration.value.location, source)
      : undefined);
  if (!location) return { gone: "Cake does not know where this session was saved" };
  const { workingDirectory, sessionDirectory } = location;
  return { target: { sessionId, workingDirectory, sessionDirectory } };
});

/** Everything the integration still has of a chat's session, or why that is nothing. */
const chatRows = Effect.fn("SessionTranscripts.chatRows")(
  function* (source: ChatSource, selection: Selection) {
    const place = yield* chatTarget(source);
    if (!place.target) return { gone: place.gone };
    const { target } = place;
    const gone = `${source.integration} no longer has this session`;
    return yield* sessionRows(target, selection).pipe(
      // An integration can answer for a deleted session with nothing but a notice about it.
      Effect.map((rows) => (rows.items.some(({ kind }) => kind !== "note") ? rows : { gone })),
      Effect.catch((error) =>
        Effect.flatMap(CakeSessionRuntimes, (sessions) => sessions.hasTranscript(target)).pipe(
          Effect.catch(() => Effect.succeed(true)),
          Effect.map((exists) => ({
            gone: exists ? `This session could not be read: ${error.message}` : gone,
          })),
        ),
      ),
    );
  },
  Effect.catch((error) =>
    Effect.succeed({ gone: `This session could not be read: ${error.message}` }),
  ),
);

const readChatSession = Effect.fn("SessionTranscripts.readChatSession")(function* (
  { source, dialogue, messageId }: ChatSession,
  selection: Selection,
  asked: readonly SessionActivityKind[],
) {
  const { sessionId, integration } = source;
  const rows = yield* chatRows(source, selection);
  const problem =
    "gone" in rows
      ? rows.gone
      : messageId && !turnStart(rows.items, messageId)
        ? "The session no longer contains this message"
        : undefined;
  if (!("gone" in rows) && problem === undefined)
    return { sessionId, from: "session" as const, ...rows };
  return {
    sessionId,
    integration,
    from: "saved-dialogue" as const,
    note: `${problem}. Its tool calls and reasoning are unavailable; this is the dialogue Cake saved.`,
    items: dialogue.map(savedItem),
    omits: asked,
    incomplete: false,
  };
});

/** Legacy hosts without integration storage have no linked sessions. */
const chain = Effect.fn("SessionTranscripts.chain")(function* (sessionId: string) {
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  if (Option.isNone(bindings)) return { currentSessionId: sessionId, sessionIds: [sessionId] };
  return yield* handoffChain(sessionId).pipe(
    Effect.provideService(SessionBindingStorage, bindings.value),
  );
});

export const handoffs = Effect.fn("SessionTranscripts.handoffs")(function* (
  reference: string,
  readerId: string,
) {
  const sessionId = yield* sessionReferences.resolve(reference, readerId);
  if (yield* findChatSession(chatScope(readerId), sessionId))
    return yield* fail("Handoffs are only available for Project Sessions");
  // Use the same project-history route as read, never a binding ID alone.
  yield* findLocation({ sessionId });
  return yield* chain(sessionId);
}, Effect.mapError(asError));

/** `readerId` is the conversation that asks. It decides which sessions behind chats it may see. */
export const read = Effect.fn("SessionTranscripts.read")(function* (
  input: SessionRead,
  readerId: string,
) {
  const link = input.ref ? parseSessionLink(input.ref) : undefined;
  const requested = link?.sessionId ?? input.sessionId ?? "";
  const { include = ["messages"] } = input;
  const matches = ({ kind }: Item) =>
    include.includes(kind === "tool" ? "tools" : kind === "reasoning" ? "reasoning" : "messages");
  const messageId = link?.messageId;
  const asked = include.filter((kind) => kind !== "messages");
  const reader = chatScope(readerId);
  let found = yield* findChatSession(reader, requested, messageId);
  let sessionId = requested;
  if (!found) {
    sessionId = yield* sessionReferences.resolve(requested, readerId);
    // “parent” can name a permanent chat.
    if (sessionId !== requested) found = yield* findChatSession(reader, sessionId, messageId);
  }
  const start = found ? found.messageId : messageId;
  const selection = { input, matches, ...(start ? { messageId: start } : null) };
  const rows = found
    ? yield* readChatSession(found, selection, asked)
    : {
        sessionId,
        from: "session" as const,
        ...(yield* sessionRows({ ...(yield* findLocation({ sessionId })), sessionId }, selection)),
      };
  if (!found && messageId && !turnStart(rows.items, messageId))
    return yield* fail("This session does not contain the message of this ref");
  const unavailable = asked.filter((kind) => rows.omits.includes(kind));
  const note =
    "note" in rows
      ? rows.note
      : rows.incomplete
        ? `${rows.integration} cannot supply the older part of this session.`
        : undefined;
  const linked = found ? undefined : yield* chain(sessionId);
  const result: SessionReadResult = {
    ...(linked && linked.sessionIds.length > 1 ? linked : null),
    sessionId: rows.sessionId,
    integration: rows.integration,
    from: rows.from,
    ...(note ? { note } : null),
    ...(unavailable.length ? { unavailable } : null),
    ...(yield* pageOf(rows.items, selection)),
  };
  return result;
}, Effect.mapError(asError));

/**
 * What sessions.info adds for a permanent chat, or for a session behind one: which session it is,
 * and where its integration keeps it. Undefined for other sessions, and for readers that may not
 * read it.
 */
export const describeChatSession = Effect.fn("SessionTranscripts.describeChatSession")(function* (
  sessionId: string,
  readerId: string,
) {
  const reader = chatScope(readerId);
  if (!reader) return undefined;
  const found = yield* findChatSession(reader, sessionId).pipe(
    Effect.catchTag("SessionChatError", () => Effect.succeed(undefined)),
  );
  if (!found) return undefined;
  const { source } = found;
  const { target } = yield* chatTarget(source);
  return {
    chatId: source.sideChatId ?? source.chatId,
    sessionId: source.sessionId,
    origin: target ? yield* sessionOrigin(target) : { integration: source.integration },
  };
}, Effect.mapError(asError));
