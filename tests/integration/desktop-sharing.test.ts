import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { DesktopSharingState } from "../../src/contracts/desktop/desktop-sharing-data";
import type { CakeEvent } from "../../src/contracts/application/cake-rpc-contract";
import {
  rendererConnectionHeader,
  correlationIdHeader,
} from "../../src/ipc/protocol/RendererConnectionMiddleware";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect";
import type { Path } from "effect";
import { RpcClient } from "effect/rpc";
import { expect, vi } from "vitest";
import { BackendRpc } from "../../src/ipc/protocol/BackendRpc";
import { makeBackendRpcServerLive } from "../../src/ipc/server/BackendRpcServer";
import { makeElectronRpcServerProtocolLive } from "../../src/ipc/transport/ElectronRpcServerProtocol";
import { makeElectronRpcClientProtocol } from "../../src/ipc/transport/ElectronRpcClientProtocol";
import { rpcRequestChannel, rpcResponseChannel } from "../../src/ipc/transport/ElectronRpcChannels";
import { makeDesktopSharingLive } from "../../src/layers/DesktopSharingLive";
import { DesktopSharing } from "../../src/services/electron/DesktopSharing";
import { ClientConnections } from "../../src/services/clients/ClientConnections";
import { ClientWorkspaces } from "../../src/services/clients/ClientWorkspaces";
import { RendererRequestCoordinator } from "../../src/services/renderer-requests/RendererRequestCoordinator";
import { ClientEvents } from "../../src/services/clients/ClientEvents";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import * as cakeChatLocations from "../../src/domain/cake-chats/cakeChatLocations";
import { connectClient, rawClient } from "./fixtures/network-client";
import { makeNetworkTestBackend } from "./fixtures/network-backend";
import { cakeBuildId } from "../../src/ipc/protocol/BackendConnectionRpc";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../src/services/pi/CakeSessionRuntimes";

class TestAntigravityHandle extends Context.Service<TestAntigravityHandle, CakeSessionHandle>()(
  "test/AntigravityHandle",
) {}

const native = vi.hoisted(() => ({
  emitter: undefined as EventEmitter | undefined,
  sender: undefined as
    | (EventEmitter & {
        id: number;
        mainFrame: { detached: boolean };
        isCrashed(): boolean;
        isDestroyed(): boolean;
        send(channel: string, input: unknown): void;
      })
    | undefined,
}));
vi.mock("electron", () => ({
  ipcMain: {
    on: (...args: Parameters<EventEmitter["on"]>) => native.emitter?.on(...args),
    removeListener: (...args: Parameters<EventEmitter["removeListener"]>) =>
      native.emitter?.removeListener(...args),
  },
}));
const configuration = {
  homeDirectory: "/home/test",
  cakeChat: {
    agentDirectory: "/agent",
    location: cakeChatLocations.make({
      homeDirectory: "/home/test",
      sessionDirectory: "/chat",
    }),
  },
};

const setup = Effect.fn("DesktopSharingTest.setup")(function* (
  storage: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.merge(
    NodeFileSystem.layer,
    NodePath.layer,
  ),
  antigravity?: CakeSessionHandle["antigravity"],
  beforeAcquire?: Effect.Effect<void>,
) {
  const assets = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-sharing-assets-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  yield* Effect.promise(() => mkdir(join(assets, "assets")));
  yield* Effect.promise(() =>
    writeFile(join(assets, "index.html"), "<!doctype html><title>Cake</title>"),
  );
  const originalBackend = yield* makeNetworkTestBackend();
  const backend = antigravity
    ? {
        ...originalBackend,
        context: yield* Effect.gen(function* () {
          const stub = yield* Layer.build(
            Layer.mock(TestAntigravityHandle, {
              profile: "CakeChatSession",
              antigravitySelected: () => true,
              antigravity,
            }),
          );
          const handle = Context.get(stub, TestAntigravityHandle);
          const runtimes = Context.get(originalBackend.context, CakeSessionRuntimes);
          return Context.add(originalBackend.context, CakeSessionRuntimes, {
            ...runtimes,
            acquireSession: () => (beforeAcquire ?? Effect.void).pipe(Effect.as(handle)),
          });
        }),
      }
    : originalBackend;
  const hostScope = yield* Scope.fork(yield* Effect.scope);
  const host = yield* Layer.buildWithScope(
    makeDesktopSharingLive(configuration, assets, join(assets, "user-data")).pipe(
      Layer.provide(storage),
    ),
    hostScope,
  ).pipe(Effect.provideContext(backend.context));
  const sharing = Context.get(host, DesktopSharing);
  native.emitter = new EventEmitter();
  const responses = new EventEmitter();
  native.sender = Object.assign(new EventEmitter(), {
    id: 1,
    mainFrame: { detached: false },
    isCrashed: () => false,
    isDestroyed: () => false,
    send: (channel: string, input: unknown) => {
      responses.emit(channel, input);
    },
  });
  yield* Layer.build(
    makeBackendRpcServerLive(configuration.homeDirectory, configuration.cakeChat).pipe(
      Layer.provide(makeElectronRpcServerProtocolLive(BackendRpc)),
    ),
  ).pipe(Effect.provideContext(backend.context));
  const localProtocol = yield* Layer.build(
    makeElectronRpcClientProtocol({
      send: (input) => {
        native.emitter?.emit(
          rpcRequestChannel,
          { sender: native.sender, senderFrame: native.sender?.mainFrame },
          input,
        );
      },
      subscribe: (listener) => {
        responses.on(rpcResponseChannel, listener);
        return () => {
          responses.removeListener(rpcResponseChannel, listener);
        };
      },
    }),
  );
  const local = yield* RpcClient.make(BackendRpc).pipe(Effect.provideContext(localProtocol));
  const remote = Effect.fn("DesktopSharingTest.remote")(function* () {
    const state = yield* sharing.configure({ enabled: true, bind: "127.0.0.1", port: 0 });
    assert.ok(state.url);
    assert.ok(state.editorPort);
    expect(state.editorPort).not.toBe(state.port);
    return yield* connectClient(state.url.replace("http:", "ws:") + "rpc", state.url.slice(0, -1));
  });
  return {
    backend,
    sharing,
    local,
    remote,
    assets,
    closeHost: () => Scope.close(hostScope, Exit.void),
  };
});

it.live(
  "Google-protected sharing publishes valid status without an editor port and persists live allowlist updates",
  () =>
    Effect.gen(function* () {
      const { sharing } = yield* setup();
      const port = yield* Effect.promise(
        () =>
          new Promise<number>((resolve, reject) => {
            const server = createServer();
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (!address || typeof address === "string") {
                reject(new Error("Expected TCP address"));
                server.close();
                return;
              }
              server.close(() => resolve(address.port));
            });
          }),
      );
      const preferences = {
        bind: "127.0.0.1",
        port,
        publicOrigin: "https://laptop.tailnet.ts.net",
        google: {
          clientId: "personal.apps.googleusercontent.com",
          allowedEmails: ["owner@gmail.com", "guest@gmail.com"],
        },
      };
      const serving = yield* sharing.configure({ ...preferences, enabled: true });
      expect(Schema.decodeUnknownSync(DesktopSharingState)(serving)).toEqual(serving);
      expect(serving.status).toBe("serving");
      expect(serving.editorPort).toBeUndefined();
      const updated = yield* sharing.updatePreferences({
        ...preferences,
        google: { ...preferences.google, allowedEmails: ["owner@gmail.com"] },
      });
      expect(updated.status).toBe("serving");
      expect(updated.preferences.google?.allowedEmails).toEqual(["owner@gmail.com"]);
      const changedConnection = yield* sharing
        .updatePreferences({
          ...preferences,
          google: { ...preferences.google, clientId: "different.apps.googleusercontent.com" },
        })
        .pipe(Effect.flip);
      expect(changedConnection.message).toContain("Disable browser sharing");
      yield* sharing.configure({ ...updated.preferences, enabled: false });
    }),
);

it.live(
  "queued preference writes survive cancellation and a failed save cannot keep sharing enabled",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let pause = true;
      let failWrites = false;
      const controlledFs = Layer.effect(
        FileSystem.FileSystem,
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return {
            ...fs,
            writeFileString: (path, content, options) =>
              Effect.gen(function* () {
                if (pause) {
                  pause = false;
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                }
                return yield* fs.writeFileString(path, content, options);
              }),
            rename: (source, target) =>
              failWrites ? fs.rename(`${source}.missing`, target) : fs.rename(source, target),
          } satisfies FileSystem.FileSystem;
        }),
      ).pipe(Layer.provide(NodeFileSystem.layer));
      const { sharing } = yield* setup(Layer.merge(controlledFs, NodePath.layer));
      const first = yield* sharing
        .updatePreferences({ bind: "127.0.0.1", port: 4318 })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      const second = yield* sharing
        .updatePreferences({ bind: "127.0.0.1", port: 0, publicOrigin: "https://last.example" })
        .pipe(Effect.forkScoped);
      yield* Effect.yieldNow;
      const cancelling = yield* Fiber.interrupt(second).pipe(Effect.forkScoped);
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(cancelling);
      expect(yield* sharing.changes().pipe(Stream.runHead)).toMatchObject({
        value: { preferences: { port: 0, publicOrigin: "https://last.example" } },
      });
      yield* sharing.configure({ enabled: true, bind: "127.0.0.1", port: 0 });
      failWrites = true;
      const failure = yield* sharing
        .configure({ enabled: false, bind: "127.0.0.1", port: 0 })
        .pipe(Effect.flip);
      expect(failure.message).toContain("Could not save");
      expect(sharing.keepsProcessAlive()).toBe(false);
      expect(yield* sharing.changes().pipe(Stream.runHead)).toMatchObject({
        value: { status: "disabled" },
      });
    }).pipe(Effect.scoped),
);

it.live(
  "connection preferences survive a recreated host, but listener opt-in and assigned ports do not",
  () =>
    Effect.gen(function* () {
      const { backend, sharing, assets, closeHost } = yield* setup();
      const preferences = {
        bind: "127.0.0.1",
        port: 0,
        publicOrigin: "https://laptop.tailnet.ts.net:8443",
      };
      // Editing settings while off must save, even without ever enabling a listener.
      expect(yield* sharing.updatePreferences(preferences)).toMatchObject({
        status: "disabled",
        preferences,
      });
      const serving = yield* sharing.configure({ ...preferences, enabled: true });
      expect(serving.port).toBeGreaterThan(0);
      expect(serving.preferences.port).toBe(0);
      const disabled = yield* sharing.configure({ ...preferences, enabled: false });
      expect(disabled).toMatchObject({ status: "disabled", port: 0, preferences });
      yield* closeHost();
      const recreated = yield* Layer.build(
        makeDesktopSharingLive(configuration, assets, join(assets, "user-data")).pipe(
          Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
        ),
      ).pipe(Effect.provideContext(backend.context));
      const fresh = Context.get(recreated, DesktopSharing);
      expect(yield* fresh.changes().pipe(Stream.runHead)).toMatchObject({
        value: { status: "disabled", ...preferences, preferences },
      });
      expect(fresh.keepsProcessAlive()).toBe(false);
      const invalid = yield* fresh
        .updatePreferences({ ...preferences, publicOrigin: "http://invalid.example" })
        .pipe(Effect.flip);
      expect(invalid.message).toContain("HTTPS");
      expect(yield* fresh.changes().pipe(Stream.runHead)).toMatchObject({ value: { preferences } });
      // Clearing the origin is durable, not a fallback to the old origin.
      yield* fresh.updatePreferences({ bind: "127.0.0.2", port: 4319 });
      const final = yield* Layer.build(
        makeDesktopSharingLive(configuration, assets, join(assets, "user-data")).pipe(
          Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
        ),
      ).pipe(Effect.provideContext(backend.context));
      expect(
        yield* Context.get(final, DesktopSharing).changes().pipe(Stream.runHead),
      ).toMatchObject({
        value: { status: "disabled", preferences: { bind: "127.0.0.2", port: 4319 } },
      });
      const snapshot = yield* Context.get(final, DesktopSharing).changes().pipe(Stream.runHead);
      assert.equal(snapshot._tag, "Some");
      expect(snapshot.value.publicOrigin).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.live(
  "enable_desktop_serving_during_active_turn; disable_preserves_local_work_and_reenable",
  () =>
    Effect.gen(function* () {
      const { backend, sharing, local, remote, closeHost } = yield* setup();
      const sessionId = "00000000-0000-4000-8000-000000000001";
      const target = { _tag: "ProjectSession" as const, sessionId, workingDirectory: "/project" };
      yield* local["projectSessions.start"]({
        sessionId,
        workingDirectory: "/project",
        text: "desktop work",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });
      expect(yield* Queue.take(backend.started)).toBe("desktop work");
      expect(backend.stats.acquisitions).toBe(1);
      const a = yield* remote();
      yield* a.client["projectSessions.open"](target);
      const first = yield* a.client["conversations.observe"](target).pipe(Stream.runHead);
      assert.equal(first._tag, "Some");
      expect(first.value).toMatchObject({ _tag: "Snapshot", snapshot: { streaming: true } });
      expect(backend.stats.acquisitions).toBe(1);
      expect(sharing.keepsProcessAlive()).toBe(true);
      yield* sharing.configure({ enabled: false, bind: "127.0.0.1", port: 0 });
      expect(sharing.keepsProcessAlive()).toBe(false);
      expect(backend.stats.aborted).toBe(0);
      expect(backend.stats.releases).toBe(0);
      expect(yield* local["models.list"]()).toEqual([]);
      yield* Deferred.succeed(backend.finish, undefined);
      yield* Queue.take(backend.settled);
      const b = yield* remote();
      const next = yield* b.client["conversations.observe"](target).pipe(Stream.runHead);
      assert.equal(next._tag, "Some");
      expect(next.value).toMatchObject({
        snapshot: { streaming: false, parts: [{ text: "Completed while disconnected" }] },
      });
      expect(backend.stats.turns).toBe(1);
      yield* closeHost();
      expect(backend.stats.backendClosed).toBe(false);
      expect(yield* local["models.list"]()).toEqual([]);
    }).pipe(Effect.scoped),
);

it.live(
  "session device control follows deliberate desktop activation, not input provenance or observation",
  () =>
    Effect.gen(function* () {
      const { backend, local, remote } = yield* setup();
      const sessionId = "00000000-0000-4000-8000-000000000001";
      const target = { _tag: "ProjectSession" as const, sessionId, workingDirectory: "/project" };
      const browser = yield* remote();
      const desktop = yield* remote();
      yield* desktop.client["backendConnection.connect"]({ buildId: cakeBuildId });
      const localEvents = yield* Queue.unbounded<CakeEvent>();
      const remoteEvents = yield* Queue.unbounded<CakeEvent>();
      yield* local["application.observeEvents"]().pipe(
        Stream.runForEach((event) => Queue.offer(localEvents, event)),
        Effect.forkScoped,
      );
      yield* desktop.client["application.observeEvents"]().pipe(
        Stream.runForEach((event) => Queue.offer(remoteEvents, event)),
        Effect.forkScoped,
      );
      expect((yield* Queue.take(localEvents)).type).toBe("renderer-events-ready");
      expect((yield* Queue.take(remoteEvents)).type).toBe("renderer-events-ready");
      yield* local["projectSessions.start"]({
        sessionId,
        workingDirectory: "/project",
        text: "first input",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });
      expect(yield* Queue.take(backend.started)).toBe("first input");
      yield* desktop.client["conversations.observe"](target).pipe(Stream.runHead);
      const failedOpen = yield* desktop.client["projectSessions.open"]({
        ...target,
        workingDirectory: "/nonexistent-project",
      }).pipe(Effect.flip);
      expect(failedOpen.message).toContain("could not find Project Session");
      yield* browser.client["projectSessions.open"](target);
      yield* browser.client["sessionChats.prompt"]({
        sessionId,
        text: "browser follow-up",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });
      expect(yield* Queue.take(backend.started)).toBe("browser follow-up");
      const requests = Context.get(backend.context, RendererRequestCoordinator);
      const invocation = {
        _tag: "InvokeAppControl" as const,
        command: "session.rename",
        input: { name: "test" },
      };
      const first = yield* requests
        .requestProjectControl(sessionId, invocation, new AbortController().signal)
        .pipe(Effect.forkScoped);
      const firstEvent = yield* Queue.take(localEvents);
      assert.equal(firstEvent.type, "project-session-control-requested");
      expect(firstEvent.sessionId).toBe(sessionId);
      yield* desktop.client["projectSessions.open"](target);
      const wrong = yield* desktop.client["projectSessions.respondControl"]({
        sessionId,
        controlRequestId: firstEvent.controlRequestId,
        result: { ok: true },
      }).pipe(Effect.flip);
      expect(wrong.message).toContain("wrong renderer connection");
      yield* local["projectSessions.respondControl"]({
        sessionId,
        controlRequestId: firstEvent.controlRequestId,
        result: { ok: true },
      });
      expect(yield* Fiber.join(first)).toEqual({ ok: true });
      const second = yield* requests
        .requestProjectControl(sessionId, invocation, new AbortController().signal)
        .pipe(Effect.forkScoped);
      const secondEvent = yield* Queue.take(remoteEvents);
      assert.equal(secondEvent.type, "project-session-control-requested");
      yield* desktop.close();
      expect(yield* Fiber.join(second)).toMatchObject({ ok: false });
      const unavailable = yield* requests
        .requestProjectControl(sessionId, invocation, new AbortController().signal)
        .pipe(Effect.flip);
      expect(unavailable.message).toContain("No eligible desktop");
      expect(backend.stats.aborted).toBe(0);
      yield* Deferred.succeed(backend.finish, undefined);
      yield* Queue.take(backend.settled);
      const a = yield* local["conversations.observe"](target).pipe(Stream.runHead);
      const b = yield* browser.client["conversations.observe"](target).pipe(Stream.runHead);
      assert.equal(a._tag, "Some");
      assert.equal(b._tag, "Some");
      expect(a.value).toMatchObject({
        snapshot: { parts: [{ text: "Completed while disconnected" }] },
      });
      expect(b.value).toMatchObject({
        snapshot: { parts: [{ text: "Completed while disconnected" }] },
      });
      expect(backend.stats.aborted).toBe(0);
    }).pipe(Effect.scoped),
);

it.live("only native IPC grants Project Chat bridge registration and consent", () =>
  Effect.gen(function* () {
    const admitted =
      yield* Queue.unbounded<Parameters<NonNullable<CakeSessionHandle["antigravity"]>>[2]>();
    const { backend, remote, local } = yield* setup(undefined, (_text, _markdown, access) =>
      Effect.sync(() => access.onAdmission?.(true)).pipe(
        Effect.andThen(Queue.offer(admitted, access)),
        Effect.as(access.admissionId ?? crypto.randomUUID()),
      ),
    );
    const input = {
      sessionId: cakeChatLocations.projectChatSessionId("/project"),
      text: "Synthetic Project Chat turn",
      attachments: [],
      renderUserMessageAsMarkdown: false,
    };
    const request = {
      kind: "cake-operation" as const,
      description: "Run a synthetic read and share its result?",
      canAllowOnce: true,
    };
    const socket = yield* remote();
    const browser = yield* socket.client["sessionChats.prompt"](input).pipe(Effect.flip);
    expect(browser.message).toContain("requires an interactive desktop conversation");
    yield* socket.client["backendConnection.connect"]({ buildId: cakeBuildId });
    const voice = yield* socket.client["sessionChats.prompt"]({
      ...input,
      responseMode: "voice",
    }).pipe(Effect.flip);
    expect(voice.message).toContain("plain-text messages only");
    expect(yield* Queue.size(admitted)).toBe(0);
    // A compatible remote desktop retains its text route, not bridge authority.
    yield* socket.client["sessionChats.prompt"](input);
    const nonnative = yield* Queue.take(admitted);
    expect(nonnative.cakeBridgeOwnerSignal).toBeUndefined();
    expect(
      yield* Effect.promise(() => nonnative.permission(request, new AbortController().signal)),
    ).toBeUndefined();

    const families = Context.get(backend.context, SessionFamilyStorage);
    const id = crypto.randomUUID();
    yield* families.deferPassiveNotice({
      id,
      recipientSessionId: input.sessionId,
      text: "Quiet context, not an assignment",
      crossSession: {
        version: 1,
        messageId: id,
        threadId: id,
        sequence: 1,
        expectsResponse: false,
        sender: { sessionId: "worker", title: "Worker", kind: "project-session" },
      },
    });
    yield* local["sessionChats.prompt"]({ ...input, applicationGenerated: true });
    expect((yield* Queue.take(admitted)).passiveNotices).toBeUndefined();
    expect((yield* families.state()).passiveNotices?.[0]?.delivered).toBeUndefined();

    yield* local["sessionChats.prompt"](input);
    const native = yield* Queue.take(admitted);
    expect(native.passiveNotices?.map((notice) => notice.id)).toEqual([id]);
    expect((yield* families.state()).passiveNotices?.[0]?.delivered).toBe(true);
    expect(native.cakeBridgeOwnerSignal?.aborted).toBe(false);
    expect(
      yield* Effect.promise(() => native.permission(request, new AbortController().signal)),
    ).toBeUndefined(); // No event subscription, so nobody saw a prompt.
    const nativeEvents = yield* Queue.unbounded<CakeEvent>();
    yield* local["artifacts.observeEvents"]().pipe(
      Stream.runForEach((event) => Queue.offer(nativeEvents, event)),
      Effect.forkScoped,
    );
    expect((yield* Queue.take(nativeEvents)).type).toBe("renderer-events-ready");
    const decision = yield* Effect.promise((signal) => native.permission(request, signal)).pipe(
      Effect.forkScoped,
    );
    const prompt = yield* Queue.take(nativeEvents);
    assert.equal(prompt.type, "ui-request");
    expect(prompt).toMatchObject({
      sessionId: input.sessionId,
      title: "Cake operation and export",
    });
    const response = {
      sessionId: prompt.sessionId,
      uiRequestId: prompt.uiRequestId,
      requestId: prompt.requestId,
      value: "allow",
      cancelled: false,
    };
    const nonOwner = yield* socket.client["artifacts.respond-ui"](response).pipe(Effect.flip);
    expect(nonOwner.message).toContain("wrong renderer connection");
    yield* local["artifacts.respond-ui"](response);
    expect(yield* Fiber.join(decision)).toBe("allow");
    expect(yield* Queue.take(nativeEvents)).toMatchObject({
      type: "ui-request-settled",
      uiRequestId: prompt.uiRequestId,
      requestId: prompt.requestId,
      sessionId: prompt.sessionId,
    });
  }).pipe(Effect.scoped),
);

it.live("native Project Chat approvals and queued turns cannot cross renderer generations", () =>
  Effect.gen(function* () {
    type Access = Parameters<NonNullable<CakeSessionHandle["antigravity"]>>[2];
    const admitted = yield* Queue.unbounded<Access>();
    const acquiring = yield* Deferred.make<void>();
    const continueAcquiring = yield* Deferred.make<void>();
    let holdAcquire = false;
    const { local } = yield* setup(
      undefined,
      (_text, _markdown, access) =>
        Queue.offer(admitted, access).pipe(Effect.as(crypto.randomUUID())),
      Effect.suspend(() =>
        holdAcquire
          ? Deferred.succeed(acquiring, undefined).pipe(
              Effect.andThen(Deferred.await(continueAcquiring)),
            )
          : Effect.void,
      ),
    );
    const sender = native.sender;
    assert.ok(sender);
    const events = yield* Queue.unbounded<CakeEvent>();
    const observe = () =>
      local["artifacts.observeEvents"]().pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.forkScoped,
      );
    const oldObserver = yield* observe();
    expect((yield* Queue.take(events)).type).toBe("renderer-events-ready");
    const input = {
      sessionId: cakeChatLocations.projectChatSessionId("/project"),
      text: "Synthetic Project Chat turn",
      attachments: [],
      renderUserMessageAsMarkdown: false,
    };
    const submit = local["sessionChats.prompt"](input);
    const consent = {
      kind: "cake-operation" as const,
      description: "Synthetic read",
      canAllowOnce: true,
    };
    yield* submit;
    const old = yield* Queue.take(admitted);
    const decision = yield* Effect.promise((signal) => old.permission(consent, signal)).pipe(
      Effect.forkScoped,
    );
    const prompt = yield* Queue.take(events);
    assert.equal(prompt.type, "ui-request");

    holdAcquire = true;
    const queued = yield* submit.pipe(Effect.flip, Effect.forkScoped);
    yield* Deferred.await(acquiring);
    // The old document can still receive the consent denial until replacement commits.
    sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(old.cakeBridgeOwnerSignal?.aborted).toBe(true);
    expect(yield* Fiber.join(decision)).toBeUndefined();
    expect(yield* Queue.take(events)).toMatchObject({
      type: "ui-request-settled",
      uiRequestId: prompt.uiRequestId,
      requestId: prompt.requestId,
    });

    holdAcquire = false;
    yield* Deferred.succeed(continueAcquiring, undefined);
    expect((yield* Fiber.join(queued)).message).toContain("lost its Project Chat bridge");
    expect((yield* submit.pipe(Effect.flip)).message).toContain("lost its Project Chat bridge");
    sender.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
    // Unlike a real renderer, the mock RPC client still exists after a crash.
    yield* Fiber.interrupt(oldObserver);
    sender.emit("did-navigate", {});
    yield* observe();
    expect((yield* Queue.take(events)).type).toBe("renderer-events-ready");
    // Settled response IDs remain idempotent no-ops, even in a replacement renderer.
    yield* local["artifacts.respond-ui"]({
      sessionId: prompt.sessionId,
      uiRequestId: prompt.uiRequestId,
      requestId: prompt.requestId,
      value: "allow",
      cancelled: false,
    });
    expect(yield* Effect.promise((signal) => old.permission(consent, signal))).toBeUndefined();

    yield* submit;
    const fresh = yield* Queue.take(admitted);
    expect(fresh.cakeBridgeOwnerSignal?.aborted).toBe(false);
    sender.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    expect(fresh.cakeBridgeOwnerSignal?.aborted).toBe(false);
    const freshDecision = yield* Effect.promise((signal) => fresh.permission(consent, signal)).pipe(
      Effect.forkScoped,
    );
    const freshPrompt = yield* Queue.take(events);
    assert.equal(freshPrompt.type, "ui-request");
    expect(freshPrompt.uiRequestId).not.toBe(prompt.uiRequestId);
    yield* local["artifacts.respond-ui"]({
      sessionId: freshPrompt.sessionId,
      uiRequestId: freshPrompt.uiRequestId,
      requestId: freshPrompt.requestId,
      value: "allow",
      cancelled: false,
    });
    expect(yield* Fiber.join(freshDecision)).toBe("allow");
    sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(fresh.cakeBridgeOwnerSignal?.aborted).toBe(true);
    expect((yield* submit.pipe(Effect.flip)).message).toContain("lost its Project Chat bridge");
    sender.emit("did-navigate", {});
    yield* submit;
    expect((yield* Queue.take(admitted)).cakeBridgeOwnerSignal?.aborted).toBe(false);
    expect(old.cakeBridgeOwnerSignal?.aborted).toBe(true);
  }).pipe(Effect.scoped),
);

it.live("passive Cake Chat control observation does not designate another desktop", () =>
  Effect.gen(function* () {
    const { backend, local, remote } = yield* setup();
    const remoteDesktop = yield* remote();
    yield* remoteDesktop.client["backendConnection.connect"]({ buildId: cakeBuildId });
    const localId = (yield* Effect.gen(function* () {
      yield* local["application.getHomeDirectory"]();
      return yield* Queue.take(backend.metadata);
    })).connectionId;
    const requests = Context.get(backend.context, RendererRequestCoordinator);
    const target = { sessionId: "00000000-0000-4000-8000-000000000019", tools: [] };
    yield* requests.bind({ _tag: "CakeChatSession", sessionId: target.sessionId }, localId);
    const seen = yield* Queue.unbounded<{ connection: "local" | "remote"; requestId: string }>();
    const ready = yield* Queue.unbounded<"local" | "remote">();
    const observe = (connection: "local" | "remote", client: typeof local) =>
      client["cakeChats.observeControls"](target).pipe(
        Stream.runForEach((snapshot) =>
          Effect.gen(function* () {
            yield* Queue.offer(ready, connection);
            yield* Effect.forEach(snapshot.requests, (request) =>
              Queue.offer(seen, { connection, requestId: request.controlRequestId }),
            );
          }),
        ),
        Effect.forkScoped,
      );
    yield* observe("local", local);
    expect(yield* Queue.take(ready)).toBe("local");
    yield* observe("remote", remoteDesktop.client);
    expect(yield* Queue.take(ready)).toBe("remote");
    const pending = yield* requests
      .requestCakeChatControl(
        target.sessionId,
        { name: "projects.open", arguments: {} },
        new AbortController().signal,
      )
      .pipe(Effect.forkScoped);
    const delivery = yield* Queue.take(seen);
    expect(delivery.connection).toBe("local");
    const wrong = yield* remoteDesktop.client["cakeChats.respondControl"]({
      controlRequestId: delivery.requestId,
      result: { ok: true },
    }).pipe(Effect.flip);
    expect(wrong.message).toContain("wrong renderer connection");
    yield* local["cakeChats.respondControl"]({
      controlRequestId: delivery.requestId,
      result: { ok: true },
    });
    expect(yield* Fiber.join(pending)).toEqual({ ok: true });
  }).pipe(Effect.scoped),
);

it.live(
  "ipc_and_sockets_have_distinct_trusted_identity_and_browser_observation_preserves_desktop_recipient",
  () =>
    Effect.gen(function* () {
      const { backend, sharing, local, remote } = yield* setup();
      const a = yield* remote();
      yield* a.client["application.getHomeDirectory"]();
      const socketId = (yield* Queue.take(backend.metadata)).connectionId;
      yield* local["application.getHomeDirectory"]().pipe(
        RpcClient.withHeaders({
          [rendererConnectionHeader]: String(socketId),
          [correlationIdHeader]: "forged",
        }),
      );
      const desktopId = (yield* Queue.take(backend.metadata)).connectionId;
      const b = yield* remote();
      yield* b.client["application.getHomeDirectory"]();
      const otherId = (yield* Queue.take(backend.metadata)).connectionId;
      expect(new Set([socketId, desktopId, otherId]).size).toBe(3);
      expect(desktopId).not.toBe(1); // Native WebContents ID intentionally collides with a socket's logical ID.
      // Bypass the client header normalizer to exercise duplicate/mixed-case IPC metadata.
      native.emitter?.emit(
        rpcRequestChannel,
        { sender: native.sender, senderFrame: native.sender?.mainFrame },
        {
          _tag: "Request",
          id: "forged-ipc",
          tag: "application.getHomeDirectory",
          payload: null,
          headers: [
            [rendererConnectionHeader, String(socketId)],
            ["X-Cake-Renderer-Connection", String(otherId)],
            [correlationIdHeader, "forged"],
            ["X-Cake-Correlation-Id", "forged-again"],
          ],
        },
      );
      expect(yield* Queue.take(backend.metadata)).toEqual({
        connectionId: desktopId,
        correlationId: `${desktopId}:forged-ipc`,
      });
      const connections = Context.get(backend.context, ClientConnections);
      expect(connections.nativeId(desktopId)).toBe(1);
      expect(connections.nativeId(socketId)).toBeUndefined();
      const workspaces = Context.get(backend.context, ClientWorkspaces);
      workspaces.associateWorkspace(desktopId, "/desktop");
      workspaces.associateWorkspace(socketId, "/browser");
      const requests = Context.get(backend.context, RendererRequestCoordinator);
      const target = {
        sessionId: "00000000-0000-4000-8000-000000000001",
        workingDirectory: "/project",
      };
      yield* local["projectSessions.open"](target);
      yield* a.client["projectSessions.open"](target);
      workspaces.associateWorkspace(otherId, "/other");
      const events = yield* Queue.unbounded<CakeEvent>();
      yield* Context.get(backend.context, ClientEvents)
        .application(desktopId)
        .pipe(
          Stream.runForEach((event) => Queue.offer(events, event)),
          Effect.forkScoped,
        );
      yield* Queue.take(events);
      const pending = yield* requests
        .requestProjectControl(
          target.sessionId,
          { _tag: "InvokeAppControl", command: "session.rename", input: { name: "test" } },
          new AbortController().signal,
        )
        .pipe(Effect.forkScoped);
      const event = yield* Queue.take(events);
      assert.equal(event.type, "project-session-control-requested");
      expect(event.sessionId).toBe(target.sessionId);
      const wrong = yield* b.client["projectSessions.respondControl"]({
        sessionId: target.sessionId,
        controlRequestId: event.controlRequestId,
        result: { ok: true },
      }).pipe(Effect.flip);
      expect(wrong.message).toContain("wrong renderer connection");
      yield* a.close();
      expect(yield* Queue.take(backend.cleaned)).toBe(socketId);
      expect(workspaces.workspaceForConnection(socketId)).toBeUndefined();
      expect(workspaces.workspaceForConnection(desktopId)).toBe("/project");
      expect(connections.nativeId(desktopId)).toBe(1);
      expect(workspaces.workspaceForConnection(otherId)).toBe("/other");
      yield* local["projectSessions.respondControl"]({
        sessionId: target.sessionId,
        controlRequestId: event.controlRequestId,
        result: { ok: true },
      });
      expect(yield* Fiber.join(pending)).toEqual({ ok: true });
      // A separate browser-bound session cannot issue desktop-only reverse controls.
      yield* requests.bind({ _tag: "ProjectSession", sessionId: "browser-only" }, otherId);
      const unavailable = yield* requests
        .requestProjectControl(
          "browser-only",
          { _tag: "InvokeAppControl", command: "session.rename", input: { name: "test" } },
          new AbortController().signal,
        )
        .pipe(Effect.flip);
      expect(unavailable.message).toContain("requires a desktop renderer");
      yield* sharing.configure({ enabled: false, bind: "127.0.0.1", port: 0 });
      expect(yield* local["models.list"]()).toEqual([]);
    }).pipe(Effect.scoped),
);

it.live("failed_bind_recovers_and_concurrent_enables_acquire_one_listener", () =>
  Effect.gen(function* () {
    const { sharing, local } = yield* setup();
    const blocker = yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>>((resume) => {
        const server = createServer();
        server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
      }),
      (server) =>
        Effect.callback<void>((resume) => {
          server.close(() => resume(Effect.void));
        }),
    );
    const address = blocker.address();
    assert.ok(address && typeof address !== "string");
    const failure = yield* sharing
      .configure({ enabled: true, bind: "127.0.0.1", port: address.port })
      .pipe(Effect.flip);
    expect(failure.message).toContain("EADDRINUSE");
    const failed = yield* sharing.changes().pipe(Stream.runHead);
    expect(failed).toMatchObject({
      value: { status: "failed", error: expect.stringContaining("EADDRINUSE") },
    });
    expect(sharing.keepsProcessAlive()).toBe(false);
    expect(yield* local["models.list"]()).toEqual([]);
    const [first, second] = yield* Effect.all(
      [
        sharing.configure({ enabled: true, bind: "127.0.0.1", port: 0 }),
        sharing.configure({ enabled: true, bind: "127.0.0.1", port: 0 }),
      ],
      { concurrency: "unbounded" },
    );
    expect(first.url).toBe(second.url);
    expect(first.editorPort).toBe(second.editorPort);
    expect(first.status).toBe("serving");
    yield* sharing.configure({ enabled: false, bind: "127.0.0.1", port: 0 });
    expect(sharing.keepsProcessAlive()).toBe(false);
  }).pipe(Effect.scoped),
);

it.live("accepted_host_toggle_outlives_its_request_cancellation", () =>
  Effect.gen(function* () {
    const { sharing } = yield* setup();
    const states = yield* Queue.unbounded<string>();
    yield* sharing.changes().pipe(
      Stream.runForEach((state) => Queue.offer(states, state.status)),
      Effect.forkScoped,
    );
    expect(yield* Queue.take(states)).toBe("disabled");
    const enabling = yield* sharing
      .configure({ enabled: true, bind: "127.0.0.1", port: 0 })
      .pipe(Effect.forkScoped);
    expect(yield* Queue.take(states)).toBe("starting");
    yield* Fiber.interrupt(enabling);
    expect(yield* Queue.take(states)).toBe("serving");
    expect(sharing.keepsProcessAlive()).toBe(true);
    yield* sharing.configure({ enabled: false, bind: "127.0.0.1", port: 0 });
    expect(sharing.keepsProcessAlive()).toBe(false);
  }).pipe(Effect.scoped),
);

it.live(
  "desktop HTTPS origin derives exact allowlists and configured URL without changing local authority",
  () =>
    Effect.gen(function* () {
      const { sharing, local } = yield* setup();
      const invalid = yield* sharing
        .configure({
          enabled: true,
          bind: "127.0.0.1",
          port: 0,
          publicOrigin: "https://cake.example/",
        })
        .pipe(Effect.flip);
      expect(invalid.message).toContain("origin");
      expect(sharing.keepsProcessAlive()).toBe(false);
      const publicOrigin = "https://laptop.tailnet.ts.net:8443";
      const state = yield* sharing.configure({
        enabled: true,
        bind: "127.0.0.1",
        port: 0,
        publicOrigin,
      });
      expect(state).toMatchObject({
        status: "serving",
        bind: "127.0.0.1",
        publicOrigin,
        url: publicOrigin + "/",
      });
      const status = (headers: Record<string, string>) =>
        Effect.callback<number, Error>((resume) => {
          const request = httpRequest(
            {
              hostname: "127.0.0.1",
              port: state.port,
              path: "/",
              headers,
            },
            (response) => {
              response.resume();
              resume(Effect.succeed(response.statusCode ?? 0));
            },
          );
          request.once("error", (error) => resume(Effect.fail(error)));
          request.end();
          return Effect.sync(() => request.destroy());
        });
      const host = new URL(publicOrigin).host;
      expect(yield* status({ Host: host })).toBe(200); // Top-level navigation has no Origin.
      expect(yield* status({ Host: host, Origin: publicOrigin })).toBe(200);
      expect(yield* status({ Host: host, Origin: "http://" + host })).toBe(403);
      expect(yield* status({ Host: host, Origin: "https://attacker.example" })).toBe(403);
      expect(
        yield* status({
          Host: "127.0.0.1:" + state.port,
          "X-Forwarded-Host": host,
          "X-Forwarded-Proto": "https",
          Origin: publicOrigin,
        }),
      ).toBe(403);
      const socket = yield* rawClient(`ws://127.0.0.1:${state.port}/rpc`, {
        headers: { Host: host },
        origin: publicOrigin,
      });
      socket.ws.send(JSON.stringify({ _tag: "Ping" }));
      expect(yield* Queue.take(socket.messages)).toEqual({ _tag: "Pong" });
      expect(yield* local["models.list"]()).toEqual([]);
      yield* sharing.configure({ enabled: false, bind: "127.0.0.1", port: 0 });
      const direct = yield* sharing.configure({ enabled: true, bind: "127.0.0.1", port: 0 });
      expect(direct.url).toBe(`http://127.0.0.1:${direct.port}/`);
      expect(direct.publicOrigin).toBeUndefined();
      // RPC optional keys must be omitted, not present with undefined.
      expect(Schema.decodeUnknownSync(DesktopSharingState)(direct)).toEqual(direct);
    }).pipe(Effect.scoped),
);
