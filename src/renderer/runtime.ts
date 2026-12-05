import {
  Context,
  Effect,
  Layer,
  ManagedRuntime,
  Predicate,
  Schedule,
  Semaphore,
  Stream,
} from "effect";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import {
  CakeIpcClient,
  CakeIpcClientLive,
  type CakeIpcClientService,
} from "../ipc/client/CakeIpcClient";
import { cakeBuildId } from "../ipc/protocol/BackendConnectionRpc";
import { BrowserError } from "../contracts/browser/browser-errors";
import { makeElectronRpcClientProtocol } from "../ipc/transport/ElectronRpcClientProtocol";
import type { ElectronRpcTransport } from "../ipc/transport/ElectronRpcTransport";
import {
  observeStream,
  type ExecuteRendererEffect,
  type StreamOptions,
} from "./observers/observe-stream";

const makeRendererLayer = (transport: ElectronRpcTransport) =>
  CakeIpcClientLive.pipe(Layer.provide(makeElectronRpcClientProtocol(transport)));

/** Shared native presentation policy for local and remote backend clients. */
const withEditorPresentation = (client: CakeIpcClientService) =>
  CakeIpcClient.of({
    ...client,
    events: {
      ...client.events,
      vscode: () =>
        client.events
          .vscode()
          .pipe(
            Stream.tap((event) =>
              event.type === "embedded-editor-annotation-opened" ||
              event.type === "embedded-editor-annotation-requested" ||
              event.type === "embedded-editor-side-chat-requested"
                ? client.vscodeViews.focusCake().pipe(Effect.ignore)
                : Effect.void,
            ),
          ),
    },
  });

/** Window-owned execution boundary; the ManagedRuntime never escapes this module. */
export const makeRuntime = (transport: ElectronRpcTransport) => {
  const layer = Layer.effect(
    CakeIpcClient,
    Effect.gen(function* () {
      const client = yield* CakeIpcClient;
      return withEditorPresentation(client);
    }),
  ).pipe(Layer.provide(makeRendererLayer(transport)));
  const runtime = ManagedRuntime.make(layer);
  const execute: ExecuteRendererEffect = (effect, signal) =>
    runtime.runPromise(effect, signal ? { signal } : undefined);
  return {
    execute,
    observe: <Value>(
      source: (client: CakeIpcClientService) => Stream.Stream<Value, unknown>,
      consume: (value: Value) => void,
      options: StreamOptions,
    ) => observeStream(execute, source, consume, options),
    dispose: () => runtime.dispose(),
  };
};

export type Runtime = ReturnType<typeof makeRuntime>;

/** Tab-owned socket protocol. Only observations retry; commands are never replayed. */
const makeNetworkLayer = (
  url: string,
  onConnection: (connected: boolean) => void,
  disconnected: Effect.Effect<void> = Effect.void,
  webSocketConstructor = Socket.layerWebSocketConstructorGlobal,
) => {
  const protocol = RpcClient.layerProtocolSocket({ retryTransientErrors: false }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Socket.layerWebSocket(url).pipe(Layer.provide(webSocketConstructor)),
        RpcSerialization.layerJson,
        Layer.succeed(RpcClient.ConnectionHooks, {
          onConnect: Effect.sync(() => onConnection(true)),
          onDisconnect: Effect.sync(() => onConnection(false)).pipe(Effect.andThen(disconnected)),
        }),
      ),
    ),
  );
  return CakeIpcClientLive.pipe(Layer.provide(protocol));
};

export const makeNetworkRuntime = (
  url: string,
  onConnection: (connected: boolean) => void,
): Runtime & { reconnect(): void } => {
  let socket: WebSocket | undefined;
  const constructor = Layer.succeed(Socket.WebSocketConstructor, (address, protocols) => {
    if (protocols !== undefined && !Predicate.isString(protocols) && !Array.isArray(protocols))
      throw new TypeError("Browser WebSocket constructors do not support client options");
    socket = new WebSocket(address, protocols);
    return socket;
  });
  const runtime = ManagedRuntime.make(
    makeNetworkLayer(url, onConnection, Effect.void, constructor),
  );
  const execute: ExecuteRendererEffect = (effect, signal) =>
    runtime.runPromise(effect, signal ? { signal } : undefined);
  const probe = Semaphore.makeUnsafe(1);
  const checkConnection = Effect.fn("Renderer.checkBrowserConnection")(function* () {
    const current = socket;
    // The protocol already retries closed/connecting sockets with capped backoff.
    if (!current || current.readyState !== WebSocket.OPEN) return;
    yield* Effect.flatMap(CakeIpcClient, (client) => client.application.getState()).pipe(
      Effect.timeout("5 seconds"),
      Effect.catch(() =>
        Effect.sync(() => {
          // A suspended tab may retain a half-open socket. Only replace that socket,
          // never a newer connection that recovered while this probe was pending.
          if (socket === current && current.readyState === WebSocket.OPEN) {
            onConnection(false);
            current.close(4000, "Browser connection unresponsive");
          }
        }),
      ),
    );
  });
  return {
    execute,
    observe: (source, consume, options) => observeStream(execute, source, consume, options),
    // Foreground/online/pageshow can arrive together. Probe once, without tearing
    // down healthy streams or turning an in-flight send into an uncertain receipt.
    reconnect: () => {
      void execute(probe.withPermitsIfAvailable(1)(checkConnection())).catch(() => undefined);
    },
    dispose: () => runtime.dispose(),
  };
};

/** One window runtime, two protocols: typed domain groups use the server; native groups stay here. */
export const makeRemoteRuntime = (
  transport: ElectronRpcTransport,
  url: string,
  onConnection: (connected: boolean) => void,
): Runtime => {
  const layer = Layer.effect(
    CakeIpcClient,
    Effect.gen(function* () {
      const local = Context.get(
        yield* Layer.build(Layer.fresh(makeRendererLayer(transport))),
        CakeIpcClient,
      );
      const remote = Context.get(
        yield* Layer.build(
          Layer.fresh(
            makeNetworkLayer(url, onConnection, local.vscodeViews.close().pipe(Effect.ignore)),
          ),
        ),
        CakeIpcClient,
      );
      const ready = <A, E>(stream: Stream.Stream<A, E>) =>
        Stream.unwrap(
          remote.backendConnection.connect({ buildId: cakeBuildId }).pipe(
            Effect.catchTag("BackendConnectionError", (error) =>
              Effect.fail(
                new RpcClientError.RpcClientError({
                  reason: new RpcClientError.RpcClientDefect({
                    message: error.message,
                    cause: error,
                  }),
                }),
              ),
            ),
            Effect.as(stream),
          ),
        );
      const client = CakeIpcClient.of({
        ...remote,
        dictation: local.dictation,
        speechOutput: local.speechOutput,
        vscodeViews: local.vscodeViews,
        vscode: {
          ...remote.vscode,
          acquire: (input) =>
            remote.vscode.acquire(input).pipe(
              Effect.map((lease) => {
                const base = new URL(url);
                base.protocol = base.protocol === "wss:" ? "https:" : "http:";
                return { ...lease, endpoint: new URL(lease.endpoint, base).href };
              }),
            ),
          observeState: () => ready(remote.vscode.observeState()),
        },
        electron: local.electron,
        browser: {
          ...local.browser,
          "respond-browser-native": remote.browser["respond-browser-native"],
          "acquire-browser-preview": (input) =>
            remote.browser["acquire-browser-preview"](input).pipe(
              Effect.flatMap((lease) =>
                local.browser["open-native-preview"]({
                  sessionId: input.sessionId,
                  endpoint: lease.endpoint,
                  secret: lease.secret,
                }).pipe(
                  Effect.mapError(
                    (error) =>
                      new BrowserError({ operation: "acquirePreview", message: error.message }),
                  ),
                  Effect.map(({ endpoint }) => ({ ...lease, endpoint })),
                ),
              ),
            ),
        },
        widgets: {
          ...remote.widgets,
          "capture-native-widget": local.widgets["capture-native-widget"],
        },
        desktopHost: local.desktopHost,
        windowState: local.windowState,
        filesystem: {
          ...remote.filesystem,
          "choose-attachments": local.filesystem["choose-attachments"],
          "read-selected-file": local.filesystem["read-selected-file"],
        },
        application: {
          ...remote.application,
          observeState: () => ready(remote.application.observeState()),
          observeAgentAvailability: () => ready(remote.application.observeAgentAvailability()),
        },
        projects: { observeCatalog: () => ready(remote.projects.observeCatalog()) },
        savedDrafts: {
          ...remote.savedDrafts,
          observe: () => ready(remote.savedDrafts.observe()),
        },
        projectSessions: {
          ...remote.projectSessions,
          observeCatalog: (input) => ready(remote.projectSessions.observeCatalog(input)),
          observeSignals: () => ready(remote.projectSessions.observeSignals()),
        },
        cakeChats: {
          ...remote.cakeChats,
          observeCatalog: (input) => ready(remote.cakeChats.observeCatalog(input)),
          observeControls: (input) => ready(remote.cakeChats.observeControls(input)),
          observeSideChats: (input) => ready(remote.cakeChats.observeSideChats(input)),
        },
        conversations: {
          observe: (input) => ready(remote.conversations.observe(input)),
          observeLifecycle: (input) => ready(remote.conversations.observeLifecycle(input)),
        },
        discussionSessions: {
          ...remote.discussionSessions,
          observeCatalog: (input) => ready(remote.discussionSessions.observeCatalog(input)),
          observe: (input) => ready(remote.discussionSessions.observe(input)),
          observeLifecycle: (input) => ready(remote.discussionSessions.observeLifecycle(input)),
        },
        subagents: {
          ...remote.subagents,
          observeMetadata: (input) => ready(remote.subagents.observeMetadata(input)),
          observeWorker: (input) => ready(remote.subagents.observeWorker(input)),
        },
        scheduledMessages: {
          ...remote.scheduledMessages,
          observe: (input) => ready(remote.scheduledMessages.observe(input)),
        },
        managedWorktrees: {
          ...remote.managedWorktrees,
          observeCatalog: () => ready(remote.managedWorktrees.observeCatalog()),
          observeOperations: () => ready(remote.managedWorktrees.observeOperations()),
        },
        events: {
          application: () =>
            Stream.merge(
              local.events.application(),
              ready(remote.events.application()).pipe(Stream.retry(Schedule.spaced("1 second"))),
            ),
          artifacts: () => ready(remote.events.artifacts()),
          terminals: () =>
            Stream.merge(
              local.events.terminals(),
              ready(remote.events.terminals()).pipe(Stream.retry(Schedule.spaced("1 second"))),
            ),
          surfaces: local.events.surfaces,
          vscode: () =>
            Stream.merge(local.vscodeViews.observeEvents(), ready(remote.events.vscode())),
        },
      });
      return withEditorPresentation(client);
    }),
  );
  const runtime = ManagedRuntime.make(layer);
  const execute: ExecuteRendererEffect = (effect, signal) =>
    runtime.runPromise(effect, signal ? { signal } : undefined);
  return {
    execute,
    observe: (source, consume, options) => observeStream(execute, source, consume, options),
    dispose: () => runtime.dispose(),
  };
};
