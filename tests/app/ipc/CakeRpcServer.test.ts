import { VoiceMode } from "../../../src/services/voice-mode/VoiceMode";
import { SpeechEndHealth } from "../../../src/services/dictation/SpeechEndHealth";
import { inMemoryDeliveredMessages } from "../../helpers/deliveredMessages";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import {
  BackendRecovery,
  makeBackendRecoveryLive,
} from "../../../src/services/startup/BackendRecovery";
import { makeRuntime } from "../../../src/renderer/runtime";
import { CakeIpcClient } from "../../../src/ipc/client/CakeIpcClient";
import {
  WindowStateStorage,
  makeWindowStateStorageLive,
} from "../../../src/services/storage/WindowStateStorage";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Queue,
  Scope,
  Stream,
} from "effect";
import { RpcServer, RpcSerialization } from "effect/rpc";
import type { FromClientEncoded, FromServerEncoded } from "effect/rpc/RpcMessage";
import { describe, expect } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../../src/contracts/application/application-data";
import * as cakeChatLocations from "../../../src/domain/cake-chats/cakeChatLocations";
import { makeCakeRpcServerLive } from "../../../src/ipc/server/CakeRpcServer";
import { makeBackendRpcServerLive } from "../../../src/ipc/server/BackendRpcServer";
import { BackendRpc } from "../../../src/ipc/protocol/BackendRpc";
import { CakeRpc, DesktopRpc } from "../../../src/ipc/protocol/CakeRpc";
import { ApplicationWriteError } from "../../../src/contracts/storage/application-storage-errors";
import { workspaceHandlers } from "../../../src/ipc/server/WorkspaceHandlers";
import { defaultCakeChatPreferences } from "../../../src/contracts/cake-chats/cake-chat-preferences";
import {
  correlationIdHeader,
  rendererConnectionHeader,
} from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";
import { ClientWorkspacesLive } from "../../../src/services/clients/ClientWorkspacesLive";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { modelPresetPromptsTestLayer } from "../helpers/modelPresetPrompts";
import { unusedEndpointServices } from "./rpc-endpoint-test-backend";
import { LocalSpeech } from "../../../src/services/speech/LocalSpeech";
import { defaultVoiceOnly } from "../../helpers/speech-voices";
import { localSpeechState } from "../../helpers/speech-output";
import { WidgetPackages } from "../../../src/services/widgets/WidgetPackages";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";

const configuration = {
  agentDirectory: "/agent",
  location: cakeChatLocations.make({
    homeDirectory: "/home/test",
    sessionDirectory: "/chat",
  }),
};
const endpoint = makeCakeRpcServerLive("/home/test", configuration);
const backendEndpoint = makeBackendRpcServerLive("/home/test", configuration);

const makeBackend = Effect.fn("RpcEndpoint.test.makeBackend")(function* (
  failHome = false,
  failSave = false,
) {
  const stats = { acquisitions: 0, releases: 0, saves: 0, allowed: [] as string[] };
  const storage = Layer.effect(
    ApplicationStorage,
    Effect.gen(function* () {
      stats.acquisitions += 1;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          stats.releases += 1;
        }),
      );
      return ApplicationStorage.of({
        load: () => Effect.succeed({ state: defaultApplicationState(), source: "missing" }),
        save: () =>
          failSave
            ? Effect.fail(new ApplicationWriteError({ stage: "write", message: "save failed" }))
            : Effect.sync(() => {
                stats.saves += 1;
              }),
      });
    }),
  );
  const streamReleases = yield* Queue.unbounded<number>();
  const observedClientEvents = Layer.effect(
    ClientEvents,
    Effect.gen(function* () {
      const events = yield* ClientEvents;
      return ClientEvents.of({
        ...events,
        application: (connectionId) =>
          events
            .application(connectionId)
            .pipe(Stream.ensuring(Queue.offer(streamReleases, connectionId))),
      });
    }),
  ).pipe(Layer.provide(ClientEventsLive));
  const backendScope = yield* Scope.fork(yield* Effect.scope);
  const context = yield* Layer.buildWithScope(
    Layer.mergeAll(
      modelPresetPromptsTestLayer,
      SpeechEndHealth.layer,
      inMemoryDeliveredMessages,
      AgentControlTestLive,
      ApplicationState.layer.pipe(Layer.provide(storage)),
      observedClientEvents,
      ClientWorkspacesLive,
      unusedEndpointServices,
      defaultVoiceOnly,
      Layer.succeed(
        LocalSpeech,
        LocalSpeech.of({
          state: () => Effect.succeed(localSpeechState()),
          observeState: () => Stream.make(localSpeechState()),
          setSpeed: () => Effect.void,
          install: () => Effect.void,
          selectVoice: () => Effect.void,
          remove: () => Effect.void,
          removeOldDownloads: () => Effect.void,
          synthesize: () => Stream.empty,
        }),
      ),
      fakeProjectAccess({
        isAllowed: () => Effect.succeed(false),
        allow: (path) =>
          failHome
            ? Effect.die("controlled request defect")
            : Effect.sync(() => {
                stats.allowed.push(path);
              }),
      }),
    ),
    backendScope,
  );
  return { context, stats, streamReleases, close: () => Scope.close(backendScope, Exit.void) };
});

type Backend = Effect.Success<ReturnType<typeof makeBackend>>;

/** A controlled transport only: dispatch, middleware, handlers, encoding and cancellation are real. */
const openEndpoint = Effect.fn("RpcEndpoint.test.openEndpoint")(function* (
  backend: Backend,
  connectionId: number,
  server: typeof endpoint | typeof backendEndpoint = endpoint,
) {
  const incoming = yield* Queue.unbounded<FromClientEncoded>();
  const interrupts = yield* Queue.unbounded<string>();
  const responses = yield* Queue.unbounded<FromServerEncoded>();
  const disconnects = yield* Queue.unbounded<number>();
  const ready = yield* Deferred.make<void>();
  const scope = yield* Scope.fork(yield* Effect.scope);
  const lifecycle = { released: false };
  const protocol = Layer.effect(
    RpcServer.Protocol,
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          lifecycle.released = true;
        }),
      );
      return RpcServer.Protocol.of({
        run: (writeRequest) =>
          Deferred.succeed(ready, undefined).pipe(
            Effect.andThen(
              Effect.forever(
                Queue.take(incoming).pipe(
                  Effect.flatMap((message) =>
                    writeRequest(connectionId, message).pipe(
                      Effect.tap(() =>
                        message._tag === "Interrupt"
                          ? Queue.offer(interrupts, String(message.requestId))
                          : Effect.void,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        disconnects,
        send: (recipient, response) =>
          Effect.gen(function* () {
            expect(recipient).toBe(connectionId);
            yield* Queue.offer(responses, response);
          }),
        end: () => Effect.void,
        clientIds: Effect.succeed(new Set([connectionId])),
        initialMessage: Effect.succeed(Option.none()),
        supportsAck: true,
        supportsTransferables: false,
        supportsSpanPropagation: true,
        supportsNotifications: false,
        codecFor: RpcSerialization.json.codecFor,
      });
    }),
  );
  // Supply values acquired in the backend Scope, never the backend Layer. Independent endpoint
  // builds therefore cannot acquire or finalize application/runtime/storage authorities.
  yield* Layer.buildWithScope(server.pipe(Layer.provide(protocol)), scope).pipe(
    Effect.provideContext(backend.context),
  );
  yield* Deferred.await(ready);
  let requestId = 0;
  const request = Effect.fn("RpcEndpoint.test.request")(function* (
    tag: string,
    payload: unknown = null,
  ) {
    const id = String(++requestId);
    yield* Queue.offer(incoming, {
      _tag: "Request",
      id,
      tag,
      payload,
      headers: [
        [rendererConnectionHeader, String(connectionId)],
        [correlationIdHeader, `${connectionId}:${id}`],
      ],
    });
    return id;
  });
  return {
    request,
    incoming,
    interrupts,
    responses,
    lifecycle,
    write: (message: FromClientEncoded) => Queue.offer(incoming, message),
    disconnect: () => Queue.offer(disconnects, connectionId),
    close: () => Scope.close(scope, Exit.void),
  };
});

const notification = {
  type: "notification" as const,
  tone: "info" as const,
  title: "Shared backend",
  message: "one authority",
};
const readyEvent = { type: "renderer-events-ready", channel: "application" };

const observeEvents = Effect.fn("RpcEndpoint.test.observeEvents")(function* (
  endpoint: Effect.Success<ReturnType<typeof openEndpoint>>,
) {
  const id = yield* endpoint.request("application.observeEvents");
  expect(yield* Queue.take(endpoint.responses)).toEqual({
    _tag: "Chunk",
    requestId: id,
    values: [readyEvent],
  });
  yield* endpoint.write({ _tag: "Ack", requestId: id });
  return id;
});

describe("Cake RPC endpoint", () => {
  it.effect("forwards a browser pause to the Mac without ending the utterance", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend();
      const speech = yield* Layer.build(
        Layer.mock(VoiceMode, {
          recognize: ({ flush, final }) =>
            Effect.succeed({ text: flush && !final ? "last word" : "" }),
        }),
      );
      const network = yield* openEndpoint(
        { ...backend, context: Context.merge(backend.context, speech) },
        22,
        backendEndpoint,
      );
      const id = yield* network.request("voiceMode.recognize", {
        id: "11111111-1111-4111-8111-111111111111",
        utteranceId: "22222222-2222-4222-8222-222222222222",
        start: 0,
        to: 4096,
        final: false,
        flush: true,
      });
      expect(yield* Queue.take(network.responses)).toMatchObject({
        requestId: id,
        exit: { _tag: "Success", value: { text: "last word" } },
      });
    }),
  );
  it.effect(
    "keeps the latest accepted window save behind a blocked write across renderer disposal",
    () =>
      Effect.gen(function* () {
        const backend = yield* makeBackend();
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-window-reload-" });
        const writing = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const accepted = yield* Queue.unbounded<void>();
        const writes: string[] = [];
        const disk = FileSystem.FileSystem.of({
          ...fs,
          writeFileString: (path, content, options) =>
            Effect.gen(function* () {
              yield* Deferred.succeed(writing, undefined);
              yield* Deferred.await(release);
              yield* fs.writeFileString(path, content, options);
              writes.push(content);
            }),
        });
        const storage = Context.get(
          yield* Layer.build(
            makeWindowStateStorageLive(directory).pipe(
              Layer.provide(Layer.succeed(FileSystem.FileSystem, disk)),
              Layer.provide(NodePath.layer),
            ),
          ),
          WindowStateStorage,
        );
        const context = Context.add(
          backend.context,
          WindowStateStorage,
          WindowStateStorage.of({
            load: storage.load,
            save: (snapshot) =>
              Queue.offer(accepted, undefined).pipe(Effect.andThen(storage.save(snapshot))),
          }),
        );
        const local = yield* openEndpoint({ ...backend, context }, 11);
        const requests: string[] = [];
        const renderer = makeRuntime({
          subscribe: () => () => {},
          send: (message) => {
            if (message._tag === "Request") {
              requests.push(String(message.id));
              Queue.offerUnsafe(local.incoming, {
                ...message,
                headers: [
                  ...message.headers,
                  [rendererConnectionHeader, "11"],
                  [correlationIdHeader, "11:" + message.id],
                ],
              });
            } else Queue.offerUnsafe(local.incoming, message);
          },
        });
        // Neither save can answer before teardown. Only the main-side file boundary is gated.
        const send = (draft: string) =>
          void renderer.execute(
            Effect.flatMap(CakeIpcClient, (client) =>
              client.windowState.save({ state: { draft } }),
            ),
          );
        try {
          send("A");
          yield* Queue.take(accepted);
          yield* Deferred.await(writing);
          send("B");
          yield* Queue.take(accepted);
          yield* Effect.promise(() => renderer.dispose());
          const interrupted = yield* Queue.takeBetween(local.interrupts, 2, 2);
          expect([...interrupted].sort()).toEqual(requests.sort());
        } finally {
          yield* Deferred.succeed(release, undefined);
        }
        const reloaded = yield* openEndpoint({ ...backend, context }, 12);
        const loadId = yield* reloaded.request("windowState.load");
        expect(yield* Queue.take(reloaded.responses)).toMatchObject({
          requestId: loadId,
          exit: { _tag: "Success", value: { state: { draft: "B" } } },
        });
        expect(writes.map((value) => JSON.parse(value).data.state.draft)).toEqual(["A", "B"]);
        yield* reloaded.close();
        yield* local.close();
        yield* backend.close();
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
  it.effect(
    "recovery gates actual backend requests but native hydration and flush persistence remain usable",
    () =>
      Effect.gen(function* () {
        const backend = yield* makeBackend();
        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cake-gated-window-" });
        const release = yield* Deferred.make<void>();
        const gated = yield* Layer.build(
          Layer.merge(
            makeBackendRecoveryLive(Deferred.await(release)),
            makeWindowStateStorageLive(directory).pipe(
              Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
            ),
          ),
        );
        const local = yield* openEndpoint(
          { ...backend, context: Context.merge(backend.context, gated) },
          11,
        );
        const backendId = yield* local.request("application.getState");
        const saveId = yield* local.request("windowState.save", {
          snapshot: { state: { draft: "retained" }, children: {} },
        });
        expect(yield* Queue.take(local.responses)).toMatchObject({
          requestId: saveId,
          exit: { _tag: "Success" },
        });
        const loadId = yield* local.request("windowState.load");
        expect(yield* Queue.take(local.responses)).toMatchObject({
          requestId: loadId,
          exit: { _tag: "Success", value: { state: { draft: "retained" } } },
        });
        expect(yield* Queue.size(local.responses)).toBe(0);
        yield* Deferred.succeed(release, undefined);
        expect(yield* Queue.take(local.responses)).toMatchObject({
          requestId: backendId,
          exit: { _tag: "Success" },
        });
        yield* Context.get(gated, BackendRecovery).awaitReady();
        yield* local.close();
        yield* backend.close();
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
  it("local and network backend operation parity; desktop-only groups absent remotely", () => {
    expect([...CakeRpc.requests.keys()].sort()).toEqual(
      [...BackendRpc.requests.keys(), ...DesktopRpc.requests.keys()].sort(),
    );
    for (const tag of DesktopRpc.requests.keys()) {
      expect(BackendRpc.requests.has(tag)).toBe(false);
    }
  });

  it.effect(
    "local and network endpoints share the acquired backend without extra acquisition",
    () =>
      Effect.gen(function* () {
        const backend = yield* makeBackend();
        const local = yield* openEndpoint(backend, 11);
        const network = yield* openEndpoint(backend, 22, backendEndpoint);
        const id = yield* local.request("workspaces.set-global-custom-instructions", {
          instructions: "  Shared settings  ",
        });
        expect(yield* Queue.take(local.responses)).toMatchObject({
          requestId: id,
          exit: {
            _tag: "Success",
            value: { state: { globalCustomInstructions: "Shared settings" } },
          },
        });
        const readId = yield* network.request("application.getState");
        expect(yield* Queue.take(network.responses)).toMatchObject({
          requestId: readId,
          exit: { _tag: "Success", value: { globalCustomInstructions: "Shared settings" } },
        });
        yield* local.close();
        yield* network.close();
        expect(backend.stats).toMatchObject({ acquisitions: 1, releases: 0, saves: 1 });
        yield* backend.close();
        expect(backend.stats.releases).toBe(1);
      }),
  );

  it.effect("direct settings handlers need only their application owner, not a connection", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend();
      // Providing only this tag makes the lack of a connection dependency a compile-time check.
      const result = yield* workspaceHandlers["workspaces.set-global-custom-instructions"]({
        instructions: "  Direct  ",
      }).pipe(
        Effect.provideService(ApplicationState, Context.get(backend.context, ApplicationState)),
      );
      expect(result.state.globalCustomInstructions).toBe("Direct");
    }),
  );

  for (const [hostName, server] of [
    ["local", endpoint],
    ["network", backendEndpoint],
  ] as const) {
    it.effect(
      `${hostName} direct settings routes preserve payloads and project authorization`,
      () =>
        Effect.gen(function* () {
          const backend = yield* makeBackend();
          const host = yield* openEndpoint(backend, 7, server);
          const preferences = { ...defaultCakeChatPreferences(), instructions: "Chat guidance" };
          const model = {
            provider: "fixture",
            modelId: "utility",
            thinkingLevel: "high",
          };
          const cases = [
            { tag: "set-utility-model", payload: { model }, expected: { utilityModel: model } },
            {
              tag: "set-memory-recall-model",
              payload: { model },
              expected: { memoryRecallModel: model },
            },
            {
              tag: "set-merge-queue-model",
              payload: { choice: { source: "utility" } },
              expected: { mergeQueueModel: { source: "utility" } },
            },
            {
              tag: "set-dictation-cleanup-minimum-characters",
              payload: { minimumCharacters: 0 },
              expected: { dictationCleanupMinimumCharacters: 0 },
            },
            {
              tag: "set-post-process-prompts-on-send",
              payload: { enabled: true },
              expected: { postProcessPromptsOnSend: true },
            },
            {
              tag: "set-keep-awake-while-agents-work",
              payload: { enabled: false },
              expected: { keepAwakeWhileAgentsWork: false },
            },
            {
              tag: "set-resource-alerts",
              payload: { enabled: false },
              expected: { resourceAlerts: false },
            },
            {
              tag: "set-cake-chat-preferences",
              payload: { preferences },
              expected: { cakeChatPreferences: preferences },
            },
            {
              tag: "set-cake-prompts",
              payload: { prompts: { worktreeCommit: "Custom commit" } },
              expected: { cakePrompts: { worktreeCommit: "Custom commit" } },
            },
            {
              tag: "set-global-custom-instructions",
              payload: { instructions: "  Personal guidance  " },
              expected: { globalCustomInstructions: "Personal guidance" },
            },
          ];
          for (const { tag, payload, expected } of cases) {
            const id = yield* host.request(`workspaces.${tag}`, payload);
            expect(yield* Queue.take(host.responses)).toMatchObject({
              requestId: id,
              exit: { _tag: "Success", value: { state: expected } },
            });
          }
          const cleared = yield* host.request("workspaces.set-utility-model", {});
          expect(yield* Queue.take(host.responses)).toMatchObject({
            requestId: cleared,
            exit: { _tag: "Success" },
          });
          expect(Context.get(backend.context, ApplicationState).snapshot()).not.toHaveProperty(
            "utilityModel",
          );
          const denied = yield* host.request("workspaces.set-project-settings", {
            path: "/unapproved",
            settings: defaultProjectSettings(),
          });
          expect(yield* Queue.take(host.responses)).toMatchObject({
            requestId: denied,
            exit: {
              _tag: "Failure",
              cause: [
                {
                  _tag: "Fail",
                  error: {
                    _tag: "ProjectError",
                    operation: "authorizeWorkingDirectory",
                    message: "Project path was not selected by the user",
                  },
                },
              ],
            },
          });
          expect(backend.stats).toMatchObject({ acquisitions: 1, saves: 11 });
        }),
    );

    it.effect(`${hostName} settings routes retain middleware identity and payload validation`, () =>
      Effect.gen(function* () {
        const backend = yield* makeBackend();
        const host = yield* openEndpoint(backend, 7, server);
        yield* host.write({
          _tag: "Request",
          id: "untrusted",
          tag: "workspaces.set-global-custom-instructions",
          payload: { instructions: "Not authorized by the transport" },
          headers: [],
        });
        expect(yield* Queue.take(host.responses)).toMatchObject({
          requestId: "untrusted",
          exit: { _tag: "Failure" },
        });
        const malformed = yield* host.request("workspaces.set-global-custom-instructions", {
          instructions: 42,
        });
        expect(yield* Queue.take(host.responses)).toMatchObject({
          requestId: malformed,
          exit: { _tag: "Failure" },
        });
        expect(backend.stats.saves).toBe(0);
        expect(Context.get(backend.context, ApplicationState).snapshot()).toEqual(
          defaultApplicationState(),
        );
      }),
    );

    it.effect(`${hostName} direct settings routes preserve typed persistence failures`, () =>
      Effect.gen(function* () {
        const backend = yield* makeBackend(false, true);
        const host = yield* openEndpoint(backend, 7, server);
        const cases = [
          { tag: "set-utility-model", operation: "setUtilityModel", payload: {} },
          { tag: "set-memory-recall-model", operation: "setMemoryRecallModel", payload: {} },
          {
            tag: "set-dictation-cleanup-minimum-characters",
            operation: "setDictationCleanupMinimumCharacters",
            payload: { minimumCharacters: 500 },
          },
          {
            tag: "set-post-process-prompts-on-send",
            operation: "setPostProcessPromptsOnSend",
            payload: { enabled: true },
          },
          {
            tag: "set-keep-awake-while-agents-work",
            operation: "setKeepAwakeWhileAgentsWork",
            payload: { enabled: false },
          },
          {
            tag: "set-resource-alerts",
            operation: "setResourceAlerts",
            payload: { enabled: false },
          },
          {
            tag: "set-cake-chat-preferences",
            operation: "setCakeChatPreferences",
            payload: { preferences: defaultCakeChatPreferences() },
          },
          { tag: "set-cake-prompts", operation: "setCakePrompts", payload: { prompts: {} } },
          {
            tag: "set-global-custom-instructions",
            operation: "setGlobalCustomInstructions",
            payload: { instructions: "Never saved" },
          },
        ];
        for (const { tag, operation, payload } of cases) {
          const id = yield* host.request(`workspaces.${tag}`, payload);
          expect(yield* Queue.take(host.responses)).toMatchObject({
            requestId: id,
            exit: {
              _tag: "Failure",
              cause: [
                {
                  _tag: "Fail",
                  error: { _tag: "ProjectError", operation, message: "save failed" },
                },
              ],
            },
          });
          expect(Context.get(backend.context, ApplicationState).snapshot()).toEqual(
            defaultApplicationState(),
          );
        }
      }),
    );
  }

  it.effect("widget package RPCs validate approval and invoke the backend package authority", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend();
      const calls: string[] = [];
      const snapshot = {
        directory: "/backend/widget-packages",
        packages: [{ name: "d3", version: "7.9.0" }],
      };
      const packages = WidgetPackages.of({
        directory: snapshot.directory,
        list: () => Effect.succeed(snapshot),
        install: (specifier) =>
          Effect.sync(() => {
            calls.push(specifier);
            return snapshot;
          }),
        remove: (name) =>
          Effect.sync(() => {
            calls.push(name);
            return { ...snapshot, packages: [] };
          }),
      });
      const host = yield* openEndpoint(
        { ...backend, context: Context.add(backend.context, WidgetPackages, packages) },
        7,
      );
      const rejected = yield* host.request("widgetPackages.install", {
        specifier: "d3",
        userApproved: false,
      });
      expect(yield* Queue.take(host.responses)).toMatchObject({
        requestId: rejected,
        exit: { _tag: "Failure" },
      });
      expect(calls).toEqual([]);
      const listed = yield* host.request("widgetPackages.list", {});
      expect(yield* Queue.take(host.responses)).toMatchObject({
        requestId: listed,
        exit: { _tag: "Success", value: snapshot },
      });
      const installed = yield* host.request("widgetPackages.install", {
        specifier: "d3@7",
        userApproved: true,
      });
      expect(yield* Queue.take(host.responses)).toMatchObject({
        requestId: installed,
        exit: { _tag: "Success", value: snapshot },
      });
      const removed = yield* host.request("widgetPackages.remove", { name: "d3" });
      expect(yield* Queue.take(host.responses)).toMatchObject({
        requestId: removed,
        exit: { _tag: "Success", value: { ...snapshot, packages: [] } },
      });
      expect(calls).toEqual(["d3@7", "d3"]);
    }),
  );
  it.effect("rpc_endpoint_uses_host_supplied_protocol", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend();
      const host = yield* openEndpoint(backend, 7);
      const id = yield* host.request("application.getHomeDirectory");
      expect(yield* Queue.take(host.responses)).toEqual({
        _tag: "Exit",
        requestId: id,
        exit: { _tag: "Success", value: "/home/test" },
      });
      expect(backend.stats.allowed).toEqual(["/home/test"]);
      const streamId = yield* observeEvents(host);
      expect(Context.get(backend.context, ClientEvents).sendTo(7, notification)).toBe(true);
      expect(yield* Queue.take(host.responses)).toEqual({
        _tag: "Chunk",
        requestId: streamId,
        values: [notification],
      });
    }),
  );

  it.effect("two_endpoint_scopes_share_backend_authority", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend();
      const first = yield* openEndpoint(backend, 11);
      const second = yield* openEndpoint(backend, 22);
      const firstStream = yield* observeEvents(first);
      const secondStream = yield* observeEvents(second);
      Context.get(backend.context, ClientEvents).broadcast(notification);
      expect(yield* Queue.take(first.responses)).toEqual({
        _tag: "Chunk",
        requestId: firstStream,
        values: [notification],
      });
      expect(yield* Queue.take(second.responses)).toEqual({
        _tag: "Chunk",
        requestId: secondStream,
        values: [notification],
      });
      const mutationId = yield* first.request("projectWorkflow.mutateGlobal", {
        mutation: {
          _tag: "AddLabel",
          label: {
            id: "00000000-0000-4000-8000-000000000099",
            name: "first endpoint",
            color: "blue",
          },
        },
      });
      expect(yield* Queue.take(first.responses)).toMatchObject({
        _tag: "Exit",
        requestId: mutationId,
        exit: { _tag: "Success" },
      });
      const readId = yield* second.request("application.getState");
      expect(yield* Queue.take(second.responses)).toMatchObject({
        _tag: "Exit",
        requestId: readId,
        exit: {
          _tag: "Success",
          value: {
            globalSessionLabels: expect.arrayContaining([
              expect.objectContaining({ name: "first endpoint" }),
            ]),
          },
        },
      });
      expect(backend.stats).toMatchObject({ acquisitions: 1, releases: 0, saves: 1 });
    }),
  );

  it.effect("closing_endpoint_preserves_backend_and_other_endpoint", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend();
      const first = yield* openEndpoint(backend, 11);
      const second = yield* openEndpoint(backend, 22);
      yield* observeEvents(first);
      const secondStream = yield* observeEvents(second);
      yield* first.close();
      expect(first.lifecycle.released).toBe(true);
      expect(second.lifecycle.released).toBe(false);
      const events = Context.get(backend.context, ClientEvents);
      expect(events.sendTo(11, notification)).toBe(false);
      expect(events.sendTo(22, notification)).toBe(true);
      expect(yield* Queue.take(second.responses)).toEqual({
        _tag: "Chunk",
        requestId: secondStream,
        values: [notification],
      });
      const id = yield* second.request("application.getHomeDirectory");
      expect(yield* Queue.take(second.responses)).toMatchObject({
        _tag: "Exit",
        requestId: id,
        exit: { _tag: "Success", value: "/home/test" },
      });
      yield* second.close();
      expect(backend.stats.releases).toBe(0);
      expect(yield* Context.get(backend.context, ApplicationState).current()).toEqual(
        defaultApplicationState(),
      );
      yield* backend.close();
      expect(backend.stats).toMatchObject({ acquisitions: 1, releases: 1 });
    }),
  );

  it.effect("request interruption and disconnect release only their stream subscriptions", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend();
      const first = yield* openEndpoint(backend, 11);
      const second = yield* openEndpoint(backend, 22);
      const firstStream = yield* observeEvents(first);
      const secondStream = yield* observeEvents(second);
      yield* first.write({ _tag: "Interrupt", requestId: firstStream });
      expect(yield* Queue.take(first.responses)).toMatchObject({
        _tag: "Exit",
        requestId: firstStream,
        exit: { _tag: "Failure" },
      });
      const events = Context.get(backend.context, ClientEvents);
      expect(events.sendTo(11, notification)).toBe(false);
      expect(events.sendTo(22, notification)).toBe(true);
      expect(yield* Queue.take(second.responses)).toEqual({
        _tag: "Chunk",
        requestId: secondStream,
        values: [notification],
      });
      expect(yield* Queue.take(backend.streamReleases)).toBe(11);
      yield* second.disconnect();
      // Disconnected transports cannot receive a terminal response. Wait on actual stream cleanup.
      expect(yield* Queue.take(backend.streamReleases)).toBe(22);
      expect(events.sendTo(22, notification)).toBe(false);
      expect(backend.stats.releases).toBe(0);
    }),
  );

  it.effect("handler defects remain request-correlated and leave other streams alive", () =>
    Effect.gen(function* () {
      const backend = yield* makeBackend(true);
      const host = yield* openEndpoint(backend, 7);
      const streamId = yield* observeEvents(host);
      const failedId = yield* host.request("application.getHomeDirectory");
      expect(yield* Queue.take(host.responses)).toMatchObject({
        _tag: "Exit",
        requestId: failedId,
        exit: { _tag: "Failure" },
      });
      expect(Context.get(backend.context, ClientEvents).sendTo(7, notification)).toBe(true);
      expect(yield* Queue.take(host.responses)).toEqual({
        _tag: "Chunk",
        requestId: streamId,
        values: [notification],
      });
    }),
  );
});
