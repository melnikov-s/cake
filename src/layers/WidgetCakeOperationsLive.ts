import { Effect, Layer, Schema, Struct } from "effect";
import { isAppearanceControl } from "../contracts/application/cake-settings-schema";
import { CAKE_CHAT_SESSION_ID } from "../contracts/cake-chats/cake-chat-identity";
import { jsonObjectSchema, toDraft07JsonSchema } from "../contracts/serialization/json-contract";
import { acquireOptions, type CakeChatRuntimeServices } from "../domain/cake-chats/cakeChatRuntime";
import { makeChatMemoryControl } from "../domain/cake-chats/chatMemoryControl";
import { folderSkills } from "../services/agent/runtime/agent-resources";
import {
  CakeOperationRegistry,
  isUnknownCakeCommand,
} from "../services/agent/runtime/cake-operation-registry";
import { CakeChatConfiguration } from "../services/cake-chats/CakeChatConfiguration";
import { ClientConnections } from "../services/clients/ClientConnections";
import { PiModels } from "../services/pi/PiModels";
import { RendererRequestCoordinator } from "../services/renderer-requests/RendererRequestCoordinator";
import { coordinatorError } from "../services/renderer-requests/RendererRequestError";
import type { ChatMemoryStorage } from "../services/storage/ChatMemoryStorage";
import {
  WidgetCakeError,
  WidgetCakeOperations,
  type WidgetCaller,
} from "../services/widgets/WidgetCakeOperations";
import { runInOperationWith } from "../utils/promise-operation";
import { coordinatorCakeOperations } from "./AgentOperations";
import { widgetTemplates } from "./IntegrationTools";
import { temporaryAgents } from "./temporaryAgents";

const unavailable = () => Promise.reject(new Error("A widget has no chat of its own"));

const failed = (command: string) => (cause: unknown) =>
  new WidgetCakeError({
    command,
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** What only a window can do goes to the widget's own, and otherwise to Cake's first window. */
const windowOf = Effect.fn("WidgetCakeOperations.windowOf")(function* ({
  windowConnectionId,
}: WidgetCaller) {
  const requests = yield* RendererRequestCoordinator;
  const connections = yield* ClientConnections;
  return Effect.fn("WidgetCakeOperations.requestWindow")(function* (
    invocation: Parameters<typeof requests.requestWindowControl>[1],
  ) {
    if (
      windowConnectionId === undefined &&
      isAppearanceControl(invocation.name, invocation.arguments)
    )
      return yield* coordinatorError(
        "requestWindow",
        "Appearance belongs to a device, and backend logic runs on none. Call this from an open view.",
      );
    const connectionId = windowConnectionId ?? connections.startupWindow();
    if (connectionId === undefined)
      return yield* coordinatorError(
        "requestWindow",
        `${invocation.name} needs an open Cake window, and there is none now.`,
      );
    const response = yield* requests.requestWindowControl(connectionId, invocation);
    return response.handled
      ? response.result
      : yield* coordinatorError(
          "requestWindow",
          `This Cake window does not support ${invocation.name}.`,
        );
  });
});

/** The same operations as the chat's own, built for one caller. */
const operationsFor = Effect.fn("WidgetCakeOperations.operationsFor")(function* (
  widget: WidgetCaller,
) {
  const context = yield* Effect.context<ChatMemoryStorage | CakeChatRuntimeServices>();
  const run = runInOperationWith(context);
  const { runtime: chat } = yield* acquireOptions({
    configuration: yield* CakeChatConfiguration,
    target: { sessionId: CAKE_CHAT_SESSION_ID },
    newSession: false,
    widget: {
      sessionId: widget.sessionId,
      title: widget.title,
      requestWindow: yield* windowOf(widget),
    },
  });
  const runtime: typeof chat = {
    ...chat,
    // A widget build by a chosen model is a subagent, which needs a chat to belong to.
    ...(chat.agentControl
      ? { agentControl: Struct.omit(chat.agentControl, ["buildWidget"]) }
      : null),
    chatMemory: {
      ...makeChatMemoryControl({
        scope: { chatId: CAKE_CHAT_SESSION_ID },
        runAgent: temporaryAgents(yield* PiModels, chat, run),
        // No message is being answered here, so nothing is filed under one.
        executingTurnIds: () => Effect.succeed([]),
        run,
      }),
      // Cake Chat's memory has only what Cake Chat sent.
      recordSent: () => Promise.resolve(),
    },
  };
  return new CakeOperationRegistry(
    coordinatorCakeOperations(runtime)(
      {
        sessionId: widget.sessionId,
        resolveWidgetTemplate: widgetTemplates(
          () => folderSkills(runtime.cwd),
          runtime.compileArtifactBrowser,
        ),
        resolveModel: (selected, launch) => {
          if (!runtime.resolveModelSelection) throw new Error("Model selection is unavailable");
          return runtime.resolveModelSelection(selected, undefined, launch);
        },
        info: unavailable,
        usage: unavailable,
        contextStatus: unavailable,
        setModel: unavailable,
      },
      { fullControl: true },
    ),
    runtime.sessionReferences,
  );
});

export const WidgetCakeOperationsLive = Layer.effect(
  WidgetCakeOperations,
  Effect.gen(function* () {
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof operationsFor>>>();
    const service: WidgetCakeOperations["Service"] = {
      commands: Effect.fn("WidgetCakeOperations.commands")(
        function* () {
          const operations = yield* operationsFor({ sessionId: "widget", title: "Widget" });
          return yield* Effect.try(() =>
            operations.definitions().map((operation) => ({
              command: operation.command,
              description: operation.summary,
              parameters: Schema.decodeUnknownSync(jsonObjectSchema)(
                operation.inputJsonSchema ?? toDraft07JsonSchema(operation.inputSchema),
              ),
            })),
          );
        },
        Effect.provide(context),
        Effect.mapError(failed("commands.list")),
      ),
      invoke: Effect.fn("WidgetCakeOperations.invoke")(function* (caller, command, input) {
        const operations = yield* operationsFor(caller).pipe(
          Effect.provideService(WidgetCakeOperations, service),
          Effect.provide(context),
        );
        const { json } = yield* Effect.tryPromise({
          try: (signal) =>
            operations.invoke(
              { command, input },
              {
                signal,
                toolCallId: crypto.randomUUID(),
                withoutRow: true,
                runtime: { sessionId: caller.sessionId },
              },
            ),
          catch: failed(command),
        });
        return isUnknownCakeCommand(command, json) ? undefined : json;
      }),
    };
    return WidgetCakeOperations.of(service);
  }),
);
