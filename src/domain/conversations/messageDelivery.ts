import { Effect, Option } from "effect";
import type { DiscussionSessionAcceptedTurn } from "../../contracts/discussion-sessions/discussion-session-data";
import {
  isCakeChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { SessionChatError, TurnId } from "../../contracts/conversations/conversation-data";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../services/integrations/CakeSessionRuntimes";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { DeliveredMessages } from "../../services/storage/DeliveredMessages";
import * as cakeChatTargets from "../cake-chats/cakeChatTargets";
import { chatStorage } from "../cake-chats/chatForks";
import { chatScope } from "../cake-chats/chatTranscript";
import {
  acquireBySessionId,
  projectSideChatParent,
  startedSideChat,
} from "../discussion-sessions/discussionSessions";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import {
  acquireMaintenanceTarget,
  acquireTarget,
  restoreIfResolved,
} from "../project-sessions/projectSessionOperations";

const deliverError = (cause: { readonly message: string; readonly missing?: true | undefined }) =>
  new SessionChatError({
    operation: "deliver",
    message: cause.missing ? "This session no longer exists." : cause.message,
  });

interface SentMessage {
  /** The window or browser that sent it. */
  readonly connectionId: number;
  readonly operation: string;
  readonly sessionId: string;
  readonly clientId?: string | undefined;
}

/** Notes the sender of a message for its turn, before the agent can act on it. A page that sends
 * the message again after it reconnected is the same sender on a new connection. */
const fromSender = Effect.fn("MessageDelivery.fromSender")(function* <A, E, R>(
  { clientId, connectionId, operation, sessionId }: SentMessage,
  turnOf: (accepted: A) => string,
  deliver: Effect.Effect<A, E, R>,
) {
  // With "Session turn accepted" this tells how long Cake itself took.
  yield* Effect.logInfo("Message received", { messageId: clientId, sessionId, operation });
  const { recordSender } = yield* RendererRequestCoordinator;
  if (clientId !== undefined) yield* recordSender(clientId, connectionId);
  return yield* deliver.pipe(
    // Commands and messages without an ID get their turn's ID from the agent.
    Effect.tap((accepted) =>
      turnOf(accepted) === clientId ? Effect.void : recordSender(turnOf(accepted), connectionId),
    ),
  );
});

const takenBack = "This message was taken back before it was sent.";

/**
 * Runs a person's message once per sender ID, however often its request arrives. The delivery
 * outlives the request, so a phone that loses its connection does not cancel it.
 */
export const deliverOnce = Effect.fn("MessageDelivery.deliverOnce")(function* <E, R>(
  message: SentMessage,
  failure: (message: string) => E,
  deliver: Effect.Effect<TurnId, E, R>,
) {
  const { operation, sessionId, clientId } = message;
  if (clientId === undefined)
    return yield* fromSender(message, (turnId) => turnId, Effect.scoped(deliver));
  const once = (yield* DeliveredMessages).once(
    { id: clientId, operation, sessionId },
    {
      withdrawn: () => failure(takenBack),
      turnId: (turnId) => turnId,
      repeated: (turnId) => Effect.succeed(TurnId.make(turnId)),
    },
    // The request's own scope ends when its connection does.
    Effect.scoped(deliver),
  );
  return yield* fromSender(message, (turnId) => turnId, once);
});

/** `deliverOnce` for the message that starts a side chat. A repeat finds the side chat again. */
export const startSideChatOnce = Effect.fn("MessageDelivery.startSideChatOnce")(function* <E, R>(
  message: SentMessage & { readonly workingDirectory: string },
  failure: (message: string) => E,
  start: Effect.Effect<typeof DiscussionSessionAcceptedTurn.Type, E, R>,
) {
  const { operation, sessionId, clientId, workingDirectory } = message;
  if (clientId === undefined)
    return yield* fromSender(message, ({ turnId }) => turnId, Effect.scoped(start));
  const once = (yield* DeliveredMessages).once(
    { id: clientId, operation, sessionId },
    {
      withdrawn: () => failure(takenBack),
      turnId: ({ turnId }) => turnId,
      repeated: () =>
        startedSideChat(workingDirectory, sessionId, clientId).pipe(
          Effect.mapError((error) => failure(error.message)),
        ),
    },
    Effect.scoped(start),
  );
  return yield* fromSender(message, ({ turnId }) => turnId, once);
});

/**
 * Opens the chat a message is for. After a reconnect or a backend restart a waiting message can
 * arrive before any view has opened its chat. Sending to a resolved session restores it, also when
 * something already has it open to read.
 */
export const openRecipient = Effect.fn("MessageDelivery.openRecipient")(function* (
  sessionId: string,
) {
  const chat = yield* openChat(sessionId);
  if (chat) return chat;
  const location = yield* findLocation({ sessionId }).pipe(Effect.option);
  if (Option.isSome(location)) yield* restoreIfResolved({ sessionId });
  const current = yield* openSession(sessionId);
  if (current) return current;
  return yield* acquireTarget(yield* findLocation({ sessionId }), sessionId, false);
}, Effect.mapError(deliverError));

/** Undefined for a session that is no Cake Chat, Project Chat or side chat. */
const openChat = Effect.fn("MessageDelivery.openChat")(function* (sessionId: string) {
  if (isCakeChatSessionId(sessionId)) return yield* cakeChatTargets.acquireAvailable(sessionId);
  if (isCakeChatSideChatId(sessionId) || (yield* projectSideChatParent(sessionId)))
    return yield* acquireBySessionId(sessionId);
  return undefined;
}, Effect.mapError(deliverError));

/** Joins a session that is open. Subagents and other private sessions have no location to open. */
const openSession = Effect.fn("MessageDelivery.openSession")(function* (sessionId: string) {
  return yield* (yield* CakeSessionRuntimes)
    .acquireSession(sessionId)
    .pipe(Effect.catch(() => Effect.succeed(undefined)));
});

/** Opens a chat only to look at it. A resolved session keeps its archive and has no checkout. */
const openToRead = Effect.fn("MessageDelivery.openToRead")(function* (sessionId: string) {
  const current = (yield* openChat(sessionId)) ?? (yield* openSession(sessionId));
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
    // The delivery that may follow opens the chat for itself.
    Effect.scoped,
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
