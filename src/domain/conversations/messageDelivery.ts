import { Effect, Option, type Schema } from "effect";
import {
  isCakeChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { SessionChatError, TurnId } from "../../contracts/conversations/conversation-data";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../services/integrations/CakeSessionRuntimes";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { DeliveredMessages } from "../../services/storage/DeliveredMessages";
import * as cakeChatTargets from "../cake-chats/cakeChatTargets";
import { chatStorage } from "../cake-chats/chatForks";
import { chatScope } from "../cake-chats/chatTranscript";
import {
  acquireBySessionId,
  projectSideChatParent,
} from "../discussion-sessions/discussionSessions";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import {
  acquireMaintenanceTarget,
  prepareAgentCommand,
} from "../project-sessions/projectSessionOperations";

const deliverError = (cause: { readonly message: string }) =>
  new SessionChatError({ operation: "deliver", message: cause.message });

/**
 * Runs a person's message once per sender ID, however often its request arrives. The delivery
 * outlives the request, so a phone that loses its connection does not cancel it.
 */
export const deliverOnce = Effect.fn("MessageDelivery.deliverOnce")(function* <A, I, E, R>(
  message: {
    readonly operation: string;
    readonly sessionId: string;
    readonly clientId?: string | undefined;
  },
  options: { readonly result: Schema.Codec<A, I>; readonly withdrawn: (message: string) => E },
  deliver: Effect.Effect<A, E, R>,
) {
  if (message.clientId === undefined) return yield* Effect.scoped(deliver);
  return yield* (yield* DeliveredMessages).once(
    { id: message.clientId, operation: message.operation, sessionId: message.sessionId },
    {
      result: options.result,
      withdrawn: () => options.withdrawn("This message was taken back before it was sent."),
    },
    // The request's own scope ends when its connection does.
    Effect.scoped(deliver),
  );
});

/**
 * Opens the chat a message is for. After a reconnect or a backend restart a waiting message can
 * arrive before any view has opened its chat. Sending to a resolved session restores it.
 */
export const openRecipient = Effect.fn("MessageDelivery.openRecipient")(function* (
  sessionId: string,
) {
  const current = yield* openUnresolved(sessionId);
  return current ?? (yield* prepareAgentCommand({ sessionId }).pipe(Effect.mapError(deliverError)));
});

/** Undefined for a Project Session that is not open here: its archive decides what may happen. */
const openUnresolved = Effect.fn("MessageDelivery.openUnresolved")(function* (sessionId: string) {
  if (isCakeChatSessionId(sessionId))
    return yield* cakeChatTargets.acquireAvailable(sessionId).pipe(Effect.mapError(deliverError));
  if (
    isCakeChatSideChatId(sessionId) ||
    (yield* projectSideChatParent(sessionId).pipe(Effect.mapError(deliverError)))
  )
    return yield* acquireBySessionId(sessionId).pipe(Effect.mapError(deliverError));
  // Subagents and other private sessions have no location, so they stay closed.
  return yield* (yield* CakeSessionRuntimes)
    .acquireSession(sessionId)
    .pipe(Effect.catch(() => Effect.succeed(undefined)));
});

/** Opens a chat only to look at it. A resolved session keeps its archive and has no checkout. */
const openToRead = Effect.fn("MessageDelivery.openToRead")(function* (sessionId: string) {
  const current = yield* openUnresolved(sessionId);
  if (current) return current;
  return yield* acquireMaintenanceTarget(yield* findLocation({ sessionId }), sessionId);
}, Effect.mapError(deliverError));

/**
 * Whether the agent already has this input. The record of delivered messages is written just after
 * the agent accepts one, so Cake can stop in between.
 */
const isReceived = Effect.fn("MessageDelivery.isReceived")(function* (
  handle: CakeSessionHandle,
  sessionId: string,
  messageId: string,
) {
  const receipt = yield* handle.inputReceipt?.(messageId) ?? Effect.succeed(undefined);
  if (receipt) return true;
  // A permanent chat moves between sessions, and only its memory covers the earlier ones.
  const scope = chatScope(sessionId);
  if (!scope) return false;
  return yield* Effect.flatMap(ChatMemoryStorage, (memory) =>
    memory.turns(scope, [messageId]),
  ).pipe(
    Effect.provideContext(yield* chatStorage(scope.chatId)),
    Effect.map((turns) => turns.length > 0),
  );
}, Effect.mapError(deliverError));

/** The turn of a message its chat already has. A chat that cannot be opened has none. */
export const receivedTurn = Effect.fn("MessageDelivery.receivedTurn")(function* (
  sessionId: string,
  messageId: string | undefined,
) {
  if (messageId === undefined) return undefined;
  const received = yield* openToRead(sessionId).pipe(
    Effect.flatMap((handle) => isReceived(handle, sessionId, messageId)),
    Effect.option,
  );
  return Option.getOrElse(received, () => false) ? TurnId.make(messageId) : undefined;
});

/** Says whether Cake has a message, for a sender that lost the answer. */
export const checkMessage = Effect.fn("MessageDelivery.checkMessage")(function* (input: {
  readonly sessionId: string;
  readonly messageId: string;
}) {
  const known = yield* (yield* DeliveredMessages).check(input.messageId);
  if (known !== "unknown") return known;
  return (yield* receivedTurn(input.sessionId, input.messageId)) ? ("delivered" as const) : known;
});

/** Takes back a message that may still be on its way. One that arrived stays delivered. */
export const withdrawMessage = Effect.fn("MessageDelivery.withdrawMessage")(function* (input: {
  readonly sessionId: string;
  readonly messageId: string;
}) {
  const messages = yield* DeliveredMessages;
  yield* messages.stop(input.messageId);
  if ((yield* checkMessage(input)) === "delivered") return "delivered" as const;
  return yield* messages.withdraw({
    id: input.messageId,
    sessionId: input.sessionId,
    operation: "withdraw",
  });
});
