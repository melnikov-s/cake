import { CakeChatDurable } from "../../services/pi-durable/CakeChatDurable";
import { Effect, Option, Stream } from "effect";
import { chooseTutorPdf } from "../../services/tutor/native-tutor-picker";
import {
  CAKE_CHAT_SESSION_ID,
  TUTOR_SESSION_ID,
} from "../../contracts/cake-chats/cake-chat-identity";
import * as locations from "../../domain/cake-chats/cakeChatLocations";
import * as cakeChatMetadata from "../../domain/cake-chats/cakeChatMetadata";
import * as cakeChatOperations from "../../domain/cake-chats/cakeChatOperations";
import * as cakeChatSideChats from "../../domain/cake-chats/cakeChatSideChats";
import * as requestInspection from "../../domain/cake-chats/requestInspection";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import type { CakeChatRuntimeConfiguration } from "../../services/pi-durable/CakeChatConfiguration";
import { CakeChatComposerPresence } from "../../services/session-catalogs/CakeChatComposerPresence";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { CakeChatRpc } from "../protocol/CakeChatRpc";
import {
  RendererConnection,
  RendererDocumentLifetime,
} from "../protocol/RendererConnectionMiddleware";
import { interactiveModelSubmit } from "./InteractiveModelSubmit";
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

export const makeCakeChatHandlers = (configuration: CakeChatRuntimeConfiguration) => {
  const acquireTutor = cakeChatOperations.acquireTarget(
    { sessionId: TUTOR_SESSION_ID, tools: [] },
    false,
    configuration,
  );
  const bookDirectory = Effect.fn("Tutor.desktopBookDirectory")(function* () {
    const document = yield* Effect.serviceOption(RendererDocumentLifetime);
    if (Option.isSome(document) && !document.value.aborted && configuration.tutorBooksDirectory)
      return { directory: configuration.tutorBooksDirectory, document: document.value };
    return yield* new CakeChatError({
      operation: "tutorPdf",
      message: "Use the local Cake window to access this PDF",
    });
  });
  return CakeChatRpc.of({
    "cakeChats.tutorImportPdf": () =>
      Effect.gen(function* () {
        const { directory, document } = yield* bookDirectory();
        const { connectionId } = yield* RendererConnection;
        const source = yield* chooseTutorPdf(connectionId, document);
        if (!source) return null;
        yield* acquireTutor;
        const durable = yield* CakeChatDurable;
        return yield* durable.importTutorPdf(directory, source, document);
      }).pipe(Effect.scoped, cakeChatMetadata.asError("importTutorPdf")),
    "cakeChats.tutorPdfChunk": ({ bookId, offset }) =>
      Effect.gen(function* () {
        const { directory } = yield* bookDirectory();
        yield* acquireTutor;
        const durable = yield* CakeChatDurable;
        return yield* durable.readTutorPdfChunk(directory, bookId, offset);
      }).pipe(Effect.scoped, cakeChatMetadata.asError("readTutorPdfChunk")),
    "cakeChats.tutorSelect": (input) =>
      acquireTutor.pipe(
        Effect.andThen(Effect.flatMap(CakeChatDurable, (durable) => durable.selectTutor(input))),
        Effect.scoped,
        cakeChatMetadata.asError("selectTutor"),
      ),
    "cakeChats.tutorDiagnosticStatus": (lesson) =>
      acquireTutor.pipe(
        Effect.andThen(
          Effect.flatMap(CakeChatDurable, (durable) => durable.tutorDiagnosticStatus(lesson)),
        ),
        Effect.scoped,
        cakeChatMetadata.asError("tutorDiagnosticStatus"),
      ),
    "cakeChats.tutorStartDiagnostic": (input) =>
      acquireTutor.pipe(
        Effect.andThen(
          Effect.flatMap(CakeChatDurable, (durable) => durable.startTutorDiagnostic(input)),
        ),
        Effect.scoped,
        cakeChatMetadata.asError("startTutorDiagnostic"),
      ),
    "cakeChats.observeTutor": () =>
      Stream.unwrap(
        acquireTutor.pipe(
          Effect.andThen(
            Effect.map(CakeChatDurable, (durable) =>
              durable
                .observeTutor()
                .pipe(
                  Stream.mapError(
                    (error) =>
                      new CakeChatError({ operation: error.operation, message: error.message }),
                  ),
                ),
            ),
          ),
        ),
      ),
    "cakeChats.assistantContext": ({ context }) =>
      withConnection((connectionId) =>
        Effect.flatMap(CakeChatDurable, (durable) =>
          durable.assistantContext(context, connectionId),
        ),
      ).pipe(
        Effect.mapError(
          (error) => new CakeChatError({ operation: error.operation, message: error.message }),
        ),
      ),
    "cakeChats.requestInspection": (input) => requestInspection.inspect(input),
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
    "cakeChats.start": (input) =>
      withConnection((connectionId) =>
        bindRenderer(connectionId, input.sessionId).pipe(
          Effect.andThen(
            admitTurnAttachments(input).pipe(
              Effect.mapError(
                (error) => new CakeChatError({ operation: "start", message: error.message }),
              ),
              Effect.flatMap((admitted) =>
                Effect.flatMap(interactiveModelSubmit(connectionId), (submit) =>
                  cakeChatOperations.start(admitted, configuration, submit),
                ),
              ),
            ),
          ),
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
            input.parentSessionId === TUTOR_SESSION_ID
              ? Effect.fail(
                  new CakeChatError({
                    operation: "startSideChat",
                    message: "Tutor uses a single conversation",
                  }),
                )
              : cakeChatSideChats.start(input, location, connectionId),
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
    "cakeChats.respondControl": ({ controlRequestId, result }) =>
      withConnection((connectionId) =>
        cakeChatOperations.respondControl(connectionId, controlRequestId, result),
      ),
  });
};
