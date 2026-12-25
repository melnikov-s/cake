import { Effect, Option } from "effect";
import {
  ChatMemoryError,
  type ChatMessage,
  type ChatSource,
} from "../../contracts/cake-chats/chat-memory";
import type {
  MemorySource,
  MemorySourceItem,
  MemorySourceResult,
} from "../../contracts/cake-chats/chat-memory-operations";
import { chatDate } from "../../contracts/cake-chats/chat-memory-prompt";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { readColdPage } from "../../services/integrations/history";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { attachedPartSummary } from "../../utils/attachment-summary";
import { messageText } from "./chatMemory";
import { fitting, shorten, type RecallContext } from "./chatMemoryRecall";

export interface SourceContext extends RecallContext {
  /** Where the integration keeps this session, if no binding says so. */
  readonly sourceLocation: (source: ChatSource) => Effect.Effect<SourceLocation | undefined>;
}
interface SourceLocation {
  readonly workingDirectory: string;
  readonly sessionDirectory: string;
}

const ITEMS = 30;
const ITEM_CHARS = 2_000;
const DIALOGUE_CHARS = 6_000;
const EXACT_CHARS = 20_000;

interface Item {
  readonly id: string;
  readonly kind: MemorySourceItem["kind"];
  readonly text: string;
  readonly tool?: string;
  readonly state?: string;
  readonly messageId?: string;
}

const fail = (message: string) => new ChatMemoryError({ operation: "source", message });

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

function sourceItem(part: UiPart): readonly Item[] {
  const { id } = part;
  switch (part.kind) {
    case "text":
      return [
        {
          id,
          kind: part.role,
          text: part.text,
          ...(part.entryId ? { messageId: part.entryId } : null),
        },
      ];
    case "reasoning":
      return [{ id, kind: "reasoning", text: part.text }];
    case "tool":
      return [
        {
          id,
          kind: "tool",
          tool: [part.name, part.command].filter(Boolean).join(" "),
          state: part.state,
          text: toolText(part),
        },
      ];
    case "command":
      return [
        {
          id,
          kind: "tool",
          tool: "bash",
          state: part.state,
          text: `Input:\n${part.command}\nOutput:\n${part.output}`,
        },
      ];
    case "context":
      return [{ id, kind: "note", text: `${part.title}\n${part.text}` }];
    case "skill":
      return [{ id, kind: "note", text: `Skill ${part.name}\n${part.content}` }];
    case "notice":
      return [{ id, kind: "note", text: [part.title, part.detail].filter(Boolean).join("\n") }];
    case "compaction":
      return [{ id, kind: "note", text: `Compaction\n${part.summary}` }];
    case "annotation":
    case "attachment":
      return [{ id, kind: "note", text: attachedPartSummary(part) }];
    default:
      return [];
  }
}

const savedItem = ({ key, role, messageId, ...message }: ChatMessage): Item => ({
  id: key,
  kind: role,
  text: messageText(message),
  ...(messageId ? { messageId } : null),
});

/** Everything the integration still has of a session, or why that is nothing. */
const sessionItems = Effect.fn("ChatMemory.sessionItems")(function* (
  source: ChatSource,
  sourceLocation: SourceContext["sourceLocation"],
) {
  if (source.reason === "import")
    return { gone: "This dialogue was imported from Cake's previous chat storage" };
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const bound = Option.isSome(bindings) ? yield* bindings.value.get(source.sessionId) : undefined;
  const gone = `${source.integration} no longer has this session`;
  if (bound?.deleted) return { gone };
  const location = bound ?? (yield* sourceLocation(source));
  if (!location) return { gone: "Cake does not know where this session was saved" };
  const target = {
    sessionId: source.sessionId,
    workingDirectory: location.workingDirectory,
    sessionDirectory: location.sessionDirectory,
  };
  const sessions = yield* CakeSessionRuntimes;
  return yield* Effect.gen(function* () {
    const preview = yield* sessions.inspect(target);
    const pages = [preview.parts];
    for (let cursor = preview.historyCursor; bound && cursor !== undefined;) {
      const page = yield* readColdPage(bound, cursor);
      pages.unshift(page.parts);
      cursor = page.cursor === cursor ? undefined : page.cursor;
    }
    const items = pages.flat().flatMap(sourceItem);
    // An integration can answer for a deleted session with nothing but a notice about it.
    return items.some(({ kind }) => kind !== "note") ? { items } : { gone };
  }).pipe(
    Effect.catch((error) =>
      sessions.hasTranscript(target).pipe(
        Effect.catch(() => Effect.succeed(true)),
        Effect.map((exists) => ({
          gone: exists ? `This session could not be read: ${error.message}` : gone,
        })),
      ),
    ),
  );
});

/** Another side chat's dialogue is private until it is merged, and so is the session behind it. */
const isVisible = (sideChatId: string | undefined, scope: ChatScope) =>
  sideChatId === undefined || sideChatId === scope.sideChatId;

const locate = Effect.fnUntraced(function* (
  scope: ChatScope,
  { ref, sessionId }: Pick<MemorySource, "ref" | "sessionId">,
) {
  const memory = yield* ChatMemoryStorage;
  const link = ref ? parseSessionLink(ref) : undefined;
  const message = link?.messageId
    ? yield* memory.message(link.sessionId, link.messageId)
    : undefined;
  if (ref && (!message || !isVisible(message.sideChatId, scope)))
    return yield* fail("No saved message has this ref. Use one from memory.read or memory.search");
  const id = message?.sourceSessionId ?? sessionId;
  const source = id === undefined ? undefined : yield* memory.source(id);
  if (!source) return yield* fail(`Unknown source session ${id ?? ""}`);
  const dialogue = (yield* memory.sourceMessages(source.sessionId)).filter((item) =>
    isVisible(item.sideChatId, scope),
  );
  if (!isVisible(source.sideChatId, scope) && !dialogue.length)
    return yield* fail(`Unknown source session ${source.sessionId}`);
  return { source, dialogue, message };
});

/** A message starts its page with the user message it belongs to, so its tool calls follow. */
function turnStart(items: readonly Item[], { messageId }: ChatMessage) {
  const at = items.findIndex((item) => item.messageId === messageId);
  if (messageId === undefined || at < 0) return undefined;
  const start = items.slice(0, at + 1).findLastIndex(({ kind }) => kind === "user");
  return Math.max(start, 0);
}

const present = (item: Item): MemorySourceItem => ({
  id: item.id,
  kind: item.kind,
  ...(item.tool ? { tool: item.tool } : null),
  ...(item.state ? { state: item.state } : null),
  ...shorten(
    item.text,
    item.kind === "user" || item.kind === "assistant" ? DIALOGUE_CHARS : ITEM_CHARS,
  ),
});

const pageOf = Effect.fnUntraced(function* (
  items: readonly Item[],
  { before, after, itemId, offset = 0, limit = ITEMS }: MemorySource,
  anchor: number | undefined,
) {
  const position = Effect.fnUntraced(function* (id: string) {
    const index = items.findIndex((item) => item.id === id);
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
  const start = after ? (yield* position(after)) + 1 : before ? undefined : anchor;
  let window: readonly MemorySourceItem[];
  let first: number;
  if (start === undefined) {
    const end = before ? yield* position(before) : items.length;
    const newest = items.slice(Math.max(0, end - limit), end).map(present);
    window = newest.slice(newest.length - fitting(newest.map(({ text }) => text.length)));
    first = end - window.length;
  } else {
    const next = items.slice(start, start + limit).map(present);
    window = next.slice(0, fitting(next.map(({ text }) => text.length).toReversed()));
    first = start;
  }
  const oldest = window[0];
  const newest = window.at(-1);
  return {
    items: window,
    ...(first > 0 && oldest ? { before: oldest.id } : null),
    ...(first + window.length < items.length && newest ? { after: newest.id } : null),
  };
});

/** What happened in the session behind a message. If the session is gone, its saved dialogue. */
export const source = Effect.fn("ChatMemory.source")(function* (
  context: SourceContext,
  input: MemorySource,
): Effect.fn.Return<MemorySourceResult, ChatMemoryError, CakeSessionRuntimes | ChatMemoryStorage> {
  const { source, dialogue, message } = yield* locate(context.scope, input);
  const session = yield* sessionItems(source, context.sourceLocation).pipe(
    Effect.catch((error) =>
      Effect.succeed({ gone: `This session could not be read: ${error.message}` }),
    ),
  );
  const saved = dialogue.map(savedItem);
  const inSession = "items" in session ? session.items : undefined;
  const anchor = inSession && message ? turnStart(inSession, message) : undefined;
  const problem =
    "gone" in session
      ? session.gone
      : message && anchor === undefined
        ? "The session no longer contains this message"
        : undefined;
  const from = problem === undefined ? ("session" as const) : ("saved-dialogue" as const);
  const page = yield* pageOf(
    from === "session" ? (inSession ?? []) : saved,
    input,
    from === "session" ? anchor : message && turnStart(saved, message),
  );
  return {
    sessionId: source.sessionId,
    integration: source.integration,
    started: chatDate(source.startedAt, context),
    from,
    ...(problem === undefined
      ? null
      : {
          note: `${problem}. Its tool calls and reasoning are unavailable; this is the dialogue Cake saved.`,
        }),
    ...page,
  };
});
