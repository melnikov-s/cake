import { resolveCakeModelSelection } from "../../../src/domain/model-presets/cake-model-selection";
import type {
  CakeModelChoice,
  CakeModelSelection,
  ExplicitCakeModelSelection,
} from "../../../src/contracts/model-presets/cake-model-selection";
import * as projectTodos from "../../../src/domain/projects/projectTodos";
import { emptyChatMemory } from "../helpers/chatForkFixture";
import { fork as forkAgentContext } from "../../../src/domain/subagents/agentContextFork";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import {
  prepareTasks,
  type SubagentParentRuntime,
} from "../../../src/domain/subagents/subagentTaskPreparation";
import * as subagentLifetime from "../../../src/domain/subagents/subagentLifetime";
import * as subagentObservation from "../../../src/domain/subagents/subagentObservation";
import { requireHandle } from "../../../src/domain/subagents/subagentHandleState";
import * as subagentInputs from "../../../src/domain/subagents/subagentInputs";
import * as subagentData from "../../../src/contracts/subagents/subagent-data";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import { ProjectTodoReports } from "../../../src/services/projects/ProjectTodoReports";
import { makeSubagentStorageTestLayer } from "../helpers/subagentStorageFixture";
import type {
  SubagentRecord,
  SubagentHistory,
} from "../../../src/services/storage/SubagentStorage";
import { makeRuntimeRecoveryStorageTestLayer } from "../helpers/piRuntimeFixture";
import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { describe, vi } from "vitest";
import { cakeOperationImageResult } from "../../../src/contracts/agent/cake-operation";
import type { TaskInputReference } from "../../../src/contracts/conversations/task-input";
import {
  attachmentLink,
  type MessageOperationControl,
} from "../../../src/contracts/conversations/message-reference";
import type { SubagentAttachmentFactory } from "../../../src/contracts/subagents/subagent-attachments";
import { createAgentControlOperations } from "../../../src/domain/subagents/cake-subagent-operations";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { createSubagentParentTool } from "../../../src/services/pi/subagent-parent-tool";
import { createCakeToolDefinition } from "../../../src/services/pi/runtime/cake-session-runtime-capabilities";
import { configureCakeSessionRuntime } from "../../../src/layers/CakeOperations";
import type { SubagentControlRequirements } from "../../../src/domain/subagents/subagentControl";
import {
  makeSubagentControl,
  makeSubagentParent,
} from "../../../src/domain/subagents/subagentControl";
import { TaskInputStorage } from "../../../src/services/storage/TaskInputStorage";
import { AttachmentUploadError } from "../../../src/contracts/filesystem/attachment-uploads-errors";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { shareRuns } from "../helpers/sharedRun";
import { bob } from "../../fixtures/shared-integration";
import { TestClock } from "effect/testing";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import * as pendingReports from "../../../src/domain/conversations/pendingReports";
import { subagentLink } from "../../../src/contracts/subagents/subagent-reference";
import { shortenLink } from "../../../src/contracts/agent/agent-ids";
import { pendingReportRef } from "../../../src/contracts/conversations/pending-report";
import { subagentCompletionMessage } from "../../../src/contracts/subagents/subagent-report";
import type { PiTurnResult } from "../../../src/contracts/pi/turn-result-data";
import { splitContextReminders } from "../../../src/services/pi/runtime/session-context-reminders";
import * as subagents from "../../../src/domain/subagents/subagents";
import { parseCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import { queuedPrompts } from "../../../src/renderer/lib/queued-prompts";
import { projectQueuedMessages } from "../../../src/services/pi/runtime/queued-message-projection";
import { projectSessionEntries } from "../../../src/services/pi/runtime/session-projection";
import { RuntimeRecoveryInput } from "../../../src/services/storage/RuntimeRecoveryStorage";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationStateValue,
} from "../../../src/contracts/application/application-data";
import {
  uiPartSchema,
  type ConversationSnapshot,
  type UiPart,
} from "../../../src/contracts/conversations/session-contract";
import {
  makeCakeSessionRuntimesLayer,
  type CakeSessionRuntimesAdapter,
} from "../../../src/services/pi/CakeSessionRuntimes";
import {
  SessionRuntimeError,
  type CakeSessionRuntimeAcquireOptions,
  CakeSessionRuntimes,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import type { CakeSessionRuntimeSetup } from "../../../src/services/integrations/CakeSessionRuntimes";
import type { CakeSessionRuntime } from "../../../src/services/pi/runtime/cake-session-runtime";
import {
  readOnlySubagentSystemPrompt,
  subagentSystemPrompt,
} from "../../../src/services/agent/subagent-system-prompt";
import {
  SubagentCoordinator,
  SubagentCoordinatorLive,
  activityOf,
} from "../../../src/services/subagents/SubagentCoordinator";
import {
  makeSubagentEnvironmentLayer,
  SubagentEnvironment,
} from "../../../src/services/subagents/SubagentEnvironment";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";
import { unusedTemplate } from "../helpers/unusedTemplate";

const applicationValue: ApplicationStateValue = {
  ...defaultApplicationState(),
  globalCustomInstructions: "UNIVERSAL_SCOPE",
  userSessionInstructions: "USER_SCOPE",
  delegatedSessionInstructions: "DELEGATED_SCOPE",
  cakeChatPreferences: { instructions: "DURABLE_SCOPE" },
  projects: ["/project", "/another", "/repo/src/system/agents"].map((path) => ({
    path,
    name: path.slice(1),
    addedAt: "2026-01-01T00:00:00.000Z",
    lastOpenedAt: "2026-01-01T00:00:00.000Z",
  })),
};

const parentSnapshot: ConversationSnapshot = {
  workspacePath: "/project",
  sessionId: "parent",
  sessionFile: "/sessions/parent.jsonl",
  parts: [],
  model: { provider: "test", id: "model", name: "Model" },
  models: [
    {
      provider: "test",
      providerName: "Test",
      id: "model",
      name: "Model",
      reasoning: true,
      availableThinkingLevels: ["off"],
      fastMode: true,
      input: ["text"],
      authenticated: true,
      available: true,
      authTypes: [],
    },
  ],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
};

const applicationLayer = Layer.effect(
  ApplicationState,
  Effect.gen(function* () {
    const projection = yield* SubscriptionRef.make({ revision: 0, state: applicationValue });
    return ApplicationState.of({
      todoLifecycle: ApplicationState.makeTodoLifecycle(),
      initialize: () => Effect.succeed(applicationValue),
      current: () => SubscriptionRef.get(projection).pipe(Effect.map((value) => value.state)),
      snapshot: () => SubscriptionRef.getUnsafe(projection).state,
      changes: () => SubscriptionRef.changes(projection),
      transact: (transition) =>
        SubscriptionRef.updateAndGetEffect(projection, (current) =>
          transition(current.state).pipe(
            Effect.map((state) => ({ revision: current.revision + 1, state })),
          ),
        ).pipe(Effect.map((value) => value.state)),
    });
  }),
);

interface Fixture {
  readonly layer: Layer.Layer<
    | IntegrationRegistry
    | ApplicationState
    | CakeSessionRuntimes
    | SubagentCoordinator
    | SubagentEnvironment
    | SessionFamilyStorage
    | TaskInputStorage
  >;
  readonly parentOptions: CakeSessionRuntimeAcquireOptions;
  readonly childStarted: Queue.Queue<string>;
  readonly persisted: Map<string, () => ConversationSnapshot>;
  readonly familyFiles: Map<string, string>;
  readonly childTurns: Queue.Queue<{
    sessionId: string;
    turnId?: string;
    text: string;
    gate: Deferred.Deferred<void>;
  }>;
  readonly childGates: Ref.Ref<ReadonlyMap<string, Deferred.Deferred<void>>>;
  readonly constructions: Ref.Ref<number>;
  readonly constructedOptions: Ref.Ref<ReadonlyArray<CakeSessionRuntimeSetup>>;
  readonly active: Ref.Ref<number>;
  readonly maximumActive: Ref.Ref<number>;
  readonly completionRecipients: Ref.Ref<readonly string[]>;
  readonly completions: Ref.Ref<ReadonlyArray<unknown>>;
  readonly changed: Queue.Queue<void>;
  readonly reports: Queue.Queue<unknown>;
  readonly parentMessages: Ref.Ref<ReadonlyArray<string>>;
  readonly parentOrigins: Ref.Ref<ReadonlyArray<InternalInput | undefined>>;
  readonly childPrompts: Ref.Ref<
    ReadonlyArray<{
      sessionId: string;
      text: string;
      delivery?: string;
      markdown?: boolean;
      internal?: InternalInput;
    }>
  >;
}

const makeFixture = Effect.fn("SubagentsTest.makeFixture")(function* (
  failStart = false,
  initialWorkers: readonly SubagentRecord[] = [],
  finalAnswer?: string,
  initialHistory: readonly SubagentHistory[] = [],
  savedTranscripts = new Map<string, () => ConversationSnapshot>(),
  /** What Pi's final assistant message of each worker run reports. */
  childTurnResult?: PiTurnResult,
  familyFiles = new Map<string, string>(),
  /** The worker's whole transcript, which the test writes as its turns go. */
  transcript?: UiPart[],
): Effect.fn.Return<Fixture> {
  const run = Effect.runPromiseWith(yield* Effect.context());
  const changed = yield* Queue.unbounded<void>();
  const persisted = savedTranscripts;
  const childStarted = yield* Queue.unbounded<string>();
  const childTurns = yield* Queue.unbounded<{
    sessionId: string;
    turnId?: string;
    text: string;
    gate: Deferred.Deferred<void>;
  }>();
  const childGates = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<void>>>(new Map());
  const constructions = yield* Ref.make(0);
  const constructedOptions = yield* Ref.make<ReadonlyArray<CakeSessionRuntimeSetup>>([]);
  const active = yield* Ref.make(0);
  const maximumActive = yield* Ref.make(0);
  const completionRecipients = yield* Ref.make<readonly string[]>([]);
  const completions = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const reports = yield* Queue.unbounded<unknown>();
  const parentMessages = yield* Ref.make<ReadonlyArray<string>>([]);
  const parentOrigins = yield* Ref.make<ReadonlyArray<InternalInput | undefined>>([]);
  const childPrompts = yield* Ref.make<
    ReadonlyArray<{
      sessionId: string;
      text: string;
      delivery?: string;
      markdown?: boolean;
      internal?: InternalInput;
    }>
  >([]);

  const runtime = (options: CakeSessionRuntimeSetup): CakeSessionRuntime => {
    const sessionId = options.sessionId ?? "parent";
    const isParent = !options.auxiliary;
    let streaming = false;
    let answered = initialWorkers.some(
      (worker) => worker.privateSessionId === sessionId && worker.status === "complete",
    );
    let activeTurnIds: string[] = [];
    const snapshot = (): ConversationSnapshot => ({
      ...parentSnapshot,
      sessionId,
      sessionFile: options.ephemeral ? "" : `/sessions/${sessionId}.jsonl`,
      workspacePath: options.cwd,
      parts:
        !isParent && transcript
          ? [...transcript]
          : options.auxiliary && !options.tools?.includes("edit")
            ? [
                {
                  id: "system",
                  kind: "context",
                  title: "System prompt",
                  text: "PRIVATE_WORKER_CONTEXT",
                },
                {
                  id: "read",
                  kind: "tool",
                  name: "read",
                  input: "config.ts",
                  output: "PRIVATE_TOOL_OUTPUT",
                  state: "success",
                },
                ...(answered
                  ? [
                      {
                        id: "answer",
                        kind: "text" as const,
                        role: "assistant" as const,
                        status: "complete" as const,
                        text: finalAnswer ?? "Evidence: config.ts:12 defines the setting.",
                      },
                    ]
                  : []),
              ]
            : answered && finalAnswer
              ? [
                  {
                    id: "answer",
                    kind: "text",
                    role: "assistant",
                    status: "complete",
                    text: finalAnswer,
                  },
                ]
              : [],
      streaming,
    });
    persisted.set(sessionId, snapshot);
    return {
      sessionId,
      sessionFile: `/sessions/${sessionId}.jsonl`,
      get streaming() {
        return streaming;
      },
      executingTurnIds: () => activeTurnIds,
      getReviewParentContext: () => ({
        sessionId,
        sessionFile: `/sessions/${sessionId}.jsonl`,
        systemPrompt: "test",
        activeTools: ["read", "bash", "edit", "write", "cake"],
      }),
      snapshot: async () => snapshot(),
      setQueuePaused: async () => undefined,
      listQueuedMessages: async () => ({ steering: [], followUp: [] }),
      pendingMessages: async () => ({ items: [] }),
      reorderPendingMessage: async () => ({ items: [] }),
      clearQueue: async () => ({ steering: [], followUp: [] }),
      cancelSteering: async () => ({ steering: [], followUp: [] }),
      updateQueuedMessage: async () => ({ steering: [], followUp: [] }),
      removeQueuedMessage: async () => ({ steering: [], followUp: [] }),
      steerQueuedMessage: async () => ({ steering: [], followUp: [] }),
      sendQueuedMessageNow: async () => ({
        queued: { steering: [], followUp: [] },
        abortedTurnIds: [],
      }),
      prompt: async (
        text,
        delivery,
        _attachments,
        markdown,
        turnId,
        _presentationMode,
        _automaticTitle,
        _responseMode,
        internal,
      ) => {
        // Worker reports reach the parent as ordinary queued input, like a user message.
        if (isParent && internal?._tag === "SubagentCompletion") {
          // The admission identity is delivery metadata, not part of the worker's result.
          const result = Object.fromEntries(
            Object.entries(internal.details as object).filter(([key]) => key !== "completionId"),
          );
          await run(Ref.update(completionRecipients, (ids) => [...ids, sessionId]));
          await run(Ref.update(completions, (values) => [...values, result]));
          await run(Queue.offer(changed, undefined));
          await run(Queue.offer(reports, result));
          return;
        }
        if (isParent) {
          await run(Ref.update(parentOrigins, (values) => [...values, internal]));
          await run(Ref.update(parentMessages, (values) => [...values, text]));
          await run(Queue.offer(changed, undefined));
          return;
        }
        await run(
          Ref.update(childPrompts, (values) => [
            ...values,
            { sessionId, text, delivery, markdown, ...(internal ? { internal } : {}) },
          ]),
        );
        if (turnId) activeTurnIds = [...activeTurnIds, turnId];
        const gate = Deferred.makeUnsafe<void>();
        await run(Ref.update(childGates, (values) => new Map(values).set(sessionId, gate)));
        const now = await run(Ref.updateAndGet(active, (count) => count + 1));
        await run(Ref.update(maximumActive, (maximum) => Math.max(maximum, now)));
        streaming = true;
        await run(Queue.offer(childStarted, sessionId));
        await run(Queue.offer(childTurns, { sessionId, turnId, text, gate }));
        await run(Deferred.await(gate));
        activeTurnIds = turnId ? activeTurnIds.filter((id) => id !== turnId) : activeTurnIds;
        streaming = false;
        answered = true;
        if (turnId && childTurnResult) options.onTurnResult?.(turnId, childTurnResult);
        await run(Ref.update(active, (count) => count - 1));
        await run(Queue.offer(changed, undefined));
        options.onEvent({ type: "streaming", sessionId, streaming: false });
      },
      setUserMessageMarkdown: async () => undefined,
      queueCommand: async () => {
        throw new Error("Unexpected queueCommand");
      },
      inspectSession: async () => {
        throw new Error("Unexpected inspectSession");
      },
      compact: async () => undefined,
      abort: async () => {
        if (!isParent)
          options.onEvent({ type: "part-removed", sessionId, partId: "partial-answer" });
        const gate = (await run(Ref.get(childGates))).get(sessionId);
        if (gate) await run(Deferred.succeed(gate, undefined));
      },
      setModel: async () => undefined,
      setThinkingLevel: async () => undefined,
      applyConfiguration: async () => undefined,
      setFastMode: async () => undefined,
      setPiSetting: async () => undefined,
      recordReviewRun: () => undefined,
      rename: async () => undefined,
      fork: async () => ({
        sessionId: "fork",
        sessionFile: "/sessions/fork.jsonl",
        artifactPointers: [],
      }),
      toolPrune: async () => ({
        sessionId: "toolPrune",
        sessionFile: "/sessions/toolPrune.jsonl",
      }),
      navigate: async () => undefined,
      dispose: () => undefined,
    };
  };

  const adapter: CakeSessionRuntimesAdapter = {
    sessionIds: () => Stream.empty,
    catalog: () => Stream.empty,
    catalogEntry: (_query, id) =>
      Effect.succeed(
        id === "parent"
          ? {
              id,
              title: "Parent assistant session",
              created: "now",
              modified: "now",
              messageCount: 0,
              resolved: false,
            }
          : undefined,
      ),
    inspect: (target) =>
      Effect.sync(() => {
        const saved = persisted.get(target.sessionId)?.();
        return saved
          ? {
              ...saved,
              workspacePath: target.workingDirectory,
              sessionFile: saved.sessionFile ?? "/sessions/fixture.jsonl",
            }
          : undefined;
      }),
    createRuntime: (options) =>
      Ref.update(constructedOptions, (values) => [...values, options]).pipe(
        Effect.andThen(
          Ref.update(
            constructions,
            (count) => count + (options.sessionId?.startsWith("parent") ? 0 : 1),
          ),
        ),
        Effect.andThen(() =>
          failStart && options.auxiliary
            ? Effect.fail(
                new SessionRuntimeError({
                  operation: "create",
                  message: "Fixture worker failed to load",
                }),
              )
            : Effect.succeed(runtime(options)),
        ),
      ),
    changelog: () => Effect.succeed("# Changelog"),
  };
  const layer = Layer.mergeAll(
    Layer.mock(IntegrationRegistry, {}),
    fakeTaskInputStorage(),
    applicationLayer,
    makeCakeSessionRuntimesLayer(adapter).pipe(
      Layer.provide(makeRuntimeRecoveryStorageTestLayer()),
    ),
    SubagentCoordinatorLive.pipe(
      Layer.provide(makeSubagentStorageTestLayer(initialWorkers, initialHistory)),
    ),
    familyStorageHarness(familyFiles).layer,
    makeSubagentEnvironmentLayer({
      location: (workingDirectory) =>
        Effect.succeed({
          workingDirectory: workingDirectory ?? "/home",
          agentDirectory: "/agent",
          sessionDirectory: "/private-sessions",
        }),
    }),
  );
  const parentOptions = {
    profile: { _tag: "ProjectSession" as const },
    runtime: {
      cwd: "/project",
      agentDir: "/agent",
      sessionDir: "/sessions",
      sessionId: "parent",
      requestUi: async () => undefined,
    },
  };
  return {
    layer,
    parentOptions,
    childStarted,
    childTurns,
    persisted,
    familyFiles,
    childGates,
    constructions,
    constructedOptions,
    active,
    maximumActive,
    completions,
    completionRecipients,
    reports,
    changed,
    parentMessages,
    parentOrigins,
    childPrompts,
  };
});

const parent = (
  fixture: Fixture,
  parentSessionId = "parent",
  workingDirectory = "/project",
): SubagentParentRuntime => ({
  parentSessionId,
  workingDirectory,
  options: {
    ...fixture.parentOptions,
    runtime: {
      ...fixture.parentOptions.runtime,
      cwd: workingDirectory,
      sessionId: parentSessionId,
    },
  },
  runEffect: (effect) => Effect.runPromise(effect),
});

const completeChild = Effect.fn("SubagentsTest.completeChild")(function* (
  fixture: Fixture,
  sessionId: string,
) {
  const gate = (yield* Ref.get(fixture.childGates)).get(sessionId);
  assert.ok(gate);
  yield* Deferred.succeed(gate, undefined);
});

const cakeChatParent = (fixture: Fixture): SubagentParentRuntime => ({
  ...parent(fixture),
  parentSessionId: "parent-cake-chat",
  workingDirectory: "/home",
  options: {
    profile: { _tag: "CakeChatSession" },
    runtime: {
      ...fixture.parentOptions.runtime,
      sessionId: "parent-cake-chat",
      cwd: "/home",
      globalControl: { tools: [], invoke: async () => ({}) },
    },
  },
});

const imageReference: TaskInputReference = {
  kind: "input",
  id: "00000000-0000-4000-8000-000000000001",
  name: "diagram.png",
  mimeType: "image/png",
  byteLength: 68,
};
const textReference: TaskInputReference = {
  kind: "input",
  id: "00000000-0000-4000-8000-000000000002",
  name: "notes.txt",
  mimeType: "text/plain",
  byteLength: 15,
};
const tinyPng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

function makeAttachmentFixture() {
  const grants = new Map<string, TaskInputReference[]>();
  const forwards = vi.fn(async (owner: string, recipient: string, ids: readonly string[]) => {
    assert.equal(owner, "parent-cake-chat");
    const references = ids.map((id) => {
      const reference = [imageReference, textReference].find((item) => item.id === id);
      if (!reference) throw new Error("Attachment is not authorized");
      return reference;
    });
    grants.set(recipient, [
      ...new Map(
        [...(grants.get(recipient) ?? []), ...references].map((ref) => [ref.id, ref]),
      ).values(),
    ]);
    return references;
  });
  const reads = vi.fn(async (recipient: string, id: string) => {
    if (!grants.get(recipient)?.some((reference) => reference.id === id))
      throw new Error("Attachment is not authorized");
    return cakeOperationImageResult({ reference: { ...imageReference } }, [
      { type: "image", data: tinyPng, mimeType: "image/png" },
    ]);
  });
  const factory: SubagentAttachmentFactory = (owner, recipient) => ({
    forward: (ids) => forwards(owner, recipient, ids),
    control: {
      list: async () => ({
        references: (grants.get(recipient) ?? []).map((ref) => ({
          ...ref,
          reference: ref.id,
          deepLink: attachmentLink(recipient, ref.id),
        })),
        nextAfter: null,
      }),
      read: async (input) => reads(recipient, input.reference),
    },
  });
  return { factory: vi.fn(factory), forwards, reads, grants };
}

const workerRegistry = (options: CakeSessionRuntimeSetup) => {
  const runtime = configureCakeSessionRuntime(options);
  assert.ok(runtime.operations);
  return new CakeOperationRegistry(
    runtime.operations({
      host: { appendEntry: () => undefined },
      api: () => {
        throw new Error("No session authority granted");
      },
      sessionId: () => options.sessionId,
      getAvailableOfType: async () => [],
      resolveWidgetTemplate: unusedTemplate,
      publishSnapshot: async () => undefined,
    }),
  );
};
const invokeWorker = (registry: CakeOperationRegistry, command: string, input: object = {}) =>
  registry.invoke(
    { command, input },
    { signal: new AbortController().signal, toolCallId: "input-test", runtime: {} },
  );

const workerModelRegistry = () =>
  makeIntegrationRegistry({
    id: "scripted",
    name: "Scripted",
    open: async () => {
      throw new Error("Runtime provided by fixture");
    },
    models: {
      catalog: async () => ({
        providers: [{ id: "test", name: "Test" }],
        models: [
          {
            provider: "test",
            id: "model",
            name: "Model",
            options: [{ id: "tier", label: "Tier", type: "string" }],
          },
        ],
      }),
    },
  });

it.effect.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")])(
  "subagents.start preserves explicit and default worker ownership under %s",
  (parentId) =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const caller = cakeChatParent(fixture);
      const options = {
        ...caller.options,
        runtime: { ...caller.options.runtime, sessionId: parentId },
      };
      const pi = {
        provider: "test",
        modelId: "model",
        thinkingLevel: "off" as const,
        fastMode: false,
      };
      const plugin = { ...pi, integration: "scripted", options: { tier: "fast" } };
      const preset = { ...plugin, id: "00000000-0000-4000-8000-000000000001", name: "Inspector" };
      yield* Effect.gen(function* () {
        const context = yield* Effect.context<SubagentControlRequirements>();
        const control = makeSubagentControl({
          runEffect: (effect, signal) =>
            Effect.runPromise(Effect.provide(effect, context), { signal }),
        })(() => options, caller.workingDirectory);
        let subagentDefaultModel: CakeModelChoice = { source: "inherit" };
        const operations = new CakeOperationRegistry(
          createAgentControlOperations(
            control,
            () => parentId,
            (selection, launch) =>
              resolveCakeModelSelection(
                selection,
                { presets: [preset], subagentDefaultModel },
                pi,
                launch,
              ),
            true,
          ),
        );
        const start = (input: { model?: CakeModelSelection }) =>
          invokeWorker(operations, "subagents.start", { task: "Inspect", ...input });
        const verify = Effect.fn("SubagentsTest.verifyWorker")(function* (
          input: { model?: CakeModelSelection },
          expected: ExplicitCakeModelSelection,
          usesPreset = false,
        ) {
          const receipt = Schema.decodeUnknownSync(subagentData.SubagentStartReceipt)(
            (yield* Effect.promise(() => start(input))).json,
          );
          const id = yield* Queue.take(fixture.childStarted);
          const worker = (yield* Ref.get(fixture.constructedOptions)).find(
            (item) => item.sessionId === id,
          );
          assert.deepEqual(worker?.initialConfiguration, {
            ...expected,
            ...(usesPreset ? { preset: { id: preset.id } } : null),
          });
          const saved = yield* (yield* SubagentCoordinator).storage.get(receipt.handleId);
          assert.equal(saved?.parentSessionId, parentId);
          assert.equal(receipt.resolvedModel.integration, expected.integration);
          assert.deepEqual(receipt.resolvedModel.options, expected.options);
          assert.deepEqual(receipt.resolvedModel.fallbacks, []);
          assert.deepEqual(saved?.resolvedModel, receipt.resolvedModel);
          yield* completeChild(fixture, id);
          const report = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(fixture.reports),
          );
          assert.equal(report.status, "complete");
          assert.equal(report.handleId, receipt.handleId);
          assert.deepEqual(report.resolvedModel, receipt.resolvedModel);
        });
        yield* verify({}, pi);
        yield* verify({ model: plugin }, plugin);
        yield* verify({ model: preset.name }, plugin, true);
        subagentDefaultModel = { source: "preset", presetId: preset.id };
        yield* verify({}, plugin, true);
        subagentDefaultModel = { source: "model", model: plugin };
        yield* verify({}, plugin);
        yield* verify({ model: pi }, pi);
        const missing = { ...plugin, integration: "removed" };
        yield* Effect.promise(() =>
          assert.rejects(start({ model: missing }), /Integration unavailable: removed/),
        );
        subagentDefaultModel = { source: "model", model: missing };
        yield* Effect.promise(() => assert.rejects(start({}), /Integration unavailable: removed/));
        assert.equal((yield* Ref.get(fixture.childPrompts)).length, 6);
        assert.deepEqual(
          yield* Ref.get(fixture.completionRecipients),
          Array.from({ length: 6 }, () => parentId),
        );
      }).pipe(
        Effect.provideService(IntegrationRegistry, workerModelRegistry()),
        Effect.provide(fixture.layer),
      );
    }),
);

describe("subagent exact message references", () => {
  it.effect.each(
    (["running", "queued"] as const).flatMap((status) =>
      (["none", "resume"] as const).flatMap((continuation) =>
        (["session", "subagent"] as const).map((kind) => ({ status, continuation, kind })),
      ),
    ),
  )(
    "queues active $status $kind evidence with $continuation results and worker-scoped grants",
    ({ status, continuation, kind }) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture(false, [], "Evidence assessed");
        const ref =
          kind === "session"
            ? "cake://session/source?message=exact"
            : subagentLink("source-parent", "00000000-0000-4000-8000-000000000003", "exact");
        const outside =
          kind === "session"
            ? "cake://session/outside?message=private"
            : subagentLink("foreign-parent", "00000000-0000-4000-8000-000000000004", "private");
        const grants = new Map<string, readonly TaskInputReference[]>();
        const authorizeForward = vi.fn<TaskInputStorage["Service"]["authorizeForward"]>(
          (owner, refs, recipient) =>
            owner === "parent-cake-chat" && refs.every((id) => id === imageReference.id)
              ? Effect.succeed(refs.map((id) => `${recipient}:${id}`))
              : Effect.fail(
                  new AttachmentUploadError({
                    operation: "forward",
                    message: "Input is outside owner scope",
                  }),
                ),
        );
        const storage = fakeTaskInputStorage({
          authorizeForward,
          grant: (recipient, tokens) =>
            Effect.sync(() => {
              assert.ok(tokens.every((token) => token === `${recipient}:${imageReference.id}`));
              grants.set(recipient, [imageReference]);
              return [imageReference];
            }),
          list: (recipient) =>
            Effect.succeed({ references: grants.get(recipient) ?? [], nextAfter: null }),
          inspect: (recipient, input) =>
            grants.get(recipient)?.some((item) => item.id === input.reference)
              ? Effect.succeed({
                  kind: "image",
                  reference: imageReference,
                  mimeType: "image/png",
                  data: tinyPng,
                })
              : Effect.fail(
                  new AttachmentUploadError({ operation: "read", message: "No input grant" }),
                ),
        });
        const read = vi.fn<MessageOperationControl["read"]>(async (input) => {
          if (input.ref !== ref) throw new Error("Source is outside parent scope");
          return {
            message: {
              ref,
              link: ref,
              sessionId: "source",
              entryId: "exact",
              parentId: null,
              timestamp: "now",
              role: "user",
              active: true,
              inputRefs: [],
              hasImages: false,
            },
            text: "EXACT_EVIDENCE",
            totalChars: 14,
            offset: 0,
            nextOffset: null,
            truncated: false,
          };
        });
        yield* Effect.gen(function* () {
          const context = yield* Effect.context<SubagentControlRequirements>();
          const caller = cakeChatParent(fixture);
          const options = {
            ...caller.options,
            runtime: {
              ...caller.options.runtime,
              messageReferenceControl: {
                read,
                list: async () => {
                  throw new Error("No listing");
                },
                open: async () => {
                  throw new Error("No navigation");
                },
              },
            },
          };
          const control = makeSubagentControl({
            runEffect: (effect, signal) =>
              Effect.runPromise(Effect.provide(effect, context), { signal }),
          })(() => options, caller.workingDirectory);
          const registry = new CakeOperationRegistry(
            createAgentControlOperations(
              control,
              () => caller.parentSessionId,
              () => ({ provider: "test", modelId: "model", thinkingLevel: "off", fastMode: false }),
              true,
            ),
          );
          const blockers =
            status === "queued"
              ? yield* Effect.forEach([1, 2, 3, 4], () =>
                  subagents.start({ task: "Occupy slot", continuation: "none" }, caller),
                )
              : [];
          const blockerTurns = yield* Effect.forEach(blockers, () =>
            Queue.take(fixture.childTurns),
          );
          const signal = new AbortController().signal;
          const start = (task: string) =>
            Effect.promise(async () =>
              Schema.decodeUnknownSync(subagentData.SubagentStartReceipt)(
                await control.start({ task, continuation }, caller.parentSessionId, signal),
              ),
            );
          const intended = yield* start("Intended investigator");
          const sibling = yield* start("Independent investigator");
          const started =
            status === "running"
              ? [yield* Queue.take(fixture.childTurns), yield* Queue.take(fixture.childTurns)]
              : [];
          const coordinator = yield* SubagentCoordinator;
          const before = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
            intended.handleId,
          );
          assert.ok(before);
          const workerId = before.recovery.privateSessionId;
          const completionId = before.recovery.completionId;
          // Independent workers may begin in either order.
          const initial = started.find((turn) => turn.sessionId === workerId);
          const siblingTurn = started.find((turn) => turn.sessionId !== workerId);
          assert.equal(Boolean(initial && siblingTurn), status === "running");
          const followUp = (input: object) =>
            Effect.promise(() =>
              invokeWorker(registry, "subagents.follow-up", {
                handleId: intended.handleId,
                text: "Assess new evidence",
                ...input,
              }),
            );
          // Invalid refs and foreign handles never enqueue work or bypass attachment authorization.
          yield* Effect.promise(() =>
            assert.rejects(
              invokeWorker(registry, "subagents.follow-up", {
                handleId: intended.handleId,
                text: "Bad source",
                messageRefs: ["bad-ref"],
              }),
            ),
          );
          yield* Effect.promise(() =>
            assert.rejects(
              control.prompt(
                {
                  handleId: intended.handleId,
                  text: "Wrong owner",
                  delivery: "follow-up",
                  inputRefs: [imageReference.id],
                },
                "another-parent",
                signal,
              ),
              /does not belong/,
            ),
          );
          yield* Effect.promise(() =>
            assert.rejects(
              invokeWorker(registry, "subagents.follow-up", {
                handleId: intended.handleId,
                text: "Unauthorized input",
                inputRefs: [textReference.id],
              }),
              /outside owner scope/,
            ),
          );
          assert.equal(
            (yield* SubscriptionRef.get(coordinator.state)).handles.get(intended.handleId)?.recovery
              .pendingInputs.length,
            1,
          );
          yield* followUp({ inputRefs: [imageReference.id], messageRefs: [ref, outside] });
          const accepted = (yield* coordinator.storage.list()).find(
            (item) => item.handleId === intended.handleId,
          );
          assert.ok(accepted);
          assert.equal(accepted.status, status);
          assert.equal(accepted.completionId, completionId);
          assert.equal(accepted.continuation, continuation);
          assert.equal(accepted.pendingInputs.length, 2);
          assert.equal(accepted.pendingInputs[1]?.delivery, "follow-up");
          assert.deepEqual(accepted.inputReferences, [imageReference]);
          assert.deepEqual(accepted.messageReferences, [ref, outside]);
          assert.deepEqual(grants.get(workerId), [imageReference]);
          assert.equal(grants.size, 1);
          assert.equal(read.mock.calls.length, 0);
          assert.deepEqual(authorizeForward.mock.calls.at(-1), [
            caller.parentSessionId,
            [imageReference.id],
            workerId,
          ]);
          // Queued assignments retain ordering; running ones keep their original turn alive.
          if (blockerTurns[0]) yield* Deferred.succeed(blockerTurns[0].gate, undefined);
          const turns = initial
            ? [initial, yield* Queue.take(fixture.childTurns)]
            : [yield* Queue.take(fixture.childTurns), yield* Queue.take(fixture.childTurns)];
          const [assignment, evidence] = turns;
          assert.ok(assignment && evidence);
          assert.ok(turns.every((turn) => turn.sessionId === workerId));
          assert.ok(
            parseCrossSessionMessage(assignment.text)?.text.includes("Intended investigator"),
          );
          assert.ok(turns[1]?.text.includes(ref));
          assert.ok(turns[1]?.text.includes(imageReference.id));
          assert.ok(!turns[1]?.text.includes("EXACT_EVIDENCE"));
          const workerOptions = (yield* Ref.get(fixture.constructedOptions)).find(
            (item) => item.sessionId === workerId,
          );
          assert.ok(workerOptions);
          const worker = workerRegistry(workerOptions);
          yield* Effect.promise(() => invokeWorker(worker, "messages.read", { ref }));
          yield* Effect.promise(() =>
            assert.rejects(
              invokeWorker(worker, "messages.read", { ref: outside }),
              /outside parent scope/,
            ),
          );
          yield* Effect.promise(() =>
            assert.rejects(
              invokeWorker(worker, "messages.read", {
                ref:
                  kind === "session"
                    ? "cake://session/source?message=unselected"
                    : subagentLink(
                        "source-parent",
                        "00000000-0000-4000-8000-000000000003",
                        "unselected",
                      ),
              }),
              /not forwarded/,
            ),
          );
          const image = yield* Effect.promise(() =>
            invokeWorker(worker, "attachments.read", { reference: imageReference.id }),
          );
          assert.deepEqual(image.content[1], {
            type: "image",
            data: tinyPng,
            mimeType: "image/png",
          });
          yield* Deferred.succeed(assignment.gate, undefined);
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(intended.handleId)?.recovery.pendingInputs.length !== 1),
            ),
            Stream.runHead,
          );
          assert.equal((yield* Ref.get(fixture.completions)).length, 0);
          assert.ok(
            !(yield* (yield* SessionFamilyStorage).state()).deferredReferences?.some(
              (item) => item.id === completionId,
            ),
          );
          yield* Deferred.succeed(evidence.gate, undefined);
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(intended.handleId)?.completionDisposition !== "notified"),
            ),
            Stream.runHead,
          );
          assert.equal(
            (yield* Ref.get(fixture.completions)).length,
            continuation === "resume" ? 1 : 0,
          );
          assert.equal(
            ((yield* (yield* SessionFamilyStorage).state()).deferredReferences ?? []).filter(
              (item) => item.id === completionId,
            ).length,
            continuation === "none" ? 1 : 0,
          );
          yield* subagents.wait(caller.parentSessionId, intended.handleId);
          assert.equal(
            (yield* Ref.get(fixture.completions)).length,
            continuation === "resume" ? 1 : 0,
          );
          // Only the intended worker received the grant, including after a queued sibling starts.
          if (!siblingTurn) {
            const blocker = blockerTurns[1];
            assert.ok(blocker);
            yield* Deferred.succeed(blocker.gate, undefined);
          }
          const otherTurn = siblingTurn ?? (yield* Queue.take(fixture.childTurns));
          const otherOptions = (yield* Ref.get(fixture.constructedOptions)).find(
            (item) => item.sessionId === otherTurn.sessionId,
          );
          assert.ok(otherOptions);
          const other = workerRegistry(otherOptions);
          yield* Effect.promise(() =>
            assert.rejects(invokeWorker(other, "messages.read", { ref }), /not forwarded/),
          );
          yield* Effect.promise(() =>
            assert.rejects(
              invokeWorker(other, "attachments.read", { reference: imageReference.id }),
              /No input grant/,
            ),
          );
          yield* Effect.forEach([intended, sibling, ...blockers], (item) =>
            subagentLifetime.close(caller.parentSessionId, item.handleId),
          );
        }).pipe(Effect.provide(Layer.merge(fixture.layer, storage)));
      }),
  );

  it.effect.each(["session", "subagent"] as const)(
    "forwards $0 identities without reading and gates initial/follow-up reads to explicitly selected messages",
    (kind) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const first =
          kind === "session"
            ? "cake://session/source?message=entry-1"
            : subagentLink("source-parent", "00000000-0000-4000-8000-000000000003", "entry-1");
        const second =
          kind === "session"
            ? "cake://session/source?message=entry-2"
            : subagentLink("source-parent", "00000000-0000-4000-8000-000000000003", "entry-2");
        const read = vi.fn<MessageOperationControl["read"]>(async (input) => ({
          message: {
            ref: input.ref,
            link: input.ref,
            sessionId: "source",
            entryId: input.ref === first ? "entry-1" : "entry-2",
            parentId: null,
            timestamp: "now",
            role: "user",
            active: true,
            inputRefs: [{ ...imageReference }],
            hasImages: true,
          },
          text: "PRIVATE_SOURCE_TEXT",
          totalChars: 19,
          offset: 0,
          nextOffset: null,
          truncated: false,
        }));
        const source: MessageOperationControl = {
          read,
          list: async () => {
            throw new Error("Unexpected broad message listing");
          },
          open: async () => {
            throw new Error("Unexpected session navigation");
          },
        };
        const authorizeForward = vi.fn<TaskInputStorage["Service"]["authorizeForward"]>(() =>
          Effect.succeed([]),
        );
        yield* Effect.gen(function* () {
          const context = yield* Effect.context<SubagentControlRequirements>();
          const caller = cakeChatParent(fixture);
          const options = {
            ...caller.options,
            runtime: { ...caller.options.runtime, messageReferenceControl: source },
          };
          const control = makeSubagentControl({
            runEffect: (effect, signal) =>
              Effect.runPromise(Effect.provide(effect, context), { signal }),
          })(() => options, caller.workingDirectory);
          const receipt = Schema.decodeUnknownSync(subagentData.SubagentStartReceipt)(
            yield* Effect.promise(() =>
              control.start(
                { continuation: "resume", task: "Assess this exact source", messageRefs: [first] },
                caller.parentSessionId,
                new AbortController().signal,
              ),
            ),
          );
          const id = yield* Queue.take(fixture.childStarted);
          assert.equal(read.mock.calls.length, 0);
          assert.equal(authorizeForward.mock.calls.length, 0);
          const prompt = (yield* Ref.get(fixture.childPrompts)).at(-1)?.text ?? "";
          assert.ok(prompt.includes(first));
          assert.ok(!prompt.includes("PRIVATE_SOURCE_TEXT"));
          const worker = (yield* Ref.get(fixture.constructedOptions)).find(
            (value) => value.sessionId === id,
          );
          assert.ok(worker);
          assert.deepEqual(worker.allowedCakeOperations, [
            "attachments.list",
            "attachments.read",
            "messages.read",
          ]);
          const registry = workerRegistry(worker);
          assert.ok(!registry.help().includes("messages.list"));
          assert.ok(!registry.help().includes("messages.open"));
          yield* Effect.promise(() =>
            assert.rejects(
              invokeWorker(registry, "messages.read", { ref: second }),
              /not forwarded/,
            ),
          );
          assert.equal(read.mock.calls.length, 0);
          const result = yield* Effect.promise(() =>
            invokeWorker(registry, "messages.read", { ref: first, maxChars: 100 }),
          );
          assert.ok(result.text.includes("PRIVATE_SOURCE_TEXT"));
          assert.equal(read.mock.calls[0]?.[0].ref, first);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
          yield* Effect.promise(() =>
            control.prompt(
              {
                handleId: receipt.handleId,
                text: "Now assess this one",
                delivery: "follow-up",
                messageRefs: [second],
              },
              caller.parentSessionId,
              new AbortController().signal,
            ),
          );
          assert.equal(yield* Queue.take(fixture.childStarted), id);
          assert.equal(read.mock.calls.length, 1);
          const followUp = (yield* Ref.get(fixture.childPrompts)).at(-1)?.text ?? "";
          assert.equal(
            parseCrossSessionMessage(followUp)?.metadata.sender.sessionId,
            caller.parentSessionId,
          );
          assert.equal(parseCrossSessionMessage(followUp)?.metadata.sender.kind, "cake-chat");
          assert.ok(followUp.includes(second));
          assert.ok(!followUp.includes("PRIVATE_SOURCE_TEXT"));
          yield* Effect.promise(() => invokeWorker(registry, "messages.read", { ref: second }));
          assert.equal(read.mock.calls[1]?.[0].ref, second);
          assert.equal(authorizeForward.mock.calls.length, 2);
          assert.deepEqual(authorizeForward.mock.calls[0], ["source", [imageReference.id], id]);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
        }).pipe(
          Effect.provide(
            Layer.merge(
              fixture.layer,
              fakeTaskInputStorage({ authorizeForward, grant: () => Effect.succeed([]) }),
            ),
          ),
        );
      }),
  );
});

describe("subagent attachment references", () => {
  it.effect(
    "wires owner authorization and metadata grants through the production subagent control",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const authorizeForward = vi.fn<TaskInputStorage["Service"]["authorizeForward"]>(() =>
          Effect.succeed(["bound-grant-token"]),
        );
        const grant = vi.fn<TaskInputStorage["Service"]["grant"]>(() =>
          Effect.succeed([imageReference]),
        );
        const storage = fakeTaskInputStorage({ authorizeForward, grant });
        yield* Effect.gen(function* () {
          const context = yield* Effect.context<SubagentControlRequirements>();
          const caller = cakeChatParent(fixture);
          const control = makeSubagentControl({
            runEffect: (effect, signal) =>
              Effect.runPromise(Effect.provide(effect, context), { signal }),
          })(() => caller.options, caller.workingDirectory);
          yield* Effect.promise(() =>
            control.start(
              {
                continuation: "resume",
                task: "Inspect selected diagram",
                inputRefs: [imageReference.id],
              },
              caller.parentSessionId,
              new AbortController().signal,
            ),
          );
          const sessionId = yield* Queue.take(fixture.childStarted);
          assert.deepEqual(authorizeForward.mock.calls, [
            [caller.parentSessionId, [imageReference.id], sessionId],
          ]);
          assert.deepEqual(grant.mock.calls, [[sessionId, ["bound-grant-token"]]]);
          const options = (yield* Ref.get(fixture.constructedOptions)).find(
            (value) => value.sessionId === sessionId,
          );
          assert.ok(options?.attachmentReferenceControl);
          assert.deepEqual(options.allowedCakeOperations, ["attachments.list", "attachments.read"]);
          assert.ok(
            (yield* Ref.get(fixture.childPrompts)).at(-1)?.text.includes(imageReference.id),
          );
          yield* completeChild(fixture, sessionId);
          yield* Queue.take(fixture.reports);
        }).pipe(Effect.provide(Layer.merge(fixture.layer, storage)));
      }),
  );
  it.effect(
    "forwards exact selected metadata without reading and lets investigators explicitly inspect native pixels",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const attachments = makeAttachmentFixture();
        yield* Effect.gen(function* () {
          yield* subagents.start(
            {
              continuation: "resume",
              task: "Inspect this diagram",
              projectPath: "/project",
              inputRefs: [imageReference.id],
            },
            { ...cakeChatParent(fixture), attachments: attachments.factory },
          );
          const sessionId = yield* Queue.take(fixture.childStarted);
          assert.deepEqual(
            attachments.forwards.mock.calls.map(([owner, recipient, ids]) => [
              owner,
              recipient,
              ids,
            ]),
            [["parent-cake-chat", sessionId, [imageReference.id]]],
          );
          assert.equal(attachments.reads.mock.calls.length, 0);
          const prompt =
            (yield* Ref.get(fixture.childPrompts)).find((value) => value.sessionId === sessionId)
              ?.text ?? "";
          assert.match(prompt, /metadata only; content has not been inspected/);
          assert.ok(prompt.includes(imageReference.id));
          assert.ok(!prompt.includes(textReference.id));
          assert.ok(!prompt.includes(tinyPng));
          const options = (yield* Ref.get(fixture.constructedOptions)).find(
            (value) => value.sessionId === sessionId,
          );
          assert.ok(options);
          assert.equal(options.projectInvestigation, true);
          assert.equal(yield* Effect.promise(() => options.hasSharedInputs!()), true);
          const registry = workerRegistry(options);
          const listed = yield* Effect.promise(() => invokeWorker(registry, "attachments.list"));
          assert.ok(listed.text.includes(imageReference.id));
          assert.ok(listed.text.includes(attachmentLink(sessionId, imageReference.id)));
          assert.ok(!listed.text.includes(textReference.id));
          yield* Effect.promise(() =>
            assert.rejects(
              invokeWorker(registry, "attachments.read", { reference: textReference.id }),
              /not authorized/,
            ),
          );
          const image = yield* Effect.promise(() =>
            invokeWorker(registry, "attachments.read", { reference: imageReference.id }),
          );
          assert.deepEqual(image.content[1], {
            type: "image",
            data: tinyPng,
            mimeType: "image/png",
          });
          assert.ok(!JSON.stringify(image.details).includes(tinyPng));
          assert.ok(!image.text.includes(tinyPng));
          assert.equal(registry.help().includes("sessions.create"), false);
          yield* completeChild(fixture, sessionId);
          yield* Queue.take(fixture.reports);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "shares nothing implicitly, adds exact refs on follow-up and keeps independent workers isolated",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const attachments = makeAttachmentFixture();
        yield* Effect.gen(function* () {
          const caller = { ...cakeChatParent(fixture), attachments: attachments.factory };
          const first = yield* subagents.start(
            { continuation: "resume", task: "General question" },
            caller,
          );
          const firstId = yield* Queue.take(fixture.childStarted);
          const second = yield* subagents.start(
            { continuation: "resume", task: "Read notes", inputRefs: [textReference.id] },
            caller,
          );
          const secondId = yield* Queue.take(fixture.childStarted);
          assert.equal(attachments.grants.has(firstId), false);
          assert.deepEqual(attachments.grants.get(secondId), [textReference]);
          const firstOptions = (yield* Ref.get(fixture.constructedOptions)).find(
            (value) => value.sessionId === firstId,
          );
          assert.ok(firstOptions);
          assert.deepEqual(firstOptions.tools, ["read", "bash", "message_parent", "cake"]);
          const registry = workerRegistry(firstOptions);
          const empty = yield* Effect.promise(() => invokeWorker(registry, "attachments.list"));
          assert.ok(!empty.text.includes(imageReference.id));
          assert.ok(!empty.text.includes(textReference.id));
          yield* completeChild(fixture, firstId);
          yield* Queue.take(fixture.reports);
          yield* subagentInputs.prompt(
            "parent-cake-chat",
            first.handleId,
            "Now inspect the diagram",
            "follow-up",
            true,
            [imageReference.id],
          );
          assert.equal(yield* Queue.take(fixture.childStarted), firstId);
          assert.deepEqual(attachments.grants.get(firstId), [imageReference]);
          assert.deepEqual(attachments.grants.get(secondId), [textReference]);
          const added = yield* Effect.promise(() => invokeWorker(registry, "attachments.list"));
          assert.ok(added.text.includes(imageReference.id));
          assert.ok(!added.text.includes(textReference.id));
          assert.equal(attachments.factory.mock.calls.length, 2);
          assert.equal(attachments.reads.mock.calls.length, 0);
          const prompt = (yield* Ref.get(fixture.childPrompts)).at(-1)?.text ?? "";
          assert.ok(prompt.includes(imageReference.id));
          assert.ok(!prompt.includes(textReference.id));
          yield* completeChild(fixture, firstId);
          yield* Queue.take(fixture.reports);
          yield* completeChild(fixture, secondId);
          yield* Queue.take(fixture.reports);
          yield* subagentLifetime.close("parent-cake-chat", second.handleId);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("reports structured forwarding failures as readable SubagentErrors", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const attachments = makeAttachmentFixture();
      attachments.forwards.mockRejectedValueOnce(
        Object.assign(new Error("outer"), {
          message: { message: "Grant failed", issues: [{ message: "reference expired" }] },
        }),
      );
      const caller = { ...cakeChatParent(fixture), attachments: attachments.factory };
      const error = yield* subagents
        .start({ continuation: "resume", task: "Inspect", inputRefs: [imageReference.id] }, caller)
        .pipe(Effect.flip, Effect.provide(fixture.layer));
      assert.equal(error._tag, "SubagentError");
      assert.equal(error.message, "Grant failed: reference expired");
    }),
  );

  it.effect(
    "rejects unauthorized forwarding without starting a worker or consuming a follow-up turn",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const attachments = makeAttachmentFixture();
        yield* Effect.gen(function* () {
          const caller = { ...cakeChatParent(fixture), attachments: attachments.factory };
          const denied = yield* subagents
            .start({ continuation: "resume", task: "Inspect", inputRefs: ["missing"] }, caller)
            .pipe(Effect.flip);
          assert.match(denied.message, /not authorized/);
          assert.equal(yield* Ref.get(fixture.constructions), 0);
          const unavailable = yield* subagents
            .start(
              { continuation: "resume", task: "Inspect", inputRefs: [imageReference.id] },
              cakeChatParent(fixture),
            )
            .pipe(Effect.flip);
          assert.match(unavailable.message, /unavailable/);
          const receipt = yield* subagents.start(
            { continuation: "resume", task: "Inspect" },
            caller,
          );
          const id = yield* Queue.take(fixture.childStarted);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
          const rejected = yield* subagentInputs
            .prompt("parent-cake-chat", receipt.handleId, "Inspect missing", "follow-up", true, [
              "missing",
            ])
            .pipe(Effect.flip);
          assert.match(rejected.message, /not authorized/);
          assert.equal(yield* Queue.size(fixture.childStarted), 0);
          yield* subagentInputs.prompt(
            "parent-cake-chat",
            receipt.handleId,
            "Still available",
            "follow-up",
            true,
          );
          assert.equal(yield* Queue.take(fixture.childStarted), id);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
});

describe("agent-owned context forks", () => {
  it.effect(
    "investigation start atomically attaches supporting findings and rejects inaccessible IDs before publishing handles",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const caller = {
            ...cakeChatParent(fixture),
            parentSessionId: projectChatSessionId("/project"),
          };
          const standalone = yield* subagents.start(
            { task: "Investigate without an outcome link", projectPath: "/project" },
            caller,
          );
          assert.ok(standalone.handleId);
          assert.deepEqual((yield* projectTodos.list("/project")).items, []);
          const task = yield* projectTodos.create("/project", {
            title: "Outcome",
            description: "Investigation feeds implementation.",
          });
          const results = yield* Effect.all(
            ["Investigate", "Review"].map((phase) =>
              subagents.start({ task: phase, projectPath: "/project", todoId: task.id }, caller),
            ),
            { concurrency: "unbounded" },
          );
          const items = (yield* projectTodos.list("/project")).items;
          assert.equal(items.length, 1);
          assert.equal(items[0]?.associations.length, 2);
          assert.deepEqual(
            new Set(
              items[0]?.associations.map((link) =>
                link.kind === "subagent" ? link.handleId : "wrong-kind",
              ),
            ),
            new Set(results.map((result) => result.handleId)),
          );
          const other = yield* projectTodos.create("/another", {
            title: "Other project",
            description: "Inaccessible.",
          });
          const coordinator = yield* SubagentCoordinator;
          const before = (yield* SubscriptionRef.get(coordinator.state)).handles.size;
          const error = yield* subagents
            .start({ task: "Must not launch", projectPath: "/project", todoId: other.id }, caller)
            .pipe(Effect.flip);
          assert.match(error.message, /inaccessible/);
          assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, before);
          assert.equal((yield* projectTodos.read("/another", other.id)).associations.length, 0);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
  for (const projectPath of [undefined, "/project", "/another"]) {
    for (const { resultDelivery, attachTodo, actionable } of (
      ["notification", "reply", "ignore"] as const
    ).flatMap((resultDelivery) =>
      [false, true].flatMap((attachTodo) =>
        (attachTodo ? [false, true] : [false]).map((actionable) => ({
          resultDelivery,
          attachTodo,
          actionable,
        })),
      ),
    )) {
      it.effect(
        `inherits context and delivers ${resultDelivery} without a human thread or open pane (${projectPath ?? "global"}, linked=${attachTodo}, actionable=${actionable})`,
        () =>
          Effect.gen(function* () {
            const fixture = yield* makeFixture(
              false,
              [],
              "Findings with [exact source](cake://session/source?message=original)",
            );
            const sessionId = projectPath
              ? projectChatSessionId(projectPath)
              : CAKE_CHAT_SESSION_ID;
            const caller = {
              ...cakeChatParent(fixture),
              parentSessionId: sessionId,
              options: {
                ...cakeChatParent(fixture).options,
                runtime: {
                  ...cakeChatParent(fixture).options.runtime,
                  cwd: projectPath ?? "/home",
                  sessionId,
                },
              },
            };
            const sourceRef = subagentLink(
              sessionId,
              "00000000-0000-4000-8000-000000000003",
              "report",
            );
            const readSource = vi.fn<MessageOperationControl["read"]>(async () => ({
              message: {
                ref: sourceRef,
                link: sourceRef,
                sessionId,
                entryId: "report",
                parentId: null,
                timestamp: "now",
                role: "assistant",
                active: true,
                inputRefs: [],
                hasImages: false,
              },
              text: "EXACT_WORKER_REPORT",
              totalChars: 19,
              offset: 0,
              nextOffset: null,
              truncated: false,
            }));
            const root = projectPath ?? "/project";
            const worktree = {
              projectPath: root,
              worktreePath: "/managed/research",
              branch: "agent/research",
              baseBranch: "main",
              createdAt: "2026-01-01",
              state: "active" as const,
              parentWorktreePath: undefined,
              baseCommit: "base",
              resolvedFrom: undefined,
            };
            yield* Effect.gen(function* () {
              yield* Effect.gen(function* () {
                const context = yield* Effect.context<SubagentControlRequirements>();
                const forwardingCaller = makeSubagentParent(
                  {
                    ...caller.options,
                    runtime: {
                      ...caller.options.runtime,
                      messageReferenceControl: {
                        read: readSource,
                        list: async () => {
                          throw new Error("No broad history");
                        },
                        open: async () => {
                          throw new Error("No navigation");
                        },
                      },
                    },
                  },
                  sessionId,
                  caller.workingDirectory,
                  (effect, signal) =>
                    Effect.runPromise(Effect.provide(effect, context), { signal }),
                );
                const outcome = attachTodo
                  ? yield* projectTodos.create(root, {
                      title: "One outcome",
                      description: "Keep investigation and implementation together.",
                      needsAttention: actionable,
                      ...(actionable
                        ? { attentionReason: "Choose the next investigation priority" }
                        : null),
                    })
                  : undefined;
                const started = yield* forkAgentContext(
                  {
                    workspacePath: root,
                    ...(outcome ? { todoId: outcome.id } : null),
                    name: "Investigate",
                    worktreeName: "research",
                    initialPrompt: "Explicit details from the unfinished exchange",
                    messageRefs: [sourceRef],
                    resultDelivery,
                  },
                  forwardingCaller,
                  projectPath,
                  "tool-real-fork-call",
                );
                assert.ok(started.handleId);
                assert.equal(started.ref, subagentLink(sessionId, started.handleId));
                assert.equal("sessionId" in started, false);
                assert.equal("thread" in started, false);
                assert.equal("turnId" in started, false);
                const child = yield* Queue.take(fixture.childStarted);
                const coordinator = yield* SubagentCoordinator;
                const before = yield* coordinator.storage.get(started.handleId);
                assert.equal(before?.parentSessionId, sessionId);
                assert.equal(before?.parentProfile, "CakeChatSession");
                assert.equal(before?.anchorPartId, "tool-real-fork-call");
                assert.equal(before?.allowMutations, false);
                assert.deepEqual(before?.messageReferences, [sourceRef]);
                assert.equal(readSource.mock.calls.length, 0);
                const options = (yield* Ref.get(fixture.constructedOptions)).find(
                  (item) => item.sessionId === child,
                );
                assert.ok(options);
                const guidance = yield* Effect.promise(() => options.personalInstructions!());
                assert.equal(guidance.split("UNIVERSAL_SCOPE").length - 1, 1);
                assert.match(guidance, /DELEGATED_SCOPE/);
                assert.doesNotMatch(guidance, /USER_SCOPE|DURABLE_SCOPE/);
                // It works in a checkout of its own, so it reads that project's instructions.
                assert.equal(options?.isolatedSystemPrompt, undefined);
                assert.equal(options?.projectInvestigation, true);
                assert.equal(options?.allowMutations, false);
                assert.equal(options?.newSession, true);
                assert.equal(options?.cwd, "/managed/research");
                const worker = workerRegistry(options);
                const source = yield* Effect.promise(() =>
                  invokeWorker(worker, "messages.read", { ref: sourceRef }),
                );
                assert.ok(source.text.includes("EXACT_WORKER_REPORT"));
                yield* Effect.promise(() =>
                  assert.rejects(
                    invokeWorker(worker, "messages.read", {
                      ref: subagentLink(
                        sessionId,
                        "00000000-0000-4000-8000-000000000003",
                        "unselected",
                      ),
                    }),
                    /not forwarded/,
                  ),
                );
                const initialInput = (yield* Ref.get(fixture.childPrompts))[0];
                assert.ok(initialInput?.text.includes("unfinished exchange"));
                assert.ok(initialInput?.text.includes("Assignment guidance"));
                assert.ok(initialInput?.internal?._tag === "UserWithReminders");
                assert.equal(
                  initialInput.internal.userText,
                  "Explicit details from the unfinished exchange",
                );
                assert.ok(initialInput.internal.text.includes("Assignment guidance"));
                yield* completeChild(fixture, child);
                yield* SubscriptionRef.changes(coordinator.state).pipe(
                  Stream.filter(
                    (state) =>
                      !(
                        state.handles.get(started.handleId)?.status !== "complete" ||
                        state.handles.get(started.handleId)?.completionDisposition !==
                          (resultDelivery === "ignore" ? "waited" : "notified")
                      ),
                  ),
                  Stream.runHead,
                );
                yield* FiberMap.awaitEmpty(coordinator.fibers);
                const saved = yield* coordinator.storage.get(started.handleId);
                assert.ok(saved);
                assert.equal(saved.status, "complete");
                const tasks = (yield* projectTodos.list(root)).items;
                assert.equal(tasks.length, attachTodo ? 1 : 0);
                if (attachTodo) {
                  assert.equal(tasks[0]?.state, "open");
                  assert.equal(tasks[0]?.needsAttention, actionable);
                  assert.equal(tasks[0]?.associations.length, 1);
                  const association = tasks[0]?.associations[0];
                  assert.ok(association?.kind === "subagent");
                  assert.equal(association.parentSessionId, sessionId);
                  assert.equal(association.handleId, started.handleId);
                  assert.equal(
                    tasks[0]?.associations.some((link) => link.kind === "session"),
                    false,
                  );
                }
                const storage = yield* SessionFamilyStorage;
                const notices = (yield* storage.state()).deferredReferences ?? [];
                assert.equal(notices.length, resultDelivery === "notification" ? 1 : 0);
                assert.equal(
                  (yield* Ref.get(fixture.completions)).length,
                  resultDelivery === "reply" ? 1 : 0,
                );
                assert.deepEqual(yield* Ref.get(fixture.parentMessages), []);
                const held = attachTodo && actionable && projectPath !== undefined;
                if (held && resultDelivery === "notification") {
                  assert.equal(notices[0]?.attentionTodoId, outcome?.id);
                  assert.equal(notices[0]?.source?.messageId, "answer");
                  assert.ok(notices[0]?.text.includes("cake://session/source?message=original"));
                  assert.deepEqual((yield* pendingReports.list(sessionId, {})).items, []);
                }
                if (!held && resultDelivery === "notification") {
                  const listed = yield* pendingReports.list(sessionId, {});
                  assert.equal(
                    listed.items[0]?.ref,
                    subagentLink(sessionId, started.handleId, "answer"),
                  );
                  const read = yield* pendingReports.read(sessionId, { id: saved.completionId });
                  assert.ok(read.text.includes("cake://session/source?message=original"));
                  assert.equal(notices[0]?.source?.messageId, "answer");
                }
                // Reopen from persisted metadata/history in a fresh coordinator. No launch pane
                // or renderer connection is present on either side of this lifecycle.
                const restarted = yield* makeFixture(
                  false,
                  [saved],
                  "Findings",
                  [],
                  fixture.persisted,
                  undefined,
                  fixture.familyFiles,
                );
                yield* Effect.gen(function* () {
                  yield* subagents.restore(saved, forwardingCaller, true);
                  yield* subagents.restore(saved, forwardingCaller, true);
                  assert.equal(readSource.mock.calls.length, 1);
                  yield* requireHandle(sessionId, saved.handleId);
                  const restoredOptions = (yield* Ref.get(restarted.constructedOptions)).find(
                    (item) => item.sessionId === saved.privateSessionId,
                  );
                  assert.ok(restoredOptions);
                  const restoredSource = yield* Effect.promise(() =>
                    invokeWorker(workerRegistry(restoredOptions), "messages.read", {
                      ref: sourceRef,
                    }),
                  );
                  assert.ok(restoredSource.text.includes("EXACT_WORKER_REPORT"));
                  assert.deepEqual(yield* Ref.get(restarted.completions), []);
                  assert.equal(
                    (yield* (yield* SubagentCoordinator).storage.get(saved.handleId))
                      ?.parentSessionId,
                    sessionId,
                  );
                  assert.deepEqual(yield* Ref.get(restarted.childPrompts), []);
                  const retainedNotices =
                    (yield* (yield* SessionFamilyStorage).state()).deferredReferences ?? [];
                  assert.equal(retainedNotices.length, resultDelivery === "notification" ? 1 : 0);
                  if (held && resultDelivery === "notification") {
                    assert.equal(retainedNotices[0]?.attentionTodoId, outcome?.id);
                    assert.ok(
                      retainedNotices[0]?.text.includes("cake://session/source?message=original"),
                    );
                  }
                  if (!held && resultDelivery === "notification") {
                    const listed = yield* pendingReports.list(sessionId, {});
                    assert.equal(
                      listed.items[0]?.ref,
                      subagentLink(sessionId, started.handleId, "answer"),
                    );
                    const read = yield* pendingReports.read(sessionId, { id: saved.completionId });
                    assert.ok(read.text.includes("cake://session/source?message=original"));
                  }
                }).pipe(Effect.provide(Layer.fresh(restarted.layer)));
              });
            }).pipe(
              Effect.provide(
                Layer.mergeAll(
                  fixture.layer,
                  fakeProjectAccess({
                    isAllowed: () => Effect.succeed(true),
                    allow: () => Effect.void,
                  }),
                  fakePiModels(),
                  fakeManagedWorktrees({
                    createCheckout: () => Effect.succeed(worktree),
                    awaitSetup: () => Effect.void,
                  }),
                  fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) }),
                  emptyChatMemory,
                ),
              ),
            );
          }).pipe(Effect.scoped),
      );
    }
  }

  it.effect.each([
    { workspacePath: "/another", projectPath: "/project", allowed: true },
    { workspacePath: "/unregistered", projectPath: undefined, allowed: true },
    { workspacePath: "/project", projectPath: undefined, allowed: false },
  ])(
    "rejects unauthorized forks before context capture or worktree creation: $workspacePath",
    ({ workspacePath, projectPath, allowed }) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const caller = {
            ...cakeChatParent(fixture),
            parentSessionId: projectPath ? projectChatSessionId(projectPath) : CAKE_CHAT_SESSION_ID,
          };
          const error = yield* forkAgentContext(
            {
              workspacePath,
              name: "Research",
              worktreeName: "research",
              initialPrompt: "Investigate",
            },
            caller,
            projectPath,
          ).pipe(Effect.flip);
          assert.ok(error.message.includes("not authorized"));
          assert.equal(yield* Ref.get(fixture.constructions), 0);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              fixture.layer,
              fakeProjectAccess({ isAllowed: () => Effect.succeed(allowed) }),
              fakePiModels(),
              fakeManagedWorktrees(),
              fakeTaskInputStorage(),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );
});

describe("Cake Chat project investigators", () => {
  it.effect(
    "reports a failed runtime acquisition as failed-to-start with no invented worker activity",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture(true);
        yield* Effect.gen(function* () {
          yield* subagents.start(
            { continuation: "resume", task: "Cannot start" },
            cakeChatParent(fixture),
          );
          const report = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(fixture.reports),
          );
          assert.equal(report.status, "error");
          assert.equal(report.failurePhase, "start");
          assert.match(report.error ?? "", /Fixture worker failed to load/);
          assert.deepEqual(report.parts, []);
          assert.equal(yield* Queue.size(fixture.childStarted), 0);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
  it.effect(
    "a fork of a Project Chat keeps running after an FYI, which wakes nobody, and reports once",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture(false, [], "Startup waits on indexing.");
        const sessionId = projectChatSessionId("/project");
        const base = cakeChatParent(fixture);
        const caller = {
          ...base,
          parentSessionId: sessionId,
          workingDirectory: "/project",
          options: {
            ...base.options,
            runtime: { ...base.options.runtime, sessionId, cwd: "/project" },
          },
        };
        yield* Effect.gen(function* () {
          yield* forkAgentContext(
            {
              name: "Startup",
              initialPrompt: "Check slow startup",
              resultDelivery: "reply",
              workspacePath: "/project",
              worktreeName: "startup",
            },
            caller,
            "/project",
            "tool-launch",
          );
          const worker = yield* Queue.take(fixture.childTurns);
          const id = crypto.randomUUID();
          yield* sessionChats.deliver(
            {
              sessionId,
              text: "A passive note",
              attachments: [],
              renderUserMessageAsMarkdown: false,
              crossSession: {
                version: 1,
                messageId: id,
                threadId: id,
                sequence: 1,
                expectsResponse: false,
                resultDelivery: "ignore",
                sender: { sessionId: "other", kind: "project-session", title: "Other" },
              },
            },
            "fyi",
          );
          const storage = yield* SessionFamilyStorage;
          assert.equal((yield* storage.state()).passiveNotices?.[0]?.id, id);
          assert.deepEqual(yield* Ref.get(fixture.parentMessages), []);
          const coordinator = yield* SubagentCoordinator;
          const [running] = yield* coordinator.storage.list();
          assert.ok(running);
          assert.equal(running.privateSessionId, worker.sessionId);
          assert.equal(running.continuation, "resume");
          yield* Deferred.succeed(worker.gate, undefined);
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(running.handleId)?.completionDisposition !== "notified"),
            ),
            Stream.runHead,
          );
          assert.equal((yield* coordinator.storage.get(running.handleId))?.status, "complete");
          const [report, ...others] = yield* Ref.get(fixture.completions);
          assert.deepEqual(others, []);
          assert.match(JSON.stringify(report), /Startup waits on indexing/);
          assert.doesNotMatch(JSON.stringify(report), /PRIVATE_TOOL_OUTPUT/);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              fixture.layer,
              fakeProjectAccess({
                isAllowed: () => Effect.succeed(true),
                allow: () => Effect.void,
              }),
              fakePiModels(),
              emptyChatMemory,
              fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) }),
              fakeManagedWorktrees({
                createCheckout: () =>
                  Effect.succeed({
                    projectPath: "/project",
                    worktreePath: "/managed/startup",
                    branch: "agent/startup",
                    baseBranch: "main",
                    createdAt: "2026-01-01",
                    state: "active" as const,
                    parentWorktreePath: undefined,
                    baseCommit: "base",
                    resolvedFrom: undefined,
                  }),
                awaitSetup: () => Effect.void,
              }),
            ),
          ),
        );
      }).pipe(Effect.scoped),
  );
  it.effect(
    "starts project-free isolated research, delivers once, follows up on the same handle and expires",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const caller = { ...cakeChatParent(fixture), workingDirectory: "/unrelated-repository" };
          const receipt = yield* subagents.start(
            {
              continuation: "resume",
              task: "Compare Godot and Three.js",
              instructions: "Cite actually inspected sources",
            },
            caller,
          );
          const sessionId = yield* Queue.take(fixture.childStarted);
          const options = (yield* Ref.get(fixture.constructedOptions)).find(
            (item) => item.sessionId === sessionId,
          );
          assert.ok(options);
          assert.equal(options.personalInstructions, undefined);
          assert.equal(options.cwd, "/home");
          assert.equal(options.ephemeral, undefined);
          assert.equal(options.projectInvestigation, undefined);
          assert.deepEqual(options.tools, ["read", "bash", "message_parent"]);
          assert.equal(options.readOnly, true);
          assert.equal(options.isolatedSystemPrompt, readOnlySubagentSystemPrompt());
          assert.equal(receipt.projectPath, undefined);
          yield* completeChild(fixture, sessionId);
          const report = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(fixture.reports),
          );
          assert.equal(report.status, "complete");
          assert.equal(report.projectPath, undefined);
          assert.equal(report.parts.length, 1);
          yield* subagentInputs.prompt(
            "parent-cake-chat",
            receipt.handleId,
            "Compare deployment",
            "follow-up",
            true,
          );
          assert.equal(yield* Queue.take(fixture.childStarted), sessionId);
          yield* completeChild(fixture, sessionId);
          yield* Queue.take(fixture.reports);
          assert.equal(yield* Queue.size(fixture.reports), 0);
          assert.equal(yield* Ref.get(fixture.constructions), 1);
          yield* TestClock.adjust("30 minutes");
          const coordinator = yield* SubagentCoordinator;
          assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 0);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
  it.effect(
    "starts Cake Chat workers in scoped mutation mode only when allowMutations is set",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          yield* subagents.start(
            {
              continuation: "resume",
              task: "Kill the orphaned quick-serve Node servers",
              projectPath: "/another",
              instructions: "Report every PID you kill",
              allowMutations: true,
            },
            cakeChatParent(fixture),
          );
          const projectSession = yield* Queue.take(fixture.childStarted);
          const projectOptions = (yield* Ref.get(fixture.constructedOptions)).find(
            (item) => item.sessionId === projectSession,
          );
          assert.ok(projectOptions);
          assert.equal(projectOptions.projectInvestigation, true);
          assert.equal(projectOptions.allowMutations, true);
          assert.equal(projectOptions.readOnly, undefined);
          assert.equal(projectOptions.isolatedSystemPrompt, undefined);
          assert.ok(projectOptions.personalInstructions);
          assert.equal(projectOptions.tools, undefined);
          assert.match(
            (yield* Ref.get(fixture.childPrompts)).find(
              (value) => value.sessionId === projectSession,
            )?.text ?? "",
            /subject to your scoped mutation-mode system instructions/,
          );
          yield* completeChild(fixture, projectSession);
          yield* Queue.take(fixture.reports);

          yield* subagents.start(
            {
              continuation: "resume",
              task: "Update only /tmp/example.conf: set enabled=true, preserve other keys; verify the diff. Explicitly authorized by the user.",
              allowMutations: true,
            },
            cakeChatParent(fixture),
          );
          const researchSession = yield* Queue.take(fixture.childStarted);
          const researchOptions = (yield* Ref.get(fixture.constructedOptions)).find(
            (item) => item.sessionId === researchSession,
          );
          assert.ok(researchOptions);
          assert.equal(researchOptions.allowMutations, undefined);
          assert.equal(researchOptions.readOnly, undefined);
          assert.deepEqual(researchOptions.tools, ["read", "bash", "message_parent"]);
          assert.match(researchOptions.isolatedSystemPrompt ?? "", /Mutation mode/);
          assert.match(
            researchOptions.isolatedSystemPrompt ?? "",
            /explicitly authorized non-project file\/config edits/,
          );
          assert.match(
            researchOptions.isolatedSystemPrompt ?? "",
            /Never edit Cake\/Pi managed settings or credentials/,
          );
          assert.equal(researchOptions.projectInvestigation, undefined);
          assert.equal(researchOptions.newSession, true);
          assert.equal(researchOptions.cwd, "/home");
          assert.equal(researchOptions.slashCommands?.length, 0);
          assert.match(
            researchOptions.isolatedSystemPrompt ?? "",
            /Report changed files\/settings\/packages, commands, stopped processes \(PID\/command\), failures and omissions/,
          );
          assert.doesNotMatch(researchOptions.isolatedSystemPrompt ?? "", /Investigations only/);
          yield* completeChild(fixture, researchSession);
          yield* Queue.take(fixture.reports);

          const wrongCaller = yield* subagents
            .start(
              { continuation: "resume", task: "Kill processes", allowMutations: true },
              parent(fixture),
            )
            .pipe(Effect.flip);
          assert.match(wrongCaller.message, /allowMutations is available only to Cake Chat/);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
  it.effect("never expires a worker mid-turn and releases it once idle after its lifetime", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const coordinator = yield* SubagentCoordinator;
        const handleOf = (handleId: string) =>
          SubscriptionRef.get(coordinator.state).pipe(
            Effect.map((state) =>
              state.handles.get(Schema.decodeUnknownSync(subagentData.SubagentHandleId)(handleId)),
            ),
          );
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Long architecture audit", projectPath: "/another" },
          cakeChatParent(fixture),
        );
        const sessionId = yield* Queue.take(fixture.childStarted);

        // The initial turn outlives the handle lifetime.
        yield* TestClock.adjust("45 minutes");
        assert.equal((yield* handleOf(receipt.handleId))?.status, "running");
        assert.equal(yield* Queue.size(fixture.reports), 0);
        yield* completeChild(fixture, sessionId);
        const first = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* Queue.take(fixture.reports),
        );
        assert.equal(first.status, "complete");
        assert.match(JSON.stringify(first.parts), /config.ts:12/);

        // Once idle after its lifetime, the worker is released.
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter((state) => state.handles.size === 0),
          Stream.runHead,
        );
        assert.equal(yield* handleOf(receipt.handleId), undefined);
        const history = yield* subagentObservation.observeWorker({
          parentSessionId: "parent-cake-chat",
          handleId: receipt.handleId,
        });
        // The idle claim removes live ownership before the release checkpoint publishes.
        const released = yield* history.pipe(
          Stream.filter((activity) => activity?.released === true),
          Stream.runHead,
        );
        assert.match(JSON.stringify(released), /PRIVATE_TOOL_OUTPUT/);
        assert.ok(released._tag === "Some" && released.value?.released);
        assert.equal(released.value.resolved, true);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "reports a worker whose context ran out as an error with the reason, not its last narration",
    () =>
      Effect.gen(function* () {
        // The reported incident: the worker's final response was cut off at its context
        // limit, and its last visible text was mid-task narration.
        const narration =
          "Now let me set up the project folder structure and write the source-reading library.";
        const exhausted =
          "Context exhausted: 245,384 of 250,000 context tokens were in use, so the response was cut off before it finished.";
        const fixture = yield* makeFixture(false, [], narration, [], new Map(), {
          stopReason: "length",
          text: "",
          errorMessage: exhausted,
        });
        yield* Effect.gen(function* () {
          yield* subagents.start(
            { continuation: "resume", task: "Build the paper explainer site" },
            cakeChatParent(fixture),
          );
          const sessionId = yield* Queue.take(fixture.childStarted);
          const worker = (yield* Ref.get(fixture.constructedOptions)).find(
            (options) => options.sessionId === sessionId,
          );
          // The user's Project Session auto-compact choice never reaches a worker.
          assert.equal(worker?.alwaysAutoCompact, true);
          yield* completeChild(fixture, sessionId);
          const report = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(fixture.reports),
          );
          assert.equal(report.status, "error");
          assert.equal(report.error, exhausted);
          assert.deepEqual(report.parts, []);
          assert.equal(
            subagentCompletionMessage(report),
            `Background subagent error: Build the paper explainer site\n\n${exhausted}`,
          );
          // A Project Session parent keeps the worker's parts; the reason still leads.
          assert.doesNotMatch(
            subagentCompletionMessage({
              ...report,
              parts: [
                {
                  id: "narration",
                  kind: "text",
                  role: "assistant",
                  status: "complete",
                  text: narration,
                },
              ],
            }),
            /Now let me set up/,
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("keeps a follow-up running past the lifetime before releasing the idle worker", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const coordinator = yield* SubagentCoordinator;
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Initial pass" },
          cakeChatParent(fixture),
        );
        const sessionId = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, sessionId);
        yield* Queue.take(fixture.reports);
        yield* TestClock.adjust("20 minutes");
        yield* subagentInputs.prompt(
          "parent-cake-chat",
          receipt.handleId,
          "Dig deeper",
          "follow-up",
          true,
        );
        assert.equal(yield* Queue.take(fixture.childStarted), sessionId);
        yield* TestClock.adjust("3 hours");
        const during = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
          Schema.decodeUnknownSync(subagentData.SubagentHandleId)(receipt.handleId),
        );
        assert.equal(during?.status, "running");
        yield* completeChild(fixture, sessionId);
        const followUp = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* Queue.take(fixture.reports),
        );
        assert.equal(followUp.status, "complete");
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter((state) => state.handles.size === 0),
          Stream.runHead,
        );
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("validates registered project roots before constructing a worker", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        for (const projectPath of ["/missing", "/project/worktree", "/repo"])
          assert.ok(
            (yield* subagents
              .start(
                { continuation: "resume", task: "Inspect config", projectPath },
                cakeChatParent(fixture),
              )
              .pipe(Effect.flip)) instanceof subagentData.SubagentError,
          );
        assert.equal(yield* Ref.get(fixture.constructions), 0);
        const wrongCaller = yield* subagents
          .start(
            { continuation: "resume", task: "Inspect", projectPath: "/another" },
            parent(fixture),
          )
          .pipe(Effect.flip);
        assert.match(wrongCaller.message, /only to Cake Chat/);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("starts a worker in a registered subfolder Project without any approval", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        yield* subagents.start(
          {
            continuation: "resume",
            task: "Inspect the agents",
            projectPath: "/repo/src/system/agents",
          },
          cakeChatParent(fixture),
        );
        const sessionId = yield* Queue.take(fixture.childStarted);
        const constructed = yield* Ref.get(fixture.constructedOptions);
        assert.equal(constructed.at(-1)?.cwd, "/repo/src/system/agents");
        yield* completeChild(fixture, sessionId);
        assert.equal(
          Schema.decodeUnknownSync(subagentData.SubagentResult)(yield* Queue.take(fixture.reports))
            .status,
          "complete",
        );
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("aborts a queued follow-up before it can start on an existing private runtime", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const first = yield* subagents.start(
          { continuation: "resume", task: "First investigation", projectPath: "/another" },
          cakeChatParent(fixture),
        );
        const firstSession = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, firstSession);
        yield* Queue.take(fixture.reports);
        const blockers: string[] = [];
        for (let i = 0; i < 4; i++) {
          yield* subagents.start(
            { continuation: "resume", task: `Occupy slot ${i}`, projectPath: "/another" },
            cakeChatParent(fixture),
          );
          blockers.push(yield* Queue.take(fixture.childStarted));
        }
        yield* subagentInputs.prompt(
          "parent-cake-chat",
          first.handleId,
          "Must not start after cancellation",
          "follow-up",
          true,
        );
        yield* subagentLifetime.abort("parent-cake-chat", first.handleId);
        const cancelled = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* Queue.take(fixture.reports),
        );
        assert.equal(cancelled.handleId, first.handleId);
        assert.equal(cancelled.status, "aborted");
        assert.deepEqual(cancelled.parts, []);
        for (const sessionId of blockers) yield* completeChild(fixture, sessionId);
        yield* Effect.forEach(blockers, () => Queue.take(fixture.reports));
        assert.equal(yield* Queue.size(fixture.childStarted), 0);
        assert.equal(yield* Ref.get(fixture.active), 0);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "binds a persisted worker to the selected root and keeps its detailed activity private across async follow-ups",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const receipt = yield* subagents.start(
            {
              continuation: "resume",
              task: "Inspect config",
              projectPath: "/another",
              instructions: "Also explain the defaults",
            },
            cakeChatParent(fixture),
          );
          const sessionId = yield* Queue.take(fixture.childStarted);
          const options = (yield* Ref.get(fixture.constructedOptions)).find(
            (item) => item.sessionId === sessionId,
          );
          assert.ok(options);
          assert.equal(options.personalInstructions, undefined);
          assert.equal(options.cwd, "/another");
          assert.equal(options.readOnly, true);
          assert.equal(options.ephemeral, undefined);
          assert.equal(options.projectInvestigation, true);
          assert.equal(options.allowMutations, false);
          assert.equal(options.isolatedSystemPrompt, readOnlySubagentSystemPrompt());
          assert.equal(options.tools, undefined);
          assert.match(
            (yield* Ref.get(fixture.childPrompts)).find((value) => value.sessionId === sessionId)
              ?.text ?? "",
            /subject to your investigation-only system instructions/,
          );
          assert.equal(receipt.projectPath, "/another");
          const coordinator = yield* SubagentCoordinator;
          assert.equal(
            (yield* SubscriptionRef.get(coordinator.state)).handles.get(receipt.handleId)
              ?.parentSessionId,
            "parent-cake-chat",
          );
          yield* completeChild(fixture, sessionId);
          const first = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(fixture.reports),
          );
          assert.equal(first.parts.length, 1);
          assert.match(JSON.stringify(first), /config.ts:12/);
          assert.doesNotMatch(JSON.stringify(first), /PRIVATE_/);
          assert.match(
            JSON.stringify(
              (yield* SubscriptionRef.get(coordinator.state)).handles.get(receipt.handleId)?.parts,
            ),
            /PRIVATE_TOOL_OUTPUT/,
          );
          assert.equal(subagentData.SubagentResult.make(first).projectPath, "/another");
          const followUp = yield* subagentInputs.prompt(
            "parent-cake-chat",
            receipt.handleId,
            "Recheck the current default",
            "follow-up",
            true,
          );
          assert.equal(
            Schema.decodeUnknownSync(subagentData.SubagentStartReceipt)(followUp).handleId,
            receipt.handleId,
          );
          assert.equal(yield* Queue.take(fixture.childStarted), sessionId);
          yield* completeChild(fixture, sessionId);
          const second = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(fixture.reports),
          );
          assert.equal(second.parts.length, 1);
          assert.doesNotMatch(JSON.stringify(second), /PRIVATE_/);
          assert.equal(yield* Ref.get(fixture.constructions), 1);
          yield* subagentLifetime.close("parent-cake-chat", receipt.handleId);
          assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 0);
          const closed = yield* subagentInputs
            .prompt("parent-cake-chat", receipt.handleId, "Again", "follow-up", true)
            .pipe(Effect.flip);
          assert.match(closed.message, /released.*read-only/);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
});

describe("Subagents", () => {
  it.effect.each(["session", "global-chat", "project-chat"] as const)(
    "retains %s assistant provenance and detected Markdown through assignment, follow-up and recovery serialization, without relabeling user input",
    (source) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const caller =
            source === "session"
              ? parent(fixture)
              : {
                  ...cakeChatParent(fixture),
                  parentSessionId:
                    source === "global-chat"
                      ? CAKE_CHAT_SESSION_ID
                      : `project-chat:${"a".repeat(64)}`,
                  workingDirectory: "/project",
                };
          const markdown =
            '# Delegated assignment\n\n**Bold**, *emphasis*, `code`.\n\n- [ ] Check\n\n> Quote\n\n```ts\nconst test = "markdown";\n```';
          const receipt = yield* subagents.start({ task: markdown }, caller);
          const id = yield* Queue.take(fixture.childStarted);
          const coordinator = yield* SubagentCoordinator;
          const check = (input: RuntimeRecoveryInput, expectedText: string, markdown = true) => {
            const reloaded = Schema.decodeUnknownSync(Schema.fromJsonString(RuntimeRecoveryInput))(
              JSON.stringify(input),
            );
            assert.equal(reloaded.text, input.text);
            const parsed = parseCrossSessionMessage(reloaded.text);
            assert.ok(parsed);
            assert.equal(parsed.text, expectedText);
            assert.equal(parsed.metadata.sender.sessionId, caller.parentSessionId);
            assert.equal(
              parsed.metadata.sender.kind,
              source === "session" ? "project-session" : "cake-chat",
            );
            assert.equal(
              parsed.metadata.sender.title,
              source === "session"
                ? "Parent assistant session"
                : source === "global-chat"
                  ? "Cake Chat"
                  : "project / Project Chat",
            );
            assert.equal(parsed.metadata.resultDelivery, "ignore");
            const [queued] = projectQueuedMessages([], [reloaded.text]);
            assert.ok(queued?.kind === "text");
            assert.equal(queued.renderAs, markdown ? "markdown" : undefined);
            assert.equal(queued.crossSession?.sender.sessionId, caller.parentSessionId);
            // Rehydrated Pi entries use the same shared projection as live consumption.
            const [persisted] = projectSessionEntries([
              {
                type: "message",
                id: "assignment",
                parentId: null,
                timestamp: "now",
                message: { role: "user", content: reloaded.text, timestamp: 1 },
              },
            ]);
            assert.ok(persisted?.kind === "text");
            assert.equal(persisted.text, expectedText);
            assert.equal(persisted.role, "user");
            assert.equal(persisted.renderAs, markdown ? "markdown" : undefined);
            assert.deepEqual(persisted.crossSession, parsed.metadata);
          };
          let saved = (yield* coordinator.storage.list())[0];
          assert.ok(saved?.pendingInputs[0]);
          check(saved.pendingInputs[0], markdown);
          assert.equal(
            (yield* Ref.get(fixture.childPrompts)).at(-1)?.text,
            saved.pendingInputs[0].text,
          );
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
          yield* subagentInputs.prompt(
            caller.parentSessionId,
            receipt.handleId,
            markdown,
            "follow-up",
            true,
            undefined,
            undefined,
            undefined,
            "assistant",
          );
          assert.equal(yield* Queue.take(fixture.childStarted), id);
          saved = (yield* coordinator.storage.list())[0];
          assert.ok(saved?.pendingInputs[0]);
          check(saved.pendingInputs[0], markdown);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
          const plain = "Please confirm the evidence";
          yield* subagentInputs.prompt(
            caller.parentSessionId,
            receipt.handleId,
            plain,
            "follow-up",
            true,
            undefined,
            undefined,
            undefined,
            "assistant",
          );
          assert.equal(yield* Queue.take(fixture.childStarted), id);
          saved = (yield* coordinator.storage.list())[0];
          assert.ok(saved?.pendingInputs[0]);
          check(saved.pendingInputs[0], plain, false);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
          // The renderer RPC intentionally uses the user default, even for Markdown text.
          yield* subagentInputs.prompt(
            caller.parentSessionId,
            receipt.handleId,
            markdown,
            "prompt",
            true,
          );
          assert.equal(yield* Queue.take(fixture.childStarted), id);
          const userText = (yield* Ref.get(fixture.childPrompts)).at(-1)?.text;
          assert.equal(userText, markdown);
          assert.equal(parseCrossSessionMessage(userText), undefined);
          const [user] = projectQueuedMessages([], [userText]);
          assert.ok(user?.kind === "text");
          assert.equal(user.renderAs, undefined);
          assert.equal(user.crossSession, undefined);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
        }).pipe(Effect.provide(fixture.layer), Effect.scoped);
      }),
  );
  it.effect.each([false, true])(
    "resumes a %s Cake Chat parent once for a linked prerequisite, including recovery",
    (chat) =>
      Effect.gen(function* () {
        const reference = "[Commit](cake://session/worker?message=commit)";
        const original = yield* makeFixture(false, [], reference);
        const record = yield* Effect.gen(function* () {
          const caller = chat ? cakeChatParent(original) : parent(original);
          const started = yield* subagents.start(
            { task: "Commit prerequisite", continuation: "resume" },
            caller,
          );
          const child = yield* Queue.take(original.childStarted);
          yield* completeChild(original, child);
          const result = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(original.reports),
          );
          assert.equal(result.handleId, started.handleId);
          assert.equal(result.status, "complete");
          assert.equal(subagentData.SubagentResult.make(result).parts.length, 1);
          const coordinator = yield* SubagentCoordinator;
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(started.handleId)?.completionDisposition !== "notified"),
            ),
            Stream.runHead,
          );
          const saved = (yield* coordinator.storage.list())[0];
          assert.ok(saved);
          assert.equal(saved.continuation, "resume");
          assert.equal(
            (yield* (yield* SessionFamilyStorage).state()).deferredReferences?.length ?? 0,
            0,
          );
          return saved;
        }).pipe(Effect.provide(original.layer));
        // Crash before parent receipt: retry the same outbox ID from Pi-owned saved output.
        const pending = { ...record, completionDisposition: "notifying" as const };
        const recovered = yield* makeFixture(false, [pending], reference);
        yield* Effect.gen(function* () {
          const caller = chat ? cakeChatParent(recovered) : parent(recovered);
          yield* subagents.restore(pending, caller, true);
          yield* subagents.restore(pending, caller, true);
          const result = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(recovered.reports),
          );
          assert.equal(
            result.parts[0] && JSON.stringify(result.parts[0]).includes(reference),
            true,
          );
          const coordinator = yield* SubagentCoordinator;
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(record.handleId)?.completionDisposition !== "notified"),
            ),
            Stream.runHead,
          );
          assert.equal((yield* Ref.get(recovered.completions)).length, 1);
          assert.equal(
            (yield* coordinator.storage.get(record.handleId))?.completionId,
            record.completionId,
          );
        }).pipe(Effect.provide(recovered.layer));
        // A settled receipt must not produce another continuation after restart.
        const settled = yield* makeFixture(false, [record], reference);
        yield* Effect.gen(function* () {
          yield* subagents.restore(record, chat ? cakeChatParent(settled) : parent(settled), true);
          assert.equal((yield* Ref.get(settled.completions)).length, 0);
        }).pipe(Effect.provide(settled.layer));
      }).pipe(Effect.scoped),
  );

  it.effect.each(["none", "resume"] as const)(
    "delivers startup failure according to %s continuation, without losing the failure",
    (continuation) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture(true);
        yield* Effect.gen(function* () {
          const receipt = yield* subagents.start(
            { task: "Prerequisite that cannot start", continuation },
            cakeChatParent(fixture),
          );
          const coordinator = yield* SubagentCoordinator;
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(receipt.handleId)?.completionDisposition !== "notified"),
            ),
            Stream.runHead,
          );
          if (continuation === "resume") {
            const result = Schema.decodeUnknownSync(subagentData.SubagentResult)(
              yield* Queue.take(fixture.reports),
            );
            assert.equal(result.status, "error");
            assert.equal(result.failurePhase, "start");
          } else {
            assert.equal(yield* Queue.size(fixture.reports), 0);
            assert.match(
              (yield* (yield* SessionFamilyStorage).state()).deferredReferences?.[0]?.text ?? "",
              /failed to load/i,
            );
          }
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect.each(
    [false, true].flatMap((chat) => [
      { chat, reference: "[Result](cake://session/worker?message=exact%3Aentry)" },
      { chat, reference: "Research complete: the existing queue already serializes parent work." },
    ]),
  )(
    "keeps an explicit none report quiet without waking its $chat Cake Chat parent: $reference",
    ({ chat, reference }) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture(false, [], reference);
        yield* Effect.gen(function* () {
          const caller = chat ? cakeChatParent(fixture) : parent(fixture);
          const started = yield* subagents.start(
            { task: "Investigate", continuation: "none", model: { prefer: "current" } },
            caller,
          );
          const childId = yield* Queue.take(fixture.childStarted);
          yield* completeChild(fixture, childId);
          const coordinator = yield* SubagentCoordinator;
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(started.handleId)?.completionDisposition !== "notified"),
            ),
            Stream.runHead,
          );
          assert.deepEqual(yield* Ref.get(fixture.completions), []);
          assert.deepEqual(yield* Ref.get(fixture.parentMessages), []);
          const storage = yield* SessionFamilyStorage;
          const worker = (yield* coordinator.storage.list())[0];
          assert.ok(worker);
          assert.equal(worker.continuation, "none");
          assert.deepEqual(
            (yield* storage.state()).deferredReferences?.map(
              ({ id, recipientSessionId, text }) => ({
                id,
                recipientSessionId,
                text,
              }),
            ),
            [
              {
                id: worker.completionId,
                recipientSessionId: caller.parentSessionId,
                text: reference,
              },
            ],
          );
          const notice = (yield* storage.state()).deferredReferences?.[0];
          assert.equal(notice?.source?.handleId, started.handleId);
          assert.equal(notice?.source?.sessionId, childId);
          assert.equal(notice?.source?.task, "Investigate");
          assert.equal(notice?.source?.messageId, "answer");
          const canonical = subagentLink(caller.parentSessionId, started.handleId, "answer");
          const listed = yield* pendingReports.list(caller.parentSessionId, {});
          assert.equal(listed.items[0]?.ref, canonical);
          const read = yield* pendingReports.read(caller.parentSessionId, {
            id: worker.completionId,
          });
          assert.equal(read.ref, canonical);
          assert.equal(read.text, reference);
          yield* (yield* CakeSessionRuntimes).acquire(caller.options);
          yield* sessionChats
            .deliver(
              {
                sessionId: caller.parentSessionId,
                text: "What does the s: prefix mean?",
                attachments: [],
                renderUserMessageAsMarkdown: false,
              },
              "prompt",
            )
            .pipe(
              Effect.provide(fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) })),
            );
          while (!(yield* Ref.get(fixture.parentMessages)).length)
            yield* Queue.take(fixture.changed);
          const delivered = (yield* Ref.get(fixture.parentMessages))[0];
          assert.ok(delivered);
          assert.equal(splitContextReminders(delivered).text, "What does the s: prefix mean?");
          assert.ok(delivered.includes(reference));
          assert.ok(delivered.includes(`[Full agent response](${shortenLink(canonical)})`));
          assert.equal((yield* storage.state()).deferredReferences?.length, 1);
          assert.equal((yield* storage.state()).deferredReferences?.[0]?.admissions, 1);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect.each([false, true])(
    "defaults an omitted continuation to resume, waking the chat=%s parent with the result",
    (chat) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const caller = chat ? cakeChatParent(fixture) : parent(fixture);
          const started = yield* subagents.start({ task: "Is it checked in yet?" }, caller);
          assert.equal(started.continuation, "resume");
          const childId = yield* Queue.take(fixture.childStarted);
          yield* completeChild(fixture, childId);
          const result = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* Queue.take(fixture.reports),
          );
          assert.equal(result.handleId, started.handleId);
          assert.equal(result.status, "complete");
          const worker = (yield* (yield* SubagentCoordinator).storage.list())[0];
          assert.equal(worker?.continuation, "resume");
          assert.equal(
            (yield* (yield* SessionFamilyStorage).state()).deferredReferences?.length ?? 0,
            0,
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "restores terminal handles without Pi resources, hydrates once on demand, and closes dormant handles without opening them",
    () =>
      Effect.gen(function* () {
        const original = yield* makeFixture();
        const record = yield* Effect.gen(function* () {
          const running = yield* subagents
            .run({ task: "Already done" }, parent(original))
            .pipe(Effect.forkChild);
          const child = yield* Queue.take(original.childStarted);
          yield* completeChild(original, child);
          yield* Fiber.join(running);
          const saved = (yield* (yield* SubagentCoordinator).storage.list())[0];
          assert.ok(saved);
          return saved;
        }).pipe(Effect.provide(original.layer));
        for (const access of ["wait", "observe", "close", "reinstall"] as const) {
          const fixture = yield* makeFixture(false, [record]);
          yield* Effect.gen(function* () {
            const paused = yield* Effect.flip(subagents.wait("parent", record.handleId));
            assert.match(paused.message, /has not been restored/);
            const sessions = yield* CakeSessionRuntimes;
            let available = access !== "reinstall";
            yield* subagents.restore(record, parent(fixture), true).pipe(
              Effect.provideService(CakeSessionRuntimes, {
                ...sessions,
                acquire: (options) =>
                  available
                    ? sessions.acquire(options)
                    : Effect.fail(
                        new SessionRuntimeError({
                          operation: "acquire",
                          message: "Integration unavailable",
                        }),
                      ),
              }),
            );
            assert.deepEqual(yield* Ref.get(fixture.constructedOptions), []);
            if (!available) {
              const failure = yield* Effect.flip(subagents.wait("parent", record.handleId));
              assert.match(failure.message, /Integration unavailable/);
              available = true;
              yield* subagents.wait("parent", record.handleId);
              assert.equal(yield* Ref.get(fixture.constructions), 1);
            }
            if (access === "wait") {
              const results = yield* Effect.all(
                [
                  subagents.wait("parent", record.handleId),
                  subagents.wait("parent", record.handleId),
                ],
                { concurrency: "unbounded" },
              );
              assert.equal(results.length, 2);
              assert.equal(yield* Ref.get(fixture.constructions), 1);
            } else if (access === "observe") {
              const updates = yield* subagentObservation.observeWorker({
                parentSessionId: "parent",
                handleId: record.handleId,
              });
              const snapshot = yield* Stream.runHead(updates);
              assert.ok(snapshot._tag === "Some" && snapshot.value?.handleId === record.handleId);
              assert.equal(yield* Ref.get(fixture.constructions), 1);
            }
            yield* subagentLifetime.close("parent", record.handleId);
            if (access === "close")
              assert.deepEqual(yield* Ref.get(fixture.constructedOptions), []);
            assert.deepEqual(yield* (yield* SubagentCoordinator).storage.list(), []);
          }).pipe(Effect.provide(fixture.layer));
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "requests one utility title per admitted worker and none when restoring a saved one",
    () =>
      Effect.gen(function* () {
        const original = yield* makeFixture();
        const record = yield* Effect.gen(function* () {
          const coordinator = yield* SubagentCoordinator;
          const running = yield* subagents
            .run({ task: "Already done" }, parent(original))
            .pipe(Effect.forkChild);
          const child = yield* Queue.take(original.childStarted);
          const requested = yield* Queue.clear(coordinator.titleRequests);
          assert.equal(requested.length, 1);
          yield* completeChild(original, child);
          yield* Fiber.join(running);
          const saved = (yield* coordinator.storage.list())[0];
          assert.ok(saved);
          assert.equal(requested[0], saved.handleId);
          return { ...saved, title: "Saved worker title" };
        }).pipe(Effect.provide(original.layer));
        const restored = yield* makeFixture(false, [record]);
        yield* Effect.gen(function* () {
          yield* subagents.restore(record, parent(restored), true);
          const coordinator = yield* SubagentCoordinator;
          assert.equal(yield* Queue.size(coordinator.titleRequests), 0);
          const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
            record.handleId,
          );
          assert.equal(handle && activityOf(handle).title, "Saved worker title");
        }).pipe(Effect.provide(restored.layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "persists the current notification policy when a foreground worker is reused in the background",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const running = yield* subagents
            .run({ task: "Foreground", continuation: "none" }, parent(fixture))
            .pipe(Effect.forkChild);
          const child = yield* Queue.take(fixture.childStarted);
          yield* completeChild(fixture, child);
          yield* Fiber.join(running);
          const coordinator = yield* SubagentCoordinator;
          const record = (yield* coordinator.storage.list())[0];
          assert.ok(record);
          yield* subagentInputs.prompt(
            "parent",
            record.handleId,
            "Background follow-up",
            "follow-up",
            true,
            undefined,
            undefined,
            "resume",
          );
          yield* Queue.take(fixture.childStarted);
          const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
            record.handleId,
          );
          assert.equal(handle?.recovery.notifyOnCompletion, true);
          assert.equal((yield* coordinator.storage.list())[0]?.notifyOnCompletion, true);
          assert.equal((yield* coordinator.storage.list())[0]?.continuation, "resume");
          yield* completeChild(fixture, child);
          yield* Queue.take(fixture.reports);
        }).pipe(Effect.provide(fixture.layer));
      }).pipe(Effect.scoped),
  );
  it.effect("queues the worker final report before its existing completion notification", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture(
        false,
        [],
        "Located the cause; verification remains pending.",
      );
      yield* Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Investigate retries" },
          parent(fixture),
        );
        const child = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, child);
        const batch = yield* (yield* ProjectTodoReports)
          .reports()
          .pipe(Stream.take(1), Stream.runCollect);
        assert.equal(batch.flat()[0]?.text, "Located the cause; verification remains pending.");
        assert.deepEqual(batch.flat()[0]?.subagent, {
          parentSessionId: "parent",
          handleId: receipt.handleId,
        });
        // Original notification is still independently delivered.
        yield* Queue.take(fixture.reports);
      }).pipe(Effect.provide(Layer.merge(fixture.layer, ProjectTodoReports.layer)));
    }).pipe(Effect.scoped),
  );

  it.effect("uses one stable public handle without exposing the private Pi Session ID", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Audit the boundary" },
          parent(fixture),
        );
        const childSessionId = yield* Queue.take(fixture.childStarted);
        assert.equal(JSON.stringify(receipt).includes(childSessionId), false);
        assert.match(receipt.handleId, /^[0-9a-f-]{36}$/i);
        yield* completeChild(fixture, childSessionId);
        yield* Effect.yieldNow;
        assert.equal(yield* Ref.get(fixture.constructions), 1);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("repeated waits share one handle, one runtime, and one result", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Inspect callers" },
          parent(fixture),
        );
        const childSessionId = yield* Queue.take(fixture.childStarted);
        const first = yield* subagents.wait("parent", receipt.handleId).pipe(Effect.forkChild);
        const second = yield* subagents.wait("parent", receipt.handleId).pipe(Effect.forkChild);
        const coordinator = yield* SubagentCoordinator;
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter((state) => !(state.handles.get(receipt.handleId)?.waiters !== 2)),
          Stream.runHead,
        );
        yield* completeChild(fixture, childSessionId);
        assert.deepEqual(yield* Fiber.join(first), yield* Fiber.join(second));
        assert.equal(yield* Ref.get(fixture.constructions), 1);
        assert.equal((yield* Ref.get(fixture.completions)).length, 0);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("delivers automatically when the active wait is interrupted before completion", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Background race" },
          parent(fixture),
        );
        const childSessionId = yield* Queue.take(fixture.childStarted);
        const waiter = yield* subagents.wait("parent", receipt.handleId).pipe(Effect.forkChild);
        const coordinator = yield* SubagentCoordinator;
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter((state) => !(state.handles.get(receipt.handleId)?.waiters !== 1)),
          Stream.runHead,
        );
        yield* Fiber.interrupt(waiter);
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter((state) => state.handles.get(receipt.handleId)?.waiters === 0),
          Stream.runHead,
        );
        yield* completeChild(fixture, childSessionId);
        while ((yield* Ref.get(fixture.completions)).length === 0)
          yield* Queue.take(fixture.changed);
        assert.equal((yield* Ref.get(fixture.completions)).length, 1);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("automatically delivers an unclaimed background completion exactly once", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        yield* subagents.start(
          { continuation: "resume", task: "Background audit" },
          parent(fixture),
        );
        const childSessionId = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, childSessionId);
        while ((yield* Ref.get(fixture.completions)).length === 0)
          yield* Queue.take(fixture.changed);
        assert.equal((yield* Ref.get(fixture.completions)).length, 1);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "prepares normalized tasks and model fallback evidence without allocating a handle",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const [prepared] = yield* prepareTasks(
            [{ task: "Inspect the policy", model: { prefer: "utility" } }],
            parent(fixture),
          );
          assert.ok(prepared);
          assert.deepEqual(prepared.input, {
            task: "Inspect the policy",
            continuation: "resume",
            model: { prefer: "utility" },
            fastMode: false,
            allowMutations: false,
          });
          assert.deepEqual(prepared.resolvedModel, {
            requested: "utility",
            source: "current",
            provider: "test",
            modelId: "model",
            thinkingLevel: "off",
            fallbacks: [
              { source: "utility", reason: "not-configured" },
              { source: "default", reason: "not-configured" },
            ],
          });
          assert.deepEqual(prepared.tools, ["read", "bash", "edit", "write", "message_parent"]);
          const coordinator = yield* SubagentCoordinator;
          assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 0);
          assert.equal(yield* Ref.get(fixture.constructions), 0);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("preflights an entire parallel batch before constructing a child runtime", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const error = yield* Effect.flip(
          subagents.parallel(
            {
              tasks: [
                { task: "Valid", model: { prefer: "current" } },
                {
                  task: "Invalid",
                  model: { prefer: "exact", provider: "missing", modelId: "unknown" },
                },
              ],
            },
            parent(fixture),
          ),
        );
        assert.match(error.message, /missing\/unknown is unknown/);
        assert.equal(yield* Ref.get(fixture.constructions), 0);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("constructs at most four child runtimes per Working Directory", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        yield* Effect.forEach(
          Array.from({ length: 6 }, (_, index) => index),
          (index) => subagents.start({ task: `Task ${index + 1}` }, parent(fixture)),
          { concurrency: "unbounded" },
        );
        const firstFour = yield* Effect.forEach([0, 1, 2, 3], () =>
          Queue.take(fixture.childStarted),
        );
        assert.equal(yield* Ref.get(fixture.constructions), 4);
        const [first, second] = firstFour;
        assert.ok(first);
        assert.ok(second);
        yield* completeChild(fixture, first);
        yield* completeChild(fixture, second);
        const fifth = yield* Queue.take(fixture.childStarted);
        const sixth = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, fifth);
        yield* completeChild(fixture, sixth);
        yield* Effect.forEach(firstFour.slice(2), (id) => completeChild(fixture, id), {
          discard: true,
        });
        assert.equal(yield* Ref.get(fixture.maximumActive), 4);
        assert.equal(yield* Ref.get(fixture.constructions), 6);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "validates named private models and rejects unsupported updates before checkpointing",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const registry = workerModelRegistry();
        yield* Effect.gen(function* () {
          const worker = yield* subagents.start(
            {
              task: "Named worker",
              model: {
                prefer: "exact",
                integration: "scripted",
                options: { tier: "fast" },
                provider: "test",
                modelId: "model",
              },
            },
            parent(fixture),
          );
          const id = yield* Queue.take(fixture.childStarted);
          assert.equal(worker.resolvedModel.integration, "scripted");
          const options = (yield* Ref.get(fixture.constructedOptions)).find(
            (o) => o.sessionId === id,
          );
          assert.deepEqual(options?.initialConfiguration?.options, { tier: "fast" });
          const error = yield* subagentInputs
            .prompt("parent", worker.handleId, "Later", "follow-up", true)
            .pipe(Effect.flip);
          assert.match(error.message, /does not support queuing/);
          const saved = yield* (yield* SubagentCoordinator).storage.get(worker.handleId);
          assert.equal(saved?.pendingInputs.length, 1);
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
        }).pipe(
          Effect.provideService(IntegrationRegistry, registry),
          Effect.provide(fixture.layer),
        );
      }),
  );

  it.effect(
    "a queue-less parent receives a completion after settlement without an idle snapshot event",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const worker = yield* subagents.start({ task: "Check completion" }, parent(fixture));
          const id = yield* Queue.take(fixture.childStarted);
          const coordinator = yield* SubagentCoordinator;
          const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
            worker.handleId,
          );
          assert.ok(handle?.parentRuntime);
          const runtime = handle.parentRuntime;
          let streaming = true;
          const snapshot = () => ({
            ...parentSnapshot,
            streaming,
            integration: "scripted",
            integrationCapabilities: {},
          });
          yield* SubscriptionRef.update(coordinator.state, (state) => ({
            ...state,
            handles: new Map(state.handles).set(worker.handleId, {
              ...handle,
              parentRuntime: {
                ...runtime,
                snapshot: () => Effect.sync(snapshot),
                updates: Stream.make(
                  { _tag: "Snapshot" as const, snapshot: snapshot() },
                  {
                    _tag: "Event" as const,
                    event: {
                      type: "turn-settled" as const,
                      sessionId: "parent",
                      turnId: "human",
                      outcome: "complete" as const,
                    },
                  },
                ).pipe(
                  Stream.tap((update) =>
                    Effect.sync(() => {
                      if (update._tag === "Event") streaming = false;
                    }),
                  ),
                ),
                currentTurnIds: () => Effect.succeed(["human"]),
                notifySubagentCompletion: (result, completionId) =>
                  Effect.gen(function* () {
                    assert.equal(streaming, false);
                    yield* runtime.notifySubagentCompletion(result, completionId);
                  }),
              },
            }),
          }));
          yield* completeChild(fixture, id);
          yield* Queue.take(fixture.reports);
          assert.equal((yield* Ref.get(fixture.completions)).length, 1);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("queues a human follow-up before the worker acquires its slot", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const receipts = yield* Effect.forEach([1, 2, 3, 4, 5], (index) =>
          subagents.start({ task: `Task ${index}` }, parent(fixture)),
        );
        const running = yield* Effect.forEach([1, 2, 3, 4], () => Queue.take(fixture.childTurns));
        const worker = receipts[4]!;
        const first = yield* subagentInputs.submitUserInput({
          parentSessionId: "parent",
          handleId: worker.handleId,
          text: "**First follow-up**",
          renderUserMessageAsMarkdown: true,
        });
        const canceled = yield* subagentInputs.submitUserInput({
          parentSessionId: "parent",
          handleId: worker.handleId,
          text: "Cancel before starting",
          renderUserMessageAsMarkdown: false,
        });
        const second = yield* subagentInputs.submitUserInput({
          parentSessionId: "parent",
          handleId: worker.handleId,
          text: "Second follow-up",
          renderUserMessageAsMarkdown: false,
        });
        const update = yield* Stream.runHead(
          yield* subagentObservation.observeWorker({
            parentSessionId: "parent",
            handleId: worker.handleId,
          }),
        );
        assert.ok(update._tag === "Some" && update.value?.handleId === worker.handleId);
        const activity = update.value;
        const parts = activity.parts.map((part) => Schema.decodeUnknownSync(uiPartSchema)(part));
        assert.deepEqual(
          parts.map((part) => (part.kind === "text" ? part.text : "")),
          ["**First follow-up**", "Cancel before starting", "Second follow-up"],
        );
        const canceledPart = parts.find(
          (part) => part.kind === "text" && part.queuedInput?.turnId === canceled.turnId,
        )!;
        yield* subagentInputs.editQueuedUserInput({
          parentSessionId: "parent",
          handleId: worker.handleId,
          partId: canceledPart.id,
          operation: "remove",
        });
        const coordinator = yield* SubagentCoordinator;
        const saved = (yield* coordinator.storage.list()).find(
          (item) => item.handleId === worker.handleId,
        )!;
        assert.deepEqual(
          saved.pendingInputs.slice(1).map((item) => item.turnId),
          [first.turnId, second.turnId],
        );
        assert.equal(yield* Ref.get(fixture.constructions), 4);
        yield* Deferred.succeed(running[0]!.gate, undefined);
        const admitted = yield* Effect.forEach([1, 2, 3], () => Queue.take(fixture.childTurns));
        assert.equal(new Set(admitted.map((turn) => turn.sessionId)).size, 1);
        assert.ok(parseCrossSessionMessage(admitted[0]!.text)?.text.includes("Task 5"));
        assert.deepEqual(
          admitted.slice(1).map((turn) => turn.text),
          ["**First follow-up**", "Second follow-up"],
        );
        const prompts = (yield* Ref.get(fixture.childPrompts)).filter(
          (item) => item.sessionId === admitted[0]!.sessionId,
        );
        assert.deepEqual(
          prompts.slice(1).map((item) => [item.delivery, item.markdown]),
          [
            ["follow-up", true],
            ["follow-up", false],
          ],
        );
        yield* Effect.forEach(admitted, (turn) => Deferred.succeed(turn.gate, undefined));
        const result = yield* subagents.wait("parent", worker.handleId);
        assert.equal(
          Schema.decodeUnknownSync(subagentData.SubagentResult)(result).status,
          "complete",
        );
        yield* Effect.forEach(running.slice(1), (turn) => Deferred.succeed(turn.gate, undefined));
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("shows an agent's follow-up as the agent's before the worker starts and after", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const receipts = yield* Effect.forEach([1, 2, 3, 4, 5], (index) =>
          subagents.start({ task: `Task ${index}` }, parent(fixture)),
        );
        const running = yield* Effect.forEach([1, 2, 3, 4], () => Queue.take(fixture.childTurns));
        const { handleId } = receipts[4]!;
        const fromAgent = (text: string) =>
          subagentInputs.prompt(
            "parent",
            handleId,
            text,
            "follow-up",
            true,
            undefined,
            undefined,
            undefined,
            "assistant",
          );
        yield* fromAgent("- Check the callers");
        yield* subagentInputs.submitUserInput({
          parentSessionId: "parent",
          handleId,
          text: "And the tests",
          renderUserMessageAsMarkdown: false,
        });
        const update = yield* Stream.runHead(
          yield* subagentObservation.observeWorker({ parentSessionId: "parent", handleId }),
        );
        assert.ok(update._tag === "Some" && update.value);
        const waiting = queuedPrompts(
          update.value.parts.map((part) => Schema.decodeUnknownSync(uiPartSchema)(part)),
          handleId,
        );
        assert.deepEqual(
          waiting.map(({ text, incoming, editable }) => ({ text, incoming, editable })),
          [
            { text: "- Check the callers", incoming: true, editable: false },
            { text: "And the tests", incoming: false, editable: true },
          ],
        );
        assert.equal(waiting[0]?.source?.sender.sessionId, "parent");
        // Its text would lose its sender.
        yield* Effect.flip(
          subagentInputs.editQueuedUserInput({
            parentSessionId: "parent",
            handleId,
            partId: waiting[0]!.id,
            operation: "update",
            text: "Rewritten",
          }),
        );

        yield* Deferred.succeed(running[0]!.gate, undefined);
        const started = yield* Effect.forEach([1, 2, 3], () => Queue.take(fixture.childTurns));
        yield* fromAgent("And the docs");
        const late = yield* Queue.take(fixture.childTurns);
        // The worker's own runtime holds these now.
        assert.deepEqual(
          queuedPrompts(
            projectQueuedMessages([], [started[1]!.text, started[2]!.text, late.text]),
            handleId,
          ).map(({ text, incoming }) => [text, incoming]),
          [
            ["- Check the callers", true],
            ["And the tests", false],
            ["And the docs", true],
          ],
        );
        for (const { gate } of [...running, ...started, late])
          yield* Deferred.succeed(gate, undefined);
        yield* subagents.wait("parent", handleId);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("cancels queued work before constructing its private runtime", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipts = yield* Effect.forEach(
          Array.from({ length: 5 }, (_, index) => index),
          (index) => subagents.start({ task: `Task ${index + 1}` }, parent(fixture)),
          { concurrency: "unbounded" },
        );
        const activeIds = yield* Effect.forEach([0, 1, 2, 3], () =>
          Queue.take(fixture.childStarted),
        );
        const queued = receipts[4];
        assert.ok(queued);
        yield* subagentInputs.submitUserInput({
          parentSessionId: "parent",
          handleId: queued.handleId,
          text: "Cancel this accepted follow-up with its worker",
          renderUserMessageAsMarkdown: false,
        });
        yield* subagentLifetime.abort("parent", queued.handleId);
        const canceled = yield* subagents.wait("parent", queued.handleId);
        assert.equal(
          Schema.decodeUnknownSync(subagentData.SubagentResult)(canceled).status,
          "aborted",
        );
        yield* Effect.forEach(activeIds, (id) => completeChild(fixture, id), { discard: true });
        yield* Effect.yieldNow;
        assert.equal(yield* Ref.get(fixture.constructions), 4);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect.each(["now", "after a restart"] as const)(
    "a follow-up $0 starts a worker that was canceled before its first turn, with its task",
    (when) =>
      Effect.gen(function* () {
        const original = yield* makeFixture();
        const followUp = (handleId: string) =>
          subagentInputs.prompt(
            "parent",
            handleId,
            "Check the callers first",
            "follow-up",
            true,
            undefined,
            undefined,
            undefined,
            "assistant",
          );
        const startsWithBoth = Effect.fn("SubagentsTest.startsWithBoth")(function* (
          fixture: Fixture,
          handleId: string,
        ) {
          const turns = yield* Effect.forEach([1, 2], () => Queue.take(fixture.childTurns));
          assert.deepEqual(
            turns.map(({ text }) => parseCrossSessionMessage(text)?.text),
            ["Task 5", "Check the callers first"],
          );
          assert.equal(new Set(turns.map(({ sessionId }) => sessionId)).size, 1);
          const setup = (yield* Ref.get(fixture.constructedOptions)).at(-1);
          assert.equal(setup?.sessionId, turns[0]!.sessionId);
          assert.equal(setup?.newSession, true);
          for (const { gate } of turns) yield* Deferred.succeed(gate, undefined);
          const result = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* subagents.wait("parent", handleId),
          );
          assert.equal(result.status, "complete");
          assert.equal(yield* Queue.size(fixture.childTurns), 0);
          // From now on it continues its own conversation.
          yield* followUp(handleId);
          const next = yield* Queue.take(fixture.childTurns);
          assert.equal(parseCrossSessionMessage(next.text)?.text, "Check the callers first");
          assert.equal(next.sessionId, turns[0]!.sessionId);
          yield* Deferred.succeed(next.gate, undefined);
          yield* subagents.wait("parent", handleId);
        });
        const saved = yield* Effect.gen(function* () {
          const receipts = yield* Effect.forEach([1, 2, 3, 4, 5], (index) =>
            subagents.start({ task: `Task ${index}` }, parent(original)),
          );
          const running = yield* Effect.forEach([1, 2, 3, 4], () =>
            Queue.take(original.childTurns),
          );
          const { handleId } = receipts[4]!;
          yield* subagentInputs.submitUserInput({
            parentSessionId: "parent",
            handleId,
            text: "Canceled with the worker",
            renderUserMessageAsMarkdown: false,
          });
          yield* subagentLifetime.abort("parent", handleId);
          yield* subagents.wait("parent", handleId);
          const record = (yield* (yield* SubagentCoordinator).storage.list()).find(
            (item) => item.handleId === handleId,
          );
          assert.ok(record);
          assert.equal(record.status, "aborted");
          for (const { gate } of running) yield* Deferred.succeed(gate, undefined);
          if (when === "now") {
            yield* followUp(handleId);
            yield* startsWithBoth(original, handleId);
          }
          return record;
        }).pipe(Effect.provide(original.layer));
        if (when === "now") return;
        const restarted = yield* makeFixture(false, [saved]);
        yield* Effect.gen(function* () {
          yield* subagents.restore(saved, parent(restarted), true);
          // Reading what became of it starts nothing.
          const canceled = Schema.decodeUnknownSync(subagentData.SubagentResult)(
            yield* subagents.wait("parent", saved.handleId),
          );
          assert.equal(canceled.status, "aborted");
          assert.equal(yield* Ref.get(restarted.constructions), 0);
          yield* followUp(saved.handleId);
          yield* startsWithBoth(restarted, saved.handleId);
        }).pipe(Effect.provide(restarted.layer));
      }).pipe(Effect.scoped),
  );

  it.effect("settles a nested worker that was stopped with its parent before it started", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const outer = yield* subagents.start({ task: "Outer" }, parent(fixture));
        const outerTurn = yield* Queue.take(fixture.childTurns);
        for (const index of [1, 2, 3])
          yield* subagents.start({ task: `Other ${index}` }, parent(fixture));
        const others = yield* Effect.forEach([1, 2, 3], () => Queue.take(fixture.childTurns));
        // All four slots are taken, so this one waits.
        const nested = yield* subagents.start(
          { task: "Nested" },
          parent(fixture, outerTurn.sessionId),
        );
        yield* Effect.yieldNow;
        yield* subagentLifetime.abort("parent", outer.handleId);
        for (const { gate } of others) yield* Deferred.succeed(gate, undefined);

        const waited = yield* subagents
          .wait(outerTurn.sessionId, nested.handleId)
          .pipe(Effect.timeoutOption("2 seconds"));
        assert.ok(Option.isSome(waited), "The nested worker never got a result");
        assert.equal(
          Schema.decodeUnknownSync(subagentData.SubagentResult)(waited.value).status,
          "aborted",
        );
        assert.equal(yield* Queue.size(fixture.childTurns), 0);

        yield* subagentInputs.prompt(
          outerTurn.sessionId,
          nested.handleId,
          "Go on",
          "follow-up",
          true,
          undefined,
          undefined,
          undefined,
          "assistant",
        );
        const turns = yield* Effect.forEach([1, 2], () => Queue.take(fixture.childTurns));
        assert.deepEqual(
          turns.map(({ text }) => parseCrossSessionMessage(text)?.text),
          ["Nested", "Go on"],
        );
        for (const { gate } of turns) yield* Deferred.succeed(gate, undefined);
      }).pipe(Effect.provide(fixture.layer));
    }).pipe(TestClock.withLive),
  );

  it.effect.each(["notified", "notifying"] as const)(
    "says that a new worker is needed if an older record can't tell what never ran (%s)",
    (completionDisposition) =>
      Effect.gen(function* () {
        const original = yield* makeFixture(true);
        const { unstartedTask: _, ...saved } = yield* Effect.gen(function* () {
          const { handleId } = yield* subagents.start({ task: "Never ran" }, parent(original));
          yield* subagents.wait("parent", handleId);
          const [record] = yield* (yield* SubagentCoordinator).storage.list();
          assert.ok(record);
          return record;
        }).pipe(Effect.provide(original.layer));
        const record: SubagentRecord = { ...saved, status: "aborted", completionDisposition };
        // Its session can't be opened, because no file exists.
        const restarted = yield* makeFixture(true, [record]);
        yield* Effect.gen(function* () {
          yield* subagents.restore(record, parent(restarted), true);
          if (completionDisposition === "notifying")
            yield* subagents.wait("parent", record.handleId);
          const refused = yield* Effect.flip(
            subagentInputs.prompt("parent", record.handleId, "Go on", "follow-up", true),
          );
          assert.match(refused.message, /Start a new subagent with the full task/);
        }).pipe(Effect.provide(restarted.layer));
      }).pipe(Effect.scoped),
  );

  it.effect("uses independent four-way limits for different Working Directories", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        yield* Effect.forEach(
          Array.from({ length: 4 }, (_, index) => index),
          (index) =>
            subagents.start(
              { continuation: "resume", task: `Project task ${index + 1}` },
              parent(fixture),
            ),
          { concurrency: "unbounded", discard: true },
        );
        const projectIds = yield* Effect.forEach([0, 1, 2, 3], () =>
          Queue.take(fixture.childStarted),
        );
        yield* subagents.start(
          { continuation: "resume", task: "Other directory" },
          parent(fixture, "parent-other", "/other"),
        );
        const otherId = yield* Queue.take(fixture.childStarted);
        assert.equal(yield* Ref.get(fixture.constructions), 5);
        yield* Effect.forEach([...projectIds, otherId], (id) => completeChild(fixture, id), {
          discard: true,
        });
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("gives the general subagent shell and file tools without Cake or delegation", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Review the boundary" },
          parent(fixture),
        );
        const childId = yield* Queue.take(fixture.childStarted);
        const childOptions = (yield* Ref.get(fixture.constructedOptions)).find(
          (options) => options.sessionId === childId,
        );
        assert.ok(childOptions);
        assert.deepEqual(childOptions.tools, ["read", "bash", "edit", "write", "message_parent"]);
        assert.ok(childOptions.messageParent);
        assert.equal(
          createSubagentParentTool({ send: childOptions.messageParent }).name,
          "message_parent",
        );
        assert.equal(childOptions.customTools, undefined);
        assert.equal(childOptions.agentControl, undefined);
        assert.equal(childOptions.additionalSystemPrompt, undefined);
        const guidance = yield* Effect.promise(() => childOptions.personalInstructions!());
        assert.equal(guidance.split("UNIVERSAL_SCOPE").length - 1, 1);
        assert.match(guidance, /DELEGATED_SCOPE/);
        assert.doesNotMatch(guidance, /USER_SCOPE|DURABLE_SCOPE/);
        assert.equal(childOptions.isolatedSystemPrompt, subagentSystemPrompt());
        yield* completeChild(fixture, childId);
        yield* subagents.wait("parent", receipt.handleId);
        const coordinator = yield* SubagentCoordinator;
        assert.equal(
          (yield* SubscriptionRef.get(coordinator.state)).handles.has(receipt.handleId),
          true,
        );
        yield* subagentLifetime.close("parent", receipt.handleId);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("omits Cake tool guidance and rejects forwarded refs for a tool-less integration", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const model = {
        prefer: "exact" as const,
        integration: "scripted",
        options: { tier: "fast" },
        provider: "test",
        modelId: "model",
      };
      yield* Effect.gen(function* () {
        const rejected = yield* subagents
          .start(
            {
              task: "Read the shared source",
              model,
              messageRefs: ["cake://session/source?message=entry"],
            },
            parent(fixture),
          )
          .pipe(Effect.flip);
        assert.match(rejected.message, /cannot call Cake tools/);
        assert.equal(yield* Ref.get(fixture.constructions), 0);
        const worker = yield* subagents.start({ task: "Tool-less worker", model }, parent(fixture));
        const childId = yield* Queue.take(fixture.childStarted);
        const childOptions = (yield* Ref.get(fixture.constructedOptions)).find(
          (options) => options.sessionId === childId,
        );
        assert.ok(childOptions);
        assert.deepEqual(childOptions.tools, []);
        assert.equal(childOptions.attachmentReferenceControl, undefined);
        assert.equal(childOptions.messageReferenceControl, undefined);
        assert.equal(
          childOptions.isolatedSystemPrompt,
          subagentSystemPrompt(undefined, { cakeTools: false }),
        );
        assert.doesNotMatch(childOptions.isolatedSystemPrompt ?? "", /message_parent|cake /);
        yield* completeChild(fixture, childId);
        yield* subagents.wait("parent", worker.handleId);
      }).pipe(
        Effect.provideService(IntegrationRegistry, workerModelRegistry()),
        Effect.provide(fixture.layer),
      );
    }),
  );

  it.effect.each([
    "I found a blocker in the queue policy.",
    "[Report](cake://session/worker?message=entry)",
  ])("keeps deliberate message_parent communication immediate: %s", (text) =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        yield* subagents.start({ task: "Audit messaging", continuation: "none" }, parent(fixture));
        const childId = yield* Queue.take(fixture.childStarted);
        const childOptions = (yield* Ref.get(fixture.constructedOptions)).find(
          (options) => options.sessionId === childId,
        );
        assert.ok(childOptions?.messageParent);
        const tool = createSubagentParentTool({ send: childOptions.messageParent });

        yield* Effect.promise(() =>
          tool.execute("message-call", { text } as never, undefined, undefined, {} as never),
        );

        while ((yield* Ref.get(fixture.parentMessages)).length === 0)
          yield* Queue.take(fixture.changed);
        const messages = yield* Ref.get(fixture.parentMessages);
        assert.equal(messages.length, 1);
        assert.match(messages[0] ?? "", /Message from subagent/);
        assert.ok(messages[0]?.includes(text));
        const origin = (yield* Ref.get(fixture.parentOrigins))[0];
        assert.equal(origin?._tag, "AgentUpdate");
        if (origin?._tag === "AgentUpdate") {
          assert.equal(origin.update.text, text);
          assert.equal(origin.update.source.title, "Audit messaging");
          assert.match(origin.update.source.href, /^cake:\/\/subagent\/parent\//);
        }
        yield* Effect.promise(() =>
          tool.execute(
            "blocked-call",
            { text, blocked: true } as never,
            undefined,
            undefined,
            {} as never,
          ),
        );
        while ((yield* Ref.get(fixture.parentMessages)).length === 1)
          yield* Queue.take(fixture.changed);
        assert.match((yield* Ref.get(fixture.parentMessages))[1] ?? "", /blocked until it gets/);
        const blocked = (yield* Ref.get(fixture.parentOrigins))[1];
        assert.equal(blocked?._tag === "AgentUpdate" && blocked.update.source.blocked, true);
        assert.equal(
          (yield* (yield* SessionFamilyStorage).state()).deferredReferences?.length ?? 0,
          0,
        );
        yield* completeChild(fixture, childId);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect.each([{ profile: "project" }, { profile: "cake-chat" }])(
    "registered $profile subagents.follow-up returns a receipt before worker completion and detaches launch cancellation",
    ({ profile }) =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const context = yield* Effect.context<SubagentControlRequirements>();
          const caller = profile === "project" ? parent(fixture) : cakeChatParent(fixture);
          const control = makeSubagentControl({
            runEffect: (effect, signal) =>
              Effect.runPromise(Effect.provide(effect, context), { signal }),
          })(() => caller.options, caller.workingDirectory);
          const signal = new AbortController().signal;
          const receipt = Schema.decodeUnknownSync(subagentData.SubagentStartReceipt)(
            yield* Effect.promise(() =>
              control.start(
                { continuation: "resume", task: "Investigate" },
                caller.parentSessionId,
                signal,
              ),
            ),
          );
          const child = yield* Queue.take(fixture.childStarted);
          yield* completeChild(fixture, child);
          yield* Queue.take(fixture.reports);
          const tool = createCakeToolDefinition(
            createAgentControlOperations(
              control,
              () => caller.parentSessionId,
              () => ({ provider: "test", modelId: "model", thinkingLevel: "off", fastMode: false }),
              profile === "cake-chat",
            ),
          );
          const launch = new AbortController();
          const result = yield* Effect.promise(() =>
            tool.execute(
              "follow-up",
              {
                command: "subagents.follow-up",
                input: { handleId: receipt.handleId, text: "Continue investigation" },
              },
              launch.signal,
              undefined,
              {
                sessionManager: {
                  getSessionId: () => caller.parentSessionId,
                  getSessionFile: () => undefined,
                  getLeafId: () => null,
                  getBranch: () => [],
                },
              } as never,
            ),
          );
          assert.ok(JSON.stringify(result.details).includes('"status":"queued"'));
          launch.abort();
          assert.equal(yield* Queue.take(fixture.childStarted), child);
          // The launch receipt must not impose its five-minute caller lifetime on the worker.
          yield* TestClock.adjust("6 minutes");
          yield* completeChild(fixture, child);
          yield* Queue.take(fixture.reports);
        }).pipe(Effect.provide(Layer.merge(fixture.layer, fakeTaskInputStorage())));
      }),
  );

  it.effect(
    "human admission queues follow-ups with Markdown, observes through final settlement and leaves tool prompts strict",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const receipt = yield* subagents.start(
            { task: "Initial", continuation: "resume" },
            parent(fixture),
          );
          const child = yield* Queue.take(fixture.childStarted);
          const firstGate = (yield* Ref.get(fixture.childGates)).get(child);
          assert.ok(firstGate);
          const human = yield* subagentInputs.submitUserInput({
            parentSessionId: "parent",
            handleId: receipt.handleId,
            text: "**Human follow-up**",
            renderUserMessageAsMarkdown: true,
          });
          assert.equal(yield* Queue.take(fixture.childStarted), child);
          const last = (yield* Ref.get(fixture.childPrompts)).at(-1);
          assert.equal(last?.delivery, "follow-up");
          assert.equal(last?.markdown, true);
          assert.equal(last?.text, "**Human follow-up**");
          assert.equal(parseCrossSessionMessage(last?.text), undefined);
          const coordinator = yield* SubagentCoordinator;
          const saved = (yield* coordinator.storage.list())[0];
          const input = saved?.pendingInputs.find((input) => input.turnId === human.turnId);
          assert.ok(input);
          const reloaded = Schema.decodeUnknownSync(Schema.fromJsonString(RuntimeRecoveryInput))(
            JSON.stringify(input),
          );
          assert.equal(reloaded.markdown, true);
          assert.equal(reloaded.delivery, "follow-up");
          const unauthorized = yield* Effect.flip(
            subagentInputs.submitUserInput({
              parentSessionId: "another-parent",
              handleId: receipt.handleId,
              text: "No",
              renderUserMessageAsMarkdown: false,
            }),
          );
          assert.match(unauthorized.message, /does not belong/);
          const conflict = yield* Effect.flip(
            subagentInputs.prompt("parent", receipt.handleId, "Agent prompt", "prompt"),
          );
          assert.match(conflict.message, /already has active work/);
          yield* Deferred.succeed(firstGate, undefined);
          // A barrier after the first runtime settles: its prompt finalizer drops the active count.
          while ((yield* Ref.get(fixture.active)) > 1) yield* Queue.take(fixture.changed);
          assert.equal((yield* Ref.get(fixture.completions)).length, 0);
          yield* completeChild(fixture, child);
          yield* Queue.take(fixture.reports);
          const idle = yield* subagentInputs.submitUserInput({
            parentSessionId: "parent",
            handleId: receipt.handleId,
            text: "Plain human",
            renderUserMessageAsMarkdown: false,
          });
          assert.ok(idle.turnId);
          assert.equal(yield* Queue.take(fixture.childStarted), child);
          assert.equal((yield* Ref.get(fixture.childPrompts)).at(-1)?.delivery, "prompt");
          yield* completeChild(fixture, child);
          yield* subagents.wait("parent", receipt.handleId);
          assert.equal((yield* Ref.get(fixture.completions)).length, 1);
          yield* subagentLifetime.close("parent", receipt.handleId);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "reads exact granted worker images from live and released ownership without acquiring a runtime",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const imageReference = {
          kind: "input" as const,
          id: "20000000-0000-4000-8000-000000000001",
          name: "image.png",
          mimeType: "image/png",
          byteLength: 1,
        };
        const readForDisplay = vi.fn<TaskInputStorage["Service"]["readForDisplay"]>(
          (_sessionId, input) =>
            input.reference === imageReference.id
              ? Effect.succeed({
                  kind: "image",
                  reference: imageReference,
                  mimeType: "image/png",
                  data: "AA==",
                })
              : Effect.fail(
                  new AttachmentUploadError({ operation: "read", message: "No input grant" }),
                ),
        );
        yield* Effect.gen(function* () {
          const receipt = yield* subagents.start(
            { task: "Image worker", continuation: "resume" },
            parent(fixture),
          );
          const child = yield* Queue.take(fixture.childStarted);
          const constructions = yield* Ref.get(fixture.constructions);
          const read = {
            parentSessionId: "parent",
            handleId: receipt.handleId,
            reference: imageReference.id,
          };
          assert.equal((yield* subagentInputs.readAttachment(read)).kind, "image");
          assert.equal(readForDisplay.mock.calls[0]?.[0], child);
          const wrongParent = yield* Effect.flip(
            subagentInputs.readAttachment({ ...read, parentSessionId: "other" }),
          );
          assert.match(wrongParent.message, /does not belong/);
          assert.equal(readForDisplay.mock.calls.length, 1);
          const ungranted = yield* Effect.flip(
            subagentInputs.readAttachment({
              ...read,
              reference: "20000000-0000-4000-8000-000000000002",
            }),
          );
          assert.match(ungranted.message, /No input grant/);
          yield* completeChild(fixture, child);
          yield* Queue.take(fixture.reports);
          yield* subagentLifetime.close("parent", receipt.handleId);
          assert.equal((yield* subagentInputs.readAttachment(read)).kind, "image");
          assert.equal(readForDisplay.mock.calls.at(-1)?.[0], child);
          assert.equal(yield* Ref.get(fixture.constructions), constructions);
          const released = yield* Effect.flip(
            subagentInputs.submitUserInput({
              ...read,
              text: "No",
              renderUserMessageAsMarkdown: false,
            }),
          );
          assert.match(released.message, /released/);
        }).pipe(
          Effect.provide(Layer.merge(fixture.layer, fakeTaskInputStorage({ readForDisplay }))),
        );
      }),
  );

  it.effect(
    "does not let active updates overtake initial runtime handoff or disappear during finalization",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const started = yield* subagents.start(
            { task: "Initial", continuation: "resume" },
            parent(fixture),
          );
          const initial = yield* Queue.take(fixture.childTurns);
          yield* Deferred.succeed(initial.gate, undefined);
          yield* Queue.take(fixture.reports);
          const coordinator = yield* SubagentCoordinator;
          const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
            started.handleId,
          );
          assert.ok(handle?.runtimeHandle);
          const runtime = handle.runtimeHandle;
          const submitting = yield* Deferred.make<void>();
          const releaseSubmit = yield* Deferred.make<void>();
          const snapshotting = yield* Deferred.make<void>();
          const releaseSnapshot = yield* Deferred.make<void>();
          let pauseSubmit = true;
          let pauseSnapshot = false;
          yield* SubscriptionRef.update(coordinator.state, (state) => ({
            ...state,
            handles: new Map(state.handles).set(handle.handleId, {
              ...handle,
              runtimeHandle: {
                ...runtime,
                submit: (input) =>
                  Effect.gen(function* () {
                    if (pauseSubmit) {
                      pauseSubmit = false;
                      yield* Deferred.succeed(submitting, undefined);
                      yield* Deferred.await(releaseSubmit);
                    }
                    return yield* runtime.submit(input);
                  }),
                snapshot: () =>
                  Effect.gen(function* () {
                    if (pauseSnapshot) {
                      pauseSnapshot = false;
                      yield* Deferred.succeed(snapshotting, undefined);
                      yield* Deferred.await(releaseSnapshot);
                    }
                    return yield* runtime.snapshot();
                  }),
              },
            }),
          }));
          yield* subagentInputs.prompt(
            "parent",
            started.handleId,
            "Next assignment",
            "prompt",
            true,
          );
          yield* Deferred.await(submitting);
          const update = yield* subagentInputs
            .prompt("parent", started.handleId, "Evidence update", "follow-up", true)
            .pipe(Effect.forkChild);
          // Runtime handoff is still held: neither input has reached Pi yet.
          assert.equal((yield* Ref.get(fixture.childPrompts)).length, 1);
          yield* Deferred.succeed(releaseSubmit, undefined);
          yield* Fiber.join(update);
          const assignment = yield* Queue.take(fixture.childTurns);
          const evidence = yield* Queue.take(fixture.childTurns);
          assert.equal(assignment.text, "Next assignment");
          assert.equal(evidence.text, "Evidence update");
          pauseSnapshot = true;
          yield* Deferred.succeed(assignment.gate, undefined);
          yield* Deferred.succeed(evidence.gate, undefined);
          yield* Deferred.await(snapshotting);
          const late = yield* subagentInputs
            .prompt("parent", started.handleId, "Just after settlement", "follow-up", true)
            .pipe(Effect.forkChild);
          yield* Deferred.succeed(releaseSnapshot, undefined);
          yield* Fiber.join(late);
          const last = yield* Queue.take(fixture.childTurns);
          assert.equal(last.text, "Just after settlement");
          yield* Deferred.succeed(last.gate, undefined);
          yield* SubscriptionRef.changes(coordinator.state).pipe(
            Stream.filter(
              (state) =>
                !(state.handles.get(started.handleId)?.completionDisposition !== "notified"),
            ),
            Stream.runHead,
          );
          // Initial, combined assignment/update, and post-settlement follow-up each report once.
          assert.equal((yield* Ref.get(fixture.completions)).length, 3);
          assert.equal(yield* Ref.get(fixture.constructions), 1);
          yield* subagentLifetime.close("parent", started.handleId);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "rolls back a rejected active runtime submission without aborting its existing turn",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const started = yield* subagents.start(
            { task: "Initial", continuation: "resume" },
            parent(fixture),
          );
          const initial = yield* Queue.take(fixture.childTurns);
          const coordinator = yield* SubagentCoordinator;
          const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
            started.handleId,
          );
          assert.ok(handle?.runtimeHandle);
          const runtime = handle.runtimeHandle;
          yield* SubscriptionRef.update(coordinator.state, (state) => ({
            ...state,
            handles: new Map(state.handles).set(handle.handleId, {
              ...handle,
              runtimeHandle: {
                ...runtime,
                submit: () =>
                  Effect.fail(
                    new SessionRuntimeError({ operation: "submit", message: "Admission rejected" }),
                  ),
              },
            }),
          }));
          const rejected = yield* Effect.flip(
            subagentInputs.prompt("parent", started.handleId, "Update", "follow-up", true),
          );
          assert.match(rejected.message, /Admission rejected/);
          const steer = yield* Effect.flip(
            subagentInputs.steer("parent", started.handleId, "Correction"),
          );
          assert.match(steer.message, /Admission rejected/);
          const saved = yield* coordinator.storage.get(started.handleId);
          assert.equal(saved?.pendingInputs.length, 1);
          assert.equal(saved?.status, "running");
          yield* Deferred.succeed(initial.gate, undefined);
          yield* Queue.take(fixture.reports);
          assert.equal((yield* Ref.get(fixture.completions)).length, 1);
          yield* subagentLifetime.close("parent", started.handleId);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("serializes follow-up turns on the stable handle without another runtime", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Initial turn" },
          parent(fixture),
        );
        const childId = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, childId);
        while ((yield* Ref.get(fixture.completions)).length === 0)
          yield* Queue.take(fixture.changed);

        const nextTurn = yield* subagentInputs
          .prompt("parent", receipt.handleId, "Continue", "prompt")
          .pipe(Effect.forkChild);
        assert.equal(yield* Queue.take(fixture.childStarted), childId);
        const conflict = yield* Effect.flip(
          subagentInputs.prompt("parent", receipt.handleId, "Overlap", "prompt"),
        );
        assert.match(conflict.message, /already has active work/);
        yield* completeChild(fixture, childId);
        const result = yield* Fiber.join(nextTurn);
        assert.equal(JSON.stringify(result).includes(receipt.handleId), true);
        assert.equal(yield* Ref.get(fixture.constructions), 1);
        yield* subagentLifetime.close("parent", receipt.handleId);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("does not cut off long-running initial or follow-up turns", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Self-healing audit" },
          parent(fixture),
        );
        const childId = yield* Queue.take(fixture.childStarted);
        const waiter = yield* subagents.wait("parent", receipt.handleId).pipe(Effect.forkChild);
        yield* TestClock.adjust("6 hours");
        assert.equal(waiter.pollUnsafe(), undefined);
        yield* completeChild(fixture, childId);
        const initial = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* Fiber.join(waiter),
        );
        assert.equal(initial.status, "complete");

        const followUp = yield* subagentInputs
          .prompt("parent", receipt.handleId, "Keep going", "follow-up")
          .pipe(Effect.forkChild);
        assert.equal(yield* Queue.take(fixture.childStarted), childId);
        yield* TestClock.adjust("6 hours");
        assert.equal(followUp.pollUnsafe(), undefined);
        yield* completeChild(fixture, childId);
        const result = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* Fiber.join(followUp),
        );
        assert.equal(result.status, "complete");
        assert.equal(yield* Ref.get(fixture.constructions), 1);
        yield* subagentLifetime.close("parent", receipt.handleId);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("preserves partial transcript history when an active child is aborted", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Keep partial work" },
          parent(fixture),
        );
        const childId = yield* Queue.take(fixture.childStarted);
        const sibling = yield* subagents.start(
          { task: "Unrelated investigation", continuation: "resume" },
          parent(fixture),
        );
        const siblingId = yield* Queue.take(fixture.childStarted);
        const childOptions = (yield* Ref.get(fixture.constructedOptions)).find(
          (options) => options.sessionId === childId,
        );
        assert.ok(childOptions);
        childOptions.onEvent({
          type: "part-updated",
          sessionId: childId,
          part: {
            id: "partial-answer",
            kind: "text",
            role: "assistant",
            text: "Partial evidence gathered before cancellation.",
            status: "streaming",
          },
        });
        const coordinator = yield* SubagentCoordinator;
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter((state) => !(state.handles.get(receipt.handleId)?.parts.length !== 1)),
          Stream.runHead,
        );

        yield* subagentLifetime.abort("parent", receipt.handleId);
        yield* subagents.wait("parent", receipt.handleId);

        const handle = (yield* SubscriptionRef.get(coordinator.state)).handles.get(
          receipt.handleId,
        );
        assert.equal(handle?.result?.status, "aborted");
        assert.match(JSON.stringify(handle?.result?.parts), /Partial evidence gathered/);
        yield* completeChild(fixture, siblingId);
        const result = yield* subagents.wait("parent", sibling.handleId);
        assert.equal(
          Schema.decodeUnknownSync(subagentData.SubagentResult)(result).status,
          "complete",
        );
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("tells the parent that a worker was stopped, unless the parent stopped it", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const launch = Effect.gen(function* () {
          const { handleId } = yield* subagents.start(
            { continuation: "resume", task: "Investigate" },
            parent(fixture),
          );
          yield* Queue.take(fixture.childStarted);
          return handleId;
        });
        const byParent = yield* launch;
        yield* subagentLifetime.abort("parent", byParent, undefined, "parent");
        const byUser = yield* launch;
        yield* subagentLifetime.abort("parent", byUser);
        const told = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* Queue.take(fixture.reports),
        );
        assert.equal(told.handleId, byUser);
        assert.equal(told.status, "aborted");
        assert.equal(yield* Queue.size(fixture.reports), 0);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("a worker's run that other people use is stopped only with its confirmation", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const shared = shareRuns(yield* CakeSessionRuntimes, (sessionId) =>
          sessionId.startsWith("parent") ? undefined : { id: "run", participants: [bob] },
        );
        yield* Effect.gen(function* () {
          const receipt = yield* subagents.start(
            { continuation: "resume", task: "Shared work" },
            parent(fixture),
          );
          const childId = yield* Queue.take(fixture.childStarted);
          const status = Effect.gen(function* () {
            const { handles } = yield* SubscriptionRef.get((yield* SubagentCoordinator).state);
            return handles.get(receipt.handleId)?.status;
          });
          const refused = yield* Effect.flip(subagentLifetime.abort("parent", receipt.handleId));
          assert.deepEqual(refused.sharedRun?.joinedBy, [bob]);
          assert.equal(yield* status, "running");
          assert.deepEqual(shared.stops, []);

          const confirmSharedRun = refused.sharedRun?.confirmation;
          yield* subagentLifetime.abort("parent", receipt.handleId, confirmSharedRun);
          assert.equal(yield* status, "aborted");
          assert.deepEqual(shared.stops, [{ sessionId: childId, confirmSharedRun }]);

          // Releasing a worker lets go of it. It never ends other people's run.
          const next = yield* subagents.start(
            { continuation: "resume", task: "More shared work" },
            parent(fixture),
          );
          const nextId = yield* Queue.take(fixture.childStarted);
          yield* subagentLifetime.close("parent", next.handleId);
          assert.equal(shared.stops.length, 1);
          // The released run can still finish by itself, and owes the parent nothing.
          yield* completeChild(fixture, nextId);
          const reported = JSON.stringify(yield* Ref.get(fixture.completions));
          assert.ok(reported.includes(receipt.handleId));
          assert.ok(!reported.includes(next.handleId));
        }).pipe(Effect.provideService(CakeSessionRuntimes, shared.sessions));
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("does not rewrite a completed result when its parent aborts", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Keep this result" },
          parent(fixture),
        );
        const childId = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, childId);
        while ((yield* Ref.get(fixture.completions)).length === 0)
          yield* Queue.take(fixture.changed);
        yield* subagentLifetime.abortParentChildren("parent");
        const coordinator = yield* SubagentCoordinator;
        assert.equal(
          (yield* SubscriptionRef.get(coordinator.state)).handles.get(receipt.handleId)?.status,
          "complete",
        );
        yield* subagentLifetime.close("parent", receipt.handleId);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("reconnect observation starts with the selected live handle", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Observe me" },
          parent(fixture),
        );
        yield* Queue.take(fixture.childStarted);
        for (let reconnect = 0; reconnect < 2; reconnect++) {
          const updates = yield* subagentObservation.observeWorker({
            parentSessionId: "parent",
            handleId: receipt.handleId,
          });
          const first = yield* Stream.runHead(updates);
          assert.ok(first._tag === "Some" && first.value?.handleId === receipt.handleId);
          assert.equal(first.value.status, "running");
        }
        yield* subagentLifetime.close("parent", receipt.handleId);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "completed release reopens full Pi messages/tools read-only, including after a new coordinator",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const saved = yield* Effect.gen(function* () {
          const receipt = yield* subagents.start(
            { continuation: "resume", task: "Read the full investigation" },
            cakeChatParent(fixture),
          );
          const sessionId = yield* Queue.take(fixture.childStarted);
          yield* completeChild(fixture, sessionId);
          yield* Queue.take(fixture.reports);
          yield* subagentLifetime.close("parent-cake-chat", receipt.handleId);
          const coordinator = yield* SubagentCoordinator;
          assert.deepEqual(yield* coordinator.storage.list(), []);
          const records = yield* coordinator.storage.history.list();
          assert.equal(records.length, 1);
          assert.equal(records[0]?.privateSessionId, sessionId);
          assert.equal("pendingInputs" in records[0]!, false);
          const constructions = yield* Ref.get(fixture.constructions);
          const stream = yield* subagentObservation.observeWorker({
            parentSessionId: "parent-cake-chat",
            handleId: receipt.handleId,
          });
          const first = yield* Stream.runHead(stream);
          assert.ok(first._tag === "Some" && first.value?.released);
          assert.equal(first.value.resolved, true);
          assert.match(JSON.stringify(first.value.parts), /PRIVATE_TOOL_OUTPUT/);
          assert.match(JSON.stringify(first.value.parts), /config.ts:12/);
          assert.equal(yield* Ref.get(fixture.constructions), constructions);
          const denied = yield* subagentInputs
            .prompt("parent-cake-chat", receipt.handleId, "Cannot resume", "prompt")
            .pipe(Effect.flip);
          assert.match(denied.message, /released.*read-only/);
          return records;
        }).pipe(Effect.provide(fixture.layer));
        const restarted = yield* makeFixture(false, [], undefined, saved, fixture.persisted);
        yield* Effect.gen(function* () {
          const coordinator = yield* SubagentCoordinator;
          assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 0);
          for (const record of saved) {
            const stream = yield* subagentObservation.observeWorker(record);
            const first = yield* Stream.runHead(stream);
            assert.ok(first._tag === "Some" && first.value?.released);
            assert.match(JSON.stringify(first.value.parts), /PRIVATE_TOOL_OUTPUT/);
            assert.equal(first.value.resolved, true);
          }
          assert.equal(yield* Ref.get(restarted.constructions), 0);
        }).pipe(Effect.provide(restarted.layer));
      }),
  );

  it.effect(
    "parent deletion removes released, live and descendant transcripts but not another parent's workers",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        const deleted: string[] = [];
        yield* Effect.gen(function* () {
          const released = yield* subagents.start({ task: "Completed child" }, parent(fixture));
          const firstId = yield* Queue.take(fixture.childStarted);
          yield* completeChild(fixture, firstId);
          yield* subagents.wait("parent", released.handleId);
          yield* subagentLifetime.close("parent", released.handleId);
          const coordinator = yield* SubagentCoordinator;
          const ancestor = (yield* coordinator.storage.history.list())[0]!;
          const descendantId = crypto.randomUUID();
          const descendant = {
            ...ancestor,
            handleId: subagentData.SubagentHandleId.make(crypto.randomUUID()),
            privateSessionId: descendantId,
            parentSessionId: firstId,
          };
          yield* coordinator.storage.history.update(descendant);
          fixture.persisted.set(descendantId, fixture.persisted.get(firstId)!);
          const live = yield* subagents.start({ task: "Live child" }, parent(fixture));
          const liveId = yield* Queue.take(fixture.childStarted);
          const other = yield* subagents.start(
            { task: "Other owner's child" },
            parent(fixture, "parent-other"),
          );
          const otherId = yield* Queue.take(fixture.childStarted);
          yield* subagentLifetime.deleteOwned("parent");
          assert.deepEqual(new Set(deleted), new Set([firstId, descendantId, liveId]));
          assert.equal(fixture.persisted.has(otherId), true);
          assert.equal(
            (yield* SubscriptionRef.get(coordinator.state)).handles.has(other.handleId),
            true,
          );
          assert.equal(
            (yield* SubscriptionRef.get(coordinator.state)).handles.has(live.handleId),
            false,
          );
          assert.deepEqual(yield* coordinator.storage.history.list(), []);
          assert.deepEqual(
            (yield* coordinator.storage.list()).map((record) => record.handleId),
            [other.handleId],
          );
          yield* subagentLifetime.close("parent-other", other.handleId);
        }).pipe(
          Effect.provide(
            fixture.layer.pipe(
              Layer.provideMerge(
                fakeSessionArchiveStorage({
                  deleteAuxiliary: (id, location) =>
                    Effect.sync(() => {
                      assert.equal(location.activeRoot, "/private-sessions");
                      deleted.push(id);
                      fixture.persisted.delete(id);
                    }),
                }),
              ),
            ),
          ),
        );
      }),
  );

  it.effect(
    "resolves descendant workers when an ancestor is released without deleting their history",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeFixture();
        yield* Effect.gen(function* () {
          const ancestor = yield* subagents.start({ task: "Ancestor" }, parent(fixture));
          const ancestorId = yield* Queue.take(fixture.childStarted);
          yield* subagents.start({ task: "Descendant" }, parent(fixture, ancestorId));
          yield* Queue.take(fixture.childStarted);
          yield* subagentLifetime.close("parent", ancestor.handleId);
          const coordinator = yield* SubagentCoordinator;
          assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 0);
          assert.equal((yield* coordinator.storage.history.list()).length, 2);
          for (const owner of ["parent", ancestorId]) {
            const metadata = yield* (yield* subagentObservation.observeMetadata(owner)).pipe(
              Stream.runHead,
            );
            assert.equal(metadata._tag, "Some");
            if (metadata._tag === "Some") assert.equal(metadata.value[0]?.resolved, true);
          }
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("to-do resolution rejects active descendant work without canceling it", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      yield* Effect.gen(function* () {
        const ancestor = yield* subagents.start({ task: "Ancestor" }, parent(fixture));
        const ancestorId = yield* Queue.take(fixture.childStarted);
        const descendant = yield* subagents.start(
          { task: "Descendant" },
          parent(fixture, ancestorId),
        );
        const descendantId = yield* Queue.take(fixture.childStarted);
        yield* completeChild(fixture, ancestorId);
        const coordinator = yield* SubagentCoordinator;
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter(
            (state) =>
              state.handles.get(ancestor.handleId)?.status === "complete" &&
              state.handles.get(ancestor.handleId)?.completionDisposition !== "notifying",
          ),
          Stream.runHead,
        );
        const failure = yield* subagentLifetime
          .withIdleWorkersForResolution(["parent"], () => Effect.void)
          .pipe(Effect.flip);
        assert.match(failure.message, /active work/);
        assert.match(failure.message, new RegExp(descendant.handleId));
        assert.equal(
          (yield* SubscriptionRef.get(coordinator.state)).handles.get(descendant.handleId)?.status,
          "running",
        );
        yield* completeChild(fixture, descendantId);
        yield* SubscriptionRef.changes(coordinator.state).pipe(
          Stream.filter((state) =>
            [...state.handles.values()].every(
              (handle) =>
                handle.status === "complete" && handle.completionDisposition !== "notifying",
            ),
          ),
          Stream.runHead,
        );
        yield* subagentLifetime.withIdleWorkersForResolution(["parent"], () => Effect.void);
        assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 2);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("parent release closes subagents", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Persistent child" },
          parent(fixture),
        );
        yield* Queue.take(fixture.childStarted);
        yield* subagentLifetime.releaseParent("parent");
        const metadata = yield* (yield* subagentObservation.observeMetadata("parent")).pipe(
          Stream.runHead,
        );
        assert.equal(metadata._tag, "Some");
        if (metadata._tag === "Some") assert.equal(metadata.value[0]?.resolved, true);
        const coordinator = yield* SubagentCoordinator;
        assert.equal(
          (yield* SubscriptionRef.get(coordinator.state)).handles.has(receipt.handleId),
          false,
        );
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect("rejects a handle owned by another parent", () =>
    Effect.gen(function* () {
      const fixture = yield* makeFixture();
      const program = Effect.gen(function* () {
        const receipt = yield* subagents.start(
          { continuation: "resume", task: "Audit" },
          parent(fixture),
        );
        const error = yield* Effect.flip(subagents.wait("another-parent", receipt.handleId));
        assert.equal(error._tag, "SubagentError");
        assert.match(error.message, /does not belong/);
        yield* subagentLifetime.close("parent", receipt.handleId);
      });
      yield* program.pipe(Effect.provide(fixture.layer));
    }),
  );
});

/** A user message and an answer as the worker's own transcript holds them. */
const inputRow = (turnId: string | undefined, text = "Input"): UiPart => ({
  id: `input-${turnId}`,
  entryId: `input-${turnId}`,
  kind: "text",
  role: "user",
  status: "complete",
  text,
  ...(turnId ? { turnId } : null),
});
/** Pi does not say what a text answers. Claude names the inputs once the turn is over. */
const answerRow = (
  id: string,
  text: string,
  answers?: readonly (string | undefined)[],
): UiPart => ({
  id,
  entryId: id,
  kind: "text",
  role: "assistant",
  status: "complete",
  text,
  ...(answers ? { responseToTurnIds: answers.flatMap((turnId) => turnId ?? []) } : null),
});
const toolRow = (id: string): UiPart => ({
  id,
  kind: "tool",
  name: "read",
  input: "config.ts",
  output: "PRIVATE_TOOL_OUTPUT",
  state: "success",
});
const surfaces = (["pi", "claude"] as const).flatMap((worker) =>
  [false, true].map((chat) => ({ worker, chat })),
);
const notified = Effect.fn("SubagentsTest.notified")(function* (
  handleId: subagentData.SubagentHandleId,
) {
  const coordinator = yield* SubagentCoordinator;
  yield* SubscriptionRef.changes(coordinator.state).pipe(
    Stream.filter((state) => !(state.handles.get(handleId)?.completionDisposition !== "notified")),
    Stream.runHead,
  );
});

/** A worker whose first turn runs, with one follow-up already waiting. */
const runWithFollowUp = Effect.fn("SubagentsTest.runWithFollowUp")(function* (
  fixture: Fixture,
  transcript: UiPart[],
  {
    chat = true,
    worker = "claude",
    first = "Main finding.",
    continuation = "resume",
  }: {
    chat?: boolean;
    worker?: "pi" | "claude";
    first?: string;
    continuation?: "resume" | "none";
  } = {},
) {
  const caller = chat ? cakeChatParent(fixture) : parent(fixture);
  const { handleId } = yield* subagents.start({ task: "Research", continuation }, caller);
  const task = yield* Queue.take(fixture.childTurns);
  transcript.push(inputRow(task.turnId), answerRow("narration", "Let me look."), toolRow("read-1"));
  yield* subagentInputs.prompt(
    caller.parentSessionId,
    handleId,
    "And the callers?",
    "follow-up",
    true,
  );
  const followUp = yield* Queue.take(fixture.childTurns);
  const names = (turnId: string | undefined) => (worker === "claude" ? [turnId] : undefined);
  return {
    caller,
    handleId,
    task,
    followUp,
    ref: (id: string) => subagentLink(caller.parentSessionId, handleId, id),
    /** The first turn ends with its answer, and the follow-up starts. */
    finishTask: Effect.gen(function* () {
      transcript.push(answerRow("first", first, names(task.turnId)));
      yield* Deferred.succeed(task.gate, undefined);
      const coordinator = yield* SubagentCoordinator;
      yield* SubscriptionRef.changes(coordinator.state).pipe(
        Stream.filter(
          (state) => !(state.handles.get(handleId)?.recovery.pendingInputs.length !== 1),
        ),
        Stream.runHead,
      );
      transcript.push(inputRow(followUp.turnId), toolRow("read-2"));
    }),
    answerFollowUp: Effect.suspend(() => {
      transcript.push(answerRow("second", "See my first report.", names(followUp.turnId)));
      return Deferred.succeed(followUp.gate, undefined);
    }),
  };
});
const transcriptFixture = (transcript: UiPart[], workers: readonly SubagentRecord[] = []) =>
  makeFixture(false, workers, undefined, [], undefined, undefined, undefined, transcript);
const takeReport = (fixture: Fixture) =>
  Queue.take(fixture.reports).pipe(
    Effect.map(Schema.decodeUnknownSync(subagentData.SubagentResult)),
  );
const messageOf = (report: subagentData.SubagentResult) =>
  subagentCompletionMessage(Schema.decodeUnknownSync(Schema.Json)(report));

describe("answers of a run with queued follow-ups", () => {
  it.effect.each(surfaces)(
    "reports the answer of each turn once, in order: $worker worker, chat=$chat",
    ({ worker, chat }) =>
      Effect.gen(function* () {
        const transcript: UiPart[] = [];
        const fixture = yield* transcriptFixture(transcript);
        yield* Effect.gen(function* () {
          const long = "Main finding. ".repeat(700).trim();
          const run = yield* runWithFollowUp(fixture, transcript, { chat, worker, first: long });
          yield* run.finishTask;
          assert.equal((yield* Ref.get(fixture.completions)).length, 0);
          yield* run.answerFollowUp;
          const message = messageOf(yield* takeReport(fixture));
          yield* notified(run.handleId);
          assert.equal((yield* Ref.get(fixture.completions)).length, 1);
          assert.equal(
            message,
            [
              "Background subagent complete: Research",
              "This run gave 2 answers, oldest first.",
              "Answer 1 of 2:",
              long.slice(0, 4_000),
              `[Truncated: showing the first 4000 of ${long.length} characters. Read the full text with messages.read { "ref": "${shortenLink(run.ref("first"))}" }; pass nextOffset as offset for each next page.]`,
              `[Full agent response](${shortenLink(run.ref("first"))})`,
              "Answer 2 of 2:",
              "See my first report.",
              `[Full agent response](${shortenLink(run.ref("second"))})`,
            ].join("\n\n"),
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect.each(
    surfaces.flatMap((surface) =>
      (["failed", "stopped"] as const).map((end) => ({ ...surface, end })),
    ),
  )(
    "keeps the finished answer when the follow-up is $end: $worker worker, chat=$chat",
    ({ worker, chat, end }) =>
      Effect.gen(function* () {
        const transcript: UiPart[] = [];
        const fixture = yield* transcriptFixture(transcript);
        yield* Effect.gen(function* () {
          const run = yield* runWithFollowUp(fixture, transcript, { chat, worker });
          yield* run.finishTask;
          if (end === "failed") yield* Deferred.die(run.followUp.gate, new Error("Overloaded"));
          else yield* subagentLifetime.abort(run.caller.parentSessionId, run.handleId);
          const report = yield* takeReport(fixture);
          yield* notified(run.handleId);
          assert.equal((yield* Ref.get(fixture.completions)).length, 1);
          assert.equal(report.status, end === "failed" ? "error" : "aborted");
          const message = messageOf(report);
          assert.ok(
            message.includes(`Its last follow-up ${end === "failed" ? "failed" : "was stopped"}.`),
          );
          assert.ok(
            message.includes(
              `Answer 1 of 1:\n\nMain finding.\n\n[Full agent response](${shortenLink(run.ref("first"))})`,
            ),
          );
          assert.equal(message.includes("The last follow-up:\n\nOverloaded"), end === "failed");
          assert.equal(message.split("Main finding.").length, 2);
          const reports = yield* (yield* ProjectTodoReports)
            .reports()
            .pipe(Stream.take(1), Stream.runCollect);
          // A failure is not the text of any message, so it has no message to link.
          assert.deepEqual(
            reports.flat().map(({ text, entryId }) => [text.includes("Main finding."), entryId]),
            end === "failed"
              ? [
                  [true, "first"],
                  [false, undefined],
                ]
              : [[true, "first"]],
          );
        }).pipe(Effect.provide(Layer.merge(fixture.layer, ProjectTodoReports.layer)));
      }),
  );

  it.effect.each(surfaces)(
    "reports one answer for a steered turn: $worker worker, chat=$chat",
    ({ worker, chat }) =>
      Effect.gen(function* () {
        const transcript: UiPart[] = [];
        const fixture = yield* transcriptFixture(transcript);
        yield* Effect.gen(function* () {
          const caller = chat ? cakeChatParent(fixture) : parent(fixture);
          const { handleId } = yield* subagents.start({ task: "Research" }, caller);
          const task = yield* Queue.take(fixture.childTurns);
          transcript.push(inputRow(task.turnId), answerRow("narration", "Let me look."));
          transcript.push(toolRow("read-1"));
          yield* subagentInputs.steer(caller.parentSessionId, handleId, "Only the callers");
          const steer = yield* Queue.take(fixture.childTurns);
          transcript.push(
            inputRow(steer.turnId),
            answerRow(
              "answer",
              "Only the callers matter.",
              worker === "claude" ? [task.turnId, steer.turnId] : undefined,
            ),
          );
          yield* Deferred.succeed(task.gate, undefined);
          yield* Deferred.succeed(steer.gate, undefined);
          const report = yield* takeReport(fixture);
          assert.equal(report.earlierAnswers, undefined);
          assert.equal(
            messageOf(report),
            `Background subagent complete: Research\n\nOnly the callers matter.\n\n[Full agent response](${shortenLink(subagentLink(caller.parentSessionId, handleId, "answer"))})`,
          );
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect.each(
    surfaces.flatMap((surface) => [true, false].map((settled) => ({ ...surface, settled }))),
  )(
    "reports both answers once after a restart between the turns: $worker worker, chat=$chat, first turn saved as settled=$settled",
    ({ worker, chat, settled }) =>
      Effect.gen(function* () {
        const transcript: UiPart[] = [];
        const before = yield* transcriptFixture(transcript);
        const { record, answer } = yield* Effect.gen(function* () {
          const run = yield* runWithFollowUp(before, transcript, { chat, worker });
          const { storage } = yield* SubagentCoordinator;
          const accepted = yield* storage.get(run.handleId);
          yield* run.finishTask;
          assert.equal((yield* Ref.get(before.completions)).length, 0);
          assert.ok(accepted);
          // Any later checkpoint, such as one more follow-up, drops the settled input.
          return {
            record: settled
              ? { ...accepted, pendingInputs: accepted.pendingInputs.slice(1) }
              : accepted,
            answer: answerRow(
              "second",
              "See my first report.",
              worker === "claude" ? [run.followUp.turnId] : undefined,
            ),
          };
        }).pipe(Effect.provide(before.layer));

        const after = yield* transcriptFixture(transcript, [record]);
        const saved = yield* Effect.gen(function* () {
          const caller = chat ? cakeChatParent(after) : parent(after);
          yield* subagents.restore(record, caller, true);
          const turns = yield* Effect.forEach(record.pendingInputs, () =>
            Queue.take(after.childTurns),
          );
          transcript.push(answer);
          yield* Effect.forEach(turns, ({ gate }) => Deferred.succeed(gate, undefined));
          const report = yield* takeReport(after);
          yield* notified(record.handleId);
          assert.equal((yield* Ref.get(after.completions)).length, 1);
          assert.deepEqual(
            report.earlierAnswers?.map(({ text }) => text),
            ["Main finding."],
          );
          assert.ok(messageOf(report).includes("See my first report."));
          const saved = yield* (yield* SubagentCoordinator).storage.get(record.handleId);
          assert.equal(saved?.completionId, record.completionId);
          assert.ok(saved);
          return saved;
        }).pipe(Effect.provide(after.layer));

        // Cake stops before it knows that the parent got the report.
        const unsent = { ...saved, completionDisposition: "notifying" as const };
        const again = yield* transcriptFixture(transcript, [unsent]);
        yield* Effect.gen(function* () {
          yield* subagents.restore(unsent, chat ? cakeChatParent(again) : parent(again), true);
          const report = yield* takeReport(again);
          yield* notified(record.handleId);
          assert.equal((yield* Ref.get(again.completions)).length, 1);
          assert.deepEqual(
            report.earlierAnswers?.map(({ text }) => text),
            ["Main finding."],
          );
        }).pipe(Effect.provide(again.layer));
        const delivered = yield* transcriptFixture(transcript, [saved]);
        yield* Effect.gen(function* () {
          yield* subagents.restore(
            saved,
            chat ? cakeChatParent(delivered) : parent(delivered),
            true,
          );
          assert.equal((yield* Ref.get(delivered.completions)).length, 0);
        }).pipe(Effect.provide(delivered.layer));
      }).pipe(Effect.scoped),
  );

  it.effect("keeps each answer in a quiet notice, a foreground result and later runs apart", () =>
    Effect.gen(function* () {
      const transcript: UiPart[] = [];
      const fixture = yield* transcriptFixture(transcript);
      yield* Effect.gen(function* () {
        const first = "Main finding. ".repeat(700).trim();
        const run = yield* runWithFollowUp(fixture, transcript, { first, continuation: "none" });
        yield* run.finishTask;
        yield* run.answerFollowUp;
        yield* notified(run.handleId);
        const { parentSessionId } = run.caller;
        const storage = yield* SessionFamilyStorage;
        const reports = (yield* storage.state()).deferredReferences ?? [];
        assert.equal(reports.length, 1);
        const [report] = reports;
        assert.equal(
          report?.text,
          [
            "This run gave 2 answers, oldest first.",
            `- [Answer 1](${run.ref("first")})\n- [Answer 2](${run.ref("second")})`,
            `Answer 1:\n\n${first}`,
            "Answer 2:\n\nSee my first report.",
          ].join("\n\n"),
        );
        assert.equal(report && pendingReportRef(report), run.ref("second"));

        const foreground = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* subagents.wait(parentSessionId, run.handleId),
        );
        assert.equal(foreground.reportRef, run.ref("second"));
        assert.equal(foreground.earlierAnswers?.[0]?.text, first);
        assert.equal(foreground.earlierAnswers?.[0]?.reportRef, run.ref("first"));

        // A follow-up to an idle worker is a run of its own.
        yield* subagentInputs.prompt(parentSessionId, run.handleId, "Next", "follow-up", true);
        const next = yield* Queue.take(fixture.childTurns);
        transcript.push(inputRow(next.turnId), answerRow("third", "Third.", [next.turnId]));
        yield* Deferred.succeed(next.gate, undefined);
        const alone = Schema.decodeUnknownSync(subagentData.SubagentResult)(
          yield* subagents.wait(parentSessionId, run.handleId),
        );
        assert.equal(alone.earlierAnswers, undefined);
        assert.equal(alone.reportRef, run.ref("third"));
      }).pipe(Effect.provide(fixture.layer));
    }),
  );
});
