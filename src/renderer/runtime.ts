import { Context, Effect, Latch, Layer, ManagedRuntime, Schedule, Stream } from "effect";
import { RpcClient, RpcClientError, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";
import {
  CakeIpcClient,
  CakeIpcClientLive,
  type CakeIpcClientService,
} from "../ipc/client/CakeIpcClient";
import { isConnectionLoss } from "./client/command-connection";
import { makeNetworkSocket } from "./client/networkSocket";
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
  let closed = false;
  // The window disposes its Stores first. Code that still waits for an answer would run against
  // them, so once the window closes its requests stay unanswered.
  const execute: ExecuteRendererEffect = (effect, signal) =>
    new Promise((resolve, reject) => {
      runtime.runPromise(effect, signal ? { signal } : undefined).then(
        (value) => {
          if (!closed) resolve(value);
        },
        (error: unknown) => {
          if (!closed) reject(error);
        },
      );
    });
  return {
    execute,
    observe: <Value>(
      source: (client: CakeIpcClientService) => Stream.Stream<Value, unknown>,
      consume: (value: Value) => void,
      options: StreamOptions<Value>,
    ) => observeStream(execute, source, consume, options),
    dispose: () => {
      closed = true;
      return runtime.dispose();
    },
  };
};

export type Runtime = ReturnType<typeof makeRuntime>;

/** Tab-owned socket protocol. Requests of a lost connection fail here; what is safe to repeat is
 * decided by the Client, and observations subscribe again. */
const makeNetworkLayer = (
  network: ReturnType<typeof makeNetworkSocket>,
  onConnection: (connected: boolean) => void,
  disconnected: Effect.Effect<void> = Effect.void,
) => {
  const protocol = RpcClient.layerProtocolSocket({
    retryTransientErrors: false,
    // The socket paces its own attempts, checks itself and only ends when nothing arrives.
    retryPolicy: Schedule.forever,
    pingInterval: "1 day",
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.effect(Socket.Socket, network.socket),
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

/**
 * How every live view recovers: it subscribes again as soon as the connection is back, and starts
 * from the current state. The connection itself is reported in one place, not by each view.
 */
const observeOverNetwork =
  (
    execute: ExecuteRendererEffect,
    connected: Effect.Effect<unknown> = Effect.void,
  ): Runtime["observe"] =>
  (source, consume, options) =>
    observeStream(
      execute,
      (client) => Stream.unwrap(Effect.as(connected, source(client))),
      consume,
      {
        ...options,
        reportFailure: (error) => {
          if (!isConnectionLoss(error)) options.reportFailure(error);
        },
      },
    );

export const makeNetworkRuntime = (
  url: string,
  onConnection: (connected: boolean) => void,
): Runtime & { reconnect(): void; confirm(): void } => {
  const network = makeNetworkSocket(url);
  const connected = Latch.makeUnsafe();
  const runtime = ManagedRuntime.make(
    makeNetworkLayer(network, (value) => {
      if (value) connected.openUnsafe();
      else connected.closeUnsafe();
      onConnection(value);
    }),
  );
  const execute: ExecuteRendererEffect = (effect, signal) =>
    runtime.runPromise(effect, signal ? { signal } : undefined);
  return {
    execute,
    observe: observeOverNetwork(execute, connected.await),
    reconnect: network.wake,
    confirm: network.confirm,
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
            makeNetworkLayer(
              makeNetworkSocket(url),
              onConnection,
              local.vscodeViews.close().pipe(Effect.ignore),
            ),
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
          observeAppearance: () => ready(remote.application.observeAppearance()),
          observeAgentAvailability: () => ready(remote.application.observeAgentAvailability()),
        },
        projects: { observeCatalog: () => ready(remote.projects.observeCatalog()) },
        projectTodos: {
          ...remote.projectTodos,
          observeDiscussed: () => ready(remote.projectTodos.observeDiscussed()),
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
          observeEphemeralInstructions: (input) =>
            ready(remote.cakeChats.observeEphemeralInstructions(input)),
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
        voiceMode: {
          ...remote.voiceMode,
          observeHold: () => ready(remote.voiceMode.observeHold()),
        },
        scheduledMessages: {
          ...remote.scheduledMessages,
          observe: (input) => ready(remote.scheduledMessages.observe(input)),
        },
        managedWorktrees: {
          ...remote.managedWorktrees,
          observeCatalog: () => ready(remote.managedWorktrees.observeCatalog()),
          observeOperations: () => ready(remote.managedWorktrees.observeOperations()),
          observeMergeBatches: (input) => ready(remote.managedWorktrees.observeMergeBatches(input)),
          observeMergeCheckOutput: (input) =>
            ready(remote.managedWorktrees.observeMergeCheckOutput(input)),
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
    observe: observeOverNetwork(execute),
    dispose: () => runtime.dispose(),
  };
};
