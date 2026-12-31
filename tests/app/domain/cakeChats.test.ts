import { inMemoryDeliveredMessages } from "../../helpers/deliveredMessages";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { globalArtifactOperationContracts } from "../../../src/contracts/artifacts/global-artifact-control";
import { makeArtifactStorageLive } from "../../../src/services/storage/ArtifactStorageLive";
import { makeArtifactProjectionLive } from "../../../src/services/artifacts/ArtifactProjectionLive";
import { ProjectSessionRuntimeHost } from "../../../src/services/pi/ProjectSessionRuntimeHost";
import * as artifactWorkflows from "../../../src/domain/artifacts/artifactWorkflows";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import { makeSubagentStorageTestLayer } from "../helpers/subagentStorageFixture";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";
import { describe, expect, vi } from "vitest";
import { VsCodeServer } from "../../../src/services/vscode/VsCodeServer";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import { coreChatOperations } from "../../../src/services/agent/runtime/core-chat-operations";
import browserPrompt from "../../../src/services/agent/runtime/prompts/browser.md?raw";
import * as chatLocations from "../../../src/domain/cake-chats/cakeChatLocations";
import * as metadata from "../../../src/domain/cake-chats/cakeChatMetadata";
import { configureCakeSessionRuntime } from "../../../src/layers/CakeOperations";
import { acquireOptions } from "../../../src/domain/cake-chats/cakeChatRuntime";
import {
  acquireTarget,
  observeConversation,
} from "../../../src/domain/cake-chats/cakeChatOperations";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { createProjectTodoOperations } from "../../../src/domain/projects/project-todo-operations";
import type { JsonObject, JsonValue } from "../../../src/contracts/serialization/json-contract";
import {
  emptyProjectTodos,
  ProjectTodoReadPage,
  PROJECT_TODO_CLOSING_RULE,
  PROJECT_TODO_CREATION_RULE,
} from "../../../src/contracts/projects/project-todos";
import { defaultCakeChatPreferences } from "../../../src/contracts/cake-chats/cake-chat-preferences";
import { defaultProjectSettings } from "../../../src/contracts/application/application-data";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  SessionRuntimeError,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { sessionChatHandlers } from "../../../src/ipc/server/SessionChatHandlers";
import { RendererConnection } from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { AttachmentUploads } from "../../../src/services/filesystem/AttachmentUploads";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import {
  fakeRuntime,
  makeRuntimeRecoveryStorageTestLayer,
  snapshot as runtimeSnapshot,
} from "../helpers/piRuntimeFixture";
import type { RendererRequestCoordinator } from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import {
  SessionCatalogChanges,
  type SessionCatalogChange,
} from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { SubagentEnvironment } from "../../../src/services/subagents/SubagentEnvironment";

import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../../helpers/fakes/clientEvents";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { unusedTemplate } from "../helpers/unusedTemplate";

const location = {
  workingDirectory: "/home/user",
  sessionDirectory: "/cake/global",
};
const configuration = { location, agentDirectory: "/cake/pi" };

function fixture(runtimeOverrides: Partial<CakeSessionRuntimes["Service"]> = {}) {
  let state = defaultApplicationState();
  let completion = "summary";
  const completions: string[] = [];
  const completionTimeouts: Array<number | undefined> = [];
  const removed: string[] = [];
  const changes: SessionCatalogChange[] = [];
  const catalogReads: string[] = [];
  const summary = (id: string) => ({
    id,
    path: `/cake/global/${id}.jsonl`,
    cwd: "/home/user",
    created: "2026-01-01T00:00:00Z",
    modified: "2026-01-01T00:00:00Z",
    messageCount: 1,
    title: "Chat",
    resolved: false,
    firstMessage: "Hello",
  });
  const layer = Layer.mergeAll(
    inMemoryDeliveredMessages,
    AgentControlTestLive,
    makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
    fakeManagedWorktrees(),
    fakeSessionFamilyStorage(),
    fakeApplicationState({
      snapshot: () => state,
      current: () => Effect.succeed(state),
      changes: () => Stream.succeed({ revision: 0, state }),
      transact: (transition) =>
        transition(state).pipe(
          Effect.tap((next) =>
            Effect.sync(() => {
              state = next;
            }),
          ),
        ),
    }),
    fakePiModels({
      complete: (input) =>
        Effect.sync(() => {
          completions.push(input.selection.modelId);
          completionTimeouts.push(input.timeoutMs);
          return completion;
        }),
    }),
    fakeRendererRequestCoordinator({ releaseSession: () => Effect.void }),
    Layer.mock(SessionCatalogChanges, {
      publish: (change) =>
        Effect.sync(() => {
          changes.push(change);
        }),
      initialThenChanges: (initial) => initial.pipe(Stream.concat(Stream.fromIterable(changes))),
    }),
    fakeCakeSessionRuntimes({
      currentStatus: () => Effect.succeed(undefined),
      catalogEntry: (_, id) =>
        Effect.sync(() => {
          catalogReads.push(id);
          return id === CAKE_CHAT_SESSION_ID ? summary(id) : undefined;
        }),
      catalog: () =>
        Stream.fromIterable(
          [summary(CAKE_CHAT_SESSION_ID)].filter((item) => !removed.includes(item.id)),
        ),
      ...runtimeOverrides,
    }),
    fakeSessionArchiveStorage(),
    SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer())),
    Layer.mock(SubagentEnvironment, {}),
  );
  return {
    layer,
    completions,
    completionTimeouts,
    catalogReads,
    removed,
    state: () => state,
    changes,
    setCompletion: (text: string) => {
      completion = text;
    },
    setState: (next: typeof state) => {
      state = next;
    },
  };
}

describe("permanent Cake Chat", () => {
  it.effect.each(["cold", "warming", "assembled"] as const)(
    "submits the first Project Chat input through renderer binding while %s",
    (phase) => {
      const f = fixture();
      const projectPath = "/cold-project";
      const sessionId = chatLocations.projectChatSessionId(projectPath);
      f.setState({
        ...defaultApplicationState(),
        projects: [
          {
            path: projectPath,
            name: "Cold project",
            addedAt: "2026-01-01T00:00:00.000Z",
            lastOpenedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
      const bindings: Array<{ sessionId: string; connectionId: number; profile: string }> = [];
      const deliveries: string[] = [];
      return Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const releaseFactory = yield* Deferred.make<void>();
        const delivered = yield* Deferred.make<void>();
        const acquisitionAttempts = yield* Queue.unbounded<string>();
        let constructions = 0;
        const context = yield* Layer.build(
          makeCakeSessionRuntimesLayer({
            sessionIds: () => Stream.empty,
            catalog: () => Stream.empty,
            catalogEntry: () => Effect.succeed(undefined),
            inspect: () => Effect.succeed(undefined),
            changelog: () => Effect.succeed(""),
            createRuntime: (runtimeOptions) =>
              Effect.gen(function* () {
                constructions += 1;
                yield* Deferred.succeed(started, undefined);
                if (phase === "warming") yield* Deferred.await(releaseFactory);
                const runtime = fakeRuntime(runtimeOptions, () => undefined);
                return {
                  ...runtime,
                  sessionId,
                  snapshot: async () => ({
                    ...runtimeSnapshot,
                    workspacePath: projectPath,
                    sessionId,
                  }),
                  prompt: async (text) => {
                    deliveries.push(text);
                    await Effect.runPromise(Deferred.succeed(delivered, undefined));
                  },
                };
              }),
          }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
        );
        const runtimes = Context.get(context, CakeSessionRuntimes);
        const observed = CakeSessionRuntimes.of({
          ...runtimes,
          acquireSession: (id) =>
            Queue.offer(acquisitionAttempts, id).pipe(Effect.andThen(runtimes.acquireSession(id))),
        });
        yield* Effect.gen(function* () {
          const warming =
            phase !== "cold"
              ? yield* acquireTarget({ sessionId }, false, configuration).pipe(Effect.forkScoped)
              : undefined;
          if (warming) yield* Deferred.await(started);
          if (warming && phase === "assembled") yield* Fiber.join(warming);
          const input = {
            sessionId,
            text: "Read retained handoff",
            attachments: [],
            renderUserMessageAsMarkdown: false,
          };
          const submission = yield* sessionChatHandlers["sessionChats.prompt"](input).pipe(
            Effect.forkScoped,
          );
          if (warming && phase === "warming") {
            expect(yield* Queue.take(acquisitionAttempts)).toBe(sessionId);
            yield* Deferred.succeed(releaseFactory, undefined);
            yield* Fiber.join(warming);
          }
          const turnId = yield* Fiber.join(submission);
          yield* Deferred.await(delivered);
          expect(turnId).toMatch(/^[a-f0-9-]{36}$/);
          expect(constructions).toBe(1);
          expect(bindings).toEqual([{ sessionId, connectionId: 41, profile: "CakeChatSession" }]);
          expect(deliveries).toEqual(["Read retained handoff"]);
        }).pipe(Effect.provideService(CakeSessionRuntimes, observed));
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            familyStorageHarness().layer,
            Layer.succeed(CakeChatConfiguration, configuration),
            Layer.succeed(RendererConnection, { connectionId: 41, correlationId: "cold-submit" }),
            Layer.mock(AttachmentUploads, {
              admit: (_owner, attachments) => Effect.succeed(attachments),
            }),
            fakeRendererRequestCoordinator({
              bind: (target, connectionId) =>
                Effect.sync(() => {
                  bindings.push({
                    sessionId: target.sessionId,
                    connectionId,
                    profile: target._tag,
                  });
                }),
              releaseSession: () => Effect.void,
            }),
          ).pipe(Layer.provideMerge(f.layer)),
        ),
      );
    },
  );

  it.effect(
    "rejects a cold Project Chat with no registered project before binding or construction",
    () => {
      const sessionId = chatLocations.projectChatSessionId("/unregistered");
      const f = fixture({
        acquireSession: () =>
          Effect.fail(
            new SessionRuntimeError({
              operation: "acquireSession",
              message: `Pi Session ${sessionId} has not been assembled`,
            }),
          ),
        acquire: () => Effect.die("Unregistered Project Chat must not construct a runtime"),
      });
      return sessionChatHandlers["sessionChats.prompt"]({
        sessionId,
        text: "Not admitted",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      }).pipe(
        Effect.flip,
        Effect.tap((error) =>
          Effect.sync(() => {
            expect(error).toMatchObject({
              _tag: "SessionChatError",
              operation: "deliver",
              message: "Project Chat belongs to no registered project",
            });
          }),
        ),
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(CakeChatConfiguration, configuration),
            Layer.succeed(RendererConnection, { connectionId: 41, correlationId: "unknown-chat" }),
            Layer.mock(AttachmentUploads, {}),
          ).pipe(Layer.provideMerge(f.layer)),
        ),
      );
    },
  );

  it.effect.each([
    { kind: "Project Session", sessionId: "project-session" },
    { kind: "Subagent Session", sessionId: "private-worker" },
    { kind: "malformed Project Chat", sessionId: "project-chat:not-a-hash" },
  ])("does not construct a runtime for an unknown $kind", ({ sessionId }) => {
    const message = `Pi Session ${sessionId} has not been assembled`;
    const f = fixture({
      acquireSession: () =>
        Effect.fail(new SessionRuntimeError({ operation: "acquireSession", message })),
      acquire: () => Effect.die("An unknown session must not be constructed"),
    });
    return sessionChatHandlers["sessionChats.prompt"]({
      sessionId,
      text: "Not admitted",
      attachments: [],
      renderUserMessageAsMarkdown: false,
    }).pipe(
      Effect.flip,
      Effect.tap((error) =>
        Effect.sync(() => {
          expect(error).toMatchObject({
            _tag: "SessionChatError",
            operation: "deliver",
            message: "This session no longer exists.",
          });
        }),
      ),
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(CakeChatConfiguration, configuration),
          Layer.succeed(RendererConnection, { connectionId: 41, correlationId: "other-profile" }),
          Layer.mock(AttachmentUploads, {}),
        ).pipe(Layer.provideMerge(f.layer)),
      ),
    );
  });

  it.effect("looks up only the exact registered chat metadata before its first turn", () => {
    const f = fixture();
    f.setState({
      ...defaultApplicationState(),
      projects: ["/new-project", "/other-project"].map((path) => ({
        path,
        name: path.slice(1),
        addedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
      })),
    });
    const sessionId = chatLocations.projectChatSessionId("/new-project");
    return Effect.gen(function* () {
      expect(yield* metadata.lookup(sessionId, location)).toEqual({
        sessionId,
        running: false,
        projectPath: "/new-project",
        title: "new-project",
        createdAt: "2026-01-01T00:00:00.000Z",
        modifiedAt: "2026-01-01T00:00:00.000Z",
        messageCount: 0,
        resolved: false,
        unread: false,
      });
      expect(f.catalogReads).toEqual([sessionId]);
      const error = yield* metadata
        .lookup(chatLocations.projectChatSessionId("/unregistered"), location)
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "CakeChatError",
        operation: "lookup",
        message: "Cake could not find that registered chat.",
      });
      expect(f.catalogReads).toEqual([sessionId]);
    }).pipe(Effect.provide(f.layer));
  });
  it.effect(
    "publishes cold Project Chat history before acquiring any runtime, using the owning project identity",
    () => {
      const queries: unknown[] = [];
      const f = fixture({
        hasCurrent: () => Effect.succeed(false),
        catalogEntry: (query, id) =>
          Effect.succeed({
            id,
            path: `${query.sessionDirectory}/coordinator.sqlite`,
            cwd: query.workingDirectory,
            created: "2026-01-01T00:00:00Z",
            modified: "2026-01-01T00:00:00Z",
            messageCount: 1,
            title: "Project history",
            resolved: false,
            firstMessage: "Hello",
          }),
        inspect: (query) => {
          queries.push(query);
          return Effect.succeed({
            workspacePath: query.workingDirectory,
            sessionId: query.sessionId,
            sessionFile: `${query.sessionDirectory}/coordinator.sqlite`,
            parts: [
              {
                id: "history",
                kind: "text",
                role: "user",
                text: query.workingDirectory,
                status: "complete",
              },
            ],
          });
        },
        acquire: () => Effect.die("History must not wait for runtime acquisition"),
      });
      f.setState({
        ...defaultApplicationState(),
        projects: ["/alpha", "/beta"].map((path) => ({
          path,
          name: path.slice(1),
          addedAt: "2026-01-01T00:00:00Z",
          lastOpenedAt: "2026-01-01T00:00:00Z",
        })),
      });
      return Effect.gen(function* () {
        for (const path of ["/alpha", "/beta"]) {
          const sessionId = chatLocations.projectChatSessionId(path);
          const updates = yield* observeConversation({ sessionId }, configuration);
          const first = yield* updates.pipe(Stream.take(1), Stream.runCollect);
          expect(first).toMatchObject([
            {
              _tag: "Preview",
              snapshot: {
                sessionId,
                parts: [{ text: path }],
                sessionFile: `${chatLocations.projectLocation(location, path).sessionDirectory}/coordinator.sqlite`,
              },
            },
          ]);
        }
        expect(queries).toEqual(
          ["/alpha", "/beta"].map((path) => ({
            ...chatLocations.projectLocation(location, path),
            sessionId: chatLocations.projectChatSessionId(path),
            cakeChatSessionId: chatLocations.projectChatSessionId(path),
            direct: true,
          })),
        );
      }).pipe(Effect.provide(f.layer));
    },
  );
  it.effect.each([true, false])(
    "does not replay disk history for a live or unstarted chat (live: %s)",
    (current) => {
      const f = fixture({
        hasCurrent: () => Effect.succeed(current),
        catalogEntry: () =>
          current ? Effect.die("Live chats must not read disk history") : Effect.succeed(undefined),
        inspect: () => Effect.die("No historical preview is appropriate"),
        acquire: () =>
          Effect.fail(
            new SessionRuntimeError({ operation: "acquire", message: "Reached live acquisition" }),
          ),
      });
      return Effect.gen(function* () {
        const stream = yield* observeConversation(
          { sessionId: CAKE_CHAT_SESSION_ID },
          configuration,
        );
        const error = yield* stream.pipe(Stream.runDrain, Effect.flip);
        expect(error.message).toContain("Reached live acquisition");
      }).pipe(Effect.provide(f.layer));
    },
  );

  it.effect(
    "discovers and executes Project Chat VS Code controls against its own working directory",
    () => {
      const f = fixture();
      const timestamp = "2026-01-01T00:00:00Z";
      f.setState({
        ...f.state(),
        projects: [
          { path: "/project", name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      });
      const sessionId = chatLocations.projectChatSessionId("/project");
      let visible = false;
      const request = vi.fn<RendererRequestCoordinator["Service"]["requestCakeChatControl"]>(
        (_sessionId, invocation) => {
          if (invocation.name === "vscode.enter") visible = true;
          return Effect.succeed({ ok: true });
        },
      );
      const runScript = vi.fn<VsCodeServer["Service"]["runProjectScript"]>(
        (_directory, _source, input) =>
          Effect.succeed(
            visible
              ? { status: "completed" as const, value: input }
              : { status: "mode-required" as const },
          ),
      );
      return Effect.gen(function* () {
        const options = yield* acquireOptions({
          configuration: {
            ...configuration,
            location: chatLocations.projectLocation(location, "/project"),
          },
          target: { sessionId },
          newSession: false,
        });
        const configured = configureCakeSessionRuntime({
          ...options.runtime,
          onEvent: () => undefined,
        });
        const operations = new CakeOperationRegistry(
          configured.coordinator!.operations({
            sessionId,
            resolveModel: () => ({
              provider: "p",
              modelId: "m",
              thinkingLevel: "off",
              fastMode: false,
            }),
            setModel: async () => undefined,
            info: async () => ({}),
            usage: async () => ({}),
            contextStatus: async () => ({}),
            resolveWidgetTemplate: unusedTemplate,
          }),
        );
        expect(operations.help()).toContain("vscode —");
        expect(operations.topicHelp("vscode")).toContain("vscode.script.run");
        expect(operations.operationHelp("vscode.script.run")).toContain("vscode, input, require");
        const context = {
          signal: new AbortController().signal,
          toolCallId: "project-chat-vscode",
          runtime: { sessionId },
        };
        const source = "return input;";
        const script = { command: "vscode.script.run", input: { source, input: { size: 16 } } };
        const invoke = (input: Parameters<CakeOperationRegistry["invoke"]>[0]) =>
          Effect.promise(() => operations.invoke(input, context));
        expect((yield* invoke(script)).details).toMatchObject({
          result: { ok: false, error: { code: "VSCODE_MODE_REQUIRED", retryable: true } },
        });
        expect((yield* invoke({ command: "vscode.enter" })).details).toMatchObject({
          result: { entered: true },
        });
        // The operation deadline wraps the caller's signal; the renderer gets the bounded one.
        expect(request).toHaveBeenCalledWith(
          sessionId,
          { name: "vscode.enter", arguments: {} },
          expect.any(AbortSignal),
        );
        expect((yield* invoke(script)).details).toMatchObject({
          result: { ok: true, result: { size: 16 } },
        });
        expect(runScript).toHaveBeenLastCalledWith("/project", source, { size: 16 });
        expect(options.runtime.cwd).toBe("/project");
        expect(options.runtime.sessionId).toBe(sessionId);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            f.layer,
            Layer.mock(VsCodeServer, { runProjectScript: runScript, leaseFor: () => undefined }),
            fakeRendererRequestCoordinator({ requestCakeChatControl: request }),
          ),
        ),
      );
    },
  );
  it.effect(
    "catalogs registered Project Chats without starting Harnesses and validates scope locations",
    () => {
      const f = fixture();
      f.setState({
        ...defaultApplicationState(),
        projects: ["/zombies", "/finances"].map((path) => ({
          path,
          name: path.slice(1),
          addedAt: "2026-01-01T00:00:00.000Z",
          lastOpenedAt: "2026-01-01T00:00:00.000Z",
        })),
      });
      return Effect.gen(function* () {
        const entries = yield* metadata.catalog(location);
        const zombieId = chatLocations.projectChatSessionId("/zombies");
        const financeId = chatLocations.projectChatSessionId("/finances");
        expect(zombieId).not.toBe(financeId);
        expect(entries.map((entry) => entry.sessionId)).toEqual([
          CAKE_CHAT_SESSION_ID,
          zombieId,
          financeId,
        ]);
        expect(entries[1]).toMatchObject({
          projectPath: "/zombies",
          title: "zombies",
          messageCount: 0,
        });
        const zombie = yield* chatLocations.resolve(location, zombieId);
        const finance = yield* chatLocations.resolve(location, financeId);
        expect(zombie.workingDirectory).toBe("/zombies");
        expect(zombie.sessionDirectory).not.toBe(finance.sessionDirectory);
        expect(zombie.sessionDirectory).not.toBe(location.sessionDirectory);
        expect(yield* chatLocations.resolve(location, CAKE_CHAT_SESSION_ID)).toEqual(location);
        for (const retiredOrUnknownId of [
          chatLocations.projectChatSessionId("/unregistered"),
          "ca4ec4a7-0000-4000-8000-000000000002", // Retired Companion session ID.
          "ca4ec4a7-0000-4000-8000-000000000003", // Former Tutor session ID.
        ]) {
          expect(
            yield* Effect.flip(chatLocations.resolve(location, retiredOrUnknownId)),
          ).toMatchObject({
            operation: "locate",
            message: expect.stringContaining("no registered project"),
          });
        }
        yield* metadata.setUnread(true, zombieId);
        const after = yield* metadata.catalog(location);
        expect(after.find((entry) => entry.sessionId === zombieId)?.unread).toBe(true);
        expect(after.find((entry) => entry.sessionId === CAKE_CHAT_SESSION_ID)?.unread).toBe(false);
        expect(after.find((entry) => entry.sessionId === financeId)?.unread).toBe(false);
      }).pipe(Effect.provide(f.layer));
    },
  );
  it.effect.each([
    { name: "Project Chat", project: true, sideChat: false },
    { name: "Project Chat side chat", project: true, sideChat: true },
    { name: "global Cake Chat", project: false, sideChat: false },
    { name: "global Cake Chat side chat", project: false, sideChat: true },
  ])("tells the $name once that it can operate websites", ({ project, sideChat }) => {
    const f = fixture();
    f.setState({
      ...defaultApplicationState(),
      projects: [
        {
          path: "/zombies",
          name: "zombies",
          addedAt: "2026-01-01T00:00:00.000Z",
          lastOpenedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    return Effect.gen(function* () {
      const sessionId = project
        ? chatLocations.projectChatSessionId("/zombies")
        : CAKE_CHAT_SESSION_ID;
      const { runtime } = yield* acquireOptions({
        configuration: {
          ...configuration,
          location: yield* chatLocations.resolve(location, sessionId),
        },
        target: { sessionId },
        newSession: false,
        ...(sideChat ? { sideChatSessionId: cakeChatSideChatSessionId(1) } : null),
      });
      const operations = configureCakeSessionRuntime({
        ...runtime,
        onEvent: () => undefined,
      }).coordinator?.operations({
        sessionId,
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off",
          fastMode: false,
        }),
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      });
      const prompt = [
        coreChatOperations(new CakeOperationRegistry(operations ?? [])),
        runtime.cakeChatSystemPrompt?.(sideChat ? "side-chat" : undefined, { fixed: true }),
      ].join("\n\n");
      expect(prompt.split(browserPrompt.trim())).toHaveLength(2);
      expect(prompt).not.toContain("Browser belongs to this chat");
    }).pipe(Effect.provide(f.layer));
  });
  it.effect("limits handoff to explicit selections by the session's own Project Chat", () => {
    const f = fixture();
    f.setState({
      ...defaultApplicationState(),
      projects: ["/zombies", "/other"].map((path) => ({
        path,
        name: path.slice(1),
        addedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
      })),
    });
    return Effect.gen(function* () {
      const sessionId = chatLocations.projectChatSessionId("/zombies");
      const projectConfiguration = {
        ...configuration,
        location: yield* chatLocations.resolve(location, sessionId),
      };
      const options = yield* acquireOptions({
        configuration: projectConfiguration,
        target: { sessionId },
        newSession: false,
      });
      const configured = configureCakeSessionRuntime({
        ...options.runtime,
        onEvent: () => undefined,
      });
      const bridge = {
        sessionId,
        resolveModel: () => ({
          provider: "p",
          modelId: "m",
          thinkingLevel: "off" as const,
          fastMode: false,
        }),
        setModel: async () => undefined,
        info: async () => ({}),
        usage: async () => ({}),
        contextStatus: async () => ({}),
        resolveWidgetTemplate: unusedTemplate,
      };
      const definitions = configured.coordinator?.operations(bridge) ?? [];
      const commands = definitions.map((definition) => definition.command);
      expect(commands).toEqual(expect.arrayContaining(["sessions.handoff", "sessions.handoffs"]));
      const registry = new CakeOperationRegistry(definitions);
      expect(registry.operationHelp("sessions.handoff")).toContain("model");
      expect(
        configured.coordinator?.operations(bridge, { fullControl: true }).map((op) => op.command),
      ).not.toContain("sessions.handoff");
      const context = {
        signal: new AbortController().signal,
        toolCallId: "handoff",
        runtime: { sessionId, model: { provider: "p", id: "m" } },
      };
      const command = "sessions.handoff";
      const other = "11111111-1111-4111-8111-111111111111";
      const input = { sessionId: other, model: "My preset" };
      yield* Effect.promise(async () => {
        await expect(
          registry.invoke({ command, input: { sessionId: other } }, context),
        ).rejects.toThrow("model");
        await expect(
          registry.invoke({ command, input }, { ...context, withoutRow: true }),
        ).rejects.toThrow("own agent");
        await expect(registry.invoke({ command, input }, context)).rejects.toThrow(
          "Only the owning Project Chat",
        );
      });

      const side = yield* acquireOptions({
        configuration: projectConfiguration,
        target: { sessionId },
        newSession: false,
        sideChatSessionId: cakeChatSideChatSessionId(1),
      });
      expect(side.runtime.handoffSession).toBeUndefined();
      const global = yield* acquireOptions({
        configuration,
        target: { sessionId: CAKE_CHAT_SESSION_ID },
        newSession: false,
      });
      expect(global.runtime.handoffSession).toBeUndefined();
    }).pipe(
      Effect.provide(
        fakeSessionArchiveStorage({
          locate: (_id, { cwd }) => Effect.succeed(cwd === "/other" ? "active" : undefined),
        }).pipe(Layer.provideMerge(f.layer)),
      ),
    );
  });

  it.effect(
    "keeps live Project Chat instructions local and scopes tools to the registered project",
    () => {
      const f = fixture();
      const project = (path: string) => ({
        path,
        name: path.slice(1),
        addedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
        settings: {
          ...defaultProjectSettings(),
          customInstructions: "Coding only.",
          projectChatInstructions: path + " chat only.",
        },
      });
      f.setState({
        ...defaultApplicationState(),
        projects: [project("/zombies"), project("/other")],
      });
      return Effect.gen(function* () {
        const sessionId = chatLocations.projectChatSessionId("/zombies");
        const options = yield* acquireOptions({
          configuration: {
            ...configuration,
            location: yield* chatLocations.resolve(location, sessionId),
          },
          target: { sessionId },
          newSession: false,
        });
        // A fixed list would leave out the MCP servers that the user configured.
        expect(options.runtime.tools).toBeUndefined();
        expect(options.runtime.cakeChatPreferences?.()).toEqual(defaultCakeChatPreferences());
        const configured = configureCakeSessionRuntime({
          ...options.runtime,
          onEvent: () => undefined,
        });
        const commands = configured.coordinator
          ?.operations({
            sessionId,
            resolveModel: () => ({
              provider: "p",
              modelId: "m",
              thinkingLevel: "off",
              fastMode: false,
            }),
            setModel: async () => undefined,
            info: async () => ({}),
            usage: async () => ({}),
            contextStatus: async () => ({}),
            resolveWidgetTemplate: unusedTemplate,
          })
          .map((definition) => definition.command);
        expect(commands?.filter((command) => command.startsWith("todos."))).toEqual([
          "todos.select",
          "todos.list",
          "todos.read",
          "todos.create",
          "todos.update",
          "todos.snooze",
          "todos.unsnooze",
          "todos.update-many",
          "todos.recommend",
        ]);
        const prompt = () => configured.cakeChatSystemPrompt?.() ?? "";
        expect(prompt()).toContain("/zombies chat only.");
        expect(prompt()).not.toContain("/other chat only.");
        expect(prompt()).not.toContain("Coding only.");
        expect(prompt()).toContain(
          "Auto-merge unavailable: the project’s Auto-merge setting is off.",
        );
        f.setState({
          ...defaultApplicationState(),
          projects: [{ ...project("/zombies"), autoMergeEnabled: true }, project("/other")],
        });
        expect(prompt()).toContain("Auto-merge is on (Merge with Cake)");
        expect(prompt()).toContain(
          "Do not manually merge, resolve, or push; declare validated readiness for Cake",
        );
        expect(prompt()).toContain("Hold automatic landing; do not declare readiness");
        expect(prompt()).toContain('landingHold: "agent-review"');
        expect(prompt()).toContain("sessions.set-landing-hold {sessionId, reason: null}");
        expect(commands).toContain("sessions.set-landing-hold");
        expect(prompt()).toContain("Do not ask for approval or acknowledge a report to trigger it");
        expect(commands).toContain("html.present");
        expect(commands).toContain("widgets.present");
        expect(commands).toEqual(
          expect.arrayContaining(["widgets.attach", "widgets.detach", "widgets.attachments"]),
        );
        expect(commands).not.toContain("plugins.present");
        // The chat reads and edits what it may use. Creating and unlinking stay with sessions.
        expect(commands?.filter((command) => command.startsWith("artifacts.")).sort()).toEqual(
          [
            ...globalArtifactOperationContracts.map((operation) => operation.command),
            "artifacts.capture",
            "artifacts.history",
            "artifacts.link",
            "artifacts.list",
            "artifacts.open-window",
            "artifacts.present",
            "artifacts.guide",
            "artifacts.replace",
            "artifacts.resolve-reference",
            "artifacts.search",
            "artifacts.selection.capture",
            "artifacts.source",
            "artifacts.state.read",
            "artifacts.state.replace",
            "artifacts.state.update",
          ].sort(),
        );
        expect(options.runtime.persistArtifact).toBeDefined();
        expect(options.runtime.captureWidgetInstance).toBeDefined();
        expect(options.runtime.reviseInlineWidget).toBeDefined();
        expect(commands).toEqual(
          expect.arrayContaining([
            "widgets.instantiate",
            "widgets.update-from-template",
            "artifacts.replace",
            "artifacts.state.replace",
            "artifacts.state.update",
          ]),
        );
        expect(options.runtime.allowedCakeOperations).toContain("settings.project-chat.update");
        expect(options.runtime.allowedCakeOperations).not.toContain("settings.cake-chat.update");
        // Its own Project's settings, scoped by the backend handler.
        for (const command of ["projects.settings.get", "projects.settings.update"]) {
          expect(options.runtime.allowedCakeOperations).toContain(command);
          expect(commands).toContain(command);
        }
        // Project Chats can inspect and change every user setting the Settings UI offers.
        for (const command of [
          "settings.list",
          "settings.get",
          "settings.update",
          "settings.pi.reload",
          "settings.window.update",
          "settings.speech.update",
        ])
          expect(commands).toContain(command);
        expect(options.runtime.cakeChatInstructions).toBeUndefined();
        const todoControl = options.runtime.projectTodos;
        if (!todoControl) throw new Error("Expected Project Chat to-do controls");
        const todoSignal = new AbortController().signal;
        const todo = yield* Effect.promise(() =>
          todoControl.create(
            {
              title: "Project commitment",
              description: "Project commitment.",
              status: "Investigating",
            },
            todoSignal,
          ),
        );
        expect(prompt()).toContain(shortId(todo.id));
        expect(prompt()).toContain("Project commitment");
        expect((yield* Effect.promise(() => todoControl.list({}, todoSignal))).items).toHaveLength(
          1,
        );
        expect(f.state().projects[1]?.todos).toBeUndefined();
        expect(prompt()).toContain(
          'cake {command:"todos.recommend", input:{items:[{id, reason, nextStep}], replace?}}',
        );
        const recommend = options.runtime.recommendProjectTodo;
        if (!recommend) throw new Error("Expected owning chat recommendation authority");
        const pick = { id: todo.id, reason: "It unblocks the release.", nextStep: "Test it." };
        const unchangedTodos = f.state().projects[0]?.todos;
        const composer = options.runtime.recommendedTodo;
        expect(yield* Effect.promise(() => composer!(todoSignal))).toMatchObject({ id: todo.id });
        expect(yield* Effect.promise(() => recommend({ items: [pick] }, todoSignal))).toMatchObject(
          { shown: todo.id, order: [{ ...pick, from: "you" }] },
        );
        expect(yield* Effect.promise(() => composer!(todoSignal))).toMatchObject(pick);
        expect(f.state().projects[0]?.todos).toEqual(unchangedTodos);
        expect(f.state().projects[1]?.todoRecommendations).toBeUndefined();
        // While Needs attention hides the recommendation, the agent isn't told of one either.
        const urgent = yield* Effect.promise(() =>
          todoControl.create(
            {
              title: "Decide",
              description: "",
              needsAttention: true,
              attentionReason: "Choose a color",
            },
            todoSignal,
          ),
        );
        expect(yield* Effect.promise(() => composer!(todoSignal))).toBeUndefined();
        yield* Effect.promise(() =>
          todoControl.update(
            { id: urgent.id, expectedRevision: urgent.revision, state: "done" },
            todoSignal,
          ),
        );
        expect(yield* Effect.promise(() => composer!(todoSignal))).toMatchObject(pick);
        const sideChat = yield* acquireOptions({
          configuration: {
            ...configuration,
            location: yield* chatLocations.resolve(location, sessionId),
          },
          target: { sessionId },
          newSession: false,
          sideChatSessionId: cakeChatSideChatSessionId(1),
        });
        expect(sideChat.runtime.recommendProjectTodo).toBeUndefined();
        expect(sideChat.runtime.recommendedTodo).toBeUndefined();
        expect(sideChat.runtime.allowedCakeOperations).not.toContain("todos.recommend");
        expect(sideChat.runtime.cakeChatSystemPrompt?.()).not.toContain("todos.recommend");
        const control = options.runtime.projectChatInstructions;
        if (!control) throw new Error("Expected Project Chat instruction authority");
        const signal = new AbortController().signal;
        const saved = yield* Effect.promise(() =>
          control.update(
            {
              projectPath: "/zombies",
              expectedInstructions: "/zombies chat only.",
              instructions: "Updated while running.",
            },
            signal,
          ),
        );
        expect(
          yield* Effect.promise(() => control.get({ projectPath: "/zombies" }, signal)),
        ).toEqual(saved);
        expect(prompt()).toContain("Updated while running.");
        expect(prompt()).not.toContain("/zombies chat only.");
        yield* Effect.tryPromise(() =>
          control.update(
            {
              projectPath: "/other",
              expectedInstructions: "/other chat only.",
              instructions: "Wrong project.",
            },
            signal,
          ),
        ).pipe(Effect.flip);
        expect(f.state().projects[1]?.settings?.projectChatInstructions).toBe("/other chat only.");
        const global = yield* acquireOptions({
          configuration,
          target: { sessionId: CAKE_CHAT_SESSION_ID },
          newSession: false,
        });
        // Global Cake Chat keeps its own to-do list, separate from every Project's list.
        const globalPrompt = () => global.runtime.cakeChatSystemPrompt?.() ?? "";
        expect(globalPrompt()).toContain("## Cake Chat to-dos (application context)");
        expect(globalPrompt()).toContain("separate from project lists");
        expect(globalPrompt()).toContain(PROJECT_TODO_CREATION_RULE);
        expect(globalPrompt()).toContain(PROJECT_TODO_CLOSING_RULE);
        expect(globalPrompt()).not.toContain("Project commitment");
        expect(globalPrompt()).not.toContain("todos.recommend");
        expect(global.runtime.recommendProjectTodo).toBeUndefined();
        expect(global.runtime.recommendedTodo).toBeUndefined();
        expect(global.runtime.allowedCakeOperations).toContain("html.present");
        expect(global.runtime.allowedCakeOperations).toContain("widgets.present");
        expect(global.runtime.persistArtifact).toBeDefined();
        expect(global.runtime.allowedCakeOperations).toContain("todos.update-many");
        expect(global.runtime.onCakeChatInputConsumed).toBeDefined();
        const globalTodos = global.runtime.projectTodos;
        if (!globalTodos) throw new Error("Expected global Cake Chat to-do controls");
        const globalTodo = yield* Effect.promise(() =>
          globalTodos.create(
            { title: "Global commitment", description: "Global commitment." },
            todoSignal,
          ),
        );
        yield* Effect.promise(() =>
          expect(
            recommend({ items: [{ ...pick, id: globalTodo.id }] }, todoSignal),
          ).rejects.toThrow("Choose open to-dos of this project that are not snoozed"),
        );
        expect(f.state().projects[0]?.todoRecommendations?.ranked).toMatchObject([pick]);
        for (const [control, id] of [
          [todoControl, todo.id],
          [globalTodos, globalTodo.id],
        ] as const) {
          expect(
            yield* Effect.promise(() => control.select({ selectedId: id }, todoSignal)),
          ).toEqual({ selectedId: id });
          expect(
            yield* Effect.promise(() => control.select({ selectedId: null }, todoSignal)),
          ).toEqual({ selectedId: null });
        }
        // View focus is presentation only; it never enters either chat's baseline.
        expect(prompt()).not.toContain("selectedId");
        expect(globalPrompt()).not.toContain("selectedId");
        expect(globalPrompt()).toContain(shortId(globalTodo.id));
        expect(prompt()).not.toContain("Global commitment");
        expect(f.state().cakeChatTodos?.items.map((item) => item.title)).toEqual([
          "Global commitment",
        ]);
        expect(f.state().projects[0]?.todos?.items.map((item) => item.title)).toEqual([
          "Project commitment",
          "Decide",
        ]);
        expect(
          (yield* Effect.promise(() => globalTodos.list({}, todoSignal))).items.map(
            (item) => item.title,
          ),
        ).toEqual(["Global commitment"]);
        expect(global.runtime.additionalSystemPrompt).toBeUndefined();
        expect(global.runtime.cakeChatInstructions).toBeDefined();
      }).pipe(Effect.provide(f.layer));
    },
  );

  it.effect("reads several to-dos in one call, each with the access of a single read", () => {
    const f = fixture();
    const todoId = (group: string, index: number) =>
      `00000000-0000-4000-8000-${group}${String(index).padStart(8, "0")}`;
    const list = (group: string, ids: readonly string[], description = "") => ({
      ...emptyProjectTodos(),
      items: ids.map((id, index) => ({
        id,
        title: `${group} ${index}`,
        description,
        status: "",
        state: "open" as const,
        revision: 0,
        associations: [],
      })),
    });
    const project = (path: string, todos: ReturnType<typeof list>) => ({
      path,
      name: path.slice(1),
      addedAt: "2026-01-01T00:00:00.000Z",
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
      todos,
    });
    const own = Array.from({ length: 50 }, (_, index) => todoId("0001", index + 100));
    // Another project's to-do that ends like the first of these.
    const twin = todoId("0002", 100);
    const foreign = todoId("0002", 7);
    const global = todoId("0003", 9);
    f.setState({
      ...defaultApplicationState(),
      projects: [
        project("/zombies", list("own", own, "x".repeat(1_000))),
        project("/other", list("other", [twin, foreign])),
      ],
      cakeChatTodos: list("global", [global]),
    });
    const agentOf = Effect.fn(function* (sessionId: string) {
      const { runtime } = yield* acquireOptions({
        configuration: {
          ...configuration,
          location: yield* chatLocations.resolve(location, sessionId),
        },
        target: { sessionId },
        newSession: false,
      });
      const { projectTodos, sessionReferences } = runtime;
      if (!projectTodos || !sessionReferences) throw new Error("Expected to-do controls");
      const registry = new CakeOperationRegistry(
        createProjectTodoOperations(projectTodos),
        sessionReferences,
      );
      const context = { signal: new AbortController().signal, toolCallId: "read", runtime: {} };
      return (input: JsonObject) =>
        Effect.tryPromise(() => registry.invoke({ command: "todos.read", input }, context)).pipe(
          Effect.map(({ text, json }) => ({ text, page: json })),
        );
    });
    const pageOf = (page: JsonValue) => Schema.decodeUnknownSync(ProjectTodoReadPage)(page);
    const ids = (page: ProjectTodoReadPage) => page.items.map((item) => item.id);
    return Effect.gen(function* () {
      const read = yield* agentOf(chatLocations.projectChatSessionId("/zombies"));
      const [first = "", second = "", third = ""] = own;

      // Asked order, full and short, and a repeated one only once.
      const several = yield* read({ ids: [third, second.slice(-8), third.slice(-8)] });
      expect(ids(pageOf(several.page))).toEqual([third, second]);
      expect(several.text.split("\n").slice(0, 2)).toEqual([
        "3 IDs",
        "id\trevision\tstate\ttitle\tdescription",
      ]);

      // Each wrong one says why, and the good ones around them stay.
      const mixed = yield* read({
        ids: [second, "ffffffff", first.slice(-8), foreign, foreign.slice(-8), global, "?", third],
      });
      expect(ids(pageOf(mixed.page))).toEqual([second, third]);
      const outside = "Unknown to-do in this list";
      expect(pageOf(mixed.page).failed).toEqual([
        { id: "ffffffff", error: "Unknown to-do reference: ffffffff" },
        { id: first.slice(-8), error: expect.stringContaining(`${first}, ${twin}`) },
        { id: foreign, error: outside },
        { id: foreign.slice(-8), error: outside },
        { id: global, error: outside },
        { id: "?", error: "Unknown to-do reference: ?" },
      ]);
      for (const { error } of pageOf(mixed.page).failed) expect(mixed.text).toContain(error);
      const refusal = (input: JsonObject) =>
        read(input).pipe(
          Effect.flip,
          Effect.map(({ cause }) => String(cause)),
        );
      expect(yield* refusal({ id: foreign })).toContain(outside);

      expect(yield* refusal({})).toContain("Pass exactly one of id, ids");
      expect(yield* refusal({ id: first, ids: [second] })).toContain("Pass exactly one of id, ids");
      expect(yield* refusal({ id: first, offset: 1 })).toContain("offset only with ids");
      expect(yield* refusal({ ids: [...own, foreign] })).toContain("50");

      // One to-do keeps its own form.
      const one = yield* read({ id: second.slice(-8) });
      expect(JSON.parse(one.text)).toMatchObject({ id: second.slice(-8), title: "own 1" });
      expect(one.page).toMatchObject({ id: second, sessions: [] });

      // 50 long ones take several answers, which together have all of them in order.
      const collected: string[] = [];
      let offset: number | null = 0;
      let calls = 0;
      while (offset !== null) {
        const { text, page } = yield* read({ ids: own, offset });
        const { nextOffset } = pageOf(page);
        expect(text.length).toBeLessThanOrEqual(24_000);
        expect(text.split("\n")[0]).toBe(
          nextOffset === null ? "50 IDs" : `50 IDs; next=${nextOffset}`,
        );
        collected.push(...ids(pageOf(page)));
        offset = nextOffset;
        calls++;
      }
      expect(collected).toEqual(own);
      expect(calls).toBe(3);

      // Global Cake Chat reaches its own list and every project's.
      const readAny = yield* agentOf(CAKE_CHAT_SESSION_ID);
      const everywhere = yield* readAny({ ids: [foreign, global, second, "ffffffff"] });
      expect(ids(pageOf(everywhere.page))).toEqual([foreign, global, second]);
      expect(pageOf(everywhere.page).failed).toHaveLength(1);
    }).pipe(Effect.provide(f.layer));
  });

  it.effect.each(["project", "global"] as const)(
    "publishes widgets directly with %s permanent-chat authority and staged state",
    (kind) =>
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "cake-chat-widget-"))),
          (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
        );
        const projectPath = join(root, "project");
        const sessionId =
          kind === "project"
            ? chatLocations.projectChatSessionId(projectPath)
            : CAKE_CHAT_SESSION_ID;
        const workingDirectory = kind === "project" ? projectPath : root;
        const f = fixture();
        f.setState({
          ...defaultApplicationState(),
          projects: [
            {
              path: projectPath,
              name: "Project",
              addedAt: "2026-01-01T00:00:00.000Z",
              lastOpenedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        });
        const generated = vi.fn(async () => ({
          language: "html" as const,
          source: "<button>Counter</button>",
          generationSessionId: "private-generator",
          browser: { digest: "a".repeat(64) },
          preview: { mimeType: "image/png" as const, data: "cG5n" },
          state: { count: 2 },
        }));
        const prepare = vi.fn((cwd: string, owner: string) => {
          expect([cwd, owner]).toEqual([workingDirectory, sessionId]);
          return Effect.succeed({
            integrations: {
              generateInlineWidget: generated,
              requestUi: async () => undefined,
              requestApplicationControl: async () => ({}),
            },
            initialize: Effect.void,
            release: Effect.sync(() => {
              released.push(owner);
            }),
          });
        });
        const released: string[] = [];
        const broadcast = vi.fn();
        const artifacts = Layer.merge(
          makeArtifactStorageLive(join(root, "artifacts")),
          makeArtifactProjectionLive(join(root, "projections")),
        ).pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));
        const layer = Layer.mergeAll(
          f.layer,
          artifacts,
          Layer.mock(ProjectSessionRuntimeHost, { prepare }),
          fakeClientEvents({ broadcast, sendTo: () => false }),
          fakeSessionFamilyStorage({
            withMemberLock: (_id, effect) => effect,
            familyForMember: () => Effect.succeed(undefined),
          }),
        );
        yield* Effect.gen(function* () {
          const acquired = yield* acquireOptions({
            configuration: {
              ...configuration,
              location: { workingDirectory, sessionDirectory: join(root, "chat") },
            },
            target: { sessionId },
            newSession: false,
          });
          const configured = configureCakeSessionRuntime({
            ...acquired.runtime,
            onEvent: () => undefined,
          });
          const registry = new CakeOperationRegistry(
            configured.coordinator!.operations({
              sessionId,
              resolveModel: () => ({
                provider: "p",
                modelId: "vision",
                thinkingLevel: "off",
                fastMode: false,
              }),
              setModel: async () => undefined,
              info: async () => ({}),
              usage: async () => ({}),
              contextStatus: async () => ({}),
              resolveWidgetTemplate: unusedTemplate,
            }),
          );
          const context = {
            signal: new AbortController().signal,
            toolCallId: "widget-call",
            runtime: { sessionId, model: { provider: "p", id: "vision" } },
          };
          const widget = {
            id: "counter",
            title: "Counter",
            brief: "An interactive counter.",
            language: "html",
            initialState: { count: 1 },
            fallback: { markdown: "Counter" },
          };
          expect(
            (yield* Effect.promise(() => registry.invoke({ command: "widgets" }, context))).text,
          ).toContain("widgets.present");
          expect(registry.operationHelp("widgets.present")).toContain("private conversation");
          expect(registry.operationHelp("widgets.instantiate")).toContain(
            "Instantiate prepared widget",
          );
          expect(registry.operationHelp("artifacts.create")).toBeUndefined();
          yield* Effect.promise(() =>
            expect(
              registry.invoke(
                {
                  command: "widgets.present",
                  input: { widget: { ...widget, sessionId: "other" } },
                },
                context,
              ),
            ).rejects.toThrow(),
          );
          expect(generated).not.toHaveBeenCalled();
          const result = yield* Effect.promise(() =>
            registry.invoke(
              {
                command: "widgets.present",
                input: { widget },
              },
              context,
            ),
          );
          expect(generated).toHaveBeenCalledWith(
            expect.objectContaining({
              sessionId,
              parentConversation: undefined,
              language: "html",
              model: { provider: "p", id: "vision" },
              // Bounded by the operation deadline, derived from the caller's signal.
              signal: expect.any(AbortSignal),
              initialState: { count: 1 },
            }),
          );
          expect(released).toEqual([sessionId]);
          expect(result.details).toMatchObject({
            command: "widgets.present",
            result: {
              artifactId: "counter",
              artifactRevision: 1,
              exactRef: "cake://artifact/counter@r1",
            },
          });
          expect(result.content).toContainEqual({
            type: "image",
            mimeType: "image/png",
            data: "cG5n",
          });
          expect(result.text).not.toMatch(/private-generator|<button>/);
          const owned = yield* artifactWorkflows.listEffectiveSessionArtifacts(sessionId);
          expect(owned).toHaveLength(1);
          const revision = owned[0]!.revision;
          expect(revision.snapshot).toMatchObject({ sessionId, kind: "widget" });
          expect(revision.metadata.workingDirectory).toBe(workingDirectory);
          expect(yield* (yield* ArtifactStorage).readState(revision.lineageId)).toMatchObject({
            version: 1,
            value: { count: 2 },
          });
          expect(yield* artifactWorkflows.listEffectiveSessionArtifacts("unrelated-chat")).toEqual(
            [],
          );
          expect(broadcast).toHaveBeenCalledWith({
            type: "artifact-state-invalidated",
            lineageId: "counter",
          });
          yield* Effect.promise(() =>
            expect(
              acquired.runtime.persistArtifact!({
                ...revision.snapshot,
                id: "spoofed",
                sessionId: "other-chat",
              }),
            ).rejects.toThrow("snapshot must identify"),
          );
          // Permanent-chat repairs publish the next revision, not another revision-one creation.
          const repaired = yield* Effect.promise(() =>
            acquired.runtime.persistArtifact!({ ...revision.snapshot, revision: 2 }),
          );
          expect(repaired.artifact).toMatchObject({ id: "counter", revision: 2, sessionId });
          expect(yield* (yield* ArtifactStorage).readState(revision.lineageId)).toMatchObject({
            version: 1,
            value: { count: 2 },
          });
          // Same reviewed builder failure propagates, releases its borrowed host and publishes nothing.
          generated.mockRejectedValueOnce(new Error("Vision review unavailable"));
          yield* Effect.promise(() =>
            expect(
              registry.invoke(
                {
                  command: "widgets.present",
                  input: { widget: { ...widget, id: "failed" } },
                },
                context,
              ),
            ).rejects.toThrow("Vision review unavailable"),
          );
          expect(released).toEqual([sessionId, sessionId]);
          expect(yield* artifactWorkflows.listEffectiveSessionArtifacts(sessionId)).toHaveLength(1);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("runs a permanent Project Chat in its registered project", () => {
    const f = fixture();
    const project = {
      path: "/zombies",
      name: "zombies",
      addedAt: "2026-01-01T00:00:00.000Z",
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
    };
    f.setState({ ...defaultApplicationState(), projects: [project] });
    return Effect.gen(function* () {
      const sessionId = chatLocations.projectChatSessionId(project.path);
      const projectConfiguration = {
        ...configuration,
        location: yield* chatLocations.resolve(location, sessionId),
      };
      const options = yield* acquireOptions({
        configuration: projectConfiguration,
        target: { sessionId },
        newSession: false,
      });
      expect(options.runtime.cwd).toBe(project.path);
      expect(options.runtime.allowedCakeOperations).toEqual(
        expect.arrayContaining([
          "widgets.present",
          "artifacts.link",
          "artifacts.present",
          "artifacts.state.read",
          "artifacts.selection.capture",
          "artifacts.source",
          "artifacts.resolve-reference",
          "artifacts.globals",
          "artifacts.viewing",
          "artifacts.tools",
          "artifacts.call",
        ]),
      );
      expect(options.runtime.allowedCakeOperations).not.toContain("artifacts.preview");
      expect(options.runtime.resolveArtifact).toBeTypeOf("function");
      expect(options.runtime.linkArtifact).toBeTypeOf("function");
      expect(options.runtime.readArtifactState).toBeTypeOf("function");
    }).pipe(Effect.provide(f.layer));
  });

  it.effect(
    "persists manual reminders under the coordinator identity and projects them in fresh catalogs and live updates",
    () => {
      const f = fixture();
      return Effect.gen(function* () {
        yield* metadata.setUnread(true);
        expect(f.state().unreadSessionIds).toEqual([CAKE_CHAT_SESSION_ID]);
        expect(f.changes).toEqual([
          { _tag: "CakeChatSessionChanged", sessionId: CAKE_CHAT_SESSION_ID, resolved: false },
        ]);
        const catalog = yield* metadata.observeCatalog({ resolved: false }, location);
        const updates = yield* catalog.pipe(Stream.take(2), Stream.runCollect);
        expect(updates[0]).toMatchObject({
          _tag: "Snapshot",
          sessions: [{ sessionId: CAKE_CHAT_SESSION_ID, unread: true }],
        });
        expect(updates[1]).toMatchObject({
          _tag: "Snapshot",
          sessions: [{ sessionId: CAKE_CHAT_SESSION_ID, unread: true }],
        });
        yield* metadata.setUnread(false);
        expect(f.state().unreadSessionIds).toEqual([]);
        const reopened = yield* metadata.observeCatalog({ resolved: false }, location);
        expect((yield* reopened.pipe(Stream.take(1), Stream.runCollect))[0]).toMatchObject({
          _tag: "Snapshot",
          sessions: [{ unread: false }],
        });
      }).pipe(Effect.provide(f.layer));
    },
  );

  it.effect("grants Global Chat coordination tools and reads live dedicated preferences", () => {
    const f = fixture();
    return Effect.gen(function* () {
      const options = yield* acquireOptions({
        configuration,
        target: { sessionId: CAKE_CHAT_SESSION_ID },
        newSession: true,
      });
      expect(options.runtime.tools).toBeUndefined();
      expect(options.runtime.allowedCakeOperations).toContain("sessions.create");
      expect(options.runtime.allowedCakeOperations).toContain("settings.cake-chat.get");
      expect(options.runtime.allowedCakeOperations).toContain("settings.cake-chat.update");
      expect(
        options.runtime.allowedCakeOperations?.some((name) => name.startsWith("workflows.")),
      ).toBe(false);
      expect(options.runtime.allowedCakeOperations).not.toContain("sessions.create-child");
      expect(options.runtime.allowedCakeOperations).toContain("worktrees.merge");
      expect(options.runtime.allowedCakeOperations).not.toContain("worktrees.discard");
      expect(options.runtime.cakeChatWorktrees?.merge).toBeTypeOf("function");
      for (const command of [
        "projects.list",
        "projects.add",
        "projects.rename",
        "projects.remove",
        "projects.settings.get",
        "projects.settings.update",
      ])
        expect(options.runtime.allowedCakeOperations).toContain(command);
      expect(options.runtime.cakeChatProjects?.add).toBeTypeOf("function");
      expect(options.runtime.cakeChatPreferences?.()).toEqual(defaultCakeChatPreferences());
      f.setState({
        ...defaultApplicationState(),
        cakeChatPreferences: { instructions: "Always create worktrees" },
      });
      expect(options.runtime.cakeChatPreferences?.().instructions).toBe("Always create worktrees");
    }).pipe(Effect.provide(f.layer));
  });

  it.effect.each([CAKE_CHAT_SESSION_ID, chatLocations.projectChatSessionId("/zombies")])(
    "wires universal guidance live without normal-session scopes for %s",
    (sessionId) => {
      const f = fixture();
      f.setState({
        ...defaultApplicationState(),
        globalCustomInstructions: "UNIVERSAL_SCOPE",
        userSessionInstructions: "USER_SCOPE",
        delegatedSessionInstructions: "DELEGATED_SCOPE",
        cakeChatPreferences: { ...defaultCakeChatPreferences(), instructions: "DURABLE_SCOPE" },
        projects: [
          {
            path: "/zombies",
            name: "Zombies",
            addedAt: "2026-01-01T00:00:00.000Z",
            lastOpenedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      });
      return Effect.gen(function* () {
        const options = yield* acquireOptions({
          configuration: {
            ...configuration,
            location: yield* chatLocations.resolve(location, sessionId),
          },
          target: { sessionId },
          newSession: false,
        });
        const guidance = yield* Effect.promise(() => options.runtime.personalInstructions!());
        expect(guidance.split("UNIVERSAL_SCOPE")).toHaveLength(2);
        expect(guidance).not.toMatch(/USER_SCOPE|DELEGATED_SCOPE|DURABLE_SCOPE/);
        const preferences = options.runtime.cakeChatPreferences;
        expect(preferences?.().instructions).toBe("DURABLE_SCOPE");
        f.setState({ ...f.state(), globalCustomInstructions: "UPDATED_SCOPE" });
        expect(yield* Effect.promise(() => options.runtime.personalInstructions!())).toContain(
          "UPDATED_SCOPE",
        );
      }).pipe(Effect.provide(f.layer));
    },
  );

  it.effect(
    "wires dedicated instructions to the live application authority without desktop controls",
    () => {
      const f = fixture();
      return Effect.gen(function* () {
        const options = yield* acquireOptions({
          configuration,
          target: { sessionId: CAKE_CHAT_SESSION_ID },
          newSession: true,
        });
        const control = options.runtime.cakeChatInstructions;
        expect(control).toBeDefined();
        if (!control) throw new Error("Expected instruction control");
        const signal = new AbortController().signal;
        expect(yield* Effect.promise(() => control.get(signal))).toEqual({ instructions: "" });
        const saved = yield* Effect.promise(() =>
          control.update(
            { expectedInstructions: "", instructions: "User-approved guidance." },
            signal,
          ),
        );
        expect(saved).toEqual({ instructions: "User-approved guidance." });
        expect(yield* Effect.promise(() => control.get(signal))).toEqual(saved);
        // The next run's prompt reads this same live preference; no runtime reload is needed.
        expect(options.runtime.cakeChatPreferences?.().instructions).toBe(saved.instructions);
        expect(f.state().globalCustomInstructions).toBe("");
      }).pipe(Effect.provide(f.layer));
    },
  );

  it.effect(
    "exposes the permanent coordinator in the active catalog and has no resolved lane",
    () => {
      const f = fixture();
      return Effect.gen(function* () {
        const active = yield* metadata.observeCatalog({ resolved: false }, location);
        // Mock the authority's snapshot+subscription join, retaining the real catalog policy.
        const updates = yield* active.pipe(Stream.take(1), Stream.runCollect);
        expect(updates[0]).toMatchObject({
          _tag: "Snapshot",
          sessions: [{ sessionId: CAKE_CHAT_SESSION_ID }],
        });
        const resolved = yield* metadata.observeCatalog({ resolved: true, limit: 10 }, location);
        const resolvedUpdates = yield* resolved.pipe(Stream.take(1), Stream.runCollect);
        expect(resolvedUpdates[0]).toMatchObject({
          _tag: "Snapshot",
          sessions: [],
          hasMore: false,
        });
      }).pipe(Effect.provide(f.layer));
    },
  );
});
