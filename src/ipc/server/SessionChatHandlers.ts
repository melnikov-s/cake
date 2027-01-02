import { Effect } from "effect";
import * as sessionChats from "../../domain/conversations/sessionChats";
import * as agentIds from "../../domain/project-sessions/agentIds";
import * as messageDelivery from "../../domain/conversations/messageDelivery";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";
import { SessionChatRpc } from "../protocol/SessionChatRpc";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import { admitTurnAttachments } from "./AttachmentUploadHandlers";

const deliverError = (message: string) => new SessionChatError({ operation: "deliver", message });
const asDeliverError = Effect.mapError((error: { readonly message: string }) =>
  deliverError(error.message),
);

export const deliverFromRenderer = (
  input: Parameters<typeof sessionChats.deliver>[0],
  delivery: "prompt" | "steer" | "follow-up",
) =>
  Effect.flatMap(RendererConnection, ({ connectionId }) =>
    messageDelivery.deliverOnce(
      { operation: delivery, connectionId, ...input },
      deliverError,
      Effect.gen(function* () {
        const received = yield* messageDelivery.receivedTurn(input.sessionId, input.clientId);
        if (received) return received;
        yield* messageDelivery.openRecipient(input.sessionId);
        yield* sessionChats.bindRenderer(input.sessionId, connectionId);
        const admitted = yield* admitTurnAttachments(input).pipe(asDeliverError);
        return yield* sessionChats.deliver(
          admitted,
          delivery,
          input.applicationGenerated ? "application" : "human",
        );
      }),
    ),
  );

export const sessionChatHandlers = SessionChatRpc.of({
  "sessionChats.prompt": (input) => deliverFromRenderer(input, "prompt"),
  "sessionChats.steer": (input) => deliverFromRenderer(input, "steer"),
  "sessionChats.followUp": (input) => deliverFromRenderer(input, "follow-up"),
  "sessionChats.checkMessage": messageDelivery.checkMessage,
  "sessionChats.withdrawMessage": messageDelivery.withdrawMessage,
  "sessionChats.abort": sessionChats.abort,
  "sessionChats.stopAfterStep": sessionChats.stopAfterStep,
  "sessionChats.history": sessionChats.history,
  "sessionChats.findFiles": sessionChats.findFiles,
  "sessionChats.chatSections": sessionChats.chatSections,
  "sessionChats.chatSubjects": sessionChats.chatSubjects,
  "sessionChats.subjectMessages": sessionChats.subjectMessages,
  "sessionChats.listQueuedMessages": sessionChats.listQueuedMessages,
  "sessionChats.reorderQueuedMessage": sessionChats.reorderQueuedMessage,
  "sessionChats.clearQueue": sessionChats.clearQueue,
  "sessionChats.cancelSteering": sessionChats.cancelSteering,
  "sessionChats.updateQueuedMessage": ({ partId, text, ...target }) =>
    Effect.flatMap(RendererConnection, ({ connectionId }) =>
      sessionChats.updateQueuedMessage(target, partId, text, connectionId),
    ),
  "sessionChats.setQueuePaused": ({ paused, ...target }) =>
    sessionChats.setQueuePaused(target, paused),
  "sessionChats.removeQueuedMessage": ({ partId, ...target }) =>
    sessionChats.removeQueuedMessage(target, partId),
  "sessionChats.steerQueuedMessage": ({ partId, ...target }) =>
    sessionChats.steerQueuedMessage(target, partId),
  "sessionChats.sendQueuedMessageNow": ({ partId, confirmSharedRun, ...target }) =>
    sessionChats.sendQueuedMessageNow(target, partId, confirmSharedRun),
  "sessionChats.queueCommand": sessionChats.queueCommand,
  "sessionChats.fullLink": ({ href }) =>
    agentIds
      .fullLink(href)
      .pipe(
        Effect.mapError(({ message }) => new SessionChatError({ operation: "openLink", message })),
      ),
  "sessionChats.inspect": sessionChats.inspect,
  "sessionChats.readAttachment": sessionChats.readAttachment,
  "sessionChats.compact": ({ instructions, ...target }) =>
    sessionChats.compact(target, instructions),
  "sessionChats.editMessage": (input) =>
    Effect.flatMap(RendererConnection, ({ connectionId }) =>
      messageDelivery.deliverOnce(
        { operation: "edit", connectionId, ...input },
        deliverError,
        Effect.gen(function* () {
          const received = yield* messageDelivery.receivedTurn(input.sessionId, input.clientId);
          if (received) return received;
          const admitted = yield* admitTurnAttachments(input).pipe(asDeliverError);
          yield* messageDelivery.openRecipient(input.sessionId);
          return yield* sessionChats.editMessage(admitted);
        }),
      ),
    ),
  "sessionChats.setUserMessageMarkdown": ({ entryId, renderAsMarkdown, ...target }) =>
    sessionChats.setUserMessageMarkdown(target, entryId, renderAsMarkdown),
  "sessionChats.applyConfiguration": ({ configuration, stopWork, ...target }) =>
    sessionChats.applyConfiguration(target, configuration, stopWork),
  "sessionChats.setModel": ({ provider, modelId, stopWork, ...target }) =>
    sessionChats.setModel(target, provider, modelId, stopWork),
  "sessionChats.setThinkingLevel": ({ level, ...target }) =>
    sessionChats.setThinkingLevel(target, level),
  "sessionChats.setFastMode": ({ enabled, ...target }) => sessionChats.setFastMode(target, enabled),
});
