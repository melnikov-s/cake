import { normalizeContext, type Api } from "@earendil-works/pi-ai";
import {
  createAssistantMessageEventStream,
  createModels,
  createProvider,
  type Models,
  type AssistantMessageEventStream,
} from "@earendil-works/pi-durable-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";
import {
  applyFastModePayload,
  decodeFastModeResponseEvent,
  FastModePayload,
  observeFastModeResponse,
  supportsFastMode,
} from "../pi/fast-mode";
import { createCodexFastRouting } from "../pi/codex-fast-routing";
import { durableModelFacade } from "./durable-model-facade";
import type { RequestInspection } from "./request-inspection";
import { hasSharedTodoQuotes } from "./durable-shared-todo-recall";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type { SessionReferenceControl } from "../../contracts/agent/cake-operation-options";
import {
  parseCrossSessionMessage,
  projectCrossSessionMessageForAgent,
} from "../../contracts/conversations/cross-session-message";

/** Keep Cake's existing credential/custom-provider authority. Never ask the newer
 * collection to authenticate against a different default Pi home. The two SDKs
 * brand normalized contexts separately, so normalize at this request boundary. */
export function durableModels(
  runtime: Pick<
    ModelRuntime,
    "streamSimple" | "stream" | "streamDeferred" | "cancelDeferred" | "getProviders"
  >,
  fastMode: () => boolean = () => false,
  inspection?: RequestInspection,
  sessionReferences?: SessionReferenceControl,
  sessionId = CAKE_CHAT_SESSION_ID,
): Models & { synchronizeProviders(): void } {
  const catalog = createModels();
  const relay = (
    start: () =>
      | ReturnType<ModelRuntime["streamSimple"]>
      | Promise<ReturnType<ModelRuntime["streamSimple"]>>,
    model: Parameters<Models["streamSimple"]>[0],
    capture?: ReturnType<RequestInspection["begin"]>,
  ): AssistantMessageEventStream => {
    const output = createAssistantMessageEventStream();
    void (async () => {
      for await (const event of await start()) {
        if (event.type === "error") capture?.settle(true);
        if (event.type === "done") capture?.settle(false);
        output.push(event);
      }
    })().catch((error: unknown) => {
      capture?.settle(true);
      const message = {
        role: "assistant" as const,
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp: Date.now(),
        stopReason: "error" as const,
        errorMessage: error instanceof Error ? error.message : String(error),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      output.push({ type: "error", reason: "error", error: message });
    });
    return output;
  };
  const projectContext = async (
    context: Parameters<Models["streamSimple"]>[1],
    signal?: AbortSignal,
  ) => {
    const containsEnvelope = context.messages.some(
      (message) =>
        message.role === "user" &&
        (Schema.is(Schema.String)(message.content)
          ? parseCrossSessionMessage(message.content) !== undefined
          : message.content.some(
              (part) => part.type === "text" && parseCrossSessionMessage(part.text) !== undefined,
            )),
    );
    if (!sessionReferences || !containsEnvelope)
      return normalizeContext({ messages: context.messages });
    const ids = await sessionReferences.ids(signal ?? new AbortController().signal);
    return normalizeContext({
      messages: context.messages.map((message) => {
        if (message.role !== "user") return message;
        return {
          ...message,
          content: Schema.is(Schema.String)(message.content)
            ? projectCrossSessionMessageForAgent(message.content, ids)
            : message.content.map((part) =>
                part.type === "text"
                  ? { ...part, text: projectCrossSessionMessageForAgent(part.text, ids) }
                  : part,
              ),
        };
      }),
    });
  };
  const routeCodex = createCodexFastRouting();
  const streamSimple: Models["streamSimple"] = (model, context, options) => {
    const fast = fastMode();
    const capture = hasSharedTodoQuotes(context.messages)
      ? undefined
      : inspection?.begin(sessionId, model, options, fast);
    let observeResponse: ReturnType<typeof observeFastModeResponse> | undefined;
    return relay(
      async () =>
        runtime.streamSimple(
          model,
          await projectContext(context, options?.signal),
          routeCodex(model, fast, {
            ...options,
            fetch: capture ? capture.fetch(options?.fetch) : options?.fetch,
            onPayload: async (payload, selected) => {
              const enabled = fast && supportsFastMode(selected);
              observeResponse = enabled ? observeFastModeResponse(selected) : undefined;
              const transformed = applyFastModePayload(
                Schema.decodeUnknownSync(FastModePayload)(
                  (await options?.onPayload?.(payload, selected)) ?? payload,
                ),
                selected,
                enabled,
              );
              capture?.payload(transformed);
              return transformed;
            },
            onProviderStreamEvent: async (data, selected) => {
              if (observeResponse) Option.map(decodeFastModeResponseEvent(data), observeResponse);
              await options?.onProviderStreamEvent?.(data, selected);
            },
          }),
        ),
      model,
      capture,
    );
  };
  const stream: Models["stream"] = (model, context, options) => {
    const capture = hasSharedTodoQuotes(context.messages)
      ? undefined
      : inspection?.begin(sessionId, model, options);
    return relay(
      async () =>
        runtime.stream<Api>(model, await projectContext(context, options?.signal), {
          ...options,
          fetch: capture ? capture.fetch(options?.fetch) : options?.fetch,
          onPayload: async (payload, selected) => {
            const transformed = (await options?.onPayload?.(payload, selected)) ?? payload;
            capture?.payload(transformed);
            return transformed;
          },
        }),
      model,
      capture,
    );
  };
  const streamDeferred: Models["streamDeferred"] = (model, handle, options) => {
    const capture = inspection?.begin(sessionId, model, options);
    return relay(
      () =>
        runtime.streamDeferred(model, handle, {
          ...options,
          fetch: capture ? capture.fetch(options?.fetch) : options?.fetch,
          onPayload: async (payload, selected) => {
            const transformed = (await options?.onPayload?.(payload, selected)) ?? payload;
            capture?.payload(transformed);
            return transformed;
          },
        }),
      model,
      capture,
    );
  };
  const synchronizeProviders = () => {
    catalog.clearProviders();
    for (const provider of runtime.getProviders())
      catalog.setProvider(
        createProvider({
          id: provider.id,
          name: provider.name,
          auth: provider.auth,
          models: provider.getModels(),
          api: { stream, streamSimple },
        }),
      );
  };
  synchronizeProviders();
  return durableModelFacade(catalog, {
    stream,
    streamSimple,
    streamDeferred,
    complete: (model, context, options) => stream(model, context, options).result(),
    completeSimple: (model, context, options) => streamSimple(model, context, options).result(),
    fetchDeferred: (model, handle, options) => streamDeferred(model, handle, options).result(),
    cancelDeferred: (model, handle, options) => runtime.cancelDeferred(model, handle, options),
    synchronizeProviders,
  });
}
