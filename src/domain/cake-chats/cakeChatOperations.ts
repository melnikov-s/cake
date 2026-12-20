import { Effect, Stream, type Schema } from "effect";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import { cakeChatControlTools } from "../../contracts/application/window-control-definitions";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { isCoordinatorSelection } from "../../contracts/model-presets/cake-model-selection";
import { deliver } from "../conversations/sessionChats";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { SESSION_ASSISTANT_ID } from "../../contracts/cake-chats/cake-chat-identity";
import * as cakeChatRuntime from "./cakeChatRuntime";
import type { CakeChatRuntimeConfiguration } from "../../services/pi-durable/CakeChatConfiguration";
import {
  acquire as acquireConversation,
  observe as observeConversationUpdates,
  projectPreviewSnapshot,
} from "../conversations/conversations";
import {
  CakeChatError,
  type CakeChatStartInput,
  type CakeChatTarget,
} from "../../contracts/cake-chats/cake-chat-data";
import * as cakeChatLocations from "./cakeChatLocations";
import { asError, publishCatalogChange, sessionNamespace } from "./cakeChatMetadata";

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
    Stream.mapError(
      (error) => new CakeChatError({ operation: "observeConversation", message: String(error) }),
    ),
  );
});

export const observeLifecycle = Effect.fn("CakeChats.observeLifecycle")(function* (
  target: CakeChatTarget,
  configuration: CakeChatRuntimeConfiguration,
) {
  return (yield* acquireTarget(target, false, configuration)).lifecycle;
});

/** The quick companion bubble reads only the completed response to its submitted input. */
export const readAssistantReply = Effect.fn("CakeChats.readAssistantReply")(function* (
  turnId: string,
  configuration: CakeChatRuntimeConfiguration,
) {
  const target = { sessionId: SESSION_ASSISTANT_ID, tools: [] };
  const handle = yield* acquireTarget(target, false, configuration);
  const { parts } = yield* handle.snapshot().pipe(asError("readAssistantReply"));
  return parts.filter(
    (part) =>
      part.kind === "text" &&
      part.role === "assistant" &&
      part.responseToTurnIds?.includes(turnId) &&
      part.text.trim(),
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
) {
  const target: CakeChatTarget = { sessionId: input.sessionId, tools: input.tools };
  if (
    input.newSession.configuration &&
    !isCoordinatorSelection(input.newSession.configuration, {
      presets: (yield* ApplicationState).snapshot().modelPresets,
    })
  )
    return yield* new CakeChatError({
      operation: "start",
      message: "Permanent chats require local Pi Durable",
    });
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
  const active = (yield* handle.snapshot().pipe(asError("start"))).streaming;
  const turnId = yield* deliver(input, active ? "follow-up" : "prompt", "human").pipe(
    asError("start"),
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
