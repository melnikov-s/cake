import { Effect, Stream } from "effect";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import * as messageDelivery from "../../domain/conversations/messageDelivery";
import * as locations from "../../domain/cake-chats/cakeChatLocations";
import * as cakeChatMetadata from "../../domain/cake-chats/cakeChatMetadata";
import * as cakeChatOperations from "../../domain/cake-chats/cakeChatOperations";
import * as cakeChatSideChats from "../../domain/cake-chats/cakeChatSideChats";
import * as ephemeralInstructions from "../../domain/cake-chats/ephemeralInstructions";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import type { CakeChatRuntimeConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { ChatVoicePresence } from "../../services/cake-chats/ChatVoicePresence";
import { CakeChatComposerPresence } from "../../services/session-catalogs/CakeChatComposerPresence";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { CakeChatRpc } from "../protocol/CakeChatRpc";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";
import { admitTurnAttachments } from "./AttachmentUploadHandlers";

const withConnection = <A, E, R>(operation: (connectionId: number) => Effect.Effect<A, E, R>) =>
  Effect.flatMap(RendererConnection, ({ connectionId }) => operation(connectionId));

const bindRenderer = (connectionId: number, sessionId: string) =>
  Effect.flatMap(RendererRequestCoordinator, (rendererRequests) =>
    rendererRequests.bind({ _tag: "CakeChatSession", sessionId }, connectionId),
  ).pipe(
    Effect.mapError(
      (error) => new CakeChatError({ operation: "bindRenderer", message: error.message }),
    ),
  );

const startError = (message: string) => new CakeChatError({ operation: "start", message });

export const makeCakeChatHandlers = (configuration: CakeChatRuntimeConfiguration) =>
  CakeChatRpc.of({
    "cakeChats.observeCatalog": (query) =>
      Stream.unwrap(cakeChatMetadata.observeCatalog(query, configuration.location)),
    "cakeChats.lookup": ({ sessionId }) =>
      cakeChatMetadata.lookup(sessionId, configuration.location),
    "cakeChats.inspect": ({ sessionId }) =>
      cakeChatMetadata.inspect(sessionId, configuration.location),
    "cakeChats.callCakeOperation": ({ sessionId, command, input }) =>
      cakeChatOperations.callCakeOperation(sessionId, command, input, configuration),
    "cakeChats.open": (target) =>
      withConnection((connectionId) =>
        cakeChatOperations.open(target, configuration).pipe(
          Effect.tap(() => bindRenderer(connectionId, target.sessionId)),
          Effect.asVoid,
        ),
      ),
    "cakeChats.observeControls": (target) =>
      Stream.unwrap(
        withConnection((connectionId) => cakeChatOperations.observeControls(target, connectionId)),
      ),
    "cakeChats.observeEphemeralInstructions": ({ sessionId }) =>
      Stream.unwrap(ephemeralInstructions.observe(sessionId)),
    "cakeChats.changeEphemeralInstructions": ({ sessionId, change }) =>
      ephemeralInstructions.change(sessionId, change),
    "cakeChats.start": (input) =>
      withConnection((connectionId) =>
        messageDelivery.deliverOnce(
          { operation: "cakeChats.start", connectionId, ...input },
          startError,
          Effect.gen(function* () {
            const received = yield* messageDelivery.receivedTurn(input.sessionId, input.clientId);
            if (received) return received;
            const admitted = yield* admitTurnAttachments(input).pipe(
              Effect.mapError((error) => startError(error.message)),
            );
            yield* bindRenderer(connectionId, input.sessionId);
            return yield* cakeChatOperations.start(admitted, configuration);
          }),
        ),
      ),
    "cakeChats.observeSideChatMetadata": ({ sessionId = CAKE_CHAT_SESSION_ID }) =>
      Stream.unwrap(
        Effect.flatMap(locations.resolve(configuration.location, sessionId), (location) =>
          cakeChatSideChats.observeMetadata(location, sessionId),
        ),
      ),
    "cakeChats.observeSideChats": ({ sessionId = CAKE_CHAT_SESSION_ID }) =>
      Stream.unwrap(
        Effect.flatMap(locations.resolve(configuration.location, sessionId), (location) =>
          cakeChatSideChats.observeCatalog(location, sessionId),
        ),
      ),
    "cakeChats.startSideChat": (input) =>
      withConnection((connectionId) =>
        Effect.flatMap(
          locations.resolve(configuration.location, input.parentSessionId ?? CAKE_CHAT_SESSION_ID),
          (location) =>
            messageDelivery.startSideChatOnce(
              {
                operation: "cakeChats.startSideChat",
                connectionId,
                sessionId: input.parentSessionId ?? CAKE_CHAT_SESSION_ID,
                clientId: input.clientId,
                workingDirectory: location.workingDirectory,
              },
              (message) => new CakeChatError({ operation: "startSideChat", message }),
              cakeChatSideChats.start(input, location, connectionId),
            ),
        ),
      ),
    "cakeChats.setUnread": ({ unread, sessionId = CAKE_CHAT_SESSION_ID }) =>
      locations
        .resolve(configuration.location, sessionId)
        .pipe(Effect.andThen(cakeChatMetadata.setUnread(unread, sessionId))),
    // Advisory presence: hosts without the service simply never hold deliveries.
    "cakeChats.setComposing": ({ composing, sessionId }) =>
      Effect.serviceOption(CakeChatComposerPresence).pipe(
        Effect.flatMap((presence) =>
          presence._tag === "Some"
            ? presence.value.setComposing(composing, sessionId)
            : Effect.void,
        ),
      ),
    "cakeChats.reportVoice": ({ sessionId, voiceId, report }) =>
      Effect.serviceOption(ChatVoicePresence).pipe(
        Effect.flatMap((presence) =>
          presence._tag === "Some"
            ? presence.value.report(sessionId, voiceId, report)
            : Effect.void,
        ),
      ),
    "cakeChats.respondControl": ({ controlRequestId, result }) =>
      withConnection((connectionId) =>
        cakeChatOperations.respondControl(connectionId, controlRequestId, result),
      ),
  });
