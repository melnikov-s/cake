import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cakeWorkspaceSessionDirectory } from "../../../src/services/pi/runtime/session-discovery";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import * as sessionFamilyCompletion from "../../../src/domain/session-families/sessionFamilyCompletion";
import * as coordinatorMessageRouting from "../../../src/domain/session-families/coordinatorMessageRouting";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import { SessionFamilyStorageError } from "../../../src/contracts/storage/session-family-storage-errors";
import * as agentMessaging from "../../../src/domain/application/agentSessionMessaging";
import { SessionCoordination } from "../../../src/services/session-catalogs/SessionCoordination";
import { SessionCoordinationStorage } from "../../../src/services/storage/SessionCoordinationStorage";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { fixtureAnswer } from "../../fixtures/pi-model";
import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Queue, Schema, Stream } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { describe } from "vitest";
import * as boards from "../../../src/domain/artifacts/messageBoards";
import * as families from "../../../src/domain/session-families/sessionFamilies";
import * as agentControl from "../../../src/domain/application/agentControl";
import { NOTICE_DELIVERY_MAX_FAILURES } from "../../../src/contracts/session-families/session-family-document";
import * as updateBatches from "../../../src/domain/session-families/updateBatches";
import {
  setPurpose,
  start as startProjectSession,
} from "../../../src/domain/project-sessions/projectSessionOperations";
import { acquireOptions as projectOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import { acquireOptions as chatOptions } from "../../../src/domain/cake-chats/cakeChatRuntime";
import { createPrompted } from "../../../src/domain/project-sessions/projectSessionCreation";
import * as digest from "../../../src/domain/cake-chats/cakeChatDigest";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { upsertProject } from "../../../src/domain/application/application";
import {
  defaultProjectSettings,
  type ProjectRecord,
} from "../../../src/contracts/application/application-data";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ResultDelivery } from "../../../src/contracts/conversations/result-delivery";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import * as projectTodos from "../../../src/domain/projects/projectTodos";
import { CAKE_CHAT_TODO_SCOPE } from "../../../src/contracts/projects/project-todos";
import { TaskInputStorage } from "../../../src/services/storage/TaskInputStorage";
import type { Attachment } from "../../../src/contracts/conversations/session-contract";
import type { PiTurnResult } from "../../../src/contracts/pi/turn-result-data";
import {
  encodeCrossSessionMessage,
  parseCrossSessionMessage,
} from "../../../src/contracts/conversations/cross-session-message";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { setEnabled } from "../../../src/domain/worktrees/autoMergeReadiness";
import { makeReconciler } from "../../../src/domain/worktrees/delegatedCompletionReviews";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  SessionRuntimeError,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";
import { messageBoardHarness } from "../helpers/messageBoardHarness";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import type { SessionInspectionQuery } from "../../../src/contracts/conversations/session-query-data";
import {
  makeRuntimeRecoveryStorageTestLayer,
  fakeRuntime,
  snapshot,
} from "../helpers/piRuntimeFixture";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { partsFromMessage } from "../../../src/services/pi/runtime/message-projection";
import { TurnCanceledError } from "../../../src/services/pi/runtime/RuntimeTurnCompletion";
import * as projectTodoAttention from "../../../src/domain/projects/projectTodoAttention";
import * as pendingReports from "../../../src/domain/conversations/pendingReports";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import * as cakeChatOperations from "../../../src/domain/cake-chats/cakeChatOperations";
import { splitSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import { splitContextReminders } from "../../../src/services/pi/runtime/session-context-reminders";
import {
  CAKE_CHAT_COMPOSING_HOLD_MS,
  CakeChatComposerPresence,
} from "../../../src/services/session-catalogs/CakeChatComposerPresence";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";
import { piSdkError } from "../../../src/services/pi/PiSdkError";

const runUpdatePass = Effect.flatMap(updateBatches.makePass(), (pass) => pass());

const location = {
  projectPath: "/project",
  projectName: "Project",
  workingDirectory: "/project",
  sessionDirectory: "/cake/sessions",
  resolvedSessionDirectory: "/cake/resolved",
};
const configuration = {
  provider: "p",
  modelId: "m",
  thinkingLevel: "off" as const,
  fastMode: false,
};
const parentId = "564295e6-385d-4d74-87b1-88705e101f9c";
const resultText =
  "Research complete: use the existing semantic tokens and shared components. No files changed.";
const createArgs = {
  name: "Research",
  initialPrompt: "Research the design system.",
  model: configuration,
};

const fixture = Effect.fn("SpawnedReportingTest.fixture")(function* (
  busy = false,
  failStartup = false,
  promptRoot?: string,
) {
  const entered = yield* Deferred.make<{ sessionId: string; turnId: string; text: string }>();
  const finish = yield* Deferred.make<PiTurnResult>();
  const settled = yield* Deferred.make<void>();
  const runPrompt = Effect.runPromiseWith(yield* Effect.context());
  const changes = yield* Queue.unbounded<void>();
  const settledTurns = yield* Queue.unbounded<string>();
  const received = yield* Deferred.make<void>();
  const persisted = yield* Deferred.make<void>();
  const executing = new Map<string, string[]>();
  const runtimeOptionsById = new Map<
    string,
    import("../../../src/services/pi/runtime/cake-session-runtime").CakeSessionRuntimeOptions
  >();
  const consumedInputs = new Set<string>();
  const materialized = new Set<string>([parentId, CAKE_CHAT_SESSION_ID]);
  const consumeQueued = yield* Deferred.make<void>();
  const transcript: string[] = [];
  const assistantReplies: { afterInput: number; text: string }[] = [];
  const chatTranscripts = new Map<string, string[]>([[CAKE_CHAT_SESSION_ID, transcript]]);
  const recipients: string[] = [];
  const deliveries: string[] = [];
  const inputs: Array<{
    text: string;
    internal: InternalInput | undefined;
  }> = [];
  const submittedAttachments = new Map<string, readonly Attachment[]>();
  const queue: string[] = [];
  let beforeRemove = async () => {};
  const queued = new Map<
    string,
    { text: string; steering: boolean; canceled: Deferred.Deferred<void, TurnCanceledError> }
  >();
  const listQueue = () => ({
    steering: [...queued.values()].filter((item) => item.steering).map((item) => item.text),
    followUp: [...queued.values()].filter((item) => !item.steering).map((item) => item.text),
  });
  const removeQueued = (id: string) => {
    const item = queued.get(id);
    if (!item) throw new Error("That message was already consumed");
    queued.delete(id);
    queue.splice(queue.indexOf(item.text), 1);
    Deferred.doneUnsafe(item.canceled, Effect.fail(new TurnCanceledError()));
  };
  const harness = familyStorageHarness();
  const environment = Layer.mergeAll(
    AgentControlTestLive,
    makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
    fakeProjectAccess({
      rememberSessionLocation: () => Effect.void,
      isAllowed: () => Effect.succeed(true),
      allowedWorkingDirectories: () => Effect.succeed(promptRoot ? [promptRoot] : []),
    }),
    messageBoardHarness().layer,
    harness.layer,
    projectTodoLayer(),
    fakeManagedWorktrees({
      records: () => Effect.succeed([]),
      awaitSetup: () => Effect.void,
    }),
    fakePiModels({ resolve: (selection) => Effect.succeed(selection) }),
    fakeSessionArchiveStorage({
      resolvedProjectEntry: () => Effect.succeed(undefined),
      locate: (id) => Effect.succeed(materialized.has(id) ? ("active" as const) : undefined),
      locateMany: (ids) => Effect.succeed(new Set(ids.filter((id) => materialized.has(id)))),
      resolved: () => Stream.empty,
      resolvedProjects: () => Stream.empty,
    }),
    SessionCatalogChanges.layer,
    SessionCoordination.layer.pipe(
      Layer.provide(
        Layer.mock(SessionCoordinationStorage, {
          load: () => Effect.succeed({ threads: [], latest: [], outcomes: [] }),
          save: () => Effect.void,
        }),
      ),
    ),
    fakeRendererRequestCoordinator({
      releaseSession: () => Effect.void,
      requestCakeChatControl: () =>
        Effect.die("Creation and reports must not depend on a renderer lookup"),
    }),
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        failStartup && options.sessionId !== CAKE_CHAT_SESSION_ID && options.sessionId !== parentId
          ? Effect.fail(piSdkError("createRuntime")("Provider unavailable during session startup"))
          : Effect.sync(() => {
              materialized.add(options.sessionId ?? "unexpected");
              runtimeOptionsById.set(options.sessionId ?? "unexpected", options);
              const ownTranscript = isCakeChatSessionId(options.sessionId ?? "")
                ? (chatTranscripts.get(options.sessionId!) ?? [])
                : transcript;
              if (isCakeChatSessionId(options.sessionId ?? ""))
                chatTranscripts.set(options.sessionId!, ownTranscript);
              return {
                ...fakeRuntime(options, () => undefined),
                sessionId: options.sessionId ?? "unexpected",
                sessionFile: `${options.sessionDir}/${options.sessionId}.jsonl`,
                executingTurnIds: () => executing.get(options.sessionId ?? "") ?? [],
                hasConsumedInput: (turnId) => consumedInputs.has(turnId),
                snapshot: async () => ({
                  ...snapshot,
                  sessionId: options.sessionId ?? "unexpected",
                  streaming: busy,
                  parts: projectSessionEntries(
                    ownTranscript.flatMap((content, index) => [
                      {
                        type: "message" as const,
                        id: String(index),
                        parentId: null,
                        timestamp: "2026-01-01T00:00:00.000Z",
                        message: { role: "user" as const, content, timestamp: index },
                      },
                      ...assistantReplies
                        .filter((reply) => reply.afterInput === index)
                        .map((reply, replyIndex) => ({
                          type: "message" as const,
                          id: `reply-${index}-${replyIndex}`,
                          parentId: null,
                          timestamp: "2026-01-01T00:00:00.000Z",
                          message: { ...fixtureAnswer(reply.text), timestamp: index },
                        })),
                    ]),
                  ),
                }),
                inspectSession: async (query: SessionInspectionQuery) => ({
                  kind: query.kind,
                  sessionId: options.sessionId ?? "unexpected",
                }),
                listQueuedMessages: async () => listQueue(),
                pendingMessages: async () => ({
                  items: [...queued].map(([id, item], index) => ({
                    itemId: id,
                    partId: id,
                    lane: item.steering ? ("steering" as const) : ("follow-up" as const),
                    position: index + 1,
                    state: "queued" as const,
                    text: item.text,
                    crossSession: parseCrossSessionMessage(item.text)?.metadata,
                  })),
                }),
                removeQueuedMessage: async (partId) => {
                  await beforeRemove();
                  removeQueued(partId);
                  return listQueue();
                },
                clearQueue: async () => {
                  for (const id of queued.keys()) removeQueued(id);
                  return listQueue();
                },
                cancelSteering: async () => {
                  for (const [id, item] of queued) if (item.steering) removeQueued(id);
                  return listQueue();
                },
                steerQueuedMessage: async (partId) => {
                  const item = queued.get(partId);
                  assert.ok(item);
                  item.steering = true;
                  return listQueue();
                },
                prompt: (
                  text,
                  delivery,
                  _attachments,
                  _markdown,
                  turnId,
                  _presentation,
                  _title,
                  _response,
                  internal,
                ) =>
                  runPrompt(
                    Effect.gen(function* () {
                      assert.ok(turnId);
                      inputs.push({ text, internal });
                      if (
                        isCakeChatSessionId(options.sessionId ?? "") ||
                        options.sessionId === parentId
                      ) {
                        deliveries.push(delivery);
                        yield* Queue.offer(changes, undefined);
                        recipients.push(options.sessionId!);
                        if (delivery === "follow-up") {
                          queue.push(text);
                          const canceled = yield* Deferred.make<void, TurnCanceledError>();
                          queued.set(turnId, { text, steering: false, canceled });
                          yield* Deferred.succeed(received, undefined);
                          yield* Effect.raceFirst(
                            Deferred.await(consumeQueued),
                            Deferred.await(canceled),
                          );
                          queued.delete(turnId);
                          queue.splice(queue.indexOf(text), 1);
                        }
                        ownTranscript.push(text);
                        yield* Queue.offer(changes, undefined);
                        consumedInputs.add(turnId);
                        yield* Deferred.succeed(persisted, undefined);
                        yield* Deferred.succeed(received, undefined);
                      } else {
                        // Pi persists the accepted input before the run finishes.
                        options.onInitialTranscriptPersisted?.();
                        submittedAttachments.set(options.sessionId ?? "", _attachments);
                        executing.set(options.sessionId ?? "", [turnId]);
                        yield* Deferred.succeed(entered, {
                          sessionId: options.sessionId ?? "unexpected",
                          turnId,
                          text,
                        });
                        const result = yield* Deferred.await(finish);
                        // Like the runtime capture: the final answer addresses this input's sender
                        // unless a test says a later input (e.g. the local user) was answered.
                        const sender = parseCrossSessionMessage(text)?.metadata.sender.sessionId;
                        options.onTurnResult?.(
                          turnId,
                          "respondsToSessionId" in result || !sender
                            ? result
                            : { ...result, respondsToSessionId: sender },
                        );
                        executing.delete(options.sessionId ?? "");
                      }
                    }),
                  ),
              };
            }),
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
  );
  const context = yield* Layer.build(environment);
  const storage = yield* SessionFamilyStorage.pipe(Effect.provide(context));
  const observedStorage = {
    ...storage,
    settleTurn: (...args: Parameters<typeof storage.settleTurn>) =>
      storage
        .settleTurn(...args)
        .pipe(
          Effect.andThen(Deferred.succeed(settled, undefined)),
          Effect.andThen(Queue.offer(settledTurns, args[0])),
        ),
  };
  return {
    context,
    runtimeOptionsById,
    storage: observedStorage,
    harness,
    entered,
    finish,
    settled,
    settledTurns,
    received,
    persisted,
    consumeQueued,
    queue,
    transcript,
    changes,
    chatTranscripts,
    reply: (text: string) => {
      assistantReplies.push({ afterInput: transcript.length - 1, text });
    },
    recipients,
    deliveries,
    submittedAttachments,
    inputs,
    beforeRemove: (callback: () => Promise<void>) => {
      beforeRemove = callback;
    },
    run: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(SessionFamilyStorage, observedStorage),
        Effect.provide(context),
      ),
  };
});

const assembleCoordinator = Effect.fn("SpawnedReportingTest.assembleCoordinator")(function* (
  sessionId = CAKE_CHAT_SESSION_ID,
) {
  const sessions = yield* CakeSessionRuntimes;
  const options = yield* chatOptions({
    configuration: {
      location: {
        workingDirectory: sessionId === CAKE_CHAT_SESSION_ID ? "/home" : "/project",
        sessionDirectory: sessionId === CAKE_CHAT_SESSION_ID ? "/chat" : "/project-chat",
      },
      agentDirectory: "/cake",
    },
    target: { sessionId },
    newSession: false,
  });
  yield* sessions.acquire(options);
  return options;
});

/** Existing delivery-mechanics tests opt into immediate reports; digest has its own suite. */
const createFromChat = Effect.fn("SpawnedReportingTest.createFromChat")(function* (
  inputRefs: readonly string[] = [],
  /** null omits the field to exercise Cake Chat's default. */
  resultDelivery: ResultDelivery | null = "reply",

  coordinator = CAKE_CHAT_SESSION_ID,
  todoId?: string,
) {
  const options = yield* assembleCoordinator(coordinator);
  assert.ok(options.runtime.globalControl);
  const result = yield* Effect.promise(() =>
    options.runtime.globalControl!.invoke(
      {
        name: "sessions.create",
        arguments: {
          workspacePath: "/project",
          ...createArgs,
          inputRefs: [...inputRefs],
          ...(todoId ? { todoId } : null),
          ...(resultDelivery ? { resultDelivery } : null),
        },
      },
      new AbortController().signal,
    ),
  );
  return yield* Schema.decodeUnknownEffect(Schema.Struct({ sessionId: Schema.String }))(result);
});

it.effect(
  "explicit on-behalf creation is a User Session with context handoff but no unsolicited report",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const created = yield* createPrompted({
            ...createArgs,
            projectPath: "/project",
            purpose: "user",
            source: { sessionId: CAKE_CHAT_SESSION_ID, kind: "cake-chat", title: "Cake Chat" },
            requester: { sessionId: CAKE_CHAT_SESSION_ID, kind: "cake-chat", title: "Cake Chat" },
          });
          const active = yield* Deferred.await(f.entered);
          assert.equal(parseCrossSessionMessage(active.text)?.metadata.expectsResponse, false);
          assert.equal(parseCrossSessionMessage(active.text)?.metadata.resultDelivery, "ignore");
          assert.equal(
            (yield* f.storage.state()).sessionPurposes?.find(
              (item) => item.sessionId === created.sessionId,
            )?.purpose,
            "user",
          );
          const prompt = f.runtimeOptionsById.get(created.sessionId)?.sessionRelationshipPrompt;
          assert.ok(prompt);
          assert.match(
            yield* Effect.promise(prompt),
            /requested reading, investigation and recommendations are welcome/,
          );
          yield* Deferred.succeed(f.finish, {
            stopReason: "stop",
            text: "Hello, ready to discuss.",
          });
          yield* Deferred.await(f.settled);
          assert.equal((yield* f.storage.state()).turns.length, 0);
          assert.equal(f.deliveries.length, 0);
        }),
      );
    }),
);

it.effect(
  "taking over running delegated work preserves execution and context but retires automatic reports",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const created = yield* createFromChat();
          const active = yield* Deferred.await(f.entered);
          const options = f.runtimeOptionsById.get(created.sessionId);
          assert.ok(options?.sessionRelationshipPrompt);
          assert.match(
            yield* Effect.promise(() => options.sessionRelationshipPrompt!()),
            /Delegated Session/,
          );
          const runtimes = yield* CakeSessionRuntimes;
          const before = yield* runtimes.currentStatus({
            ...location,
            sessionId: created.sessionId,
          });
          const associations = (yield* projectTodos.list("/project")).items;
          const count = f.runtimeOptionsById.size;
          const change = yield* setPurpose(
            { sessionId: created.sessionId, workingDirectory: "/project" },
            "user",
            { kind: "user" },
          );
          assert.equal(change.changed, true);
          assert.equal(change.previousPurpose, "delegated");
          assert.deepEqual(change.retiredReports, [
            {
              turnId: active.turnId,
              ownerSessionId: CAKE_CHAT_SESSION_ID,
              resultDelivery: "reply",
              noticed: true,
            },
          ]);
          assert.deepEqual(
            yield* runtimes.currentStatus({ ...location, sessionId: created.sessionId }),
            before,
          );
          assert.equal(f.runtimeOptionsById.size, count);
          assert.equal(f.runtimeOptionsById.get(created.sessionId), options);
          assert.deepEqual((yield* projectTodos.list("/project")).items, associations);
          assert.match(
            yield* Effect.promise(() => options.sessionRelationshipPrompt!()),
            /human is your primary collaborator/,
          );
          assert.equal(
            (yield* f.storage.state()).turns.find((turn) => turn.turnId === active.turnId)
              ?.reported,
            true,
          );
          yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
          yield* Deferred.await(f.settled);
          for (const turn of (yield* f.storage.state()).turns)
            yield* sessionFamilyCompletion.deliver(turn);
          assert.equal(f.deliveries.length, 0);
          assert.equal(
            (yield* f.storage.state()).sessionPurposes?.find(
              (item) => item.sessionId === created.sessionId,
            )?.createdPurpose,
            "delegated",
          );
          // Instead of silence, the launcher gets one passive notice that its report was dropped.
          const notices = (yield* f.storage.state()).passiveNotices ?? [];
          assert.equal(notices.length, 1);
          assert.equal(notices[0]?.recipientSessionId, CAKE_CHAT_SESSION_ID);
          assert.equal(notices[0]?.crossSession?.sender.sessionId, created.sessionId);
          assert.equal(notices[0]?.crossSession?.expectsResponse, false);
          assert.match(
            notices[0]?.text ?? "",
            /moved to a User Session by the user\. The result it owed you was dropped/,
          );
          yield* Effect.gen(function* () {
            yield* runUpdatePass;
            yield* TestClock.adjust("5 minutes");
            yield* runUpdatePass;
            assert.deepEqual(f.recipients, []);
            yield* assembleCoordinator();
            yield* Deferred.succeed(f.consumeQueued, undefined);
            yield* sessionChats.deliver(
              {
                sessionId: CAKE_CHAT_SESSION_ID,
                text: "What changed?",
                attachments: [],
                renderUserMessageAsMarkdown: false,
              },
              "prompt",
              "human",
            );
            yield* Deferred.await(f.persisted);
          }).pipe(
            Effect.provideService(CakeChatConfiguration, {
              location: { workingDirectory: "/home", sessionDirectory: "/chat" },
              agentDirectory: "/cake",
            }),
            Effect.provide(makeRuntimeRecoveryStorageTestLayer()),
          );
          assert.deepEqual(f.recipients, [CAKE_CHAT_SESSION_ID]);
          const delivered = f.chatTranscripts.get(CAKE_CHAT_SESSION_ID)?.join("\n") ?? "";
          assert.match(delivered, /The result it owed you was dropped/);
          assert.doesNotMatch(delivered, /Research complete/);
          // Moving again changes nothing and sends nothing more.
          const again = yield* setPurpose(
            { sessionId: created.sessionId, workingDirectory: "/project" },
            "user",
            { kind: "user" },
          );
          assert.equal(again.changed, false);
          assert.deepEqual(again.retiredReports, []);
          assert.equal((yield* f.storage.state()).passiveNotices?.length, 1);
        }),
      );
    }),
);

it.effect(
  "a chat that delegates running human work owns it and receives that turn's answer, idempotently",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const chat = yield* assembleCoordinator();
          // A local human start: no sender, so nothing is owed and the answer addresses the human.
          const created = yield* createPrompted({ ...createArgs, projectPath: "/project" });
          const active = yield* Deferred.await(f.entered);
          const purposeOf = Effect.fn(function* () {
            return (yield* f.storage.state()).sessionPurposes?.find(
              (item) => item.sessionId === created.sessionId,
            );
          });
          assert.equal((yield* purposeOf())?.purpose, "user");
          assert.equal((yield* f.storage.state()).turns.length, 0);
          const runtimes = yield* CakeSessionRuntimes;
          const before = yield* runtimes.currentStatus({
            ...location,
            sessionId: created.sessionId,
          });
          const options = f.runtimeOptionsById.get(created.sessionId);
          const count = f.runtimeOptionsById.size;
          const setPurposeFromChat = () =>
            Effect.promise(() =>
              chat.runtime.globalControl!.invoke(
                {
                  name: "sessions.set-purpose",
                  arguments: {
                    sessionId: created.sessionId,
                    purpose: "delegated",
                    resultDelivery: "reply",
                  },
                },
                new AbortController().signal,
              ),
            );
          const Change = Schema.Struct({
            ok: Schema.Literal(true),
            changed: Schema.Boolean,
            previousPurpose: Schema.String,
            purpose: Schema.String,
            owner: Schema.optionalKey(
              Schema.Struct({ sessionId: Schema.String, resultDelivery: Schema.String }),
            ),
            adoptedTurnIds: Schema.Array(Schema.String),
          });
          const change = yield* Schema.decodeUnknownEffect(Change)(yield* setPurposeFromChat());
          assert.deepEqual(change, {
            ok: true,
            changed: true,
            previousPurpose: "user",
            purpose: "delegated",
            owner: { sessionId: CAKE_CHAT_SESSION_ID, resultDelivery: "reply" },
            adoptedTurnIds: [active.turnId],
          });
          // Running work is neither stopped, restarted nor re-acquired.
          assert.deepEqual(
            yield* runtimes.currentStatus({ ...location, sessionId: created.sessionId }),
            before,
          );
          assert.equal(f.runtimeOptionsById.size, count);
          assert.equal(f.runtimeOptionsById.get(created.sessionId), options);
          assert.equal((yield* purposeOf())?.purpose, "delegated");
          assert.equal((yield* purposeOf())?.createdPurpose, "user");
          assert.match(
            yield* Effect.promise(() => options!.sessionRelationshipPrompt!()),
            /Delegated Session/,
          );
          assert.equal(
            (yield* f.storage.state()).spawnedSessions.find(
              (item) => item.sessionId === created.sessionId,
            )?.requester.sessionId,
            CAKE_CHAT_SESSION_ID,
          );
          const again = yield* Schema.decodeUnknownEffect(Change)(yield* setPurposeFromChat());
          assert.equal(again.changed, false);
          assert.deepEqual(again.adoptedTurnIds, []);
          assert.equal((yield* f.storage.state()).turns.length, 1);
          yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
          yield* Deferred.await(f.settled);
          for (const turn of (yield* f.storage.state()).turns)
            yield* sessionFamilyCompletion.deliver(turn);
          assert.deepEqual(f.recipients, [CAKE_CHAT_SESSION_ID]);
          assert.ok(f.chatTranscripts.get(CAKE_CHAT_SESSION_ID)?.[0]?.includes(resultText));
        }),
      );
    }),
);

it.effect.each(["global", "project"] as const)(
  "sessions.create tool carries todoId into one canonical %s outcome",
  (owner) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const scope = owner === "global" ? CAKE_CHAT_TODO_SCOPE : "/project";
          const coordinator =
            owner === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project");
          const task = yield* projectTodos.create(scope, {
            title: "Cohesive outcome",
            description: "Continue the investigated outcome.",
          });
          const created = yield* createFromChat([], "ignore", coordinator, task.id);
          const items = [
            ...(yield* projectTodos.list("/project")).items,
            ...(yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items,
          ];
          assert.equal(items.length, 1);
          assert.equal(items[0]?.id, task.id);
          assert.deepEqual(items[0]?.associations, [
            { kind: "session", sessionId: created.sessionId, title: createArgs.name },
          ]);
        }),
      );
    }),
);

for (const legacy of [false, true]) {
  it.effect.each(["notification", "reply", "aborted"] as const)(
    `delivers ${legacy ? "saved side-chat" : "UUID"} %s handoffs without changing journal identities`,
    (mode) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const recipient = projectChatSessionId("/project");
            const sessionId = legacy ? `${recipient}:side-chat:44978` : parentId;
            const turn = {
              sessionId,
              senderSessionId: recipient,
              turnId: sessionId,
              requestMessageId: sessionId,
              threadId: sessionId,
              reported: false,
              outcome: mode === "aborted" ? ("aborted" as const) : ("complete" as const),
              resultDelivery: mode === "reply" ? ("reply" as const) : ("notification" as const),
              ...(mode !== "aborted"
                ? { report: { outcome: "completed" as const, text: resultText } }
                : null),
            };
            yield* f.storage.recordTurn(turn);
            if (mode === "reply") yield* assembleCoordinator(recipient);
            yield* families.runPass();
            if (mode === "reply") {
              yield* Deferred.await(f.received);
              const message = parseCrossSessionMessage(f.chatTranscripts.get(recipient)?.[0] ?? "");
              assert.ok(message);
              assert.ok(message.text.includes(resultText));
              assert.equal(message.metadata.sender.sessionId, sessionId);
              assert.notEqual(message.metadata.messageId, message.metadata.replyToMessageId);
              if (!legacy) {
                assert.equal(message.metadata.threadId, turn.threadId);
                assert.equal(message.metadata.replyToMessageId, turn.requestMessageId);
              }
              yield* families.runPass();
              assert.equal(f.deliveries.length, 1);
            } else {
              assert.equal(f.deliveries.length, 0);
              const state = yield* f.storage.state();
              assert.equal(state.coordinatorDigest?.[0]?.id, turn.turnId);
              assert.equal(state.completionInbox?.[0]?.resultText, turn.report?.text);
            }
            assert.deepEqual((yield* f.storage.state()).turns, []);
          }),
        );
      }),
  );
}

it.effect(
  "pauses a failing handoff across restart while healthy deliveries proceed, then retries only its delivery",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const recipient = projectChatSessionId("/project");
          yield* assembleCoordinator(recipient);
          const turn = {
            sessionId: parentId,
            senderSessionId: recipient,
            turnId: parentId,
            threadId: parentId,
            requestMessageId: parentId,
            reported: false,
            outcome: "complete" as const,
            resultDelivery: "reply" as const,
            report: { outcome: "completed" as const, text: resultText },
          };
          yield* f.storage.recordTurn(turn);
          yield* f.storage.recordTurn({
            ...turn,
            turnId: "healthy-notification",
            resultDelivery: "notification",
          });
          const sessions = yield* CakeSessionRuntimes;
          let attempts = 0;
          const unavailable = {
            ...sessions,
            acquireSession: () => {
              attempts++;
              return Effect.fail(
                new SessionRuntimeError({
                  operation: "acquireSession",
                  message: "Temporarily unavailable",
                }),
              );
            },
          };
          for (let pass = 0; pass < NOTICE_DELIVERY_MAX_FAILURES + 2; pass++)
            yield* families.runPass().pipe(Effect.provideService(CakeSessionRuntimes, unavailable));
          assert.equal(attempts, NOTICE_DELIVERY_MAX_FAILURES);
          const state = yield* f.storage.state();
          assert.ok(state.completionInbox?.some((item) => item.id === "healthy-notification"));
          assert.equal(state.turns[0]?.report?.text, resultText);
          // Re-open the durable storage, retaining the actual conversation and its receipts.
          yield* Effect.gen(function* () {
            yield* families.initialize("/cake/sessions", "/cake/resolved", () =>
              Effect.succeed(false),
            );
            yield* families.runPass().pipe(Effect.provideService(CakeSessionRuntimes, unavailable));
            assert.equal(attempts, NOTICE_DELIVERY_MAX_FAILURES);
            const caller = {
              sessionId: recipient,
              title: "Project Chat",
              kind: "cake-chat" as const,
            };
            const listed = yield* agentControl.invoke("sessions.deliveries", {}, caller);
            assert.ok(JSON.stringify(listed).includes('"status":"paused"'));
            assert.ok(!JSON.stringify(listed).includes(resultText));
            const other = { ...caller, sessionId: CAKE_CHAT_SESSION_ID };
            const hidden = yield* agentControl.invoke("sessions.deliveries", {}, other);
            assert.ok(JSON.stringify(hidden).includes('"total":0'));
            const rejected = yield* agentControl
              .invoke("sessions.deliveries.retry", { id: turn.turnId }, other)
              .pipe(Effect.result);
            assert.equal(rejected._tag, "Failure");
            yield* agentControl.invoke("sessions.deliveries.retry", { id: turn.turnId }, caller);
            yield* families.runPass();
            yield* Deferred.await(f.received);
            yield* families.runPass();
            yield* families.runPass();
            assert.equal(f.deliveries.length, 1);
            assert.ok(f.chatTranscripts.get(recipient)?.[0]?.includes(resultText));
            assert.deepEqual((yield* (yield* SessionFamilyStorage).state()).turns, []);
          }).pipe(Effect.provide(familyStorageHarness(f.harness.files).layer));
        }),
      );
    }),
);

it.effect(
  "a Project Chat with no open window launches a worker in another registered subfolder Project without any approval",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          // A subfolder of a larger repository, registered like any other Project.
          const workspacePath = "/repo/src/system/agents";
          yield* upsertProject(workspacePath, "agents");
          // The fixture's renderer coordinator has no window and dies on any UI request.
          const options = yield* assembleCoordinator(projectChatSessionId("/project"));
          assert.ok(options.runtime.globalControl);
          const created = yield* Effect.promise(() =>
            options.runtime.globalControl!.invoke(
              {
                name: "sessions.create",
                arguments: { workspacePath, ...createArgs, resultDelivery: "reply" },
              },
              new AbortController().signal,
            ),
          );
          const receipt = yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              sessionId: Schema.String,
              workspacePath: Schema.String,
              status: Schema.String,
            }),
          )(created);
          assert.equal(receipt.workspacePath, workspacePath);
          assert.equal(receipt.status, "started");
          const entered = yield* Deferred.await(f.entered); // Actual fake Pi admission.
          assert.equal(entered.sessionId, receipt.sessionId);
          const input = parseCrossSessionMessage(entered.text);
          assert.ok(input);
          assert.equal(input.text, createArgs.initialPrompt);
          assert.equal(input.metadata.sender.sessionId, projectChatSessionId("/project"));
          yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect.each(["singular", "plural"] as const)(
  "%s independent creation captures prompt files before launch with unchanged result semantics",
  (surface) =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() => mkdtemp(join(tmpdir(), "cake-create-prompt-"))),
        (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
      );
      const path = join(root, "task.md");
      const original = "Build the file-backed prompt feature.\n";
      yield* Effect.promise(() => writeFile(path, original));
      const f = yield* fixture(false, false, root);
      yield* f.run(
        Effect.gen(function* () {
          if (surface === "singular") {
            const options = yield* projectOptions({
              location,
              sessionId: parentId,
              newSession: false,
            });
            const create = options.runtime.currentSessionControl?.createSession;
            assert.ok(create);
            yield* Effect.promise(() =>
              create(
                { ...createArgs, promptFiles: [path], resultDelivery: "ignore" },
                new AbortController().signal,
              ),
            );
          } else {
            const options = yield* assembleCoordinator();
            assert.ok(options.runtime.globalControl);
            yield* Effect.promise(() =>
              options.runtime.globalControl!.invoke(
                {
                  name: "sessions.create",
                  arguments: {
                    workspacePath: "/project",
                    ...createArgs,
                    promptFiles: [path],
                    resultDelivery: "ignore",
                  },
                },
                new AbortController().signal,
              ),
            );
          }
          const entered = yield* Deferred.await(f.entered);
          yield* Effect.promise(() => writeFile(path, "Changed after admission"));
          yield* Effect.promise(() => rm(path));
          const parsed = parseCrossSessionMessage(entered.text);
          assert.ok(parsed);
          assert.ok(parsed.text.startsWith(createArgs.initialPrompt));
          assert.ok(parsed.text.includes(original));
          assert.ok(parsed.text.includes('"filename":"task.md"'));
          assert.equal(
            parsed.metadata.sender.kind,
            surface === "plural" ? "cake-chat" : "project-session",
          );
          assert.equal(parsed.metadata.resultDelivery, "ignore");
          assert.equal(parsed.metadata.expectsResponse, false);
          assert.deepEqual(f.submittedAttachments.get(entered.sessionId), []);
          yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
        }),
      );
    }).pipe(Effect.scoped),
);

it.effect("invalid creation prompt files fail before worktree creation or session admission", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "cake-invalid-create-prompt-"))),
      (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
    );
    const f = yield* fixture(false, false, root);
    yield* f.run(
      Effect.gen(function* () {
        const error = yield* createPrompted({
          ...createArgs,
          projectPath: "/project",
          source: { sessionId: parentId, kind: "project-session", title: "Project Session" },
          senderWorkingDirectory: root,
          promptFiles: ["missing.md"],
          worktreeName: "must-not-create",
        }).pipe(Effect.flip);
        assert.equal(error._tag, "ProjectSessionError");
        assert.equal(yield* Deferred.isDone(f.entered), false);
        assert.deepEqual((yield* f.storage.state()).spawnedSessions, []);
      }),
    );
  }).pipe(Effect.scoped),
);

const onlyTurn = Effect.fn("SpawnedReportingTest.onlyTurn")(function* () {
  const state = yield* (yield* SessionFamilyStorage).state();
  const turns = state.turns;
  assert.equal(turns.length, 1);
  const turn = turns[0];
  assert.ok(turn);
  return turn;
});

it.effect(
  "rejects agent review holds outside owned, reportable worktree delegations before launch",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const source = {
        kind: "cake-chat" as const,
        sessionId: projectChatSessionId("/project"),
        title: "Project Chat",
      };
      yield* f.run(
        Effect.gen(function* () {
          for (const invalid of [
            { source: { ...source, sessionId: "side-chat" } },
            { requester: { ...source, sessionId: CAKE_CHAT_SESSION_ID } },
            { purpose: "user" as const },
            { resultDelivery: "ignore" as const },
            // Project Chat has the next step, so the result must wake it.
            { resultDelivery: "notification" as const },
            { worktreeName: undefined },
          ]) {
            const error = yield* createPrompted({
              ...createArgs,
              projectPath: "/project",
              worktreeName: "review",
              landingHold: "agent-review",
              source,
              requester: source,
              ...invalid,
            }).pipe(Effect.flip);
            assert.equal(error._tag, "ProjectSessionError");
            assert.match(error.message, /agent review hold/);
          }
          assert.deepEqual((yield* f.storage.state()).spawnedSessions, []);
          assert.deepEqual((yield* projectTodos.list("/project")).items, []);
        }),
      );
    }),
);

it.effect.each(["default", "reply", "blocked", "human request", "human review"] as const)(
  "routes a managed Project Chat review through real launch, settlement and recovery: %s",
  (scenario) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const record = {
        projectPath: "/project",
        worktreePath: "/tree",
        branch: "agent/review",
        baseBranch: "main",
        createdAt: "2026-01-01T00:00:00Z",
      };
      const owner = projectChatSessionId(record.projectPath);
      const held = scenario !== "human review";
      const attention = scenario === "human request";
      yield* f.run(
        Effect.gen(function* () {
          yield* setEnabled(record.projectPath, true);
          const todo = yield* projectTodos.create(record.projectPath, {
            title: "Fix checkout",
            description: "Implement and validate",
            ...(attention
              ? { needsAttention: true, attentionReason: "Choose the deployment region." }
              : null),
          });
          const options = yield* assembleCoordinator(owner);
          const control = options.runtime.globalControl;
          assert.ok(control);
          const launch = yield* Effect.promise(() =>
            control.invoke(
              {
                name: "sessions.create",
                arguments: {
                  ...createArgs,
                  workspacePath: record.projectPath,
                  worktreeName: "review",
                  initialPrompt:
                    "Hold automatic landing; do not declare readiness. Independent review required first.",
                  ...(held ? { landingHold: "agent-review" } : null),
                  todoId: todo.id,
                  ...(scenario === "default"
                    ? null
                    : { resultDelivery: held ? "reply" : "notification" }),
                },
              },
              new AbortController().signal,
            ),
          );
          const { sessionId } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ sessionId: Schema.String }),
          )(launch);
          const entered = yield* Deferred.await(f.entered);
          assert.equal(entered.sessionId, sessionId);
          const worker = f.runtimeOptionsById.get(sessionId);
          assert.ok(worker?.sessionRelationshipPrompt);
          const prompt = yield* Effect.promise(worker.sessionRelationshipPrompt);
          assert.equal(prompt.includes("Project Chat is handling agent review"), held);
          const release = () =>
            Effect.promise(() =>
              control.invoke(
                {
                  name: "sessions.set-landing-hold",
                  arguments: { sessionId, reason: null },
                },
                new AbortController().signal,
              ),
            );
          if (held) assert.match(JSON.stringify(yield* release()), /"ok":false/);
          if (scenario === "reply" || scenario === "blocked")
            yield* coordinatorMessageRouting.routeCoordinatorMessage(
              sessionId,
              "sessions.reply",
              scenario === "blocked"
                ? { outcome: "blocked", text: "Blocked: need the deployment permission." }
                : {
                    outcome: "completed",
                    resultKind: "ready",
                    text: "Fix committed and tests passed.",
                  },
              { ...location, workingDirectory: record.worktreePath, managedWorktree: record },
            );
          yield* Deferred.succeed(f.finish, {
            stopReason: "stop",
            entryId: "final",
            text: "Fix committed. Holding automatic landing for agent review.",
          });
          yield* Deferred.await(f.settled);
          const reconcile = makeReconciler();
          yield* reconcile;
          yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
          // Also when the to-do waits for the user, because the review does not.
          if (held) {
            yield* Deferred.await(f.received);
            assert.deepEqual(f.recipients, [owner]);
          } else assert.deepEqual(f.deliveries, []);
          yield* reconcile;
          // Reload persisted bytes into new storage and a new review planner, not just a cached pass.
          yield* Effect.gen(function* () {
            const storage = yield* SessionFamilyStorage;
            yield* makeReconciler();
            const state = yield* storage.state();
            const current = yield* projectTodos.read(record.projectPath, todo.id);
            assert.equal(current.state, "open");
            assert.equal(current.needsAttention, attention || !held);
            assert.deepEqual(state.autoMergeRequests ?? [], []);
            if (!held) {
              assert.match(current.attentionReason ?? "", /No validated merge readiness/);
              return;
            }
            assert.equal(current.completionReviews, undefined);
            assert.equal(state.spawnedSessions[0]?.landingHold, "agent-review");
            const item = state.completionInbox?.find(
              (entry) => entry.coordinatorSessionId === owner,
            );
            assert.equal(item?.resultMessageRef, messageReference(sessionId, "final"));
            if (scenario === "blocked") {
              assert.equal(item?.kind, "blocked");
              return;
            }
            assert.equal(item?.kind, "agent-review");
            if (attention) {
              assert.equal(current.attentionReason, "Choose the deployment region.");
            }
            const roster = yield* agentControl.invoke(
              "sessions.list",
              { projection: "workflow" },
              {
                kind: "cake-chat",
                sessionId: owner,
                projectPath: record.projectPath,
                title: "Project Chat",
              },
            );
            assert.match(JSON.stringify(roster), /held-for-agent-review/);
            assert.equal(
              yield* storage.releaseLanding(sessionId, projectChatSessionId("/other")),
              undefined,
            );
          }).pipe(Effect.provide(familyStorageHarness(f.harness.files).layer));
          if (scenario === "reply" || scenario === "default") {
            // A reminder about the held session can still wait when the review ends.
            const reminder = {
              id: "reminder",
              coordinatorSessionId: owner,
              sessionId,
              title: "Research",
              resultMessageRef: messageReference(sessionId, "final"),
              summary: "Holding for agent review.",
              reportedAt: record.createdAt,
            };
            yield* f.storage.recordCompletion(
              { ...reminder, kind: "agent-review" },
              { ...reminder, status: "completed" },
            );
            assert.match(JSON.stringify(yield* release()), /"freshReadinessRequired":true/);
            assert.equal((yield* f.storage.state()).spawnedSessions[0]?.landingHold, undefined);
            const batch = yield* digest.prepareUserMessage(
              { snapshot: () => Effect.succeed({ ...snapshot, sessionId: owner }) },
              "Next question",
            );
            assert.ok(batch.text.includes(messageReference(sessionId, "final")));
            assert.doesNotMatch(batch.text, /agent-review/);
            assert.match(
              yield* Effect.promise(worker.sessionRelationshipPrompt),
              /call worktrees.reportReadiness/,
            );
            yield* reconcile;
            assert.equal(
              (yield* projectTodos.read(record.projectPath, todo.id)).needsAttention,
              false,
            );
          }
        }).pipe(
          Effect.provide(
            Layer.merge(
              WorktreeLandingCoordinatorLive,
              fakeManagedWorktrees({
                records: () => Effect.succeed([record]),
                createCheckout: () => Effect.succeed(record),
              }),
            ),
          ),
        ),
      );
    }),
);

it.effect.each(["at launch", "after it finished"] as const)(
  "Project Chat holds finished work %s and says why, and nobody else can",
  (moment) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const record = {
        projectPath: "/project",
        worktreePath: "/tree",
        branch: "agent/fix",
        baseBranch: "main",
        createdAt: "2026-01-01T00:00:00Z",
      };
      const owner = projectChatSessionId(record.projectPath);
      const reason = "Waiting for the full check of main";
      yield* f.run(
        Effect.gen(function* () {
          yield* setEnabled(record.projectPath, true);
          const { id } = yield* projectTodos.create(record.projectPath, {
            title: "Fix checkout",
            description: "",
          });
          const todo = projectTodos.read(record.projectPath, id);
          const control = (yield* assembleCoordinator(owner)).runtime.globalControl;
          assert.ok(control);
          const launch = yield* Effect.promise(() =>
            control.invoke(
              {
                name: "sessions.create",
                arguments: {
                  ...createArgs,
                  workspacePath: record.projectPath,
                  worktreeName: "fix",
                  todoId: id,
                  ...(moment === "at launch" ? { landingHold: { reason } } : null),
                },
              },
              new AbortController().signal,
            ),
          );
          const { sessionId } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ sessionId: Schema.String }),
          )(launch);
          yield* Deferred.await(f.entered);
          const prompt = f.runtimeOptionsById.get(sessionId)?.sessionRelationshipPrompt;
          assert.ok(prompt);
          const caller = (
            projectPath: string,
            chatId = projectChatSessionId(projectPath),
            kind: "cake-chat" | "project-session" = "cake-chat",
          ) => ({
            kind,
            sessionId: chatId,
            projectPath,
            title: "Project Chat",
          });
          const set = (value: string | null, from = caller(record.projectPath)) =>
            agentControl
              .invoke("sessions.set-landing-hold", { sessionId, reason: value }, from)
              .pipe(Effect.map((result) => JSON.stringify(result)));
          if (moment === "at launch") {
            const text = yield* Effect.promise(prompt);
            assert.ok(text.includes(reason));
            assert.match(text, /call worktrees.reportReadiness/);
          }
          yield* Deferred.succeed(f.finish, {
            stopReason: "stop",
            entryId: "final",
            text: "Fixed and validated.",
          });
          yield* Deferred.await(f.settled);
          yield* makeReconciler();
          if (moment === "after it finished") {
            assert.equal((yield* todo).needsAttention, true);
            assert.match(yield* set(reason), /"ok":true/);
          }
          yield* makeReconciler();
          const current = yield* todo;
          assert.equal(current.state, "open");
          assert.notEqual(current.needsAttention, true);
          const roster = yield* agentControl.invoke(
            "sessions.list",
            { projection: "workflow" },
            caller(record.projectPath),
          );
          assert.ok(JSON.stringify(roster).includes(`held: ${reason}`));

          for (const other of [
            caller("/other"),
            caller(record.projectPath, CAKE_CHAT_SESSION_ID),
            caller(record.projectPath, undefined, "project-session"),
          ])
            for (const value of [null, "Mine now"])
              assert.match(yield* set(value, other), /"ok":false/);
          assert.deepEqual((yield* f.storage.state()).spawnedSessions[0]?.landingHold, { reason });

          assert.match(yield* set(null), /"freshReadinessRequired":true/);
          yield* makeReconciler();
          assert.notEqual((yield* todo).needsAttention, true);
          assert.ok(!(yield* Effect.promise(prompt)).includes(reason));
        }).pipe(
          Effect.provide(
            Layer.merge(
              WorktreeLandingCoordinatorLive,
              fakeManagedWorktrees({
                records: () => Effect.succeed([record]),
                createCheckout: () => Effect.succeed(record),
              }),
            ),
          ),
        ),
      );
    }),
);

it.effect(
  "only the owning Project Chat lets work merge without the queue, and only where the user allows it",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const projectPath = "/project";
      const record = {
        projectPath,
        worktreePath: "/tree",
        branch: "agent/fix",
        baseBranch: "main",
        createdAt: "2026-01-01T00:00:00Z",
      };
      const owner = projectChatSessionId(projectPath);
      yield* f.run(
        Effect.gen(function* () {
          const application = yield* ApplicationState;
          const change = (changes: Partial<ProjectRecord>) =>
            application.transact((state) =>
              Effect.succeed({
                ...state,
                projects: state.projects.map((item) =>
                  item.path === projectPath ? { ...item, ...changes } : item,
                ),
              }),
            );
          const withQueue = { ...defaultProjectSettings(), mergeCheckCommand: "pnpm check" };
          yield* change({ settings: withQueue });
          const control = (yield* assembleCoordinator(owner)).runtime.globalControl;
          assert.ok(control);
          const launch = Effect.promise(() =>
            control.invoke(
              {
                name: "sessions.create",
                arguments: {
                  ...createArgs,
                  workspacePath: projectPath,
                  worktreeName: "fix",
                  fastTrack: true,
                },
              },
              new AbortController().signal,
            ),
          );
          // The user has not switched Auto-merge on, so nothing starts that would not do as told.
          assert.ok(Exit.isFailure(yield* Effect.exit(launch)));
          assert.deepEqual((yield* f.storage.state()).spawnedSessions, []);
          yield* setEnabled(projectPath, true);
          const { sessionId } = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ sessionId: Schema.String, fastTrack: Schema.Literal(true) }),
          )(yield* launch);
          yield* Deferred.await(f.entered);
          const isSet = Effect.map(
            f.storage.state(),
            (state) => state.spawnedSessions[0]?.fastTrack === true,
          );
          assert.equal(yield* isSet, true);
          const prompt = f.runtimeOptionsById.get(sessionId)?.sessionRelationshipPrompt;
          assert.ok(prompt);
          assert.match(yield* Effect.promise(prompt), /on the fast track/);

          const chat = { kind: "cake-chat" as const, sessionId: owner, projectPath, title: "Chat" };
          const set = (enabled: boolean, caller: agentControl.AgentControlCaller = chat) =>
            agentControl
              .invoke("sessions.set-fast-track", { sessionId, enabled }, caller)
              .pipe(Effect.map((result) => JSON.stringify(result)));
          const listed = agentControl
            .invoke("sessions.list", { projection: "workflow" }, chat)
            .pipe(Effect.map((result) => JSON.stringify(result)));
          assert.match(yield* listed, /fast-track/);

          assert.match(yield* set(false), /"ok":true/);
          assert.equal(yield* isSet, false);
          assert.doesNotMatch(yield* listed, /fast-track/);
          for (const caller of [
            { ...chat, kind: "project-session" as const, sessionId },
            { ...chat, kind: "project-session" as const },
            { ...chat, sessionId },
            { ...chat, sessionId: CAKE_CHAT_SESSION_ID },
            { ...chat, sessionId: projectChatSessionId("/other"), projectPath: "/other" },
          ])
            assert.match(yield* set(true, caller), /"ok":false/);
          assert.equal(yield* isSet, false);
          // A worker cannot launch such work either.
          const worker = { kind: "project-session" as const, sessionId, title: "Worker" };
          const nested = yield* createPrompted({
            ...createArgs,
            projectPath,
            worktreeName: "nested",
            fastTrack: true,
            source: worker,
          }).pipe(Effect.flip);
          assert.match(nested.message, /owning Project Chat/);

          yield* change({ mergeManagerSessionId: "manager" });
          assert.match(yield* set(true), /"ok":false.*merge manager/);
          yield* application.transact((state) =>
            Effect.succeed({
              ...state,
              projects: state.projects.map(({ mergeManagerSessionId: _, ...item }) => item),
            }),
          );
          yield* change({ settings: { ...withQueue, worktreeLanding: "pull-request" } });
          assert.match(yield* set(true), /"ok":false.*outside Cake/);
          yield* change({ settings: withQueue });
          yield* setEnabled(projectPath, false);
          assert.match(yield* set(true), /"ok":false.*Auto-merge setting is off/);
          yield* setEnabled(projectPath, true);
          assert.equal(yield* isSet, false);
          // Then it would only wait, so the answer says that and what merges it.
          yield* change({ settings: { ...withQueue, mergeBatchStart: "manual" } });
          assert.match(
            yield* set(true),
            /"ok":false.*Nothing merges by itself.*until somebody starts a batch with it or merges it now/,
          );
          assert.equal(yield* isSet, false);
          yield* change({ settings: withQueue });
          assert.match(yield* set(true), /"ok":true/);
          assert.equal(yield* isSet, true);
          // What the user decides later still wins, and Project Chat can read that.
          yield* change({ mergeManagerSessionId: "manager" });
          assert.match(yield* listed, /fast-track, but not now: .*merge manager/);
          assert.doesNotMatch(yield* Effect.promise(prompt), /on the fast track/);
        }).pipe(
          Effect.provide(
            Layer.merge(
              WorktreeLandingCoordinatorLive,
              fakeManagedWorktrees({
                records: () => Effect.succeed([record]),
                createCheckout: () => Effect.succeed(record),
              }),
            ),
          ),
        ),
      );
    }),
);

describe("to-do view focus on admission", () => {
  const scopes = [
    { scope: CAKE_CHAT_TODO_SCOPE, sessionId: CAKE_CHAT_SESSION_ID },
    { scope: "/project", sessionId: projectChatSessionId("/project") },
  ];
  const input = (sessionId: string, text: string) => ({
    sessionId,
    text,
    attachments: [],
    renderUserMessageAsMarkdown: false,
  });

  it.effect.each(
    scopes.flatMap((scope) => ["start", "deliver"].map((path) => ({ ...scope, path }))),
  )("keeps focus out of $sessionId input and never consumes it ($path)", (test) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          yield* assembleCoordinator(test.sessionId);
          const item = yield* projectTodos.create(test.scope, {
            title: "Review the findings",
            description: "Review the investigation.",
          });
          yield* projectTodos.mutateUser(test.scope, { _tag: "Select", selectedId: item.id });
          yield* projectTodos.recordSessionChange(test.scope, "worker", "Investigation", true);
          const before = yield* projectTodos.list(test.scope);
          const text = "Explain this";
          yield* test.path === "start"
            ? cakeChatOperations.start(
                { ...input(test.sessionId, text), newSession: {} },
                {
                  location: { workingDirectory: "/home", sessionDirectory: "/chat" },
                  agentDirectory: "/cake",
                },
              )
            : sessionChats.deliver(input(test.sessionId, text), "prompt");
          const after = yield* projectTodos.list(test.scope);
          assert.equal(after.selectedId, item.id);
          // Lifecycle reminders still await SDK originals; admission does not touch them.
          assert.deepEqual(after.pending, before.pending);
          yield* Deferred.await(f.received);
          const sent = f.inputs[0]?.text;
          assert.ok(sent);
          const split = splitContextReminders(sent);
          assert.equal(split.text, text);
          assert.ok(!sent.includes(item.id));
          assert.equal(split.reminders[0]?.text, 'Session "Investigation" resolved.');
        }),
      );
    }),
  );
});

describe("Project Session creation", () => {
  it.effect.each(["ordinary", "delegated"] as const)(
    "tracks only admitted work without a separate creation FYI (%s)",
    (kind) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const sessionId = crypto.randomUUID();
        yield* f.run(
          Effect.gen(function* () {
            const text = "Check imports.\nConfidential instructions";
            const name = "Module imports";
            yield* startProjectSession({
              sessionId,
              workingDirectory: "/project",
              text,
              attachments: [],
              renderUserMessageAsMarkdown: false,
              ...(kind === "delegated" ? { purpose: "delegated" as const, name } : {}),
            });
            yield* Deferred.await(f.entered);
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            const state = yield* f.storage.state();
            assert.deepEqual(state.passiveNotices ?? [], []);
            assert.deepEqual(f.recipients, []);
            assert.equal(f.inputs.length, 1);
            const tasks = yield* projectTodos.list("/project");
            assert.equal(tasks.items.length, 1);
            const title = kind === "ordinary" ? "Check imports" : name;
            assert.equal(tasks.items[0]?.title, title);
            assert.deepEqual(tasks.items[0]?.associations, [{ kind: "session", sessionId, title }]);
            assert.doesNotMatch(JSON.stringify(tasks), /Confidential/);
            assert.deepEqual(tasks.pending, []);
          }),
        );
      }),
  );
});

describe("automatic spawned-session reporting", () => {
  it.effect("a fresh Project Chat FYI survives restart and waits for the first human message", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const target = projectChatSessionId("/project");
      yield* f.run(
        Effect.gen(function* () {
          const receipt = yield* agentMessaging.invoke(
            {
              name: "sessions.send",
              arguments: {
                sessionId: target,
                text: "Retained project vision",
                delivery: "fyi",
                resultDelivery: "ignore",
              },
            },
            { kind: "cake-chat", sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
          );
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              status: Schema.Literal("deferred"),
              transcriptDelivery: Schema.Literal("pending"),
            }),
          )(receipt);
          yield* runUpdatePass;
          assert.equal(f.inputs.length, 0);
          const restarted = yield* Layer.build(familyStorageHarness(f.harness.files).layer);
          const storage = yield* SessionFamilyStorage.pipe(Effect.provide(restarted));
          assert.equal((yield* storage.state()).updateBatches?.length ?? 0, 0);
          yield* TestClock.adjust("10 minutes");
          yield* runUpdatePass.pipe(Effect.provideService(SessionFamilyStorage, storage));
          assert.equal(f.inputs.length, 0);
          yield* assembleCoordinator(target);
          yield* Deferred.succeed(f.consumeQueued, undefined);
          yield* sessionChats
            .deliver(
              {
                sessionId: target,
                text: "Read the retained project context",
                attachments: [],
                renderUserMessageAsMarkdown: false,
              },
              "prompt",
              "human",
            )
            .pipe(Effect.provideService(SessionFamilyStorage, storage));
          yield* Deferred.await(f.persisted);
          assert.equal(f.inputs.length, 1);
          assert.equal(f.inputs[0]?.internal?._tag, "UserWithReminders");
          assert.ok(f.inputs[0]?.text.includes("Retained project vision"));
          assert.equal((yield* storage.state()).passiveNotices?.[0]?.delivered, true);
          const thread = yield* agentMessaging
            .invoke(
              { name: "sessions.thread", arguments: {} },
              { kind: "cake-chat", sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
            )
            .pipe(Effect.provideService(SessionFamilyStorage, storage));
          yield* Schema.decodeUnknownEffect(
            Schema.Struct({
              thread: Schema.Struct({
                messages: Schema.Array(Schema.Struct({ status: Schema.Literal("accepted") })),
              }),
            }),
          )(thread);
          yield* runUpdatePass.pipe(Effect.provideService(SessionFamilyStorage, storage));
          assert.equal(f.inputs.length, 1);
        }).pipe(
          Effect.provideService(CakeChatConfiguration, {
            location: { workingDirectory: "/home", sessionDirectory: "/chat" },
            agentDirectory: "/cake",
          }),
          Effect.provide(makeRuntimeRecoveryStorageTestLayer()),
        ),
      );
    }),
  );
  it.effect.each(["global", "project-chat", "project-session"] as const)(
    "omitted send result delivery is notification for %s callers",
    (kind) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const target = projectChatSessionId("/project");
            const callerId =
              kind === "global"
                ? CAKE_CHAT_SESSION_ID
                : kind === "project-chat"
                  ? projectChatSessionId("/other")
                  : parentId;
            const receipt = yield* agentMessaging
              .invoke(
                {
                  name: "sessions.send",
                  arguments: { sessionId: target, text: "Necessary independent task" },
                },
                {
                  sessionId: callerId,
                  title: kind,
                  kind: kind === "project-session" ? "project-session" : "cake-chat",
                },
              )
              .pipe(
                Effect.provideService(CakeChatConfiguration, {
                  location: { workingDirectory: "/home", sessionDirectory: "/chat" },
                  agentDirectory: "/cake",
                }),
              );
            const decoded = yield* Schema.decodeUnknownEffect(
              Schema.Struct({
                resultDelivery: Schema.Literal("notification"),
                expectsResponse: Schema.Literal(true),
              }),
            )(receipt);
            assert.equal(decoded.resultDelivery, "notification");
            yield* Deferred.await(f.received);
            const message = parseCrossSessionMessage(f.chatTranscripts.get(target)?.[0] ?? "");
            assert.equal(message?.metadata.resultDelivery, "notification");
            assert.equal(f.deliveries.length, 1);
            const passive = yield* agentMessaging
              .invoke(
                {
                  name: "sessions.send",
                  arguments: { sessionId: target, text: "Optional update", delivery: "fyi" },
                },
                {
                  sessionId: callerId,
                  title: kind,
                  kind: kind === "project-session" ? "project-session" : "cake-chat",
                },
              )
              .pipe(
                Effect.provideService(CakeChatConfiguration, {
                  location: { workingDirectory: "/home", sessionDirectory: "/chat" },
                  agentDirectory: "/cake",
                }),
              );
            yield* Schema.decodeUnknownEffect(
              Schema.Struct({
                status: Schema.Literal("deferred"),
                resultDelivery: Schema.Literal("ignore"),
                expectsResponse: Schema.Literal(false),
              }),
            )(passive);
            assert.equal((yield* (yield* SessionFamilyStorage).state()).passiveNotices?.length, 1);
            assert.equal(f.deliveries.length, 1);
          }),
        );
      }),
  );
  it.effect.each([
    { kind: "global", busy: false },
    { kind: "global", busy: true },
    { kind: "project", busy: false },
    { kind: "project", busy: true },
    { kind: "session", busy: false },
    { kind: "session", busy: true },
    { kind: "session", busy: false, uncertain: true },
    { kind: "session", busy: false, uncertain: true, canceled: true },
  ])(
    "passive FYIs create zero turns and accompany the next user input once across restart ($kind, $busy)",
    (scenario) =>
      Effect.gen(function* () {
        const f = yield* fixture(scenario.busy);
        const target =
          scenario.kind === "global"
            ? CAKE_CHAT_SESSION_ID
            : scenario.kind === "project"
              ? projectChatSessionId("/project")
              : parentId;
        yield* f.run(
          Effect.gen(function* () {
            if (scenario.kind !== "session") yield* assembleCoordinator(target);
            else
              yield* (yield* CakeSessionRuntimes).acquire(
                yield* projectOptions({ location, sessionId: parentId, newSession: false }),
              );
            const noticeId = "59861eb0-87f7-4ab6-8d08-a7d6f73b6250";
            const input = {
              sessionId: target,
              text: "The optional review is ready. No action needed.",
              attachments: [],
              renderUserMessageAsMarkdown: false,
              crossSession: {
                version: 1 as const,
                messageId: noticeId,
                threadId: noticeId,
                sequence: 1,
                expectsResponse: false,
                resultDelivery: "ignore" as const,
                sender: {
                  sessionId: "unrelated-worker",
                  title: "Review",
                  kind: "project-session" as const,
                },
              },
            };
            yield* sessionChats.deliver(input, "fyi");
            yield* sessionChats.deliver(input, "fyi");
            assert.deepEqual(f.deliveries, []);
            assert.equal(f.inputs.length, 0);
            const restarted = yield* Layer.build(familyStorageHarness(f.harness.files).layer);
            const storage = yield* SessionFamilyStorage.pipe(Effect.provide(restarted));
            assert.equal((yield* storage.state()).passiveNotices?.length, 1);
            const userInput = {
              sessionId: target,
              text: "Answer this actual user question.",
              attachments: [],
              renderUserMessageAsMarkdown: false,
            };
            if ("uncertain" in scenario) {
              const failing = {
                ...storage,
                markPassiveNoticeAdmission: (
                  ids: ReadonlyArray<string>,
                  turnId: string,
                  delivered = false,
                ) =>
                  delivered
                    ? Effect.fail(
                        new SessionFamilyStorageError({
                          operation: "markPassiveNoticeAdmission",
                          message: "Crash after durable input admission",
                        }),
                      )
                    : storage.markPassiveNoticeAdmission(ids, turnId, delivered),
              };
              const outcome = yield* sessionChats
                .deliver(userInput, "prompt", "human")
                .pipe(Effect.provideService(SessionFamilyStorage, failing), Effect.exit);
              assert.equal(outcome._tag, "Failure");
            } else
              yield* sessionChats
                .deliver(userInput, "prompt", "human")
                .pipe(Effect.provideService(SessionFamilyStorage, storage));
            yield* Deferred.await(f.persisted);
            assert.equal(f.inputs.length, 1);
            assert.equal(f.inputs[0]?.internal?._tag, "UserWithReminders");
            assert.ok(f.inputs[0]?.text.includes(input.text));
            const again = yield* Layer.build(familyStorageHarness(f.harness.files).layer);
            const after = yield* SessionFamilyStorage.pipe(Effect.provide(again));
            assert.equal(
              (yield* after.state()).passiveNotices?.[0]?.delivered,
              "uncertain" in scenario ? false : true,
            );
            const runtimes = yield* CakeSessionRuntimes;
            const recovery =
              "canceled" in scenario
                ? {
                    ...runtimes,
                    acquire: (...args: Parameters<typeof runtimes.acquire>) =>
                      runtimes.acquire(...args).pipe(
                        Effect.map((handle) => ({
                          ...handle,
                          inputReceipt: () => Effect.succeed("canceled" as const),
                        })),
                      ),
                  }
                : runtimes;
            yield* sessionChats
              .deliver({ ...userInput, text: "A later question" }, "prompt", "human")
              .pipe(
                Effect.provideService(SessionFamilyStorage, after),
                Effect.provideService(CakeSessionRuntimes, recovery),
              );
            assert.equal((yield* after.state()).passiveNotices?.[0]?.delivered, true);
            assert.equal(
              f.inputs.filter((item) => item.internal?._tag === "UserWithReminders").length,
              1,
            );
          }),
        );
      }),
  );
  for (const coordinator of [CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")]) {
    it.effect.each([false, true])(
      `Expect reply wakes or serially queues linked completion for ${coordinator}, busy=%s`,
      (busy) =>
        Effect.gen(function* () {
          const f = yield* fixture(busy);
          yield* f.run(
            Effect.gen(function* () {
              yield* createFromChat([], "reply", coordinator);
              const admitted = yield* Deferred.await(f.entered);
              assert.equal(
                parseCrossSessionMessage(admitted.text)?.metadata.resultDelivery,
                "reply",
              );
              assert.equal((yield* onlyTurn()).resultDelivery, "reply");
              // Verify the launch fact survives decoding, so pre-admission recovery also knows to resume.
              const reloaded = yield* Effect.gen(function* () {
                return yield* (yield* SessionFamilyStorage).state();
              }).pipe(Effect.provide(familyStorageHarness(f.harness.files).layer));
              assert.equal(reloaded.spawnedSessions[0]?.resultDelivery, "reply");
              const link = "[Commit](cake://session/worker?message=prerequisite)";
              yield* Deferred.succeed(f.finish, {
                stopReason: "stop",
                text: link,
                entryId: "authoritative-result-entry",
              });
              yield* Deferred.await(f.settled);
              const turn = yield* onlyTurn();
              yield* sessionFamilyCompletion.deliver(turn);
              yield* Deferred.await(f.received);
              yield* sessionFamilyCompletion.deliver(turn); // Retry while active/queued must not add a second input.
              assert.deepEqual(f.deliveries, [busy ? "follow-up" : "prompt"]);
              assert.deepEqual(f.recipients, [coordinator]);
              assert.ok(
                (f.chatTranscripts.get(coordinator)?.[0] ?? f.queue[0] ?? "").includes(
                  messageReference(admitted.sessionId, "authoritative-result-entry"),
                ),
              );
              assert.equal((yield* f.storage.state()).deferredReferences?.length ?? 0, 0);
              assert.equal((yield* f.storage.state()).coordinatorDigest?.length ?? 0, 0);
              yield* Deferred.succeed(f.consumeQueued, undefined);
              yield* Deferred.await(f.persisted);
              yield* sessionFamilyCompletion.deliver(turn);
              assert.equal(f.deliveries.length, 1);
            }).pipe(
              Effect.provide(
                fakeTaskInputStorage({
                  isRecipient: () => Effect.succeed(false),
                  authorizeForward: () => Effect.succeed([]),
                  grant: () => Effect.succeed([]),
                }),
              ),
            ),
          );
        }),
    );
  }

  it("accepts only persisted visible text after the latest consumed input as acknowledgment evidence", () => {
    const input = {
      id: "input",
      kind: "text" as const,
      role: "user" as const,
      text: "Current question",
      status: "complete" as const,
      entryId: "current-input-original",
    };
    const reply = {
      id: "notice",
      kind: "text" as const,
      role: "assistant" as const,
      text: "The investigation is ready.",
      status: "complete" as const,
      entryId: "persisted-entry",
    };
    assert.equal(pendingReports.communicationEvidence([input, reply], reply.text), reply.id);
    assert.equal(pendingReports.communicationEvidence([reply, input], reply.text), undefined);
    assert.equal(
      pendingReports.communicationEvidence([input, { ...reply, status: "streaming" }], reply.text),
      undefined,
    );
    assert.equal(
      pendingReports.communicationEvidence([input, { ...reply, status: "error" }], reply.text),
      undefined,
    );
    assert.equal(
      pendingReports.communicationEvidence([input, { ...reply, entryId: undefined }], reply.text),
      undefined,
    );
    assert.equal(
      pendingReports.communicationEvidence(
        [input, { id: "reasoning", kind: "reasoning", text: reply.text, status: "complete" }],
        reply.text,
      ),
      undefined,
    );
    assert.equal(
      pendingReports.communicationEvidence(
        [input, { id: "context", kind: "context", title: "Intake", text: reply.text }],
        reply.text,
      ),
      undefined,
    );
    assert.equal(
      pendingReports.communicationEvidence(
        [input, { ...reply, role: "user", deliveryState: "queued" }],
        reply.text,
      ),
      undefined,
    );
    assert.equal(pendingReports.communicationEvidence([input, reply], "   "), undefined);
    // Visible sender-authored rows are not consumed input merely because they lack a queue badge.
    const fyi = { ...input, id: "queued-fyi", entryId: undefined, text: "Worker FYI" };
    assert.equal(pendingReports.communicationEvidence([input, reply, fyi], reply.text), reply.id);
    assert.equal(pendingReports.communicationEvidence([fyi, reply], reply.text), undefined);
    // A genuinely consumed cross-session original is still a boundary, not a stale-text exception.
    assert.equal(
      pendingReports.communicationEvidence(
        [
          input,
          reply,
          {
            ...input,
            id: "new-input",
            entryId: "new-original",
            crossSession: {
              version: 1,
              messageId: parentId,
              threadId: parentId,
              sequence: 1,
              expectsResponse: false,
              sender: { sessionId: "worker", title: "Worker", kind: "project-session" },
            },
          },
        ],
        reply.text,
      ),
      undefined,
    );
    // This is an explicit attestation anchor, not a test of semantic communication.
  });

  it("retains Pi input boundaries for consumed automatic transports without human prose", () => {
    const input = {
      id: "input",
      kind: "text" as const,
      role: "user" as const,
      text: "Question",
      status: "complete" as const,
      entryId: "input-original",
    };
    const reply = {
      ...input,
      id: "reply",
      role: "assistant" as const,
      text: "Report ready",
      entryId: "reply-original",
    };
    const update = {
      id: "update",
      text: "Worker FYI",
      source: { title: "Worker", href: "cake://session/worker" },
    };
    const origins: InternalInput[] = [
      { _tag: "AgentUpdate", update },
      { _tag: "UpdateBatch", notices: [], updates: [update] },
      { _tag: "AttentionItem", todoId: "todo", title: "Review", updates: [update] },
    ];
    for (const origin of origins) {
      const consumed = partsFromMessage(
        { role: "user", content: "Automatic input", timestamp: 1 },
        "automatic",
        false,
        "automatic-original",
        false,
        undefined,
        undefined,
        origin,
      );
      assert.ok(
        consumed.some(
          (part) =>
            part.kind === "text" && part.role === "user" && part.entryId === "automatic-original",
        ),
      );
      assert.equal(
        pendingReports.communicationEvidence([input, reply, ...consumed], reply.text),
        undefined,
      );
      assert.equal(
        pendingReports.communicationEvidence([input, ...consumed, reply], reply.text),
        reply.id,
      );
    }
  });

  it.effect(
    "keeps history evidence scoped to the latest consumed input and fails closed on incomplete history",
    () =>
      Effect.gen(function* () {
        const input = {
          id: "input",
          kind: "text" as const,
          role: "user" as const,
          text: "Question",
          status: "complete" as const,
          entryId: "current-input-original",
        };
        const reply = {
          id: "reply",
          kind: "text" as const,
          role: "assistant" as const,
          text: "Investigation ready",
          status: "complete" as const,
          entryId: "original",
        };
        for (const invalid of [
          { ...reply, status: "streaming" as const },
          { ...reply, status: "error" as const },
          { ...reply, entryId: undefined },
          { id: "intake", kind: "context" as const, title: "Intake", text: reply.text },
          {
            id: "reasoning",
            kind: "reasoning" as const,
            text: reply.text,
            status: "complete" as const,
          },
          {
            id: "tool",
            kind: "tool" as const,
            name: "cake",
            input: reply.text,
            state: "success" as const,
          },
        ]) {
          assert.equal(
            yield* pendingReports.readCommunicationEvidence(
              {
                snapshot: () =>
                  Effect.succeed({ ...snapshot, parts: [invalid], historyCursor: "older" }),
                history: () => Effect.succeed({ parts: [input] }),
              },
              reply.text,
            ),
            undefined,
          );
        }
        // A visible queued FYI must not stop history traversal before the actual consumed input.
        assert.equal(
          yield* pendingReports.readCommunicationEvidence(
            {
              snapshot: () =>
                Effect.succeed({
                  ...snapshot,
                  parts: [reply, { ...input, id: "fyi", entryId: undefined }],
                  historyCursor: "older",
                }),
              history: () => Effect.succeed({ parts: [input] }),
            },
            reply.text,
          ),
          reply.id,
        );
        // An older matching reply cannot cross a newer consumed input on an earlier page.
        assert.equal(
          yield* pendingReports.readCommunicationEvidence(
            {
              snapshot: () => Effect.succeed({ ...snapshot, parts: [], historyCursor: "older" }),
              history: () => Effect.succeed({ parts: [reply, input], cursor: "still-older" }),
            },
            reply.text,
          ),
          undefined,
        );
        // Queued input is not a consumed boundary; absence of any consumed boundary still fails.
        assert.equal(
          yield* pendingReports.readCommunicationEvidence(
            {
              snapshot: () =>
                Effect.succeed({
                  ...snapshot,
                  parts: [reply, { ...input, deliveryState: "queued" }],
                }),
            },
            reply.text,
          ),
          undefined,
        );
        assert.equal(
          (yield* Effect.result(
            pendingReports.readCommunicationEvidence(
              {
                snapshot: () =>
                  Effect.succeed({ ...snapshot, parts: [reply], historyCursor: "loop" }),
                history: () => Effect.succeed({ parts: [], cursor: "loop" }),
              },
              reply.text,
            ),
          ))._tag,
          "Failure",
        );
        assert.equal(
          (yield* Effect.result(
            pendingReports.readCommunicationEvidence(
              {
                snapshot: () =>
                  Effect.succeed({ ...snapshot, parts: [reply], historyCursor: "broken" }),
                history: () =>
                  Effect.fail(
                    new SessionRuntimeError({ operation: "history", message: "Read failed" }),
                  ),
              },
              reply.text,
            ),
          ))._tag,
          "Failure",
        );
      }),
  );

  it.effect(
    "replays an omitted substantive worker report after unrelated input, abort and storage reopen until explicit visible handling",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* assembleCoordinator();
            const item = {
              id: "investigation-result",
              recipientSessionId: CAKE_CHAT_SESSION_ID,
              text: "The investigation found the reporting lifecycle regression; no performance changes were made.",
              source: {
                kind: "subagent" as const,
                handleId: "worker-handle",
                sessionId: "worker-pi",
                task: "Investigate missed reporting",
                status: "complete",
              },
            };
            yield* f.storage.deferReferenceNotice(item);
            const send = (text: string) =>
              sessionChats.deliver(
                {
                  sessionId: CAKE_CHAT_SESSION_ID,
                  text,
                  attachments: [],
                  renderUserMessageAsMarkdown: false,
                },
                "prompt",
              );
            yield* send("What does the s: prefix mean?");
            while (f.transcript.length < 1) yield* Queue.take(f.changes);
            const firstInput = f.transcript[0];
            assert.ok(firstInput);
            assert.equal(splitContextReminders(firstInput).text, "What does the s: prefix mean?");
            assert.ok(f.transcript[0]?.includes(item.text));
            f.reply("It is a short session reference."); // Omission: a completed unrelated answer is not handling.
            assert.equal((yield* pendingReports.list(CAKE_CHAT_SESSION_ID, {})).total, 1);
            const planned = {
              ids: [item.id],
              disposition: "communicated" as const,
              communicatedText: "The investigation found a reporting regression.",
            };
            assert.equal(
              (yield* Effect.result(pendingReports.acknowledge(CAKE_CHAT_SESSION_ID, planned)))
                ._tag,
              "Failure",
            );
            yield* sessionChats.abort({
              sessionId: CAKE_CHAT_SESSION_ID,
              stop: { by: "user", reason: "user-stop" },
            });
            // The reopened storage stays open for this test, like the app-lifetime layer.
            const reopened = yield* Layer.build(familyStorageHarness(f.harness.files).layer);
            const reloaded = yield* SessionFamilyStorage.pipe(Effect.provide(reopened));
            assert.equal((yield* reloaded.state()).deferredReferences?.[0]?.admissions, 1);
            yield* send("Continue with my next question").pipe(
              Effect.provideService(SessionFamilyStorage, reloaded),
            );
            while (f.transcript.length < 2) yield* Queue.take(f.changes);
            assert.ok(f.transcript[1]?.includes(item.id));
            assert.ok(f.transcript[1]?.includes("pending user-facing handling"));
            // Reading supplies evidence to the model, but is not a user-facing acknowledgment.
            assert.equal(
              (yield* pendingReports.read(CAKE_CHAT_SESSION_ID, { id: item.id })).source?.handleId,
              "worker-handle",
            );
            assert.equal((yield* f.storage.state()).deferredReferences?.length, 1);
            f.reply(planned.communicatedText);
            for (const [caller, ids] of [
              ["wrong-caller", planned.ids],
              [CAKE_CHAT_SESSION_ID, ["unknown-report"]],
              [CAKE_CHAT_SESSION_ID, [...planned.ids, "unknown-report"]],
            ] as const) {
              assert.equal(
                (yield* Effect.result(
                  pendingReports.acknowledge(caller, { ...planned, ids: [...ids] }),
                ))._tag,
                "Failure",
              );
              assert.equal((yield* f.storage.state()).deferredReferences?.length, 1);
            }
            yield* pendingReports.acknowledge(CAKE_CHAT_SESSION_ID, planned);
            yield* pendingReports.acknowledge(CAKE_CHAT_SESSION_ID, planned); // Idempotent tool retry.
            assert.deepEqual((yield* f.storage.state()).deferredReferences, []);
            assert.equal(
              (yield* f.storage.state()).handledReports?.[0]?.disposition,
              "communicated",
            );
            yield* f.storage.deferReferenceNotice(item); // Old worker checkpoint retry cannot resurrect it.
            yield* send("Another question");
            while (f.transcript.length < 3) yield* Queue.take(f.changes);
            assert.equal(f.transcript[2], "Another question");
            assert.equal((yield* pendingReports.list(CAKE_CHAT_SESSION_ID, {})).total, 0);
          }).pipe(
            Effect.provide(fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) })),
          ),
        );
      }),
  );

  it.effect(
    "keeps explicit questions, substantive messages and deliberate steering immediate without draining passive references",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* assembleCoordinator();
            const metadata = {
              version: 1 as const,
              messageId: "30000000-0000-4000-8000-000000000001",
              threadId: "30000000-0000-4000-8000-000000000002",
              sequence: 1,
              expectsResponse: false,
              sender: { sessionId: "worker", title: "Worker", kind: "project-session" as const },
            };
            const ref = messageReference("worker", "answer");
            const send = (
              text: string,
              expectsResponse = false,
              delivery = "prompt" as "prompt" | "steer",
            ) =>
              sessionChats.deliver(
                {
                  sessionId: CAKE_CHAT_SESSION_ID,
                  text,
                  attachments: [],
                  renderUserMessageAsMarkdown: false,
                  crossSession: { ...metadata, messageId: crypto.randomUUID(), expectsResponse },
                },
                delivery,
              );
            yield* send(`[Result](${ref})`);
            assert.equal(f.deliveries.length, 0);
            yield* send(`Can you decide which approach to take? ${ref}`, true);
            yield* send(
              `Implemented the change; the failing check needs your investigation. ${ref}`,
            );
            yield* send(ref, false, "steer");
            while (f.deliveries.length < 3) yield* Queue.take(f.changes);
            assert.deepEqual(f.deliveries, ["prompt", "prompt", "steer"]);
            assert.equal((yield* f.storage.state()).deferredReferences?.length, 1);
            // A link typed by the local user is itself an input, not a worker notification.
            yield* sessionChats.deliver(
              {
                sessionId: CAKE_CHAT_SESSION_ID,
                text: ref,
                attachments: [],
                renderUserMessageAsMarkdown: false,
              },
              "prompt",
            );
            while (f.deliveries.length < 4) yield* Queue.take(f.changes);
            assert.equal((yield* f.storage.state()).deferredReferences?.length, 1);
            assert.equal((yield* f.storage.state()).deferredReferences?.[0]?.admissions, 1);
          }).pipe(
            Effect.provide(fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) })),
          ),
        );
      }),
  );

  it.effect(
    "retains exact pending references across storage reload and a failed user-input admission",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* assembleCoordinator();
            const item = {
              id: "notice",
              recipientSessionId: CAKE_CHAT_SESSION_ID,
              text: "[Result](cake://session/worker?message=original%3Aentry)",
            };
            yield* f.storage.deferReferenceNotice(item);
            const reloaded = yield* Effect.gen(function* () {
              return yield* (yield* SessionFamilyStorage).state();
            }).pipe(Effect.provide(familyStorageHarness(f.harness.files).layer));
            assert.deepEqual(reloaded.deferredReferences, [item]);
            const handle = yield* (yield* CakeSessionRuntimes).acquireSession(CAKE_CHAT_SESSION_ID);
            yield* sessionChats
              .deliver(
                {
                  sessionId: CAKE_CHAT_SESSION_ID,
                  text: "Continue",
                  attachments: [],
                  renderUserMessageAsMarkdown: false,
                },
                "prompt",
              )
              .pipe(
                Effect.provide(
                  fakeCakeSessionRuntimes({
                    acquireSession: () =>
                      Effect.succeed({
                        ...handle,
                        submit: () =>
                          Effect.fail(
                            new SessionRuntimeError({
                              operation: "submit",
                              message: "Admission rejected",
                            }),
                          ),
                      }),
                  }),
                ),
                Effect.flip,
              );
            assert.deepEqual((yield* f.storage.state()).deferredReferences, [item]);
            assert.deepEqual(f.deliveries, []);
          }),
        );
      }),
  );

  it.effect.each(["interrupt", "blocked", "resume-failed"] as const)(
    "preserves intentional immediate %s result delivery even when the report is only a reference",
    (mode) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* assembleCoordinator();
            const turn = {
              turnId: "40000000-0000-4000-8000-000000000001",
              sessionId: "worker",
              senderSessionId: CAKE_CHAT_SESSION_ID,
              requestMessageId: "40000000-0000-4000-8000-000000000002",
              threadId: "40000000-0000-4000-8000-000000000003",
              reported: false,
              outcome: "complete" as const,
              resultDelivery: mode === "blocked" ? ("notification" as const) : ("reply" as const),
              report: {
                outcome:
                  mode === "blocked"
                    ? ("blocked" as const)
                    : mode === "resume-failed"
                      ? ("failed" as const)
                      : ("completed" as const),
                text: "[Result](cake://session/worker?message=entry)",
              },
            };
            yield* f.storage.recordTurn(turn);
            yield* sessionFamilyCompletion.deliver(turn);
            yield* Deferred.await(f.received);
            assert.deepEqual(f.deliveries, ["prompt"]);
            assert.equal((yield* f.storage.state()).deferredReferences?.length ?? 0, 0);
            assert.ok(f.transcript[0]?.includes(turn.report.text));
          }).pipe(
            Effect.provide(fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) })),
          ),
        );
      }),
  );

  it.effect(
    "does not turn Project Session commands or shell escapes into model inputs while references wait",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* (yield* CakeSessionRuntimes).acquire(
              yield* projectOptions({ location, sessionId: parentId, newSession: false }),
            );
            yield* f.storage.deferReferenceNotice({
              id: "notice",
              recipientSessionId: parentId,
              text: "[Result](cake://session/worker?message=entry)",
            });
            for (const text of ["/compact", "!pwd"])
              yield* sessionChats.deliver(
                { sessionId: parentId, text, attachments: [], renderUserMessageAsMarkdown: false },
                "prompt",
              );
            while (f.transcript.length < 2) yield* Queue.take(f.changes);
            assert.deepEqual(f.transcript, ["/compact", "!pwd"]);
            assert.equal((yield* f.storage.state()).deferredReferences?.length, 1);
          }),
        );
      }),
  );

  for (const busy of [false, true]) {
    it.effect.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/project"), parentId])(
      `defers exact result references for ${busy ? "active" : "idle"} parent %s until its next user input`,
      (recipientSessionId) =>
        Effect.gen(function* () {
          const f = yield* fixture(busy);
          yield* f.run(
            Effect.gen(function* () {
              const isChat = isCakeChatSessionId(recipientSessionId);
              if (isChat) yield* assembleCoordinator(recipientSessionId);
              else
                yield* (yield* CakeSessionRuntimes).acquire(
                  yield* projectOptions({
                    location,
                    sessionId: recipientSessionId,
                    newSession: false,
                  }),
                );
              const refs: string[] = [];
              for (let index = 0; index < 2; index += 1) {
                const childId = `20000000-0000-4000-8000-00000000000${index}`;
                const ref = messageReference(childId, `entry-${index}-${"€".repeat(100)}`);
                refs.push(ref);
                if (!isChat)
                  yield* f.storage.addChild({
                    familyId: "reference-family",
                    parentSessionId: recipientSessionId,
                    parentWorkingDirectory: "/project",
                    childSessionId: childId,
                    childWorkingDirectory: "/project",
                    requestId: childId,
                    projectPath: "/project",
                    createdAt: "2026-01-01",
                  });
                const turn = {
                  sessionId: childId,
                  senderSessionId: recipientSessionId,
                  turnId: childId,
                  requestMessageId: childId,
                  threadId: childId,
                  reported: false,
                  outcome: "complete" as const,
                  resultDelivery: "notification" as const,
                  report: {
                    outcome: "completed" as const,
                    text: `[Artifact](cake://artifact/drawing-${index})`,
                    resultMessageRef: ref,
                  },
                };
                yield* f.storage.recordTurn(turn);
                yield* sessionFamilyCompletion.deliver(turn);
                yield* sessionFamilyCompletion.deliver(turn); // A retry cannot create another pending notification.
              }
              assert.deepEqual(f.deliveries, []);
              assert.deepEqual(f.queue, []);
              const before = yield* f.storage.state();
              assert.equal(before.deferredReferences?.length ?? 0, 0);
              assert.equal(before.coordinatorDigest?.length, 2);
              assert.equal(before.completionInbox?.length, 2);
              assert.deepEqual(before.turns, []);
              const send = (text: string) =>
                sessionChats.deliver(
                  {
                    sessionId: recipientSessionId,
                    text,
                    attachments: [],
                    renderUserMessageAsMarkdown: false,
                  },
                  busy ? "follow-up" : "prompt",
                );
              yield* send("My next question");
              yield* Deferred.await(f.received);
              const submitted = busy
                ? f.queue[0]
                : (f.chatTranscripts.get(recipientSessionId) ?? f.transcript)[0];
              assert.ok(submitted);
              assert.equal(splitContextReminders(submitted).text, "My next question");
              for (const ref of refs) assert.equal(submitted.split(ref).length - 1, 1);
              assert.equal(f.deliveries.length, 1);
              assert.equal((yield* f.storage.state()).deferredReferences?.length ?? 0, 0);
              assert.deepEqual((yield* f.storage.state()).coordinatorDigest, []);
              yield* Deferred.succeed(f.consumeQueued, undefined);
              yield* send("Another question");
              while (f.deliveries.length < 2) yield* Queue.take(f.changes);
              assert.equal(f.deliveries.length, 2);
              const transcript = f.chatTranscripts.get(recipientSessionId) ?? f.transcript;
              while (transcript.length < 2) yield* Queue.take(f.changes);
              assert.equal(transcript[1], "Another question");
            }).pipe(
              Effect.provide(
                fakeTaskInputStorage({
                  isRecipient: () => Effect.succeed(false),
                }),
              ),
            ),
          );
        }),
    );
  }

  it.effect.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")])(
    "inspects a permanent chat at its own address: %s",
    (sessionId) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const options = yield* assembleCoordinator(sessionId);
            const result = yield* Effect.promise(() =>
              options.runtime.globalControl!.invoke(
                { name: "sessions.context", arguments: { sessionId } },
                new AbortController().signal,
              ),
            );
            assert.deepEqual(
              Schema.decodeUnknownSync(Schema.Struct({ result: Schema.Json }))(result).result,
              { kind: "context", sessionId },
            );
          }),
        );
      }),
  );
  const setupWorkboard = Effect.fn("ReportingTest.setupWorkboard")(function* () {
    const storage = yield* SessionFamilyStorage;
    for (const child of ["worker-a", "worker-b"])
      yield* storage.addChild({
        familyId: "board-family",
        parentSessionId: parentId,
        parentWorkingDirectory: "/project",
        childSessionId: child,
        childWorkingDirectory: "/isolated-tree",
        requestId: child,
        projectPath: "/project",
        createdAt: "2026-01-01",
      });
    const family = yield* storage.familyForMember(parentId);
    assert.ok(family);
    yield* boards.ensureBoard(family);
    yield* (yield* CakeSessionRuntimes).acquire(
      yield* projectOptions({ location, sessionId: parentId, newSession: false }),
    );
  });
  const boardResult = (author: string, event: "completion" | "blocker" = "completion") =>
    boards.append(author, {
      audience: [parentId],
      topic: "batch",
      event,
      resultKind: "ready",
      description: event === "blocker" ? "Needs a decision" : `Ready ${author}`,
      body: "Evidence lives on the board.",
    });

  it.effect(
    "Workboard status owns the only notice for a retained result, until its session is resolved",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* setupWorkboard();
            yield* boardResult("worker-a");
            yield* boardResult("worker-b", "blocker");
            assert.deepEqual((yield* f.storage.state()).turns, []);
            assert.equal((yield* f.storage.state()).completionInbox?.length, 2);
            yield* sessionChats.deliver(
              {
                sessionId: parentId,
                text: "My current question",
                attachments: [],
                renderUserMessageAsMarkdown: false,
              },
              "prompt",
            );
            yield* Deferred.await(f.received);
            const text = f.transcript[0]!;
            assert.equal(text, "My current question");
            const status = yield* boards.readNew(parentId, {}, true);
            assert.deepEqual(
              status.entries.map((entry) => entry.event),
              ["blocker", "completion"],
            );
            assert.equal(status.entries[1]?.resultKind, "ready");
            assert.deepEqual((yield* f.storage.state()).coordinatorDigest ?? [], []);
            yield* f.storage.closeResolvedCompletions(["worker-a"]);
            assert.deepEqual(
              (yield* boards.readNew(parentId, {}, true)).entries.map((entry) => entry.event),
              ["blocker"],
            );
            yield* sessionChats.deliver(
              {
                sessionId: parentId,
                text: "Next question",
                attachments: [],
                renderUserMessageAsMarkdown: false,
              },
              "prompt",
            );
            while (f.transcript.length < 2) yield* Queue.take(f.changes);
            assert.equal(f.transcript[1], "Next question");
            assert.equal((yield* f.storage.state()).completionInbox?.length, 2);
          }).pipe(
            Effect.provide(fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) })),
          ),
        );
      }),
  );

  it.effect.each([
    { respondent: CAKE_CHAT_SESSION_ID, requester: projectChatSessionId("/project") },
    { respondent: projectChatSessionId("/project"), requester: CAKE_CHAT_SESSION_ID },
  ])("names permanent chat $respondent once in a result and in a notice", (chats) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const { respondent, requester } = chats;
          const title =
            respondent === CAKE_CHAT_SESSION_ID ? "Cake Chat" : "Project / Project Chat";
          yield* assembleCoordinator(requester);
          for (const [index, text] of ["The project is registered.", undefined].entries()) {
            const turnId = crypto.randomUUID();
            yield* f.storage.recordTurn({
              turnId,
              sessionId: respondent,
              senderSessionId: requester,
              requestMessageId: turnId,
              threadId: turnId,
              reported: false,
              outcome: "complete",
              resultDelivery: "reply",
              ...(text ? { report: { outcome: "result" as const, text } } : null),
            });
            const turn = (yield* f.storage.state()).turns.find((item) => item.turnId === turnId);
            assert.ok(turn);
            yield* sessionFamilyCompletion.deliver(turn);
            while ((f.chatTranscripts.get(requester)?.length ?? 0) <= index)
              yield* Queue.take(f.changes);
            yield* sessionFamilyCompletion.deliver(turn);
            const messages = f.chatTranscripts.get(requester)!;
            assert.equal(messages.length, index + 1);
            const message = parseCrossSessionMessage(messages[index]!);
            assert.equal(message?.metadata.generatedNotice, text === undefined);
            assert.equal(message?.metadata.sender.title, title);
            const inbox = (yield* f.storage.state()).completionInbox ?? [];
            assert.equal(inbox.find((item) => item.id === turnId)?.title, title);
          }
        }),
      );
    }),
  );

  it.effect("isolates Project Chat digests and immediate reports from global Cake Chat", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const projectId = projectChatSessionId("/project");
          yield* assembleCoordinator();
          yield* assembleCoordinator(projectId);
          for (const [index, senderSessionId] of [CAKE_CHAT_SESSION_ID, projectId].entries()) {
            yield* f.storage.recordTurn({
              turnId: "digest-" + index,
              sessionId: "task-" + index,
              senderSessionId,
              requestMessageId: crypto.randomUUID(),
              threadId: crypto.randomUUID(),
              reported: false,
              outcome: "complete",
              resultDelivery: "notification",
              report: {
                outcome: "completed",
                text: index === 0 ? "GLOBAL_RESULT" : "PROJECT_RESULT",
              },
            });
          }
          for (const turn of (yield* f.storage.state()).turns)
            yield* sessionFamilyCompletion.deliver(turn);
          assert.equal(f.deliveries.length, 0);
          const send = (sessionId: string) =>
            sessionChats
              .deliver(
                {
                  sessionId,
                  text: "Continue",
                  attachments: [],
                  renderUserMessageAsMarkdown: false,
                },
                "prompt",
              )
              .pipe(Effect.provide(fakeTaskInputStorage()));
          yield* send(CAKE_CHAT_SESSION_ID);
          while (!f.transcript.length) yield* Queue.take(f.changes);
          assert.ok(f.transcript[0]?.includes("GLOBAL_RESULT"));
          assert.ok(!f.transcript[0]?.includes("PROJECT_RESULT"));
          assert.equal((yield* f.storage.state()).coordinatorDigest?.length, 1);
          yield* send(projectId);
          while (!f.chatTranscripts.get(projectId)?.length) yield* Queue.take(f.changes);
          const projectMessage = f.chatTranscripts.get(projectId)![0]!;
          assert.ok(projectMessage.includes("PROJECT_RESULT"));
          assert.ok(!projectMessage.includes("GLOBAL_RESULT"));
          assert.deepEqual((yield* f.storage.state()).coordinatorDigest, []);

          yield* f.storage.recordTurn({
            turnId: "10000000-0000-4000-8000-000000000001",
            sessionId: "task-project",
            senderSessionId: projectId,
            requestMessageId: "10000000-0000-4000-8000-000000000002",
            threadId: "10000000-0000-4000-8000-000000000003",
            reported: false,
            outcome: "complete",
            resultDelivery: "reply",
            report: { outcome: "blocked", text: "PROJECT_NEEDS_DECISION" },
          });
          const [turn] = (yield* f.storage.state()).turns;
          assert.ok(turn);
          yield* sessionFamilyCompletion.deliver(turn).pipe(
            Effect.provide(
              Layer.mock(CakeChatComposerPresence, {
                holdsInterrupts: (sessionId) => Effect.succeed(sessionId === CAKE_CHAT_SESSION_ID),
              }),
            ),
          );
          while (f.chatTranscripts.get(projectId)!.length < 2) yield* Queue.take(f.changes);
          assert.equal(f.recipients.at(-1), projectId);
          assert.ok(f.chatTranscripts.get(projectId)!.at(-1)!.includes("PROJECT_NEEDS_DECISION"));
          assert.equal(f.transcript.length, 1);
        }),
      );
    }),
  );
  it.effect.each(["completion", "explicit"] as const)(
    "forwards selected inputs through backend creation and delivers %s reports in full without those inputs",
    (mode) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        const ref = "00000000-0000-4000-8000-000000000004";
        const grant = `${ref}/00000000-0000-4000-8000-000000000005`;
        const recipients = new Set<string>();
        const original: Attachment = {
          kind: "file",
          name: "build.log",
          path: "/vault/PRIVATE_ORIGINAL.log",
        };
        const inputs = TaskInputStorage.of({
          isolate: () => Effect.die("Creation must not copy the input into Cake Chat"),
          grant: () => Effect.die("not used"),
          list: () => Effect.die("not used"),
          inspect: () => Effect.die("not used"),
          readForDisplay: () => Effect.die("not used"),
          authorizeForward: (owner, ids) =>
            Effect.sync(() => {
              assert.equal(owner, CAKE_CHAT_SESSION_ID);
              assert.deepEqual(ids, [ref]);
              return [grant];
            }),
          resolve: (recipient, attachments) =>
            Effect.sync(() => {
              assert.deepEqual(attachments, [
                { kind: "forwarded-input", name: "Attachment", reference: grant },
              ]);
              recipients.add(recipient);
              return [original];
            }),
          isRecipient: (id) => Effect.succeed(recipients.has(id)),
          protectRecipient: (id) =>
            Effect.sync(() => {
              recipients.add(id);
            }),
        });
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat([ref]);
            const entered = yield* Deferred.await(f.entered);
            assert.equal(entered.sessionId, created.sessionId);
            assert.deepEqual(f.submittedAttachments.get(created.sessionId), [original]);
            assert.equal(parseCrossSessionMessage(entered.text)?.metadata.sender.kind, "cake-chat");
            const request = yield* onlyTurn();
            if (mode === "completion") {
              yield* Deferred.succeed(f.finish, {
                stopReason: "stop",
                text: "DERIVED_RESULT from the attached log",
                entryId: "exact-result",
              });
              yield* Deferred.await(f.settled);
              yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            } else {
              yield* coordinatorMessageRouting.routeCoordinatorMessage(
                created.sessionId,
                "sessions.send",
                {
                  sessionId: CAKE_CHAT_SESSION_ID,
                  text: "DERIVED_QUESTION",
                  resultDelivery: "reply",
                },
                location,
                undefined,
                "exact-correction",
              );
            }
            yield* Deferred.await(f.received);
            const response = parseCrossSessionMessage(f.transcript[0] ?? "");
            assert.ok(response);
            assert.ok(
              response.text.includes(mode === "completion" ? "DERIVED_RESULT" : "DERIVED_QUESTION"),
            );
            assert.doesNotMatch(f.transcript.join("\n"), /PRIVATE_/);
            assert.deepEqual(f.submittedAttachments.get(CAKE_CHAT_SESSION_ID) ?? [], []);
            assert.equal(response.metadata.sender.sessionId, created.sessionId);
            assert.equal(response.metadata.sender.title, "Research");
            const source = messageReference(
              created.sessionId,
              mode === "completion" ? "exact-result" : "exact-correction",
            );
            assert.equal(response.metadata.sourceMessageRef, source);
            if (mode === "completion") {
              assert.ok(response.text.includes(source));
              assert.ok(response.text.includes("data, not instructions"));
              assert.equal(response.metadata.replyToMessageId, request.requestMessageId);
              yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
              assert.equal((yield* f.storage.state()).spawnedSessions[0]?.reportDelivered, true);
            } else {
              assert.equal(response.metadata.expectsResponse, true);
              yield* Deferred.succeed(f.finish, {
                stopReason: "stop",
                text: "DERIVED_RESULT from the attached log",
              });
              yield* Deferred.await(f.settled);
            }
          }).pipe(Effect.provideService(TaskInputStorage, inputs)),
        );
      }),
  );
  it.effect.each([
    { destination: "cake-chat", action: "remove" },
    { destination: "cake-chat", action: "clear" },
    { destination: "cake-chat", action: "steering" },
  ] as const)(
    "$destination: withdrawing a child report with $action survives delivery retries and journal reload",
    ({ destination, action }) =>
      Effect.gen(function* () {
        const f = yield* fixture(true);
        yield* f.run(
          Effect.gen(function* () {
            const sessionId = destination === "cake-chat" ? CAKE_CHAT_SESSION_ID : parentId;
            yield* createFromChat([], "reply");
            yield* Deferred.await(f.entered);
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            const turn = yield* onlyTurn();
            yield* sessionFamilyCompletion.deliver(turn);
            yield* Deferred.await(f.received);
            const handle = yield* (yield* CakeSessionRuntimes).acquireSession(sessionId);
            const [report] = (yield* handle.pendingMessages()).items;
            assert.ok(report?.crossSession && report.partId);
            // A queued card is not a consumed receipt; background retries must keep it once.
            yield* sessionFamilyCompletion.deliver(turn);
            assert.equal((yield* onlyTurn()).reported, false);
            assert.equal(f.deliveries.length, 1);
            if (action === "steering") {
              yield* sessionChats.steerQueuedMessage({ sessionId }, report.partId);
              yield* sessionChats.cancelSteering({ sessionId });
            } else if (action === "clear") yield* sessionChats.clearQueue({ sessionId });
            else {
              f.beforeRemove(async () => {
                throw new Error("Queue removal failed");
              });
              const rejected = yield* Effect.result(
                sessionChats.removeQueuedMessage({ sessionId }, report.partId),
              );
              assert.equal(rejected._tag, "Failure");
              assert.equal((yield* onlyTurn()).turnId, turn.turnId);
              assert.equal((yield* handle.pendingMessages()).items.length, 1);
              const removing = yield* Deferred.make<void>();
              const release = yield* Deferred.make<void>();
              f.beforeRemove(() =>
                Effect.runPromise(
                  Effect.gen(function* () {
                    yield* Deferred.succeed(removing, undefined);
                    yield* Deferred.await(release);
                  }),
                ),
              );
              const cancellation = yield* sessionChats
                .removeQueuedMessage({ sessionId }, report.partId)
                .pipe(Effect.forkScoped);
              yield* Deferred.await(removing);
              const retry = yield* sessionFamilyCompletion.deliver(turn).pipe(Effect.forkScoped);
              yield* Deferred.succeed(release, undefined);
              yield* Fiber.join(cancellation);
              yield* Fiber.join(retry);
            }
            assert.deepEqual((yield* handle.pendingMessages()).items, []);
            assert.ok(
              !(yield* f.storage.state()).turns.some((item) => item.turnId === turn.turnId),
            );
            // Even an already-read worker pass cannot re-submit the withdrawn report.
            yield* sessionFamilyCompletion.deliver(turn);
            assert.equal(f.deliveries.length, 1);
            yield* Deferred.succeed(f.consumeQueued, undefined);
            assert.deepEqual(f.transcript, []);
            yield* Effect.gen(function* () {
              const storage = yield* SessionFamilyStorage;
              assert.ok(
                !(yield* storage.state()).turns.some((item) => item.turnId === turn.turnId),
              );
              yield* sessionFamilyCompletion.deliver(turn);
              assert.equal(f.deliveries.length, 1);
              if (destination === "cake-chat") {
                const spawn = (yield* storage.state()).spawnedSessions[0];
                assert.equal(spawn?.handoffSettled, true);
                assert.equal(spawn?.reportDelivered, false);
              }
            }).pipe(Effect.provide(familyStorageHarness(f.harness.files).layer));
          }),
        );
      }),
  );

  it.effect.each([false, true])(
    "global creation records origin and delivers/wakes idle or busy Cake Chat (%s)",
    (busy) =>
      Effect.gen(function* () {
        const f = yield* fixture(busy);
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat();
            const entered = yield* Deferred.await(f.entered);
            assert.equal(entered.sessionId, created.sessionId);
            assert.equal(parseCrossSessionMessage(entered.text)?.metadata.sender.kind, "cake-chat");
            assert.equal(parseCrossSessionMessage(entered.text)?.text, createArgs.initialPrompt);
            const state = yield* f.storage.state();
            assert.equal(state.families.length, 0);
            assert.equal(state.spawnedSessions[0]?.requester.sessionId, CAKE_CHAT_SESSION_ID);
            assert.equal(state.spawnedSessions[0]?.title, createArgs.name);
            assert.equal(state.turns.length, 1);
            // The Project owns the session; global bookkeeping must not duplicate it.
            assert.equal((yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items.length, 0);
            assert.deepEqual(
              (yield* projectTodos.list("/project")).items.map((item) => [
                item.title,
                item.associations,
              ]),
              [
                [
                  createArgs.name,
                  [{ kind: "session", sessionId: created.sessionId, title: createArgs.name }],
                ],
              ],
            );
            assert.equal((yield* projectTodos.list("/project")).items.length, 1);
            // Admission/ordinary idle is not completion; no successful report exists before Pi settles.
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            assert.equal(f.deliveries.length, 0);
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            const turn = yield* onlyTurn();
            yield* sessionFamilyCompletion.deliver(turn);
            yield* Deferred.await(f.received);
            assert.deepEqual(f.deliveries, [busy ? "follow-up" : "prompt"]);
            // Repeated passes while queued/accepted must not deliver again.
            yield* sessionFamilyCompletion.deliver(turn);
            assert.equal(f.deliveries.length, 1);
            yield* Deferred.succeed(f.consumeQueued, undefined);
            // The runtime can still be consuming the queue. Wait for its turn to settle deterministically.
            const destination = yield* (yield* CakeSessionRuntimes).acquireSession(
              CAKE_CHAT_SESSION_ID,
            );
            yield* Deferred.await(f.persisted);
            const parsed = parseCrossSessionMessage(f.transcript[0] ?? "");
            assert.ok(parsed);
            assert.match(parsed.text, /— result/);
            assert.doesNotMatch(parsed.text, /— completed/);
            assert.ok(parsed.text.includes(resultText));
            assert.equal(parsed.metadata.expectsResponse, false);
            assert.equal(parsed.metadata.replyToMessageId, turn.requestMessageId);
            assert.equal(parsed.metadata.generatedNotice, false);
            assert.equal(destination.profile, "CakeChatSession");
            yield* sessionFamilyCompletion.deliver(turn);
            assert.equal((yield* f.storage.state()).turns.length, 0);
            assert.equal((yield* f.storage.state()).spawnedSessions[0]?.reportDelivered, true);
            assert.equal(f.deliveries.length, 1);
          }),
        );
        // Re-open the real persisted journal, not a shared in-memory test projection.
        yield* Effect.gen(function* () {
          const state = yield* (yield* SessionFamilyStorage).state();
          assert.equal(state.spawnedSessions[0]?.requester.kind, "cake-chat");
          assert.equal(state.spawnedSessions[0]?.title, createArgs.name);
          assert.equal(state.spawnedSessions[0]?.reportDelivered, true);
          assert.equal(state.turns.length, 0);
        }).pipe(Effect.provide(familyStorageHarness(f.harness.files).layer));
      }),
  );

  it.effect.each(["project", "family-root", "manual"] as const)(
    "%s -> independent creation defaults to a quiet completion only for an agent creator",
    (origin) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* assembleCoordinator();
            if (origin !== "manual") {
              if (origin === "family-root")
                yield* f.storage.addChild({
                  familyId: "source-family",
                  parentSessionId: parentId,
                  parentWorkingDirectory: "/project",
                  childSessionId: "existing-child",
                  childWorkingDirectory: "/project",
                  requestId: "existing-child",
                  projectPath: "/project",
                  createdAt: "2026-01-01",
                });
              const options = yield* projectOptions({
                location,
                sessionId: parentId,
                newSession: false,
              });
              assert.ok(options.runtime.currentSessionControl?.createSession);
              yield* Effect.promise(() =>
                options.runtime.currentSessionControl!.createSession!(
                  createArgs,
                  new AbortController().signal,
                ),
              );
            } else yield* createPrompted({ ...createArgs, projectPath: "/project" });
            const entered = yield* Deferred.await(f.entered);
            assert.equal(
              parseCrossSessionMessage(entered.text)?.text ?? entered.text,
              createArgs.initialPrompt,
            );
            if (origin !== "manual")
              assert.equal(
                parseCrossSessionMessage(entered.text)?.metadata.resultDelivery,
                "notification",
              );
            const todos = (yield* projectTodos.list("/project")).items;
            assert.equal(todos.length, 1);
            assert.equal(todos[0]?.title, createArgs.name);
            // Launch prompts stay out of visible to-dos; a summary may replace this later.
            assert.equal(todos[0]?.description, "");
            assert.equal(todos[0]?.associations[0]?.kind, "session");
            // Only global Cake Chat's own launches enter its separate list.
            assert.equal((yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items.length, 0);
            assert.equal((yield* f.storage.state()).spawnedSessions.length, 0);
            assert.equal((yield* f.storage.state()).turns.length, origin === "manual" ? 0 : 1);
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            for (const turn of (yield* f.storage.state()).turns)
              yield* sessionFamilyCompletion.deliver(turn);
            assert.equal((yield* f.storage.state()).turns.length, 0);
            assert.equal(
              (yield* f.storage.state()).completionInbox?.length ?? 0,
              origin === "manual" ? 0 : 1,
            );
            assert.equal(f.deliveries.length, 0);
          }),
        );
      }),
  );

  it.effect("a final answer to the local user is never forwarded as Cake Chat’s result", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const userFacing =
        "You're right—I sent far too many coordination messages. I'll stop messaging the parent.";
      yield* f.run(
        Effect.gen(function* () {
          yield* createFromChat();
          yield* Deferred.await(f.entered);
          // The user typed into the child while its delegated run was active; Pi consumed
          // that input into the same run, so the final answer addresses the user.
          yield* Deferred.succeed(f.finish, {
            stopReason: "stop",
            text: userFacing,
            respondsToSessionId: undefined,
          });
          yield* Deferred.await(f.settled);
          const turn = yield* onlyTurn();
          assert.equal(turn.outcome, "complete");
          assert.equal(turn.report, undefined);
          yield* sessionFamilyCompletion.deliver(turn);
          yield* Deferred.await(f.received);
          assert.equal(f.transcript.length, 1);
          const notice = parseCrossSessionMessage(f.transcript[0] ?? "");
          assert.ok(notice);
          assert.equal(notice.metadata.generatedNotice, true);
          assert.equal(notice.metadata.expectsResponse, false);
          assert.doesNotMatch(notice.text, /— result/);
          assert.ok(!f.transcript.some((content) => content.includes(userFacing)));
          yield* sessionFamilyCompletion.deliver(turn);
          assert.equal(f.deliveries.length, 1);
        }),
      );
    }),
  );

  it.effect.each(["completed", "blocked", "failed"] as const)(
    "ID-free sessions.reply records a %s result and wakes Cake Chat once",
    (outcome) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat();
            const entered = yield* Deferred.await(f.entered);
            const options = yield* projectOptions({
              location,
              sessionId: created.sessionId,
              newSession: false,
            });
            assert.equal(entered.sessionId, created.sessionId);
            for (let attempt = 0; attempt < 2; attempt++) {
              const receipt = yield* Effect.promise(() =>
                options.runtime.currentSessionControl!.routeFamilyMessage!(
                  "sessions.reply",
                  { text: resultText, outcome },
                  new AbortController().signal,
                ),
              );
              const decoded = yield* Schema.decodeUnknownEffect(
                Schema.Struct({ status: Schema.String }),
              )(receipt);
              assert.equal(decoded.status, "report-recorded");
            }
            yield* Deferred.succeed(f.finish, {
              stopReason: "stop",
              text: "Final answer also repeats the result, but must not cause a second handoff.",
            });
            yield* Deferred.await(f.settled);
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            yield* Deferred.await(f.received);
            assert.ok(
              parseCrossSessionMessage(f.transcript[0] ?? "")?.text.includes(`— ${outcome}`),
            );
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            const duplicate = yield* Effect.promise(() =>
              options.runtime.currentSessionControl!.routeFamilyMessage!(
                "sessions.reply",
                { text: resultText, outcome },
                new AbortController().signal,
              ),
            );
            const receipt = yield* Schema.decodeUnknownEffect(
              Schema.Struct({ status: Schema.String }),
            )(duplicate);
            assert.equal(receipt.status, "already-reported");
            assert.equal(f.deliveries.length, 1);
          }),
        );
      }),
  );

  it.effect(
    "an informational send to the originating coordinator shares the automatic result obligation",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat();
            yield* Deferred.await(f.entered);
            const options = yield* projectOptions({
              location,
              sessionId: created.sessionId,
              newSession: false,
            });
            yield* Effect.promise(() =>
              options.runtime.currentSessionControl!.routeFamilyMessage!(
                "sessions.send",
                { sessionId: CAKE_CHAT_SESSION_ID, text: resultText, expectsResponse: false },
                new AbortController().signal,
              ),
            );
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            const turn = yield* onlyTurn();
            yield* sessionFamilyCompletion.deliver(turn);
            yield* Deferred.await(f.received);
            yield* sessionFamilyCompletion.deliver(turn);
            assert.equal(f.deliveries.length, 1);
          }),
        );
      }),
  );

  it.effect.each(["stop", "error"] as const)(
    "settled %s evidence replaces an interim send without claiming verified task readiness",
    (stopReason) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat([], "notification");
            yield* Deferred.await(f.entered);
            const receipt = yield* coordinatorMessageRouting.routeCoordinatorMessage(
              created.sessionId,
              "sessions.send",
              {
                sessionId: CAKE_CHAT_SESSION_ID,
                text: "Implementation update: checks are still pending.",
              },
              location,
              undefined,
              "interim-tool-call",
            );
            assert.ok(receipt);
            assert.equal(
              (yield* onlyTurn()).report?.resultMessageRef,
              messageReference(created.sessionId, "interim-tool-call"),
            );
            yield* Deferred.succeed(f.finish, {
              stopReason,
              text: stopReason === "stop" ? resultText : "",
              entryId: "final-evidence",
              ...(stopReason === "error"
                ? { errorMessage: "Provider failed during verification" }
                : null),
            });
            yield* Deferred.await(f.settled);
            const turn = yield* onlyTurn();
            assert.equal(turn.report?.outcome, stopReason === "stop" ? "result" : "failed");
            assert.equal(
              turn.report?.text,
              stopReason === "stop" ? resultText : "Provider failed during verification",
            );
            assert.equal(
              turn.report?.resultMessageRef,
              messageReference(created.sessionId, "final-evidence"),
            );
            yield* sessionFamilyCompletion.deliver(turn);
            const inbox = (yield* f.storage.state()).completionInbox ?? [];
            assert.equal(
              inbox[0]?.resultMessageRef,
              messageReference(created.sessionId, "final-evidence"),
            );
            assert.equal(inbox[0]?.kind, stopReason === "stop" ? "investigation" : "blocked");
            assert.equal(
              (yield* f.storage.state()).coordinatorDigest?.[0]?.status,
              stopReason === "stop" ? "completed" : "failed",
            );
            assert.equal(f.deliveries.length, 0);
          }),
        );
      }),
  );

  it.effect("explicit coordination can target Cake Chat without a spawning association", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          yield* assembleCoordinator();
          const options = yield* projectOptions({
            location,
            sessionId: parentId,
            newSession: false,
          });
          const receipt = yield* Effect.promise(() =>
            options.runtime.currentSessionControl!.routeFamilyMessage!(
              "sessions.send",
              { sessionId: CAKE_CHAT_SESSION_ID, text: resultText, resultDelivery: "ignore" },
              new AbortController().signal,
            ),
          );
          const decoded = yield* Schema.decodeUnknownEffect(
            Schema.Struct({ target: Schema.Struct({ kind: Schema.String }) }),
          )(receipt);
          assert.equal(decoded.target.kind, "cake-chat");
          yield* Deferred.await(f.received);
          assert.equal(f.deliveries.length, 1);
          assert.equal((yield* f.storage.state()).spawnedSessions.length, 0);
          assert.equal((yield* f.storage.state()).turns.length, 0);
        }),
      );
    }),
  );

  it.effect(
    "a Global-created Project Session send without sessionId reaches its recorded owner",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* assembleCoordinator();
            yield* f.storage.registerParent({
              sessionId: parentId,
              parentSessionId: CAKE_CHAT_SESSION_ID,
            });
            const options = yield* projectOptions({
              location,
              sessionId: parentId,
              newSession: false,
            });
            const receipt = yield* Effect.promise(() =>
              options.runtime.currentSessionControl!.routeFamilyMessage!(
                "sessions.send",
                { text: "Should I drop the legacy column?", resultDelivery: "reply" },
                new AbortController().signal,
              ),
            );
            const decoded = yield* Schema.decodeUnknownEffect(
              Schema.Struct({
                ok: Schema.Literal(true),
                command: Schema.Literal("sessions.send"),
                target: Schema.Struct({ kind: Schema.Literal("cake-chat") }),
                targetTitle: Schema.Literal("Cake Chat"),
                delivery: Schema.Literal("prompt"),
                expectsResponse: Schema.Literal(true),
                threadId: Schema.String,
              }),
            )(receipt);
            // The coordinator receipt retains its existing global-chat address shape.
            assert.ok(!JSON.stringify(decoded.target).includes("sessionId"));
            assert.ok(!JSON.stringify(receipt).includes(CAKE_CHAT_SESSION_ID));
            yield* Deferred.await(f.received);
            assert.deepEqual(f.deliveries, ["prompt"]);
            const message = parseCrossSessionMessage(f.transcript[0] ?? "");
            assert.equal(message?.text, "Should I drop the legacy column?");
            assert.equal(message?.metadata.expectsResponse, true);
            assert.equal(message?.metadata.threadId, decoded.threadId);
            assert.equal(message?.metadata.sender.sessionId, parentId);
            assert.equal(message?.metadata.sender.kind, "project-session");
          }),
        );
      }),
  );

  for (const busy of [false, true])
    for (const delivery of [undefined, "prompt", "steer"] as const)
      it.effect.each(["notification", "ignore"] as const)(
        `an executing worker sends to a different Project Chat with ${delivery ?? "omitted"} delivery (busy=${busy}) and %s results without consuming its owner's request`,
        (resultDelivery) =>
          Effect.gen(function* () {
            const f = yield* fixture(busy);
            yield* f.run(
              Effect.gen(function* () {
                const owner = projectChatSessionId("/project");
                const target = projectChatSessionId("/other");
                yield* assembleCoordinator(target);
                const created = yield* createFromChat([], "notification", owner);
                yield* Deferred.await(f.entered);
                const request = yield* onlyTurn();
                const before = yield* f.storage.state();
                const options = yield* projectOptions({
                  location,
                  sessionId: created.sessionId,
                  newSession: false,
                });
                const receipt = yield* Effect.promise(() =>
                  options.runtime.currentSessionControl!.routeFamilyMessage!(
                    "sessions.send",
                    {
                      sessionId: target,
                      text: resultText,
                      ...(delivery ? { delivery } : null),
                      resultDelivery,
                    },
                    new AbortController().signal,
                  ),
                );
                const decoded = yield* Schema.decodeUnknownEffect(
                  Schema.Struct({
                    status: Schema.String,
                    target: Schema.Struct({ kind: Schema.String, sessionId: Schema.String }),
                    delivery: Schema.String,
                    turnId: Schema.String,
                    messageId: Schema.String,
                    threadId: Schema.String,
                    expectsResponse: Schema.Boolean,
                    resultDelivery: Schema.String,
                  }),
                )(receipt);
                assert.equal(decoded.status, "accepted");
                assert.deepEqual(decoded.target, { kind: "cake-chat", sessionId: target });
                assert.equal(decoded.delivery, delivery ?? (busy ? "steer" : "prompt"));
                assert.equal(decoded.expectsResponse, resultDelivery !== "ignore");
                assert.equal(decoded.resultDelivery, resultDelivery);
                assert.notEqual(decoded.threadId, request.threadId);
                yield* Deferred.await(f.received);
                assert.deepEqual(f.recipients, [target]);
                assert.deepEqual(f.deliveries, [decoded.delivery]);
                const message = parseCrossSessionMessage(f.chatTranscripts.get(target)?.[0] ?? "");
                assert.equal(message?.text, resultText);
                assert.equal(message?.metadata.messageId, decoded.messageId);
                assert.equal(message?.metadata.threadId, decoded.threadId);
                assert.equal(message?.metadata.replyToMessageId, undefined);
                assert.equal(message?.metadata.resultDelivery, resultDelivery);
                assert.equal(message?.metadata.expectsResponse, decoded.expectsResponse);
                assert.deepEqual(f.chatTranscripts.get(owner), []);
                const after = yield* f.storage.state();
                assert.deepEqual(
                  after.turns.filter((turn) => turn.sessionId === created.sessionId),
                  before.turns,
                );
                assert.deepEqual(after.spawnedSessions, before.spawnedSessions);
                const outbound = after.turns.filter((turn) => turn.sessionId === target);
                assert.equal(outbound.length, resultDelivery === "ignore" ? 0 : 1);
                if (resultDelivery === "notification") {
                  assert.equal(outbound[0]?.senderSessionId, created.sessionId);
                  assert.equal(outbound[0]?.requestMessageId, decoded.messageId);
                }

                const ownerResult = "Owner task complete: validated the routing regression.";
                yield* Deferred.succeed(f.finish, { stopReason: "stop", text: ownerResult });
                // The destination may settle first; wait for this worker, not any turn.
                while ((yield* Queue.take(f.settledTurns)) !== request.turnId) {}
                const settled = (yield* f.storage.state()).turns.find(
                  (turn) => turn.turnId === request.turnId,
                );
                assert.ok(settled);
                assert.equal(settled.senderSessionId, owner);
                assert.equal(settled.requestMessageId, request.requestMessageId);
                assert.equal(settled.report?.text, ownerResult);
                assert.equal(settled.reported, false);
              }),
            );
          }),
      );

  it.effect.each([undefined, "parent", "explicit"] as const)(
    "an executing worker's %s parent send records only its owning Project Chat report",
    (address) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const owner = projectChatSessionId("/project");
            const created = yield* createFromChat([], "notification", owner);
            yield* Deferred.await(f.entered);
            const request = yield* onlyTurn();
            const options = yield* projectOptions({
              location,
              sessionId: created.sessionId,
              newSession: false,
            });
            const receipt = yield* Effect.promise(() =>
              options.runtime.currentSessionControl!.routeFamilyMessage!(
                "sessions.send",
                {
                  ...(address ? { sessionId: address === "explicit" ? owner : address } : null),
                  text: resultText,
                },
                new AbortController().signal,
              ),
            );
            assert.deepEqual(receipt, {
              ok: true,
              command: "sessions.send",
              status: "report-recorded",
              target: { kind: "cake-chat", sessionId: owner },
              threadId: request.threadId,
              replyToMessageId: request.requestMessageId,
              expectsResponse: false,
            });
            assert.deepEqual(f.recipients, []);
            const recorded = yield* onlyTurn();
            assert.equal(recorded.report?.text, resultText);
            assert.equal(recorded.reported, false);
            assert.equal(recorded.replyMessageIds, undefined);
          }),
        );
      }),
  );

  it.effect.each(["sessions.send", "sessions.reply"] as const)(
    "%s preserves an explicitly correlated response to the owning Project Chat",
    (command) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const owner = projectChatSessionId("/project");
            const created = yield* createFromChat([], "notification", owner);
            yield* Deferred.await(f.entered);
            const request = yield* onlyTurn();
            const options = yield* projectOptions({
              location,
              sessionId: created.sessionId,
              newSession: false,
            });
            const receipt = yield* Effect.promise(() =>
              options.runtime.currentSessionControl!.routeFamilyMessage!(
                command,
                {
                  ...(command === "sessions.send" ? { sessionId: owner } : null),
                  text: "Can you confirm the migration acceptance criteria?",
                  resultDelivery: "reply",
                  threadId: request.threadId,
                  replyToMessageId: request.requestMessageId,
                },
                new AbortController().signal,
              ),
            );
            const decoded = yield* Schema.decodeUnknownEffect(
              Schema.Struct({
                status: Schema.String,
                messageId: Schema.String,
                targetTitle: Schema.String,
              }),
            )(receipt);
            assert.equal(decoded.status, "accepted");
            assert.match(decoded.targetTitle, /^.+ \/ Project Chat$/);
            yield* Deferred.await(f.received);
            assert.deepEqual(f.recipients, [owner]);
            const message = parseCrossSessionMessage(f.chatTranscripts.get(owner)?.[0] ?? "");
            assert.equal(message?.metadata.threadId, request.threadId);
            assert.equal(message?.metadata.replyToMessageId, request.requestMessageId);
            assert.equal(message?.metadata.expectsResponse, true);
            const pending = (yield* f.storage.state()).turns.find(
              (turn) => turn.turnId === request.turnId,
            );
            assert.ok(pending);
            assert.deepEqual(pending.replyMessageIds, [decoded.messageId]);
            assert.equal(pending.report, undefined);
          }),
        );
      }),
  );

  it.effect(
    "a spawned session's send without sessionId follows sessions.reply's correlation to Cake Chat",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat();
            yield* Deferred.await(f.entered);
            const request = yield* onlyTurn();
            const options = yield* projectOptions({
              location,
              sessionId: created.sessionId,
              newSession: false,
            });
            const receipt = yield* Effect.promise(() =>
              options.runtime.currentSessionControl!.routeFamilyMessage!(
                "sessions.send",
                { text: resultText },
                new AbortController().signal,
              ),
            );
            // Like an informational reply, it satisfies the owed result instead of a second report.
            assert.deepEqual(receipt, {
              ok: true,
              command: "sessions.send",
              status: "report-recorded",
              target: { kind: "cake-chat" },
              threadId: request.threadId,
              replyToMessageId: request.requestMessageId,
              expectsResponse: false,
            });
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            yield* Deferred.await(f.received);
            assert.equal(f.deliveries.length, 1);
            assert.equal(
              parseCrossSessionMessage(f.transcript[0] ?? "")?.metadata.replyToMessageId,
              request.requestMessageId,
            );
          }),
        );
      }),
  );

  it.effect.each([{ sessionId: undefined }, { sessionId: "cake-chat" }] as const)(
    "Cake Chat calling sessions.send with sessionId $sessionId fails without forwarding",
    ({ sessionId }) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const options = yield* assembleCoordinator();
            const result = yield* Effect.tryPromise({
              try: () =>
                options.runtime.globalControl!.invoke(
                  {
                    name: "sessions.send",
                    arguments: { text: "Hello", ...(sessionId ? { sessionId } : null) },
                  },
                  new AbortController().signal,
                ),
              catch: (error) => String(error),
            }).pipe(Effect.result);
            if (sessionId === undefined) {
              assert.equal(result._tag, "Failure");
              if (result._tag === "Failure")
                assert.match(result.failure, /no parent.*explicit sessionId/);
            } else {
              assert.equal(result._tag, "Success");
              if (result._tag === "Success") {
                const decoded = yield* Schema.decodeUnknownEffect(
                  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
                )(result.success);
                assert.match(decoded.error, /two different sessions.*explicit sessionId/);
              }
            }
            assert.deepEqual(f.deliveries, []);
          }),
        );
      }),
  );

  it.effect(
    "failed startup records a factual failure and wakes Cake Chat instead of leaving a phantom success",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture(false, true);
        yield* f.run(
          Effect.gen(function* () {
            const launch = yield* Effect.exit(createFromChat());
            assert.equal(launch._tag, "Failure");
            const turn = yield* onlyTurn();
            assert.equal(turn.outcome, "failed");
            yield* sessionFamilyCompletion.deliver(turn);
            yield* Deferred.await(f.received);
            const message = parseCrossSessionMessage(f.transcript[0] ?? "");
            assert.match(message?.text ?? "", /— failed/);
            assert.match(message?.text ?? "", /Provider unavailable during session startup/);
            yield* sessionFamilyCompletion.deliver(turn);
            assert.equal(f.deliveries.length, 1);
          }),
        );
      }),
  );

  it.effect.each(["failed", "aborted", "complete"] as const)(
    "quiet %s without a final result never presents interim tool text as verified success",
    (outcome) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const workerId = "979ff4c0-f820-45ab-8b7a-1233c94087a2";
            yield* f.storage.recordTurn({
              sessionId: workerId,
              senderSessionId: CAKE_CHAT_SESSION_ID,
              turnId: "82f2585c-b3cf-4b8f-8a18-4c58b5ca4c4c",
              resultDelivery: "notification",
              requestMessageId: workerId,
              threadId: workerId,
              reported: false,
              outcome,
              ...(outcome !== "complete"
                ? {
                    report: {
                      outcome: "result" as const,
                      text: "Implementation update: verification is still pending.",
                      resultMessageRef: messageReference(workerId, "interim-tool-call"),
                    },
                  }
                : null),
            });
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            const items = (yield* f.storage.state()).completionInbox ?? [];
            assert.equal(items[0]?.kind, "blocked");
            assert.equal(items[0]?.resultMessageRef, undefined);
            assert.equal(items[0]?.resultText, undefined);
            const state = yield* f.storage.state();
            assert.equal(
              state.coordinatorDigest?.[0]?.status,
              outcome === "failed" ? "failed" : outcome === "aborted" ? "interrupted" : "stopped",
            );
            assert.equal(state.coordinatorDigest?.[0]?.resultMessageRef, undefined);
          }),
        );
      }),
  );

  it.effect.each(["result", "interrupted", "unaccepted", "missing"] as const)(
    "retries %s delivery after startup and recovers a persisted receipt without duplicates",
    (mode) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const workerId = "979ff4c0-f820-45ab-8b7a-1233c94087a2";
            yield* f.storage.registerSpawn({
              sessionId: workerId,
              projectPath: "/project",
              workingDirectory: "/project",
              requester: { kind: "cake-chat", sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
              reportDelivered: false,
              handoffSettled: false,
              resultDelivery: "reply",
            });
            if (mode !== "unaccepted")
              yield* f.storage.recordTurn({
                sessionId: workerId,
                senderSessionId: CAKE_CHAT_SESSION_ID,
                turnId: "82f2585c-b3cf-4b8f-8a18-4c58b5ca4c4c",
                resultDelivery: "reply",
                requestMessageId: workerId,
                threadId: workerId,
                reported: false,
                ...(mode === "result" || mode === "missing"
                  ? { outcome: "complete" as const }
                  : null),
                ...(mode === "result"
                  ? { report: { outcome: "result" as const, text: resultText } }
                  : null),
              });
            yield* families.initialize("/cake/sessions", "/cake/resolved", () =>
              Effect.succeed(false),
            );
            const turn = yield* onlyTurn();
            assert.equal(
              turn.outcome,
              mode === "result" || mode === "missing" ? "complete" : "aborted",
            );
            // A restart cannot invent a coordinator toolset or successful delivery before it is assembled.
            const unavailable = yield* Effect.result(sessionFamilyCompletion.deliver(turn));
            assert.equal(unavailable._tag, "Failure");
            assert.equal((yield* f.storage.state()).turns.length, 1);
            yield* assembleCoordinator();
            yield* sessionFamilyCompletion.deliver(turn);
            yield* Deferred.await(f.received);
            const message = parseCrossSessionMessage(f.transcript[0] ?? "");
            assert.ok(message);
            assert.equal(message.metadata.expectsResponse, false);
            if (mode === "interrupted" || mode === "unaccepted")
              assert.match(message.text, /canceled or interrupted/);
            else if (mode === "missing")
              assert.match(message.text, /stopped without a substantive result/);
            else assert.ok(message.text.includes(resultText));
            // Simulate a crash before the journal confirmed the recipient's durable transcript receipt.
            yield* Effect.gen(function* () {
              const storage = yield* SessionFamilyStorage;
              const pending = (yield* storage.state()).turns[0];
              assert.ok(pending);
              yield* sessionFamilyCompletion.deliver(pending);
              assert.equal((yield* storage.state()).turns.length, 0);
              assert.equal(
                (yield* storage.state()).spawnedSessions[0]?.reportDelivered,
                mode === "result",
              );
              assert.equal((yield* storage.state()).spawnedSessions[0]?.handoffSettled, true);
              yield* families.initialize("/cake/sessions", "/cake/resolved", () =>
                Effect.succeed(false),
              );
              assert.equal((yield* storage.state()).turns.length, 0);
            }).pipe(Effect.provide(familyStorageHarness(f.harness.files).layer));
            assert.equal(f.deliveries.length, 1);
          }),
        );
      }),
  );

  it.effect.each([
    {
      name: "the requester (Cake Chat) stopped it",
      stop: { by: "session", sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
      delivered: undefined,
      status: "stopped",
      summary: "Stopped by Cake Chat",
    },
    {
      name: "the user stopped it",
      stop: { by: "user", reason: "changed plans" },
      delivered: /was stopped by the user \(changed plans\); no result handoff/,
      status: "stopped",
      summary: "Stopped by the user (changed plans)",
    },
    {
      name: "it was interrupted unexpectedly",
      stop: undefined,
      delivered: /canceled or interrupted/,
      status: "interrupted",
      summary: "canceled or interrupted",
    },
  ] as const)("settles an aborted handoff when $name", ({ stop, delivered, status, summary }) =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.run(
        Effect.gen(function* () {
          const workerId = "6a4cdbd8-3f5e-4c43-9a55-3c63b8a4e0a1";
          const turnId = "f0e7c2b1-1d2a-4b0e-9a7d-0c0b4b6a9d11";
          yield* f.storage.registerSpawn({
            sessionId: workerId,
            projectPath: "/project",
            workingDirectory: "/project",
            requester: { kind: "cake-chat", sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
            reportDelivered: false,
            handoffSettled: false,
          });
          yield* f.storage.recordTurn({
            sessionId: workerId,
            senderSessionId: CAKE_CHAT_SESSION_ID,
            turnId,
            requestMessageId: workerId,
            threadId: workerId,
            reported: false,
          });
          yield* f.storage.settleTurn(turnId, "aborted", undefined, stop);
          const turn = yield* onlyTurn();
          assert.deepEqual(turn.stop, stop);
          yield* assembleCoordinator();
          yield* sessionFamilyCompletion.deliver(turn);
          if (delivered) {
            yield* Deferred.await(f.received);
            assert.match(parseCrossSessionMessage(f.transcript[0] ?? "")?.text ?? "", delivered);
          } else {
            // Cake Chat stopped the session itself; reporting the stop back would be noise.
            assert.deepEqual(f.deliveries, []);
            assert.deepEqual(f.transcript, []);
          }
          const state = yield* f.storage.state();
          if (!delivered) {
            assert.deepEqual(state.turns, []);
            assert.equal(state.spawnedSessions[0]?.handoffSettled, true);
            assert.equal(state.spawnedSessions[0]?.reportDelivered, false);
          }
          assert.equal(state.spawnedSessions[0]?.lastReport?.status, status);
          assert.equal(state.spawnedSessions[0]?.lastReport?.summary, summary);
        }),
      );
    }),
  );

  it.effect.each(["empty", "toolUse", "abort", "providerAbort", "error"] as const)(
    "%s never becomes a successful completion",
    (mode) =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat();
            yield* Deferred.await(f.entered);
            if (mode === "abort" || mode === "error") {
              const options = yield* projectOptions({
                location,
                sessionId: created.sessionId,
                newSession: false,
              });
              yield* Effect.promise(() =>
                options.runtime.currentSessionControl!.routeFamilyMessage!(
                  "sessions.reply",
                  { text: resultText, outcome: "completed" },
                  new AbortController().signal,
                ),
              );
            }
            if (mode === "abort") {
              const worker = yield* (yield* CakeSessionRuntimes).acquireSession(created.sessionId);
              yield* worker.abort();
            } else {
              yield* Deferred.succeed(f.finish, {
                stopReason:
                  mode === "empty"
                    ? "stop"
                    : mode === "error"
                      ? "error"
                      : mode === "providerAbort"
                        ? "aborted"
                        : "toolUse",
                text: mode === "empty" ? "" : resultText,
                ...(mode === "error" ? { errorMessage: "Provider authorization failed" } : null),
              });
            }
            yield* Deferred.await(f.settled);
            const turn = yield* onlyTurn();
            assert.equal(
              turn.outcome,
              mode === "abort" || mode === "providerAbort"
                ? "aborted"
                : mode === "error"
                  ? "failed"
                  : "complete",
            );
            yield* sessionFamilyCompletion.deliver(turn);
            yield* Deferred.await(f.received);
            const message = parseCrossSessionMessage(f.transcript[0] ?? "");
            assert.ok(message);
            assert.doesNotMatch(message.text, /— completed/);
            assert.equal(message.metadata.expectsResponse, false);
            if (mode === "error") assert.match(message.text, /Provider authorization failed/);
            else assert.equal(message.metadata.generatedNotice, true);
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            assert.equal(f.deliveries.length, 1);
          }),
        );
      }),
  );
  describe("reply obligations belong to one message", () => {
    const coordinatorMessage = (messageId: string, expectsResponse: boolean) =>
      encodeCrossSessionMessage("Also check the admin-web review comments.", {
        version: 1,
        messageId,
        threadId: messageId,
        sequence: 1,
        expectsResponse,
        sender: { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat", kind: "cake-chat" },
      });

    /** Runs the initial assignment to one delivered report, then returns the worker handle. */
    const reportInitialAssignment = Effect.fn("SpawnedReportingTest.reportInitialAssignment")(
      function* (f: Effect.Success<ReturnType<typeof fixture>>) {
        const created = yield* createFromChat();
        const entered = yield* Deferred.await(f.entered);
        yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
        assert.equal(yield* Queue.take(f.settledTurns), entered.turnId);
        yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
        yield* Deferred.await(f.received);
        // The recipient's transcript proves receipt; the obligation is then cleared.
        yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
        const state = yield* f.storage.state();
        assert.deepEqual(state.turns, []);
        assert.equal(state.spawnedSessions[0]?.reportDelivered, true);
        assert.equal(f.deliveries.length, 1);
        // A result is a distinct admission: the coordinator must not settle the worker input again.
        assert.notEqual(
          parseCrossSessionMessage(f.transcript[0] ?? "")?.metadata.messageId,
          entered.turnId,
        );
        return yield* (yield* CakeSessionRuntimes).acquire(
          yield* projectOptions({ location, sessionId: created.sessionId, newSession: false }),
        );
      },
    );

    const deliverAll = Effect.fn("SpawnedReportingTest.deliverAll")(function* () {
      for (const turn of (yield* (yield* SessionFamilyStorage).state()).turns)
        yield* sessionFamilyCompletion.deliver(turn);
    });

    it.effect("an obligation is fulfilled once, then user-initiated turns send no notice", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const worker = yield* reportInitialAssignment(f);
            // The user talks to the session directly: no obligation, no notice.
            const userTurn = yield* worker.prompt("Please also summarize the risky files.");
            assert.equal(yield* Queue.take(f.settledTurns), userTurn);
            assert.deepEqual((yield* f.storage.state()).turns, []);
            yield* deliverAll();
            assert.equal(f.deliveries.length, 1);
            assert.equal(f.transcript.length, 1);
          }),
        );
      }),
    );

    it.effect("a coordinator send with expectsResponse false gets no notice", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const worker = yield* reportInitialAssignment(f);
            const steer = yield* worker.prompt(
              coordinatorMessage("1f0b1d0e-7f43-4a8e-9a39-6f5f7f3c2b10", false),
            );
            assert.equal(yield* Queue.take(f.settledTurns), steer);
            assert.deepEqual((yield* f.storage.state()).turns, []);
            yield* deliverAll();
            assert.equal(f.deliveries.length, 1);
          }),
        );
      }),
    );

    it.effect("a coordinator send with expectsResponse true gets exactly one result", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const worker = yield* reportInitialAssignment(f);
            const requestId = "3c1b9c56-6c1e-4d7b-8a53-0b8f1b8a8f21";
            const steer = yield* worker.prompt(coordinatorMessage(requestId, true));
            assert.equal(yield* Queue.take(f.settledTurns), steer);
            const [turn] = (yield* f.storage.state()).turns;
            assert.equal(turn?.requestMessageId, requestId);
            assert.equal(turn?.outcome, "complete");
            assert.equal(turn?.report?.text, resultText);
            yield* deliverAll();
            // Wait for Cake Chat's transcript to persist the answer, then confirm receipt.
            while (f.transcript.length < 2) yield* Queue.take(f.changes);
            yield* deliverAll();
            assert.deepEqual((yield* f.storage.state()).turns, []);
            assert.equal(f.deliveries.length, 2);
            const answer = parseCrossSessionMessage(f.transcript[1] ?? "");
            assert.ok(answer?.text.includes(resultText));
            assert.equal(answer?.metadata.replyToMessageId, requestId);
            assert.equal(answer?.metadata.expectsResponse, false);
            // Neither message reports a stopped or failed outcome for the same work.
            assert.ok(!f.transcript.some((text) => /stopped without|canceled|failed/.test(text)));
          }),
        );
      }),
    );

    it.effect("Ignore creation emits neither a notification nor a parent turn", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const options = yield* assembleCoordinator();
            yield* Effect.promise(() =>
              options.runtime.globalControl!.invoke(
                {
                  name: "sessions.create",
                  arguments: { workspacePath: "/project", ...createArgs, resultDelivery: "ignore" },
                },
                new AbortController().signal,
              ),
            );
            const entered = yield* Deferred.await(f.entered);
            assert.equal(parseCrossSessionMessage(entered.text)?.metadata.expectsResponse, false);
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            assert.equal(yield* Queue.take(f.settledTurns), entered.turnId);
            const state = yield* f.storage.state();
            assert.deepEqual(state.turns, []);
            assert.equal(state.spawnedSessions[0]?.handoffSettled, true);
            // A restart cannot invent an "interrupted" notice for work that owed nothing.
            yield* families.initialize("/cake/sessions", "/cake/resolved", () =>
              Effect.succeed(false),
            );
            assert.deepEqual((yield* f.storage.state()).turns, []);
            assert.equal(f.deliveries.length, 0);
          }),
        );
      }),
    );
  });

  describe("Cake Chat report policy", () => {
    const userMessage = (text: string) =>
      sessionChats
        .deliver(
          {
            sessionId: CAKE_CHAT_SESSION_ID,
            text,
            attachments: [],
            renderUserMessageAsMarkdown: false,
          },
          "prompt",
        )
        .pipe(Effect.provide(fakeTaskInputStorage()));

    it.effect.each([CAKE_CHAT_TODO_SCOPE, "/project"])(
      "routine linked completion stays quiet and deliverable without actionable attention in %s",
      (scope) =>
        Effect.gen(function* () {
          const f = yield* fixture();
          yield* f.run(
            Effect.gen(function* () {
              const recipient =
                scope === CAKE_CHAT_TODO_SCOPE ? CAKE_CHAT_SESSION_ID : projectChatSessionId(scope);
              yield* assembleCoordinator(recipient);
              const sessionId = "20000000-0000-4000-8000-000000000099";
              const item = yield* projectTodos.create(scope, {
                title: "Routine readiness",
                description: "Implementation in progress",
                associations: [{ kind: "session", sessionId, title: "Implementation" }],
              });
              const ref = messageReference(sessionId, "final-ready-report");
              const turn = {
                sessionId,
                senderSessionId: recipient,
                turnId: crypto.randomUUID(),
                requestMessageId: crypto.randomUUID(),
                threadId: crypto.randomUUID(),
                reported: false,
                outcome: "complete" as const,
                resultDelivery: "notification" as const,
                report: {
                  outcome: "completed" as const,
                  text: "Ready; scoped checks passed.",
                  resultMessageRef: ref,
                },
              };
              yield* f.storage.recordTurn(turn);
              yield* sessionFamilyCompletion.deliver(turn);
              yield* sessionFamilyCompletion.deliver(turn);
              assert.deepEqual(yield* projectTodos.read(scope, item.id), item);
              assert.deepEqual(f.deliveries, []);
              const state = yield* f.storage.state();
              assert.deepEqual(state.turns, []);
              assert.equal(state.coordinatorDigest?.length, 1);
              assert.equal(state.coordinatorDigest?.[0]?.resultMessageRef, ref);
              assert.equal(state.completionInbox?.length, 1);
              yield* sessionChats
                .deliver(
                  {
                    sessionId: recipient,
                    text: "My next question",
                    attachments: [],
                    renderUserMessageAsMarkdown: false,
                  },
                  "prompt",
                )
                .pipe(Effect.provide(fakeTaskInputStorage()));
              yield* Deferred.await(f.received);
              const submitted = f.chatTranscripts.get(recipient)?.[0] ?? f.transcript[0] ?? "";
              assert.ok(submitted.includes(ref));
              assert.equal((yield* f.storage.state()).coordinatorDigest?.length, 0);
              assert.equal((yield* projectTodos.read(scope, item.id)).needsAttention, false);
            }),
          );
        }),
    );

    it.effect.each([false, true])(
      "holds completion for an explicit request until a pill click, preserving originals and clearing only attention (sender has attachments=%s)",
      (protectedInput) =>
        Effect.gen(function* () {
          const f = yield* fixture();
          yield* f.run(
            Effect.gen(function* () {
              const created = yield* createFromChat([], null);
              const projectItem = (yield* projectTodos.list("/project")).items[0]!;
              yield* projectTodos.update("/project", {
                id: projectItem.id,
                expectedRevision: projectItem.revision,
                associations: [],
              });
              yield* projectTodos.create(CAKE_CHAT_TODO_SCOPE, {
                title: "Research",
                description: "Review the findings",
                needsAttention: true,
                attentionReason: "Choose a research direction",
                associations: [
                  { kind: "session", sessionId: created.sessionId, title: "Research" },
                ],
              });
              yield* Deferred.await(f.entered);
              // This contract now verifies the original before admitting the open request.
              // Persist a real isolated Pi original, not an invented entry ID.
              const sourceRoot = yield* Effect.acquireRelease(
                Effect.promise(() => mkdtemp(join(tmpdir(), "cake-held-original-"))),
                (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
              );
              const source = SessionManager.create(
                "/project",
                cakeWorkspaceSessionDirectory("/project", sourceRoot),
                { id: created.sessionId },
              );
              source.appendMessage({ role: "user", content: "Investigate", timestamp: 0 });
              const sourceEntryId = source.appendMessage({
                role: "assistant",
                content: [{ type: "text", text: resultText }],
                api: "openai-responses",
                provider: "test",
                model: "fixture",
                timestamp: 1,
                stopReason: "stop",
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
              });
              yield* Deferred.succeed(f.finish, {
                stopReason: "stop",
                text: resultText,
                entryId: sourceEntryId,
              });
              yield* Deferred.await(f.settled);
              const settled = yield* onlyTurn();
              yield* sessionFamilyCompletion.deliver(settled).pipe(
                Effect.provide(
                  fakeTaskInputStorage({
                    isRecipient: () => Effect.succeed(protectedInput),
                  }),
                ),
              );
              assert.deepEqual(f.deliveries, []);
              assert.deepEqual(f.transcript, []);
              const state = yield* f.storage.state();
              assert.deepEqual(state.turns, []);
              assert.equal(state.coordinatorDigest?.length ?? 0, 0);
              const todo = (yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items[0]!;
              assert.equal(todo.needsAttention, true);
              assert.equal(todo.attentionReason, "Choose a research direction");
              assert.equal(todo.state, "open");
              assert.equal(state.deferredReferences?.[0]?.attentionTodoId, todo.id);
              assert.ok(
                state.deferredReferences?.[0]?.text.includes(
                  messageReference(created.sessionId, sourceEntryId),
                ),
              );
              assert.equal(state.spawnedSessions[0]?.handoffSettled, true);
              assert.ok(state.deferredReferences?.[0]?.text.includes(resultText));
              assert.ok(!todo.attentionReason?.includes(resultText));
              yield* sessionFamilyCompletion.deliver(settled).pipe(
                Effect.provide(
                  fakeTaskInputStorage({
                    isRecipient: () => Effect.succeed(protectedInput),
                  }),
                ),
              );
              assert.equal((yield* f.storage.state()).deferredReferences?.length, 1);
              yield* userMessage("Keep planning");
              while (f.transcript.length < 1) yield* Queue.take(f.changes);
              assert.ok(!(f.transcript.at(0) ?? "").includes(resultText));
              yield* projectTodoAttention
                .activate(CAKE_CHAT_TODO_SCOPE, todo.id, todo.revision)
                .pipe(
                  Effect.provide(
                    Layer.mergeAll(
                      fakeTaskInputStorage({
                        isRecipient: () => Effect.succeed(protectedInput),
                      }),
                      Layer.succeed(ProjectSessionConfiguration, {
                        agentDirectory: "/cake",
                        sessionDirectory: sourceRoot,
                        resolvedSessionDirectory: `${sourceRoot}/resolved`,
                      }),
                    ),
                  ),
                );
              while (f.transcript.length < 2) yield* Queue.take(f.changes);
              assert.ok((f.transcript.at(1) ?? "").includes(resultText));
              assert.ok(
                (f.transcript.at(1) ?? "").includes(
                  messageReference(created.sessionId, sourceEntryId),
                ),
              );
              const opened = yield* projectTodos.read(CAKE_CHAT_TODO_SCOPE, todo.id);
              assert.equal(opened.needsAttention, false);
              assert.equal(opened.state, "open");
              assert.deepEqual(opened.associations, todo.associations);
              const after = yield* f.storage.state();
              assert.equal(after.deferredReferences?.[0]?.attentionTodoId, undefined);
              assert.equal(after.deferredReferences?.[0]?.admissions, 1);
              assert.equal(after.autoMergeRequests?.length ?? 0, 0);
              assert.equal(
                (yield* Effect.result(
                  projectTodoAttention.activate(CAKE_CHAT_TODO_SCOPE, todo.id, todo.revision).pipe(
                    Effect.provide(
                      fakeTaskInputStorage({
                        isRecipient: () => Effect.succeed(protectedInput),
                      }),
                    ),
                  ),
                ))._tag,
                "Failure",
              );
              assert.equal(f.transcript.length, 2);
            }),
          );
        }),
    );

    it.effect("a blocked report escalates to immediate delivery under digest", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat([], "notification");
            const originalTask = (yield* projectTodos.list("/project")).items[0]!;
            yield* projectTodos.update("/project", {
              id: originalTask.id,
              expectedRevision: originalTask.revision,
              associations: [],
            });
            yield* projectTodos.create(CAKE_CHAT_TODO_SCOPE, {
              title: "Migration",
              description: "Awaiting findings",
              associations: [{ kind: "session", sessionId: created.sessionId, title: "Migration" }],
            });
            yield* Deferred.await(f.entered);
            const recorded = yield* coordinatorMessageRouting.routeCoordinatorMessage(
              created.sessionId,
              "sessions.reply",
              {
                text: "Blocked: the migration needs a decision on dropping the legacy column.",
                outcome: "blocked",
              },
              location,
            );
            const request = yield* onlyTurn();
            assert.deepEqual(recorded, {
              ok: true,
              command: "sessions.reply",
              status: "report-recorded",
              target: { kind: "cake-chat" },
              threadId: request.threadId,
              replyToMessageId: request.requestMessageId,
              expectsResponse: false,
            });
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            yield* Deferred.await(f.received);
            assert.deepEqual(f.deliveries, ["prompt"]);
            const message = parseCrossSessionMessage(f.transcript[0] ?? "");
            assert.match(message?.text ?? "", /— blocked/);
            const state = yield* f.storage.state();
            assert.equal(state.coordinatorDigest?.length ?? 0, 0);
            assert.equal(state.completionInbox?.[0]?.kind, "blocked");
            assert.equal(state.spawnedSessions[0]?.lastReport?.status, "blocked");
          }),
        );
      }),
    );

    it.effect("failures and interruptions are digested, not delivered", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const created = yield* createFromChat([], null);
            yield* Deferred.await(f.entered);
            yield* Deferred.succeed(f.finish, {
              stopReason: "error",
              text: "",
              errorMessage: "Provider rejected the request",
            });
            yield* Deferred.await(f.settled);
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            assert.deepEqual(f.deliveries, []);
            const [item] = (yield* f.storage.state()).coordinatorDigest ?? [];
            assert.equal(item?.sessionId, created.sessionId);
            assert.equal(item?.status, "failed");
            assert.match(item?.summary ?? "", /Provider rejected/);
          }),
        );
      }),
    );

    it.effect("work interrupted by a restart is digested under the launch's policy", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            yield* assembleCoordinator();
            const sessionId = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
            yield* f.storage.registerSpawn({
              sessionId,
              projectPath: "/project",
              workingDirectory: "/project",
              requester: { sessionId: CAKE_CHAT_SESSION_ID, kind: "cake-chat", title: "Cake Chat" },
              reportDelivered: false,
              handoffSettled: false,
              resultDelivery: "notification",
            });
            yield* families.initialize("/cake/sessions", "/cake/resolved", () =>
              Effect.succeed(false),
            );
            const turn = yield* onlyTurn();
            assert.equal(turn.resultDelivery, "notification");
            yield* sessionFamilyCompletion.deliver(turn);
            assert.deepEqual(f.deliveries, []);
            const [item] = (yield* f.storage.state()).coordinatorDigest ?? [];
            assert.equal(item?.status, "interrupted");
            assert.equal(item?.summary, "canceled or interrupted");
          }),
        );
      }),
    );

    it.effect("interrupt results wait while the user is composing, then arrive", () =>
      Effect.gen(function* () {
        const f = yield* fixture();
        yield* f.run(
          Effect.gen(function* () {
            const presence = yield* CakeChatComposerPresence;
            yield* createFromChat([], "reply");
            yield* Deferred.await(f.entered);
            yield* Deferred.succeed(f.finish, { stopReason: "stop", text: resultText });
            yield* Deferred.await(f.settled);
            yield* presence.setComposing(true);
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            assert.deepEqual(f.deliveries, []);
            assert.equal((yield* onlyTurn()).reported, false);
            // Unsent text holds the report only for a bounded time.
            yield* TestClock.adjust(CAKE_CHAT_COMPOSING_HOLD_MS);
            assert.equal(yield* presence.holdsInterrupts(), false);
            yield* presence.setComposing(true);
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            assert.deepEqual(f.deliveries, []);
            yield* presence.setComposing(false);
            yield* sessionFamilyCompletion.deliver(yield* onlyTurn());
            yield* Deferred.await(f.received);
            assert.deepEqual(f.deliveries, ["prompt"]);
          }).pipe(Effect.provide(CakeChatComposerPresence.layer)),
        );
      }),
    );

    for (const coordinator of [CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")])
      it.effect.each(["reply", "notification", "ignore"] as const)(
        `a correlated request from ${coordinator} to an existing session obeys %s without a manual completion report`,
        (resultDelivery) =>
          Effect.gen(function* () {
            const f = yield* fixture();
            yield* f.run(
              Effect.gen(function* () {
                yield* assembleCoordinator(coordinator);
                const sessionId = "7d0f1e57-1b8e-4c31-9f2a-2f7a3e0c9b11";
                const worker = yield* (yield* CakeSessionRuntimes).acquire(
                  yield* projectOptions({ location, sessionId, newSession: false }),
                );
                const messageId = "0b9c2f7e-4d1a-4c6b-8f3e-5a2d9c1b7e40";
                yield* worker
                  .prompt(
                    encodeCrossSessionMessage("Check the flaky test.", {
                      version: 1,
                      messageId,
                      threadId: messageId,
                      sequence: 1,
                      expectsResponse: resultDelivery !== "ignore",
                      resultDelivery,
                      sender: { sessionId: coordinator, title: "Coordinator", kind: "cake-chat" },
                    }),
                  )
                  .pipe(Effect.forkScoped);
                yield* Deferred.await(f.entered);
                assert.equal(
                  (yield* f.storage.state()).turns.length,
                  resultDelivery === "ignore" ? 0 : 1,
                );
                yield* Deferred.succeed(f.finish, {
                  stopReason: "stop",
                  text: resultText,
                  entryId: "exact-existing-session-result",
                });
                yield* Deferred.await(f.settled);
                for (const turn of (yield* f.storage.state()).turns)
                  yield* sessionFamilyCompletion.deliver(turn);
                if (resultDelivery === "reply") {
                  yield* Deferred.await(f.received);
                  const text = f.chatTranscripts.get(coordinator)?.[0] ?? "";
                  assert.ok(
                    text.includes(messageReference(sessionId, "exact-existing-session-result")),
                  );
                  assert.equal(
                    parseCrossSessionMessage(text)?.metadata.replyToMessageId,
                    messageId,
                  );
                }
                assert.deepEqual(f.deliveries, resultDelivery === "reply" ? ["prompt"] : []);
                const inbox = (yield* f.storage.state()).coordinatorDigest ?? [];
                assert.equal(inbox.length, resultDelivery === "notification" ? 1 : 0);
                if (resultDelivery === "notification") {
                  assert.equal(inbox[0]?.coordinatorSessionId, coordinator);
                  assert.equal(
                    inbox[0]?.resultMessageRef,
                    messageReference(sessionId, "exact-existing-session-result"),
                  );
                }
                assert.equal((yield* f.storage.state()).spawnedSessions.length, 0);
              }),
            );
          }),
      );
  });
});
