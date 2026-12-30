import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  References,
  Schema,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";
import * as interviews from "../../../../src/domain/interviews/interviews";
import { CAKE_CHAT_SESSION_ID } from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { observeControls } from "../../../../src/domain/cake-chats/cakeChatOperations";
import {
  artifactEventSchema,
  type CakeEvent,
} from "../../../../src/contracts/application/cake-rpc-contract";
import {
  RendererRequestCoordinator,
  RendererRequestCoordinatorLive,
} from "../../../../src/services/renderer-requests/RendererRequestCoordinator";
import { ClientEvents } from "../../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../../src/services/clients/ClientEventsLive";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../../src/services/clients/ClientConnections";
import { createCakeSettingsOperations } from "../../../../src/domain/application/cake-settings-operations";
import { BootstrapLive } from "../../../../src/main/BootstrapLive";
import { CakeOperationRegistry } from "../../../../src/services/agent/runtime/cake-operation-registry";
import { makeDesktopChatStorageLive } from "../../../../src/services/storage/DesktopChatStorage";
import type { ProjectSessionControlInvocation } from "../../../../src/contracts/project-sessions/project-session-data";
import { ConnectedClientsLive } from "../../../helpers/connectedClients";

type InvokeAppControl = Extract<ProjectSessionControlInvocation, { _tag: "InvokeAppControl" }>;

const makeFixture = Effect.gen(function* () {
  const events = yield* Queue.unbounded<CakeEvent>();
  const context = yield* Layer.build(
    RendererRequestCoordinatorLive.pipe(
      Layer.provideMerge(Layer.merge(ConnectedClientsLive, ClientEventsLive)),
    ),
  );
  const clientEvents = Context.get(context, ClientEvents);
  const clients = Context.get(context, ClientConnections);
  const ready = yield* Queue.unbounded<void>();
  for (const connectionId of [11, 22, 31, 32, 35, 37, 41, 42]) {
    for (const stream of [
      clientEvents.application(connectionId),
      clientEvents.artifacts(connectionId),
    ]) {
      yield* stream.pipe(
        Stream.runForEach((event: CakeEvent) =>
          event.type === "renderer-events-ready"
            ? Queue.offer(ready, undefined)
            : Queue.offer(events, event),
        ),
        Effect.forkScoped,
      );
      yield* Queue.take(ready);
    }
  }
  return {
    coordinator: Context.get(context, RendererRequestCoordinator),
    clients,
    clientEvents,
    events,
  };
});

const closedInterview = (request: Extract<CakeEvent, { type: "interview-requested" }>) => ({
  type: "interview-closed",
  sessionId: request.record.sessionId,
  interviewId: request.record.id,
  interviewRequestId: request.interviewRequestId,
});

const createSession = {
  _tag: "CreateSession" as const,
  name: "Focused request",
  initialPrompt: "Implement the focused request.",
  model: { provider: "openai", modelId: "gpt-5", thinkingLevel: "off" as const, fastMode: false },
};

const chat = { _tag: "CakeChatSession", sessionId: projectChatSessionId("/project") } as const;
const session = { _tag: "ProjectSession", sessionId: "session-1" } as const;

/** One run of Cake on `stateDirectory`, without a window until the test opens one. */
const cakeRun = Effect.fnUntraced(function* (stateDirectory: string) {
  const context = yield* Layer.build(
    RendererRequestCoordinatorLive.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ClientConnectionsLive,
          ClientEventsLive,
          makeDesktopChatStorageLive(stateDirectory).pipe(Layer.provide(BootstrapLive)),
        ),
      ),
    ),
  );
  const coordinator = Context.get(context, RendererRequestCoordinator);
  return {
    coordinator,
    clients: Context.get(context, ClientConnections),
    refusal: (sessionId: string) =>
      coordinator.requireDesktopRecipient(sessionId).pipe(
        Effect.flip,
        Effect.map((error) => error.message),
      ),
  };
});
const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "cake-desktop-chats-"))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);

it.effect("an artifact submission keeps agent requests with the opening workspace", () =>
  Effect.gen(function* () {
    const { coordinator, clients } = yield* cakeRun(yield* temporaryDirectory);
    const workspace = clients.desktop(7);
    const artifact = clients.desktop(8, workspace);
    yield* coordinator.bind(session, artifact);
    expect(yield* coordinator.connectionForSession(session.sessionId)).toBe(workspace);
    clients.release(artifact);
    yield* coordinator.releaseConnection(artifact);
    expect(yield* coordinator.connectionForSession(session.sessionId)).toBe(workspace);
  }).pipe(Effect.scoped),
);

describe("a chat's desktop after a restart", () => {
  it.effect("comes back once its window is open, and no browser or other desktop gets it", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      yield* Effect.gen(function* () {
        const { coordinator, clients } = yield* cakeRun(directory);
        const window = clients.desktop(7);
        yield* coordinator.bind(chat, window);
        yield* coordinator.bind(session, window);
        // Quitting destroys the windows first and then releases the sessions.
        clients.release(window);
        yield* coordinator.releaseSession(chat);
      }).pipe(Effect.scoped);

      const { coordinator, clients, refusal } = yield* cakeRun(directory);
      expect(yield* refusal(chat.sessionId)).toContain("try again in a few seconds");
      const browser = clients.socket();
      yield* coordinator.bind(chat, browser);
      expect(yield* refusal(chat.sessionId)).toContain("requires a desktop renderer");
      clients.remoteDesktop(clients.socket());
      expect(yield* refusal(session.sessionId)).toContain("No eligible desktop");

      const window = clients.desktop(8);
      for (const { sessionId } of [chat, session])
        expect(yield* coordinator.connectionForSession(sessionId)).toBe(window);
      yield* coordinator.requireDesktopRecipient(chat.sessionId);
      yield* coordinator.bind(chat, browser);
      expect(yield* coordinator.connectionForSession(chat.sessionId)).toBe(window);
      // A chat that had no desktop does not get one.
      expect(yield* refusal("never-bound")).toContain("No eligible desktop");
    }).pipe(Effect.scoped),
  );

  it.effect("stays away from a chat that another client controlled or that was released", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory;
      const byBrowser = { _tag: "CakeChatSession", sessionId: CAKE_CHAT_SESSION_ID } as const;
      yield* Effect.gen(function* () {
        const { coordinator, clients } = yield* cakeRun(directory);
        const window = clients.desktop(7);
        const remote = clients.socket();
        clients.remoteDesktop(remote);
        yield* coordinator.bind(byBrowser, clients.socket());
        yield* coordinator.bind(chat, window);
        yield* coordinator.bind(chat, remote);
        yield* coordinator.bind(session, window);
        yield* coordinator.releaseSession(session);
      }).pipe(Effect.scoped);

      const { clients, refusal } = yield* cakeRun(directory);
      clients.desktop(8);
      for (const { sessionId } of [byBrowser, chat, session])
        expect(yield* refusal(sessionId)).toContain("No eligible desktop");
    }).pipe(Effect.scoped),
  );
});

describe("RendererRequestCoordinator", () => {
  it.effect("says that a setting's change was cancelled when its window closes meanwhile", () =>
    Effect.gen(function* () {
      const { coordinator } = yield* makeFixture;
      yield* coordinator.bind(chat, 25);
      const registry = new CakeOperationRegistry(
        createCakeSettingsOperations((name, input, signal) =>
          Effect.runPromise(
            coordinator.requestCakeChatControl(chat.sessionId, { name, arguments: input }, signal),
          ),
        ),
      );
      const install = yield* Effect.promise(() =>
        registry.invoke(
          { command: "settings.speech.update", input: { action: "install" } },
          { signal: new AbortController().signal, toolCallId: "install", runtime: {} },
        ),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* coordinator.cakeChatControlSnapshots(25).pipe(
        Stream.filter((requests) => requests.length > 0),
        Stream.runHead,
      );
      yield* coordinator.releaseConnection(25);
      expect((yield* Fiber.join(install)).json).toEqual({
        ok: false,
        command: "settings.speech.update",
        error: "The Cake Chat request was cancelled.",
      });
    }),
  );

  it.effect("waits for a widget view's tool only while its window is open, and not for long", () =>
    Effect.gen(function* () {
      const { coordinator, events } = yield* makeFixture;
      const call = { view: "a-view", name: "minutes.read", input: { from: 3 } };
      const answered = yield* coordinator.requestViewTool(11, call).pipe(Effect.forkChild);
      const request = yield* Queue.take(events);
      if (request.type !== "widget-view-tool-requested") return yield* Effect.die(request.type);
      expect(request).toMatchObject(call);
      const wrongWindow = yield* coordinator
        .respondViewTool(22, request.callId, { ok: true, value: "forged" })
        .pipe(Effect.flip);
      expect(wrongWindow.message).toContain("wrong renderer connection");
      yield* coordinator.respondViewTool(11, request.callId, { ok: true, value: "minutes" });
      expect(yield* Fiber.join(answered)).toEqual({ ok: true, value: "minutes" });

      const silent = yield* coordinator
        .requestViewTool(11, call)
        .pipe(Effect.flip, Effect.forkChild);
      const late = yield* Queue.take(events);
      yield* TestClock.adjust("20 seconds");
      expect((yield* Fiber.join(silent)).message).toContain("within 20 seconds. It may still run");
      if (late.type !== "widget-view-tool-requested") return yield* Effect.die(late.type);
      yield* coordinator.respondViewTool(11, late.callId, { ok: true, value: "too late" });

      const closing = yield* coordinator.requestViewTool(11, call).pipe(Effect.forkChild);
      yield* Queue.take(events);
      yield* coordinator.releaseConnection(11);
      expect(yield* Fiber.join(closing)).toMatchObject({
        ok: false,
        error: expect.stringContaining("It may still have run"),
      });
    }),
  );

  it.effect("takes a settings helper result only from the window that he works in", () =>
    Effect.gen(function* () {
      const { coordinator, events } = yield* makeFixture;
      const pending = yield* coordinator
        .requestSettingsHelperCall(11, "ask", {
          tool: "read_setting",
          input: { key: "browser.homePage" },
        })
        .pipe(Effect.forkChild);
      const event = yield* Queue.take(events);
      assert.equal(event.type, "settings-helper-call-requested");
      expect(event).toMatchObject({ askId: "ask", call: { tool: "read_setting" } });
      const forged = yield* coordinator
        .respondSettingsHelperCall(22, event.callId, { ok: true, text: "forged" })
        .pipe(Effect.exit);
      expect(Exit.isFailure(forged)).toBe(true);
      yield* coordinator.respondSettingsHelperCall(11, event.callId, { ok: true, text: "own" });
      expect(yield* Fiber.join(pending)).toEqual({ ok: true, text: "own" });
    }),
  );
  it.effect("publishes and settles ordinary UI requests", () =>
    Effect.gen(function* () {
      const { coordinator, events } = yield* makeFixture;
      yield* coordinator.registerProjectSession("session", "/projects/cake");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "session" }, 11);
      const pending = yield* coordinator
        .requestUi("session", { kind: "text", title: "Answer", message: "Provide a value" })
        .pipe(Effect.forkChild);
      const event = yield* Queue.take(events);
      assert.equal(event.type, "ui-request");
      yield* Schema.decodeUnknownEffect(artifactEventSchema)(event);
      expect(event).not.toHaveProperty("workflow");
      yield* coordinator.respondUi(11, "session", {
        sessionId: "session",
        requestId: event.requestId,
        uiRequestId: event.uiRequestId,
        cancelled: false,
        value: "accepted",
      });
      expect(yield* Fiber.join(pending)).toBe("accepted");
    }),
  );

  it.effect(
    "validates an interview answer before settling and rejects foreign or duplicate responses",
    () =>
      Effect.gen(function* () {
        const { coordinator, events } = yield* makeFixture;
        yield* coordinator.registerProjectSession("session", "/projects/cake");
        yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "session" }, 11);
        const record = {
          id: "call-1",
          sessionId: "session",
          request: {
            protocol: "cake.request/v1" as const,
            id: "choice",
            title: "Choose",
            responseSchema: {
              type: "object" as const,
              properties: { answer: { type: "boolean" as const } },
            },
            view: {
              type: "form" as const,
              fields: [{ id: "answer", label: "Answer", type: "checkbox" as const }],
            },
            fallback: { markdown: "Choose" },
          },
        };
        const pending = yield* coordinator
          .requestInterview("session", record, new AbortController().signal)
          .pipe(Effect.forkChild);
        const event = yield* Queue.take(events);
        assert.equal(event.type, "interview-requested");
        expect(yield* coordinator.pendingUserInputs()).toEqual([
          { sessionId: "session", reason: "Choose" },
        ]);
        const response = {
          requestId: event.requestId,
          interviewRequestId: event.interviewRequestId,
          sessionId: "session",
          cancelled: false,
          value: { answer: true },
        };
        for (const [connection, session, value] of [
          [22, "session", { answer: true }],
          [11, "wrong-session", { answer: true }],
          [11, "session", { answer: "invalid" }],
        ] as const) {
          expect(
            (yield* coordinator
              .respondInterview(connection, session, { ...response, value })
              .pipe(Effect.exit))._tag,
          ).toBe("Failure");
        }
        expect(
          (yield* coordinator
            .respondInterview(11, "session", {
              ...response,
              interviewRequestId: "wrong-correlation",
            })
            .pipe(Effect.exit))._tag,
        ).toBe("Failure");
        yield* coordinator.respondInterview(11, "session", response);
        expect(yield* Fiber.join(pending)).toEqual({ answer: true });
        expect(yield* Queue.take(events)).toEqual(closedInterview(event));
        expect(yield* coordinator.pendingUserInputs()).toEqual([]);
        expect(
          (yield* coordinator.respondInterview(11, "session", response).pipe(Effect.exit))._tag,
        ).toBe("Failure");
      }),
  );

  for (const sessionId of ["discussion-sidecar", "cake-chat-sidecar:7", "project-chat-sidecar"]) {
    it.effect(
      `authorizes only captured pending interview responses without filesystem access for ${sessionId}`,
      () =>
        Effect.gen(function* () {
          const { coordinator, events } = yield* makeFixture;
          yield* coordinator.bind({ _tag: "ProjectSession", sessionId }, 11);
          const record = {
            id: "call",
            sessionId,
            request: {
              protocol: "cake.request/v1" as const,
              id: "choice",
              title: "Choose",
              responseSchema: { type: "object" as const },
              view: { type: "form" as const, fields: [] },
              fallback: { markdown: "Choose" },
            },
          };
          const respond = (
            connectionId: number,
            response: Parameters<typeof interviews.respond>[1],
          ) =>
            interviews
              .respond(connectionId, response)
              .pipe(Effect.provideService(RendererRequestCoordinator, coordinator));
          for (const cancelled of [false, true]) {
            const pending = yield* coordinator
              .requestInterview(sessionId, record, new AbortController().signal)
              .pipe(Effect.forkChild);
            const event = yield* Queue.take(events);
            assert.equal(event.type, "interview-requested");
            const response = {
              sessionId,
              requestId: event.requestId,
              interviewRequestId: event.interviewRequestId,
              cancelled,
              value: {},
            };
            for (const [connectionId, invalid] of [
              [22, response],
              [11, { ...response, sessionId: "parent" }],
              [11, { ...response, requestId: "wrong-operation" }],
              [11, { ...response, interviewRequestId: "missing-request" }],
            ] as const) {
              expect((yield* respond(connectionId, invalid).pipe(Effect.exit))._tag).toBe(
                "Failure",
              );
            }
            yield* respond(11, response);
            expect(yield* Fiber.join(pending)).toEqual(cancelled ? undefined : {});
            expect(yield* Queue.take(events)).toEqual(closedInterview(event));
            expect((yield* respond(11, response).pipe(Effect.exit))._tag).toBe("Failure");
          }
          const pending = yield* coordinator
            .requestInterview(sessionId, record, new AbortController().signal)
            .pipe(Effect.forkChild);
          const event = yield* Queue.take(events);
          assert.equal(event.type, "interview-requested");
          yield* coordinator.releaseConnection(11);
          expect(yield* Fiber.join(pending)).toBeUndefined();
          expect(yield* Queue.take(events)).toEqual(closedInterview(event));
          expect(
            (yield* respond(11, {
              sessionId,
              requestId: event.requestId,
              interviewRequestId: event.interviewRequestId,
              cancelled: true,
            }).pipe(Effect.exit))._tag,
          ).toBe("Failure");
          yield* coordinator.bind({ _tag: "ProjectSession", sessionId }, 22);
          const reconnected = yield* coordinator
            .requestInterview(sessionId, record, new AbortController().signal)
            .pipe(Effect.forkChild);
          const next = yield* Queue.take(events);
          assert.equal(next.type, "interview-requested");
          yield* respond(22, {
            sessionId,
            requestId: next.requestId,
            interviewRequestId: next.interviewRequestId,
            cancelled: true,
          });
          expect(yield* Fiber.join(reconnected)).toBeUndefined();
          expect(yield* Queue.take(events)).toEqual(closedInterview(next));
        }),
    );
  }

  it.effect("settles interview cancellation and removes aborted or released correlations", () =>
    Effect.gen(function* () {
      const { coordinator, events } = yield* makeFixture;
      yield* coordinator.registerProjectSession("session", "/projects/cake");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "session" }, 11);
      const record = {
        id: "call-1",
        sessionId: "session",
        request: {
          protocol: "cake.request/v1" as const,
          id: "choice",
          title: "Choose",
          responseSchema: { type: "object" as const },
          view: {
            type: "form" as const,
            fields: [{ id: "answer", label: "Answer", type: "text" as const }],
          },
          fallback: { markdown: "Choose" },
        },
      };
      const controller = new AbortController();
      const start = () =>
        coordinator.requestInterview("session", record, controller.signal).pipe(Effect.forkChild);
      const cancelled = yield* start();
      const event = yield* Queue.take(events);
      assert.equal(event.type, "interview-requested");
      yield* coordinator.respondInterview(11, "session", {
        requestId: event.requestId,
        interviewRequestId: event.interviewRequestId,
        sessionId: "session",
        cancelled: true,
      });
      expect(yield* Fiber.join(cancelled)).toBeUndefined();
      expect(yield* Queue.take(events)).toEqual(closedInterview(event));
      const released = yield* start();
      const releaseEvent = yield* Queue.take(events);
      assert.equal(releaseEvent.type, "interview-requested");
      yield* coordinator.releaseSession({ _tag: "ProjectSession", sessionId: "session" });
      expect(yield* Fiber.join(released)).toBeUndefined();
      expect(yield* Queue.take(events)).toEqual(closedInterview(releaseEvent));
      expect(
        (yield* coordinator
          .respondInterview(11, "session", {
            requestId: releaseEvent.requestId,
            interviewRequestId: releaseEvent.interviewRequestId,
            sessionId: "session",
            cancelled: true,
          })
          .pipe(Effect.exit))._tag,
      ).toBe("Failure");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "session" }, 11);
      const interrupted = yield* start();
      const abortEvent = yield* Queue.take(events);
      assert.equal(abortEvent.type, "interview-requested");
      controller.abort();
      expect(yield* Fiber.join(interrupted)).toBeUndefined();
      expect(yield* Queue.take(events)).toEqual(closedInterview(abortEvent));
      expect(
        (yield* coordinator
          .respondInterview(11, "session", {
            requestId: abortEvent.requestId,
            interviewRequestId: abortEvent.interviewRequestId,
            sessionId: "session",
            cancelled: true,
          })
          .pipe(Effect.exit))._tag,
      ).toBe("Failure");
    }),
  );

  it.effect(
    "remote browser only accepts the bound desktop reply; no desktop and cancellation settle without a stale result",
    () =>
      Effect.gen(function* () {
        const { coordinator, clients, events } = yield* makeFixture;
        const controller = new AbortController();
        const request = () =>
          coordinator.requestBrowserNative(
            "project-1",
            {
              operation: "cdp",
              workspacePath: "/projects/cake",
              method: "Runtime.evaluate",
              params: {},
            },
            controller.signal,
          );
        expect((yield* request().pipe(Effect.exit))._tag).toBe("Failure");
        const browserViewer = clients.socket();
        yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, browserViewer);
        expect((yield* request().pipe(Effect.exit))._tag).toBe("Failure");
        yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 11);
        const pending = yield* request().pipe(Effect.forkChild({ startImmediately: true }));
        const event = yield* Queue.take(events);
        if (event.type !== "browser-native-requested")
          throw new Error(`Unexpected event ${event.type}`);
        expect(event.operation).toBe("cdp");
        expect(
          (yield* coordinator
            .respondBrowserNative(22, "project-1", event.requestId, {
              status: "completed",
              value: "forged",
            })
            .pipe(Effect.exit))._tag,
        ).toBe("Failure");
        expect(
          (yield* coordinator
            .respondBrowserNative(11, "wrong-session", event.requestId, {
              status: "completed",
              value: "forged",
            })
            .pipe(Effect.exit))._tag,
        ).toBe("Failure");
        yield* coordinator.respondBrowserNative(11, "project-1", event.requestId, {
          status: "completed",
          value: "real",
        });
        expect(yield* Fiber.join(pending)).toEqual({ status: "completed", value: "real" });
        expect(
          (yield* coordinator
            .respondBrowserNative(11, "project-1", event.requestId, {
              status: "completed",
              value: "late",
            })
            .pipe(Effect.exit))._tag,
        ).toBe("Failure");
        const interrupted = yield* request().pipe(Effect.forkChild({ startImmediately: true }));
        const second = yield* Queue.take(events);
        if (second.type !== "browser-native-requested") throw new Error("Browser request missing");
        controller.abort();
        expect((yield* Fiber.await(interrupted))._tag).toBe("Failure");
        expect(
          (yield* coordinator
            .respondBrowserNative(11, "project-1", second.requestId, {
              status: "completed",
              value: "late",
            })
            .pipe(Effect.exit))._tag,
        ).toBe("Failure");
      }),
  );

  it.effect("preview leases require the bound desktop and revoke with session and connection", () =>
    Effect.gen(function* () {
      const { coordinator, clients } = yield* makeFixture;
      const released: string[] = [];
      yield* coordinator.setPreviewBridge({
        acquire: (_connectionId, _sessionId, port) =>
          Effect.succeed({ port, endpoint: `/preview/${"a".repeat(64)}/`, secret: "b".repeat(64) }),
        releaseSession: (id) =>
          Effect.sync(() => {
            released.push(`session:${id}`);
          }),
        releaseConnection: (id) =>
          Effect.sync(() => {
            released.push(`connection:${id}`);
          }),
      });
      const viewer = clients.socket();
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "session" }, viewer);
      expect(
        (yield* coordinator.acquirePreview(viewer, "session", 5173).pipe(Effect.exit))._tag,
      ).toBe("Failure");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "session" }, 11);
      expect((yield* coordinator.acquirePreview(22, "session", 5173).pipe(Effect.exit))._tag).toBe(
        "Failure",
      );
      expect(yield* coordinator.acquirePreview(11, "session", 5173)).toEqual({
        port: 5173,
        endpoint: `/preview/${"a".repeat(64)}/`,
        secret: "b".repeat(64),
      });
      yield* coordinator.releaseSession({ _tag: "ProjectSession", sessionId: "session" });
      yield* coordinator.releaseConnection(11);
      expect(released).toEqual(["session:session", "connection:11"]);
    }),
  );

  it.effect("renderer_requests_use_transport_neutral_events", () =>
    Effect.gen(function* () {
      const { coordinator, events } = yield* makeFixture;
      yield* coordinator.registerProjectSession("project-1", "/projects/cake");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 11);

      const fiber = yield* coordinator
        .requestProjectControl("project-1", createSession, new AbortController().signal)
        .pipe(Effect.forkChild);
      const event = yield* Queue.take(events);
      assert.equal(event.type, "project-session-control-requested");
      assert.equal(event.sessionId, "project-1");

      yield* coordinator.respondProjectControl(11, "project-1", event.controlRequestId, {
        ok: true,
        sessionId: "draft-1",
      });
      expect(yield* Fiber.join(fiber)).toEqual({ ok: true, sessionId: "draft-1" });
    }),
  );

  describe("appearance, in a chat that several devices use", () => {
    const appearance = {
      _tag: "InvokeAppControl",
      command: "settings.window.update",
      input: { section: "appearance", changes: { theme: "dark" } },
    } as const;
    const chatId = CAKE_CHAT_SESSION_ID;

    /** The Mac's window 11 controls both chats. */
    const sharedChats = Effect.gen(function* () {
      const fixture = yield* makeFixture;
      const { coordinator, clients, clientEvents } = fixture;
      yield* coordinator.registerProjectSession("project-1", "/projects/cake");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 11);
      yield* coordinator.bind({ _tag: "CakeChatSession", sessionId: chatId }, 11);
      const received = yield* Queue.unbounded<{ readonly at: number; readonly event: CakeEvent }>();
      const listen = Effect.fnUntraced(function* (connectionId: number) {
        const ready = yield* Deferred.make<void>();
        yield* clientEvents.application(connectionId).pipe(
          Stream.runForEach((event: CakeEvent) =>
            event.type === "renderer-events-ready"
              ? Deferred.succeed(ready, undefined)
              : Queue.offer(received, { at: connectionId, event }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(ready);
        return connectionId;
      });
      yield* listen(11);
      const phone = (signInId?: string) => {
        const connectionId = clients.socket();
        if (signInId) clients.signedIn(connectionId, signInId);
        return listen(connectionId);
      };
      const ask = (turnIds: readonly string[], invocation: InvokeAppControl = appearance) =>
        coordinator.requestProjectControl(
          "project-1",
          invocation,
          new AbortController().signal,
          turnIds,
        );
      /** The connection that is asked to carry out the request. */
      const askedAt = Effect.fnUntraced(function* (
        turnIds: readonly string[],
        invocation?: InvokeAppControl,
      ) {
        const request = yield* ask(turnIds, invocation).pipe(Effect.forkChild);
        const { at, event } = yield* Queue.take(received);
        assert.equal(event.type, "project-session-control-requested");
        yield* coordinator.respondProjectControl(at, "project-1", event.controlRequestId, {
          ok: true,
        });
        expect(yield* Fiber.join(request)).toEqual({ ok: true });
        return at;
      });
      const refusal = (turnIds: readonly string[]) =>
        ask(turnIds).pipe(
          Effect.flip,
          Effect.map(({ message }) => message),
          Effect.tap(Effect.sync(() => expect(Queue.sizeUnsafe(received)).toBe(0))),
        );
      const disconnect = (connectionId: number) =>
        Effect.sync(() => clients.release(connectionId)).pipe(
          Effect.andThen(coordinator.releaseConnection(connectionId)),
        );
      return { ...fixture, phone, askedAt, refusal, disconnect };
    });

    it.effect("goes to the device that sent the message, and other controls to the Mac", () =>
      Effect.gen(function* () {
        const { coordinator, phone, askedAt } = yield* sharedChats;
        const iPhone = yield* phone("iphone");
        yield* coordinator.recordSender("from-phone", iPhone);
        yield* coordinator.recordSender("from-mac", 11);
        expect(yield* askedAt(["from-phone"])).toBe(iPhone);
        expect(
          yield* askedAt(["from-phone"], { ...appearance, command: "themes.list", input: {} }),
        ).toBe(iPhone);
        expect(yield* askedAt(["from-mac"])).toBe(11);
        const others: InvokeAppControl[] = [
          { ...appearance, input: { section: "hotkeys", changes: {} } },
          { ...appearance, command: "session.rename", input: { name: "test" } },
        ];
        for (const other of others) expect(yield* askedAt(["from-phone"], other)).toBe(11);
      }),
    );

    it.effect("does so in Cake Chat too", () =>
      Effect.gen(function* () {
        const { coordinator, phone } = yield* sharedChats;
        const iPhone = yield* phone("iphone");
        yield* coordinator.recordSender("from-phone", iPhone);
        const request = yield* coordinator
          .requestCakeChatControl(
            chatId,
            { name: appearance.command, arguments: appearance.input },
            new AbortController().signal,
            ["from-phone"],
          )
          .pipe(Effect.forkChild({ startImmediately: true }));
        const shown = (connectionId: number) =>
          coordinator.cakeChatControlSnapshots(connectionId).pipe(
            Stream.runHead,
            Effect.map((head) => (head._tag === "Some" ? head.value : [])),
          );
        expect(yield* shown(11)).toEqual([]);
        const [pending] = yield* shown(iPhone);
        yield* coordinator.respondCakeChatControl(iPhone, pending!.controlRequestId, { ok: true });
        expect(yield* Fiber.join(request)).toEqual({ ok: true });
      }),
    );

    it.effect("refuses when the device is unknown, or messages of several are answered", () =>
      Effect.gen(function* () {
        const { coordinator, phone, askedAt, refusal } = yield* sharedChats;
        const iPhone = yield* phone("iphone");
        yield* coordinator.recordSender("from-phone", iPhone);
        yield* coordinator.recordSender("from-mac", 11);
        yield* coordinator.recordSender("from-other-window", 22);
        for (const turnIds of [[], ["from-an-agent"], ["from-mac", "from-an-agent"]])
          expect(yield* refusal(turnIds)).toMatch(
            /can't tell which device.*Nothing was read or changed.*Settings > Appearance/,
          );
        expect(yield* refusal(["from-mac", "from-phone"])).toContain("more than one device");
        // Two windows of the Mac show the same appearance.
        expect(yield* askedAt(["from-other-window", "from-mac"])).toBe(11);
      }),
    );

    it.effect("finds the device again after it reconnected, and no other one", () =>
      Effect.gen(function* () {
        const { coordinator, phone, askedAt, refusal, disconnect } = yield* sharedChats;
        const first = yield* phone("iphone");
        const anonymous = yield* phone();
        yield* coordinator.recordSender("from-phone", first);
        yield* coordinator.recordSender("from-anonymous", anonymous);
        yield* phone("ipad");
        yield* phone();
        yield* disconnect(first);
        yield* disconnect(anonymous);
        expect(yield* refusal(["from-phone"])).toContain("no longer connected");
        expect(yield* refusal(["from-anonymous"])).toContain("no longer connected");
        const again = yield* phone("iphone");
        expect(yield* askedAt(["from-phone"])).toBe(again);
      }),
    );
  });

  it.effect("projects pending Cake Chat controls current-first across reconnect and removal", () =>
    Effect.gen(function* () {
      const { coordinator } = yield* makeFixture;
      yield* coordinator.bind({ _tag: "CakeChatSession", sessionId: "chat-1" }, 21);

      // The request exists before the first observer subscribes.
      const requestFiber = yield* coordinator
        .requestCakeChatControl(
          "chat-1",
          { name: "projects.open", arguments: {} },
          new AbortController().signal,
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      const observe = () =>
        observeControls({ sessionId: "chat-1" }, 21).pipe(
          Effect.provideService(RendererRequestCoordinator, coordinator),
        );
      const firstStream = yield* observe();
      const first = yield* firstStream.pipe(Stream.runHead);
      assert.equal(first._tag, "Some");
      expect(first.value.requests).toHaveLength(1);

      // A replacement subscription receives the same pending request exactly once.
      const reconnectedStream = yield* observe();
      const reconnected = yield* reconnectedStream.pipe(Stream.runHead);
      assert.equal(reconnected._tag, "Some");
      expect(reconnected.value.requests.map(({ controlRequestId }) => controlRequestId)).toEqual([
        first.value.requests[0]!.controlRequestId,
      ]);

      yield* coordinator.respondCakeChatControl(21, first.value.requests[0]!.controlRequestId, {
        ok: false,
        error: "Not allowed",
      });
      expect(yield* Fiber.join(requestFiber)).toEqual({ ok: false, error: "Not allowed" });
      const settled = yield* coordinator.cakeChatControlSnapshots(21).pipe(Stream.runHead);
      assert.equal(settled._tag, "Some");
      expect(settled.value).toEqual([]);

      const controller = new AbortController();
      const cancelled = yield* coordinator
        .requestCakeChatControl(
          "chat-1",
          { name: "projects.open", arguments: {} },
          controller.signal,
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      const pending = yield* coordinator.cakeChatControlSnapshots(21).pipe(Stream.runHead);
      assert.equal(pending._tag, "Some");
      expect(pending.value).toHaveLength(1);
      controller.abort();
      expect(yield* Fiber.join(cancelled)).toEqual({
        ok: false,
        command: "projects.open",
        error: "The Cake Chat request was cancelled.",
      });
      const cleared = yield* coordinator.cakeChatControlSnapshots(21).pipe(Stream.runHead);
      assert.equal(cleared._tag, "Some");
      expect(cleared.value).toEqual([]);

      yield* coordinator.registerProjectSession("project-1", "/projects/cake");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 22);
      const projectController = new AbortController();
      const projectCancelled = yield* coordinator
        .requestProjectControl("project-1", createSession, projectController.signal)
        .pipe(Effect.forkChild);
      projectController.abort();
      expect(yield* Fiber.join(projectCancelled)).toEqual({
        ok: false,
        error: "The request was cancelled.",
      });
    }),
  );

  it.effect("settles Cake Chat response atomically when the responder is interrupted", () =>
    Effect.gen(function* () {
      const { coordinator } = yield* makeFixture;
      yield* coordinator.bind({ _tag: "CakeChatSession", sessionId: "chat-1" }, 24);
      const request = yield* coordinator
        .requestCakeChatControl(
          "chat-1",
          { name: "projects.open", arguments: {} },
          new AbortController().signal,
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      const initial = yield* coordinator.cakeChatControlSnapshots(24).pipe(Stream.runHead);
      assert.equal(initial._tag, "Some");
      const controlRequestId = initial.value[0]!.controlRequestId;
      const removed = yield* coordinator.cakeChatControlSnapshots(24).pipe(
        Stream.filter((requests) => requests.length === 0),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      const response = yield* coordinator
        .respondCakeChatControl(24, controlRequestId, { ok: true })
        .pipe(
          Effect.provideService(References.MaxOpsBeforeYield, 10),
          Effect.forkChild({ startImmediately: true }),
        );
      yield* Fiber.join(removed);
      yield* Fiber.interrupt(response);

      expect(yield* Fiber.join(request)).toEqual({ ok: true });
      const current = yield* coordinator.cakeChatControlSnapshots(24).pipe(Stream.runHead);
      assert.equal(current._tag, "Some");
      expect(current.value).toEqual([]);
    }),
  );

  it.effect("does not publish a Cake Chat request after its session is released", () =>
    Effect.gen(function* () {
      const { coordinator } = yield* makeFixture;
      yield* coordinator.bind({ _tag: "CakeChatSession", sessionId: "chat-1" }, 25);
      const abort = new AbortController();
      const request = yield* coordinator
        .requestCakeChatControl("chat-1", { name: "projects.open", arguments: {} }, abort.signal)
        .pipe(
          Effect.provideService(References.MaxOpsBeforeYield, 10),
          Effect.forkChild({ startImmediately: true }),
        );
      yield* Effect.yieldNow;
      yield* coordinator.releaseSession({ _tag: "CakeChatSession", sessionId: "chat-1" });
      abort.abort();

      expect(yield* Fiber.join(request)).toEqual({
        ok: false,
        command: "projects.open",
        error: "Cake Chat stopped.",
      });
      const current = yield* coordinator.cakeChatControlSnapshots(25).pipe(Stream.runHead);
      assert.equal(current._tag, "Some");
      expect(current.value).toEqual([]);
    }),
  );

  it.effect("preserves the command name when Cake Chat stops after publishing a control", () =>
    Effect.gen(function* () {
      const { coordinator } = yield* makeFixture;
      yield* coordinator.bind({ _tag: "CakeChatSession", sessionId: "chat-1" }, 25);
      const request = yield* coordinator
        .requestCakeChatControl(
          "chat-1",
          { name: "projects.open", arguments: {} },
          new AbortController().signal,
        )
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* coordinator.cakeChatControlSnapshots(25).pipe(
        Stream.filter((requests) => requests.length > 0),
        Stream.runHead,
      );
      yield* coordinator.releaseSession({ _tag: "CakeChatSession", sessionId: "chat-1" });
      expect(yield* Fiber.join(request)).toEqual({
        ok: false,
        command: "projects.open",
        error: "Cake Chat stopped.",
      });
    }),
  );

  it.effect("removes a published Cake Chat control when its request fiber is interrupted", () =>
    Effect.gen(function* () {
      const { coordinator } = yield* makeFixture;
      yield* coordinator.bind({ _tag: "CakeChatSession", sessionId: "chat-1" }, 23);
      const published = yield* coordinator.cakeChatControlSnapshots(23).pipe(
        Stream.filter((requests) => requests.length > 0),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      const request = yield* coordinator
        .requestCakeChatControl(
          "chat-1",
          { name: "projects.open", arguments: {} },
          new AbortController().signal,
        )
        .pipe(Effect.forkChild({ startImmediately: true }));

      const snapshot = yield* Fiber.join(published);
      assert.equal(snapshot._tag, "Some");
      expect(snapshot.value).toHaveLength(1);
      yield* Fiber.interrupt(request);

      const current = yield* coordinator.cakeChatControlSnapshots(23).pipe(Stream.runHead);
      assert.equal(current._tag, "Some");
      expect(current.value).toEqual([]);
    }),
  );

  it.effect("rejects wrong renderer and session responses without settling the request", () =>
    Effect.gen(function* () {
      const { coordinator, events } = yield* makeFixture;
      yield* coordinator.registerProjectSession("project-1", "/projects/cake");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 31);
      const fiber = yield* coordinator
        .requestUi("project-1", {
          kind: "text",
          title: "Answer",
          message: "Provide a value",
          signal: new AbortController().signal,
        })
        .pipe(Effect.forkChild);
      const event = yield* Queue.take(events);
      assert.equal(event.type, "ui-request");
      // A later binding change must not redirect a pending request's recipient.
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 32);

      const wrongRenderer = yield* coordinator
        .respondUi(32, "project-1", {
          sessionId: "project-1",
          requestId: event.requestId,
          uiRequestId: event.uiRequestId,
          cancelled: false,
          value: "wrong renderer",
        })
        .pipe(Effect.exit);
      expect(Exit.isFailure(wrongRenderer)).toBe(true);

      const wrongSession = yield* coordinator
        .respondUi(31, "project-2", {
          sessionId: "project-2",
          requestId: event.requestId,
          uiRequestId: event.uiRequestId,
          cancelled: false,
          value: "wrong session",
        })
        .pipe(Effect.exit);
      expect(Exit.isFailure(wrongSession)).toBe(true);

      const wrongCorrelation = yield* coordinator
        .respondUi(31, "project-1", {
          sessionId: "project-1",
          requestId: crypto.randomUUID(),
          uiRequestId: event.uiRequestId,
          cancelled: false,
          value: "wrong correlation",
        })
        .pipe(Effect.exit);
      expect(Exit.isFailure(wrongCorrelation)).toBe(true);

      yield* coordinator.respondUi(31, "project-1", {
        sessionId: "project-1",
        requestId: event.requestId,
        uiRequestId: event.uiRequestId,
        cancelled: false,
        value: "accepted",
      });
      expect(yield* Fiber.join(fiber)).toBe("accepted");
    }),
  );

  it.effect(
    "rejects publication to a disconnected event recipient without leaving a pending request",
    () =>
      Effect.gen(function* () {
        const { coordinator } = yield* makeFixture;
        yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 99);
        const failed = yield* coordinator
          .requestProjectControl("project-1", createSession, new AbortController().signal)
          .pipe(Effect.exit);
        expect(Exit.isFailure(failed)).toBe(true);
        yield* coordinator.releaseConnection(99);
      }),
  );

  it.effect("rejects requests when only an unrelated recipient event channel is active", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        RendererRequestCoordinatorLive.pipe(
          Layer.provideMerge(Layer.merge(ConnectedClientsLive, ClientEventsLive)),
        ),
      );
      const coordinator = Context.get(context, RendererRequestCoordinator);
      const clientEvents = Context.get(context, ClientEvents);
      const received = yield* Queue.unbounded<CakeEvent>();
      yield* clientEvents.terminals(99).pipe(
        Stream.runForEach((event) => Queue.offer(received, event)),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(received)).toEqual({
        type: "renderer-events-ready",
        channel: "terminals",
      });
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 99);
      const failure = yield* coordinator
        .requestProjectControl("project-1", createSession, new AbortController().signal)
        .pipe(Effect.flip);
      expect(failure.operation).toBe("publishProjectEvent");
      yield* coordinator.releaseConnection(99);
    }),
  );

  it.effect(
    "a discussion control response survives parent retirement but still cancels with its caller or connection",
    () =>
      Effect.gen(function* () {
        const { coordinator, events } = yield* makeFixture;
        for (const retirement of ["session", "working-directory"] as const) {
          yield* coordinator.registerProjectSession("project-1", "/projects/cake");
          yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 41);
          const responding = yield* coordinator
            .requestProjectControl(
              "project-1",
              createSession,
              new AbortController().signal,
              [],
              "discussion-session",
            )
            .pipe(Effect.forkChild);
          const event = yield* Queue.take(events);
          if (event.type !== "project-session-control-requested")
            throw new Error(`Unexpected event ${event.type}`);
          if (retirement === "session")
            yield* coordinator.releaseSession({ _tag: "ProjectSession", sessionId: "project-1" });
          else yield* coordinator.releaseWorkingDirectory("/projects/cake");
          yield* coordinator.respondProjectControl(41, "project-1", event.controlRequestId, {
            ok: true,
          });
          expect(yield* Fiber.join(responding)).toEqual({ ok: true });
        }
        yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 41);
        const controller = new AbortController();
        const cancelled = yield* coordinator
          .requestProjectControl(
            "project-1",
            createSession,
            controller.signal,
            [],
            "discussion-session",
          )
          .pipe(Effect.forkChild);
        yield* Queue.take(events);
        yield* coordinator.releaseSession({ _tag: "ProjectSession", sessionId: "project-1" });
        controller.abort();
        expect(yield* Fiber.join(cancelled)).toEqual({
          ok: false,
          error: "The request was cancelled.",
        });
        yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 41);
        const disconnected = yield* coordinator
          .requestProjectControl(
            "project-1",
            createSession,
            new AbortController().signal,
            [],
            "discussion-session",
          )
          .pipe(Effect.forkChild);
        yield* Queue.take(events);
        yield* coordinator.releaseSession({ _tag: "ProjectSession", sessionId: "project-1" });
        yield* coordinator.releaseConnection(41);
        expect(yield* Fiber.join(disconnected)).toEqual({
          ok: false,
          error: "The Project Session request was cancelled.",
        });
      }),
  );

  it.effect("a message that outlives its connection does not bind its chat to it", () =>
    Effect.gen(function* () {
      const { coordinator, clients, events } = yield* makeFixture;
      const target = { _tag: "ProjectSession", sessionId: "project-1" } as const;
      yield* coordinator.registerProjectSession("project-1", "/projects/cake");
      yield* coordinator.bind(target, 42);
      yield* coordinator.releaseConnection(41);
      clients.release(41);
      yield* coordinator.bind(target, 41);
      yield* coordinator
        .requestProjectControl("project-1", createSession, new AbortController().signal)
        .pipe(Effect.forkChild);
      expect(yield* Queue.take(events)).toMatchObject({
        type: "project-session-control-requested",
      });

      // Nor does it leave the chat bound to a connection that nobody ever releases.
      yield* coordinator.releaseConnection(42);
      clients.release(42);
      yield* coordinator.bind(target, 41);
      const unbound = yield* coordinator
        .requestProjectControl("project-1", createSession, new AbortController().signal)
        .pipe(Effect.exit);
      expect(Exit.isFailure(unbound)).toBe(true);
    }),
  );

  it.effect("cleans pending requests and bindings on connection and session release", () =>
    Effect.gen(function* () {
      const { coordinator, events } = yield* makeFixture;
      yield* coordinator.registerProjectSession("project-1", "/projects/cake");
      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 41);
      const disconnected = yield* coordinator
        .requestProjectControl("project-1", createSession, new AbortController().signal)
        .pipe(Effect.forkChild);
      yield* Queue.take(events);
      yield* coordinator.releaseConnection(41);
      expect(yield* Fiber.join(disconnected)).toEqual({
        ok: false,
        error: "The Project Session request was cancelled.",
      });

      const unbound = yield* coordinator
        .requestProjectControl("project-1", createSession, new AbortController().signal)
        .pipe(Effect.exit);
      expect(Exit.isFailure(unbound)).toBe(true);

      yield* coordinator.bind({ _tag: "ProjectSession", sessionId: "project-1" }, 42);
      const stopped = yield* coordinator
        .requestProjectControl("project-1", createSession, new AbortController().signal)
        .pipe(Effect.forkChild);
      yield* Queue.take(events);
      yield* coordinator.releaseSession({ _tag: "ProjectSession", sessionId: "project-1" });
      expect(yield* Fiber.join(stopped)).toEqual({
        ok: false,
        error: "The Project Session stopped.",
      });
    }),
  );
});
