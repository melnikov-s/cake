import { TUTOR_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type { InteractiveModelSubmit } from "../conversations/interactiveModelPrompt";
import { Effect, Stream, type Schema } from "effect";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import { cakeChatControlTools } from "../../contracts/application/window-control-definitions";
import { prepareForChat } from "../projects/projectTodos";
import { CakeSessionRuntimes } from "../../services/pi/CakeSessionRuntimes";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import * as cakeChatRuntime from "./cakeChatRuntime";
import type { CakeChatRuntimeConfiguration } from "../../services/pi-durable/CakeChatConfiguration";
import {
  acquire as acquireConversation,
  deliverWhenAvailable,
  observe as observeConversationUpdates,
  projectAttachments,
  projectPreviewSnapshot,
  TurnId,
} from "../conversations/conversations";
import {
  CakeChatError,
  type CakeChatStartInput,
  type CakeChatTarget,
} from "../../contracts/cake-chats/cake-chat-data";
import * as cakeChatLocations from "./cakeChatLocations";
import { asError, publishCatalogChange, sessionNamespace } from "./cakeChatMetadata";
import { prepareTaskInputs } from "../conversations/taskInputs";

export const acquireTarget = Effect.fn("CakeChats.acquireTarget")(function* (
  target: CakeChatTarget,
  newSession: boolean,
  configuration: CakeChatRuntimeConfiguration,
  initialConfiguration?: ChatConfiguration,
) {
  const location = yield* cakeChatLocations.resolve(configuration.location, target.sessionId);
  const sessions = yield* CakeSessionRuntimes;
  const options = yield* cakeChatRuntime
    .acquireOptions({
      configuration: { ...configuration, location },
      target,
      newSession,
      initialConfiguration,
    })
    .pipe(asError("acquire"));
  return yield* acquireConversation(sessions, options).pipe(asError("acquire"));
});

export const callCakeOperation = Effect.fn("CakeChats.callCakeOperation")(function* (
  sessionId: string,
  command: string,
  input: JsonObject,
  configuration: CakeChatRuntimeConfiguration,
) {
  const handle = yield* acquireTarget(
    { sessionId, tools: cakeChatControlTools() },
    false,
    configuration,
  );
  return yield* handle.callCakeOperation(command, input).pipe(asError("callCakeOperation"));
});

export const open = Effect.fn("CakeChats.open")(function* (
  target: CakeChatTarget,
  configuration: CakeChatRuntimeConfiguration,
) {
  yield* acquireTarget(target, false, configuration);
});

export const observeConversation = Effect.fn("CakeChats.observeConversation")(function* (
  target: CakeChatTarget,
  configuration: CakeChatRuntimeConfiguration,
) {
  const catalogs = yield* SessionCatalogChanges;
  const live = Stream.unwrap(
    acquireTarget(target, false, configuration).pipe(Effect.map(observeConversationUpdates)),
  );
  const location = yield* cakeChatLocations.resolve(configuration.location, target.sessionId);
  const sessions = yield* CakeSessionRuntimes;
  const query = {
    ...location,
    sessionId: target.sessionId,
    direct: true as const,
    cakeChatSessionId: target.sessionId,
  };
  // Already-live chats must begin with current streaming/queue facts. Cold chats
  // can show Pi-owned originals without waiting for resource/MCP/model startup.
  const current = yield* sessions.hasCurrent(query);
  const persisted = current
    ? undefined
    : yield* sessions.catalogEntry(query, target.sessionId).pipe(asError("observeConversation"));
  const updates = persisted
    ? Stream.succeed({
        _tag: "Preview" as const,
        revision: 0,
        snapshot: projectPreviewSnapshot(
          yield* sessions.inspect(query).pipe(asError("observeConversation")),
        ),
      }).pipe(Stream.concat(live))
    : live;
  return updates.pipe(
    Stream.tap((update) =>
      update._tag === "Event" && update.event._tag === "TurnSettled"
        ? catalogs.publish({
            _tag: "CakeChatSessionChanged",
            sessionId: target.sessionId,
            resolved: false,
          })
        : Effect.void,
    ),
    Stream.mapError(
      (error) => new CakeChatError({ operation: "observeConversation", message: String(error) }),
    ),
  );
});

export const observeControls = Effect.fn("CakeChats.observeControls")(function* (
  target: CakeChatTarget,
  connectionId?: number,
) {
  const rendererRequests = yield* RendererRequestCoordinator;
  return rendererRequests.cakeChatControlSnapshots(connectionId).pipe(
    Stream.map((requests) => ({
      _tag: "Snapshot" as const,
      requests: requests.filter((request) => request.sessionId === target.sessionId),
    })),
  );
});

export const start = Effect.fn("CakeChats.start")(function* (
  input: CakeChatStartInput,
  configuration: CakeChatRuntimeConfiguration,
  interactive?: InteractiveModelSubmit,
) {
  const target: CakeChatTarget = { sessionId: input.sessionId, tools: input.tools };
  const exists = yield* sessionNamespace(
    target.sessionId,
    yield* cakeChatLocations.resolve(configuration.location, target.sessionId),
  );
  const handle = yield* acquireTarget(
    target,
    !exists,
    configuration,
    exists ? undefined : input.newSession.configuration,
  );
  if (input.newSession.configuration)
    yield* handle.applyConfiguration(input.newSession.configuration).pipe(asError("start"));
  const tutor = input.sessionId === TUTOR_SESSION_ID;
  const external =
    !tutor && interactive && (yield* interactive(handle, input).pipe(asError("start")));
  if (external) {
    yield* publishCatalogChange(input.sessionId, false);
    return external;
  }
  if (tutor && input.attachments.some((item) => item.kind !== "tutor-quote"))
    return yield* new CakeChatError({
      operation: "start",
      message: "Tutor accepts learner text and a PDF text selection only",
    });
  const prepared = tutor
    ? { text: input.text }
    : yield* prepareForChat(input.sessionId, input.text).pipe(asError("start"));
  const turnId = TurnId.make(
    yield* deliverWhenAvailable(
      Effect.succeed(handle),
      prepared.text,
      projectAttachments(
        tutor
          ? input.attachments
          : yield* prepareTaskInputs(input.sessionId, true, input.attachments).pipe(
              asError("start"),
            ),
      ),
      input.renderUserMessageAsMarkdown,
    ).pipe(asError("start")),
  );
  yield* publishCatalogChange(input.sessionId, false);
  return turnId;
});

export const respondControl = Effect.fn("CakeChats.respondControl")(function* (
  connectionId: number,
  controlRequestId: string,
  result: Schema.Schema.Type<typeof Schema.Json>,
) {
  const rendererRequests = yield* RendererRequestCoordinator;
  yield* rendererRequests
    .respondCakeChatControl(connectionId, controlRequestId, result)
    .pipe(asError("respondControl"));
});
