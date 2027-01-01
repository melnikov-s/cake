import { Effect } from "effect";
import type { ChatMessage } from "../../contracts/cake-chats/chat-memory";
import { savedMessageId } from "../../contracts/cake-chats/chat-memory-operations";
import { chatDate, type ChatClock } from "../../contracts/cake-chats/chat-memory-prompt";
import {
  latestMessageText,
  type LatestMessage,
} from "../../contracts/cake-chats/latest-messages-text";
import { readMessageReply } from "../../contracts/conversations/task-input";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";
import { replyAttachment } from "../../utils/attachment-summary";

/** What a new session gets of the conversation before it, in tokens. */
const LATEST_MESSAGES_TOKENS = 2_000;
/** A spoken conversation goes on in the middle of a thought, with no time to look things up. */
export const VOICE_LATEST_MESSAGES_TOKENS = 6_000;
const CHARS_PER_TOKEN = 4;
/** Less than this of a message says too little. */
const SHORTEST = 400;
/** More never fit. */
const CANDIDATES = 200;

/**
 * The end of a chat's own conversation, oldest first, for the instructions of a new session. It
 * has what memory saved: no tool calls, no reasoning and no messages from other agents. Undefined
 * if nothing was said yet.
 */
export const latestMessages = Effect.fn("ChatMemory.latestMessages")(function* (input: {
  readonly scope: ChatScope;
  readonly clock: ChatClock;
  /** Turns that the new session is about to get. */
  readonly exceptTurnIds: readonly string[];
  /** The text of something the user attached, if it is still there. */
  readonly readAttachment: (reference: string) => Effect.Effect<string | undefined>;
  readonly tokens?: number;
}) {
  const { scope, clock, exceptTurnIds, readAttachment, tokens = LATEST_MESSAGES_TOKENS } = input;
  const space = tokens * CHARS_PER_TOKEN;
  /** What the user's last message can take beyond that. */
  const lastMessageSpace = space / 2;
  const memory = yield* ChatMemoryStorage;
  const wanted = { scope, exceptTurnIds };
  const newest = yield* memory.latestMessages({ ...wanted, limit: CANDIDATES });
  const [lastOfUser] = yield* memory.latestMessages({ ...wanted, role: "user", limit: 1 });

  /** Memory has only a reference to what a reply quotes. */
  const quoted = Effect.fnUntraced(function* (attached: string | undefined) {
    const reply = replyAttachment(attached);
    const content = reply && (yield* readAttachment(reply.reference));
    const quote = content === undefined ? undefined : readMessageReply(content);
    if (!reply || !quote) return undefined;
    const original = yield* memory.message(scope.chatId, quote.entryId);
    const known =
      original?.sideChatId === undefined || original.sideChatId === scope.sideChatId
        ? original
        : undefined;
    return {
      quote: {
        ...(known ? { id: savedMessageId("m", known.id) } : null),
        text: known?.text || quote.text,
      },
      attached: reply.others,
    };
  });
  const view = Effect.fnUntraced(function* ({ id, role, createdAt, text, attached }: ChatMessage) {
    return {
      id: savedMessageId("m", id),
      role,
      at: chatDate(createdAt, clock),
      text,
      ...(attached ? { attached } : null),
      ...(yield* quoted(attached)),
    } satisfies LatestMessage;
  });

  const shown: string[] = [];
  let left = space;
  let hasLastOfUser = lastOfUser === undefined;
  for (const message of newest) {
    const isLastOfUser = message.id === lastOfUser?.id;
    const room = left + (isLastOfUser ? lastMessageSpace : 0);
    const seen = yield* view(message);
    const whole = latestMessageText(seen);
    if (whole.length > room && room < SHORTEST) break;
    const text = whole.length > room ? latestMessageText(seen, room) : whole;
    shown.push(text);
    left -= text.length;
    hasLastOfUser ||= isLastOfUser;
  }
  if (lastOfUser && !hasLastOfUser)
    shown.push(
      "[Messages left out here]",
      latestMessageText(yield* view(lastOfUser), Math.max(0, left) + lastMessageSpace),
    );
  const text = shown.toReversed().join("\n");
  yield* Effect.annotateCurrentSpan({ messages: shown.length, characters: text.length });
  return text || undefined;
});
