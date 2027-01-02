import { processState } from "../helpers/process-state";
import { handoff } from "../../../src/domain/project-sessions/sessionHandoff";
import { handoffChain } from "../../../src/services/storage/sessionHandoffChain";
import { makeIntegrationStorageLive } from "../helpers/integrationStorage";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import {
  makeSubagentStorageTestLayer,
  subagentHistoryFixture,
} from "../helpers/subagentStorageFixture";
import { makeRuntimeRecoveryStorageTestLayer } from "../helpers/piRuntimeFixture";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { toJsonValue } from "../../../src/utils/to-json-value";
import { coordinationStorageHarness } from "../helpers/coordinationStorageHarness";
import { SessionCoordination } from "../../../src/services/session-catalogs/SessionCoordination";
import { SessionCoordinationStorageError } from "../../../src/contracts/storage/session-coordination-storage-errors";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import { encodeCrossSessionMessage } from "../../../src/contracts/conversations/cross-session-message";
import * as runtimeRecovery from "../../../src/domain/project-sessions/runtimeRecovery";
import {
  SessionBindingError,
  SessionBindingStorage,
} from "../../../src/services/storage/SessionBindingStorage";
import { IntegrationSessionsLive } from "../../../src/layers/IntegrationSessions";
import type { CakeIntegration, IntegrationSession } from "../../../src/integration-sdk";
import { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import {
  RuntimeRecoveryStorage,
  RuntimeRecoveryStorageError,
  makeRuntimeRecoveryStorageLive,
  type RuntimeRecoveryRecord,
} from "../../../src/services/storage/RuntimeRecoveryStorage";
import {
  initialize as initializeFamilies,
  runPass as deliverFamilyNotices,
} from "../../../src/domain/session-families/sessionFamilies";
import { recoveryInputEntryType } from "../../../src/services/pi/runtime/restart-recovery";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { FileSystem, Path } from "effect";
import { makeSessionArchiveStorageLive } from "../../../src/services/storage/SessionArchiveStorageLive";
import {
  cakeWorkspaceSessionDirectory,
  streamWorkspaceSessions,
} from "../../../src/services/pi/runtime/session-discovery";
import { it } from "@effect/vitest";
import { ActivityHistory } from "../../../src/services/storage/ActivityHistory";
import type { ActivityKind } from "../../../src/contracts/application/activity-history";
import { seedHistoricalTodo } from "../helpers/projectTodoHarness";
import { sessionLink } from "../../../src/contracts/conversations/message-reference";
import { upsertProject } from "../../../src/domain/application/application";
import { Logger } from "effect";
import { fullProjectTodos, projectTodoLayer } from "../helpers/projectTodoHarness";
import { createPrompted } from "../../../src/domain/project-sessions/projectSessionCreation";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { CAKE_CHAT_TODO_SCOPE } from "../../../src/contracts/projects/project-todos";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import * as TestClock from "effect/testing/TestClock";
import { describe, vi } from "vitest";
import { observeSignals } from "../../../src/domain/project-sessions/projectSessionSignals";
import { makeTurnLifecycle } from "../../../src/domain/project-sessions/projectSessionTurnLifecycle";
import type { ProjectSessionSignalsUpdate } from "../../../src/contracts/project-sessions/project-session-signals";
import * as projectSessionMetadata from "../../../src/domain/project-sessions/projectSessionMetadata";
import * as projectSessionOperations from "../../../src/domain/project-sessions/projectSessionOperations";
import * as projectSessionContinuations from "../../../src/domain/project-sessions/projectSessionContinuations";
import * as projectSessionUserLifecycle from "../../../src/domain/project-sessions/projectSessionUserLifecycle";
import {
  makeSubagentParent,
  type SubagentControlRequirements,
} from "../../../src/domain/subagents/subagentControl";
import {
  completeHandle,
  deliverCompletion,
} from "../../../src/domain/subagents/subagentCompletion";
import { submitUserInput } from "../../../src/domain/subagents/subagentInputs";
import { restore as restoreSubagent } from "../../../src/domain/subagents/subagents";
import { SubagentError } from "../../../src/contracts/subagents/subagent-data";
import type { SubagentRecord } from "../../../src/services/storage/SubagentStorage";
import { initialize as recoverPrivateWorkers } from "../../../src/domain/subagents/subagentRecovery";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { projectSessionHandlers } from "../../../src/ipc/server/ProjectSessionHandlers";
import { projectTodoHandlers } from "../../../src/ipc/server/ProjectTodoHandlers";
import { DiscussionSessionEnvironment } from "../../../src/services/discussion-sessions/DiscussionSessionEnvironment";
import * as projectTodos from "../../../src/domain/projects/projectTodos";
import * as projectTodoAssociations from "../../../src/domain/projects/projectTodoAssociations";
import * as projectSessionLifecycle from "../../../src/domain/project-sessions/projectSessionLifecycle";
import {
  ProjectTodoReports,
  type ProjectTodoInitialDescription,
} from "../../../src/services/projects/ProjectTodoReports";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import { TurnCanceledError } from "../../../src/services/pi/runtime/RuntimeTurnCompletion";
import { createCakeSessionRuntimeContinuations } from "../../../src/services/pi/runtime/cake-session-runtime-continuations";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import {
  ResolutionRejected,
  ResolutionCleanupFailed,
} from "../../../src/contracts/project-sessions/project-session-resolution";
import * as projectSessionLocations from "../../../src/domain/project-sessions/projectSessionLocations";
import { SessionCatalog } from "../../../src/renderer/models/SessionCatalog";
import { applySessionCatalogGroupUpdate } from "../../../src/renderer/reducers/CatalogReducer";
import { applySessionSignalsUpdate } from "../../../src/renderer/reducers/SessionSignalsReducer";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import * as completionInbox from "../../../src/domain/conversations/completionInbox";
import type { SessionCatalogUpdate } from "../../../src/contracts/application/catalog-data";
import {
  ArtifactDigest,
  type ArtifactLink,
  type ArtifactLinkTarget,
} from "../../../src/contracts/artifacts/artifact-lineage";
import type { ArtifactPointer } from "../../../src/contracts/artifacts/artifact-contract";
import { getState } from "../../../src/domain/application/application";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ApplicationState as ApplicationStateValue,
} from "../../../src/contracts/application/application-data";
import {
  makeCakeSessionRuntimesLayer,
  type CakeSessionRuntimesAdapter,
} from "../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  SessionRuntimeError,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import type {
  CakeSessionRuntime,
  CakeSessionRuntimeOptions,
} from "../../../src/services/pi/runtime/cake-session-runtime";
import type {
  ProjectSessionLocation,
  ProjectSessionSummary,
} from "../../../src/contracts/project-sessions/project-session-data";
import { Electron } from "../../../src/services/electron/Electron";
import { ProjectSessionRuntimeHost } from "../../../src/services/pi/ProjectSessionRuntimeHost";
import { sessionDirectoryPath } from "../../../src/services/storage/session-files";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SubagentEnvironment } from "../../../src/services/subagents/SubagentEnvironment";
import { VsCodeServer } from "../../../src/services/vscode/VsCodeServer";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ArtifactGarbageCollector } from "../../../src/services/artifacts/ArtifactGarbageCollector";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { ArtifactStorageError } from "../../../src/contracts/storage/artifact-storage-errors";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";
import {
  SessionArchiveStorage,
  SessionArchiveStorageError,
} from "../../../src/services/storage/SessionArchiveStorage";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { SessionFamilyStorageError } from "../../../src/contracts/storage/session-family-storage-errors";
import {
  SubagentCoordinatorLive,
  SubagentCoordinator,
  workerResolutionFenced,
} from "../../../src/services/subagents/SubagentCoordinator";
import { Terminal } from "../../../src/services/terminal/Terminal";
import { ManagedWorktrees } from "../../../src/services/worktrees/ManagedWorktrees";
import { ManagedWorktreeError } from "../../../src/contracts/worktrees/managed-worktrees-errors";
import {
  SessionCatalogChanges,
  type SessionCatalogChange,
} from "../../../src/services/session-catalogs/SessionCatalogChanges";
import type {
  ConversationSnapshot,
  PiSessionSummary,
} from "../../../src/contracts/conversations/session-contract";
import type { ConversationUpdate } from "../../../src/contracts/conversations/conversation-data";
import { SubagentHandleId as subagentsHandleId } from "../../../src/contracts/subagents/subagent-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeProjectAccess } from "../../helpers/fakes/projectAccess";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";
import { piSdkError, type PiSdkError } from "../../../src/services/pi/PiSdkError";

const snapshot: ConversationSnapshot = {
  workspacePath: "/project",
  sessionId: "session-1",
  sessionFile: "/sessions/session-1.jsonl",
  parts: [
    {
      id: "user-message",
      kind: "text",
      role: "user",
      text: "Hello",
      status: "complete",
      renderAs: undefined,
    },
    {
      id: "compacted-tool",
      kind: "tool",
      name: "read",
      input: "README.md",
      output: "historical result",
      state: "success",
      origin: "compacted",
    },
  ],
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
};

const fakeRuntime = (
  options: CakeSessionRuntimeOptions,
  prompt: () => Promise<void> = async () => undefined,
  onToolPrune?: () => void,
  onForkTitle?: (title: string) => void,
  onRename?: (name: string) => void,
  onOperation?: (operation: string) => void,
  forkArtifactPointers: ReadonlyArray<ArtifactPointer> = [],
  onDispose?: () => void,
): CakeSessionRuntime => ({
  sessionId: options.sessionId ?? snapshot.sessionId,
  sessionFile: `/sessions/${options.sessionId ?? snapshot.sessionId}.jsonl`,
  streaming: false,
  snapshot: async () => ({
    ...snapshot,
    workspacePath: options.cwd,
    sessionId: options.sessionId ?? snapshot.sessionId,
    sessionFile: `/sessions/${options.sessionId ?? snapshot.sessionId}.jsonl`,
  }),
  setQueuePaused: async () => undefined,
  listQueuedMessages: async () => {
    onOperation?.("list-queue");
    return { steering: [], followUp: [] };
  },
  pendingMessages: async () => ({ items: [] }),
  reorderPendingMessage: async () => ({ items: [] }),
  clearQueue: async () => {
    onOperation?.("clear-queue");
    return { steering: [], followUp: [] };
  },
  cancelSteering: async () => {
    onOperation?.("cancel-steering");
    return { steering: [], followUp: [] };
  },
  updateQueuedMessage: async () => ({ steering: [], followUp: [] }),
  removeQueuedMessage: async () => {
    onOperation?.("remove-queued");
    return { steering: [], followUp: [] };
  },
  steerQueuedMessage: async () => {
    onOperation?.("steer-queued");
    return { steering: [], followUp: [] };
  },
  sendQueuedMessageNow: async () => ({
    queued: { steering: [], followUp: [] },
    abortedTurnIds: [],
  }),
  prompt: async (_text, delivery) => {
    onOperation?.(delivery);
    options.onInitialTranscriptPersisted?.();
    await prompt();
    options.onEvent({ type: "streaming", sessionId: snapshot.sessionId, streaming: false });
  },
  beginEdit: async () => onOperation?.("edit"),
  setUserMessageMarkdown: async () => undefined,
  queueCommand: async () => {
    throw new Error("Unexpected queueCommand");
  },
  inspectSession: async () => {
    throw new Error("Unexpected inspectSession");
  },
  compact: async () => onOperation?.("compact"),
  abort: async () => onOperation?.("abort"),
  setModel: async () => onOperation?.("model"),
  setThinkingLevel: async () => onOperation?.("thinking"),
  setFastMode: async () => onOperation?.("fast"),
  applyConfiguration: async () => onOperation?.("configuration"),
  setPiSetting: async () => onOperation?.("setting"),
  recordReviewRun: () => undefined,
  rename: async (name) => onRename?.(name),
  fork: async (_entryId, title) => {
    onForkTitle?.(title);
    return {
      sessionId: "forked",
      sessionFile: "/sessions/forked.jsonl",
      artifactPointers: forkArtifactPointers,
    };
  },
  toolPrune: async () => {
    onToolPrune?.();
    return { sessionId: snapshot.sessionId, sessionFile: snapshot.sessionFile };
  },
  navigate: async () => undefined,
  dispose: () => onDispose?.(),
});

const makeLayer = (
  initial: ApplicationStateValue = {
    ...defaultApplicationState(),
    projects: [
      {
        path: "/project",
        name: "Project",
        addedAt: "2026-01-01T00:00:00.000Z",
        lastOpenedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  },
  hooks: {
    applicationLayer?: ReturnType<typeof projectTodoLayer>;
    recoveryLayer?: Layer.Layer<RuntimeRecoveryStorage>;
    onCreateRuntime?(): void;
    onArchive?(sessionId: string): void;
    archiveErrorSessionId?: string;
    onDeleteArchive?(sessionId: string): void;
    archiveDeleteErrorSessionId?: string;
    onRestore?(sessionId: string): void;
    onCatalog?(workingDirectory: string): void;
    onSessionIds?(): void;
    onCatalogChange?(change: SessionCatalogChange): void;
    sessionIds?(workingDirectory: string): ReturnType<CakeSessionRuntimesAdapter["sessionIds"]>;
    catalog?(
      workingDirectory: string,
      excludedSessionIds?: ReadonlyArray<string>,
    ): ReturnType<CakeSessionRuntimesAdapter["catalog"]>;
    catalogEntry?: CakeSessionRuntimesAdapter["catalogEntry"];
    locate?: SessionArchiveStorage["Service"]["locate"];
    resolvedCatalog?(
      workingDirectory: string,
    ): Stream.Stream<PiSessionSummary, SessionArchiveStorageError>;
    catalogModifiedAt?(): string;
    catalogTitle?(): string;
    onRename?(name: string): void;
    onResolvedCatalog?(workingDirectory: string): void;
    onMigrateProject?(): void;
    onLocations?(options?: { readonly includeInactive?: boolean }): void;
    locations?: ReadonlyArray<ProjectSessionLocation>;
    onRuntimeOptions?(newSession: boolean): void;
    runtime?(options: CakeSessionRuntimeOptions): CakeSessionRuntime;
    createRuntime?: CakeSessionRuntimesAdapter["createRuntime"];
    prompt?(): Promise<void>;
    onToolPrune?(): void;
    onForkTitle?(title: string): void;
    forkArtifactPointers?: ReadonlyArray<ArtifactPointer>;
    onInheritFork?(
      sourceWorkingDirectory: string,
      sourceSessionId: string,
      destinationWorkingDirectory: string,
      destinationSessionId: string,
      pointers: ReadonlyArray<ArtifactPointer>,
    ): void;
    onArtifactLink?(link: ArtifactLink): void;
    onOperation?(operation: string): void;
    onInspect?(): void;
    onDispose?(): void;
    sessionExists?: boolean;
    resolvedOnDisk?: boolean;
    resolvedProjectEntries?: ReadonlyArray<{
      readonly sessionId: string;
      readonly modifiedAt: string;
      readonly title?: string;
    }>;
    migrationComplete?: boolean;
    worktreeRecords?: ReadonlyArray<WorktreeRecord>;
    deferredWorktreeSetup?: Effect.Effect<void, ManagedWorktreeError>;
    onCleanupResolved?(): void;
    cleanupFailure?: boolean;
    onRestoreResolved?(): void;
    onCloseWorkingDirectory?(): void;
    onRemoveFamilyProject?(projectPath: string): void;
    familyRemovalError?: boolean;
    onRemoveArtifactTarget?(target: ArtifactLinkTarget): void;
    artifactRemovalFails?(target: ArtifactLinkTarget): boolean;
    onArtifactGarbageCollection?(): void;
    initialResolvedSessionIds?: ReadonlyArray<string>;
    family?: {
      readonly familyId: string;
      readonly parentSessionId: string;
      readonly projectPath: string;
      readonly workingDirectory: string;
      readonly createdAt: string;
      readonly children: ReadonlyArray<{
        readonly sessionId: string;
        readonly parentSessionId?: string;
        readonly requestId: string;
        readonly workingDirectory?: string;
        readonly managedWorktreePath?: string;
        readonly createdAt: string;
      }>;
    };
  } = {},
) => {
  const resolvedSessionIds = new Set([
    ...(hooks.resolvedOnDisk ? ["session-1"] : []),
    ...(hooks.initialResolvedSessionIds ?? []),
  ]);
  const configuredInitial =
    initial.projects.length > 0
      ? initial
      : {
          ...initial,
          projects: [
            {
              path: hooks.locations?.[0]?.projectPath ?? "/project",
              name: hooks.locations?.[0]?.projectName ?? "Project",
              addedAt: "2026-01-01T00:00:00.000Z",
              lastOpenedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        };
  const family = hooks.family
    ? {
        ...hooks.family,
        children: hooks.family.children.map((child) => ({
          ...child,
          parentSessionId: child.parentSessionId ?? hooks.family?.parentSessionId ?? "",
          workingDirectory: child.workingDirectory ?? hooks.family?.workingDirectory ?? "",
        })),
      }
    : undefined;
  const sessionPurposes: Array<
    import("../../../src/contracts/session-families/session-family-document").SessionRelationship
  > = [];
  const application = Layer.effect(
    ApplicationState,
    Effect.gen(function* () {
      const projection = yield* SubscriptionRef.make({ revision: 0, state: configuredInitial });
      return ApplicationState.of({
        todoLifecycle: ApplicationState.makeTodoLifecycle(),
        initialize: () => Effect.succeed(SubscriptionRef.getUnsafe(projection).state),
        current: () => SubscriptionRef.get(projection).pipe(Effect.map((current) => current.state)),
        snapshot: () => SubscriptionRef.getUnsafe(projection).state,
        changes: () => SubscriptionRef.changes(projection),
        transact: (transition) =>
          SubscriptionRef.updateAndGetEffect(projection, (current) =>
            transition(current.state).pipe(
              Effect.map((state) => ({ revision: current.revision + 1, state })),
            ),
          ).pipe(Effect.map((current) => current.state)),
      });
    }),
  );
  const adapter: CakeSessionRuntimesAdapter = {
    sessionIds: (query) => {
      hooks.onSessionIds?.();
      if (hooks.sessionIds)
        return hooks
          .sessionIds(query.workingDirectory)
          .pipe(Stream.filter((id) => !query.excludedSessionIds?.includes(id)));
      if (hooks.catalog)
        return hooks.catalog(query.workingDirectory).pipe(
          Stream.map((item) => item.id),
          Stream.filter((id) => !query.excludedSessionIds?.includes(id)),
        );
      return hooks.sessionExists === false || query.excludedSessionIds?.includes("session-1")
        ? Stream.empty
        : Stream.make("session-1");
    },
    catalog: (query) => {
      hooks.onCatalog?.(query.workingDirectory);
      if (hooks.catalog)
        return hooks
          .catalog(query.workingDirectory, query.excludedSessionIds)
          .pipe(Stream.filter((item) => !query.excludedSessionIds?.includes(item.id)));
      return hooks.sessionExists === false || query.excludedSessionIds?.includes("session-1")
        ? Stream.empty
        : Stream.make({
            id: "session-1",
            title: "Active branch",
            created: "2026-01-01T00:00:00.000Z",
            modified: hooks.catalogModifiedAt?.() ?? "2026-01-02T00:00:00.000Z",
            messageCount: 2,
            resolved: false,
          });
    },
    catalogEntry: (query, sessionId, fileSnapshot) =>
      hooks.catalogEntry
        ? hooks.catalogEntry(query, sessionId, fileSnapshot)
        : hooks.sessionExists === false
          ? Effect.succeed(undefined)
          : Effect.succeed({
              id: sessionId,
              title: hooks.catalogTitle?.() ?? "Active branch",
              created: "2026-01-01T00:00:00.000Z",
              modified: hooks.catalogModifiedAt?.() ?? "2026-01-02T00:00:00.000Z",
              messageCount: 2,
              resolved: false,
            }),
    inspect: (target) =>
      Effect.sync(() => {
        hooks.onInspect?.();
        return {
          workspacePath: target.workingDirectory,
          sessionId: target.sessionId,
          sessionFile: `/sessions/${target.sessionId}.jsonl`,
          parts: snapshot.parts,
        };
      }),
    createRuntime: (options) =>
      hooks.createRuntime?.(options) ??
      Effect.sync(() => {
        hooks.onCreateRuntime?.();
        hooks.onRuntimeOptions?.(options.newSession ?? false);
        if (hooks.runtime) return hooks.runtime(options);
        return fakeRuntime(
          options,
          hooks.prompt,
          hooks.onToolPrune,
          hooks.onForkTitle,
          hooks.onRename,
          hooks.onOperation,
          hooks.forkArtifactPointers,
          hooks.onDispose,
        );
      }),
    changelog: () => Effect.succeed("# Changelog"),
  };
  const catalogChanges = hooks.onCatalogChange
    ? Layer.succeed(
        SessionCatalogChanges,
        SessionCatalogChanges.of({
          publish: (change) => Effect.sync(() => hooks.onCatalogChange?.(change)),
          subscribe: () => Effect.succeed(Stream.empty),
          initialThenChanges: (initial) => initial,
          initialThenProjectChanges: (initial) => initial,
        }),
      )
    : SessionCatalogChanges.layer;
  return Layer.mergeAll(
    Layer.mock(DiscussionSessionEnvironment, {}),
    fakeTaskInputStorage({
      resolve: (_sessionId, attachments) => Effect.succeed(attachments),
      isRecipient: () => Effect.succeed(false),
    }),
    AgentControlTestLive,
    hooks.applicationLayer ?? application,
    catalogChanges,
    Layer.succeed(SessionFamilyStorage, {
      changes: () => Stream.empty,
      authorizeAutoMerge: () => Effect.void,
      redirectOutcomes: () => Effect.void,
      addToMergeQueue: () => Effect.void,
      retireProjectAutoMerge: () => Effect.void,
      markNoticeFailure: () => Effect.void,
      retryNoticeDelivery: () => Effect.void,
      recordAutoMerge: () => Effect.void,
      updateAutoMerge: () => Effect.succeed(true),
      queueAutoMerge: () => Effect.void,
      recordMergeQueueStop: () => Effect.void,
      recordNotice: () => Effect.void,
      clearMergeQueueStops: () => Effect.void,
      invalidateAutoMerge: () => Effect.void,
      deferPassiveNotice: () => Effect.void,
      markPassiveNoticeAdmission: () => Effect.void,
      advanceBoardDelivery: () => Effect.void,
      recordBoardDelivery: () => Effect.void,
      updateBoardDelivery: () => Effect.void,
      setBoardDeliveryPaused: () => Effect.void,
      recordCompletion: () => Effect.void,
      closeResolvedCompletions: () => Effect.void,
      list: () => Effect.succeed(family ? [family] : []),
      familyForMember: (sessionId) =>
        Effect.succeed(
          family &&
            (family.parentSessionId === sessionId ||
              family.children.some((child) => child.sessionId === sessionId))
            ? family
            : undefined,
        ),
      addChild: () => Effect.die("Unexpected family child creation"),
      state: () =>
        Effect.succeed({
          families: family ? [family] : [],
          turns: [],
          spawnedSessions: [],
          sessionPurposes,
        }),
      withMemberLock: (_id, effect) => effect,
      withCreationLock: (_key, effect) => effect,
      recordTurn: () => Effect.void,
      registerSpawn: () => Effect.void,
      holdLanding: () => Effect.die("Unexpected landing hold"),
      setFastTrack: () => Effect.die("Unexpected fast track"),
      unqueueAutoMerge: () => Effect.die("Unexpected fast track"),
      releaseLanding: () => Effect.die("Unexpected landing release"),
      registerParent: () => Effect.void,
      handoffOwnership: () => Effect.void,
      convertSubject: () => Effect.die("Unexpected topic conversion"),
      transitionSubject: () => Effect.void,
      registerPurpose: (record) =>
        Effect.sync(() => {
          if (!sessionPurposes.some((item) => item.sessionId === record.sessionId))
            sessionPurposes.push(record);
        }),
      setPurpose: ({ sessionId, purpose }) =>
        Effect.sync(() => {
          const index = sessionPurposes.findIndex((item) => item.sessionId === sessionId);
          const record = sessionPurposes[index];
          const previousPurpose = record?.purpose ?? "user";
          if (record) sessionPurposes[index] = { ...record, purpose };
          return {
            previousPurpose,
            changed: previousPurpose !== purpose,
            retired: [],
            adoptedTurnIds: [],
            canceledAutoMergeIds: [],
          };
        }),
      recordReport: () => Effect.void,
      settleTurn: () => Effect.void,
      pendingResponseRequest: () => Effect.succeed(undefined),
      prepareResponse: () => Effect.succeed(false),
      confirmResponse: () => Effect.void,
      markNoticeAttempt: () => Effect.void,
      fenceResolution: () => Effect.void,
      completeNotice: () => Effect.void,
      claimReportDelivery: () => Effect.succeed(undefined),
      digestNotice: () => Effect.void,
      recordLaunchReport: () => Effect.void,
      removeDigest: () => Effect.void,
      saveUpdateBatch: () => Effect.void,
      closeUpdateBatch: () => Effect.void,
      discardUpdates: () => Effect.void,
      recordLastMessage: () => Effect.void,
      deferReferenceNotice: () => Effect.void,
      releaseAttentionReports: () => Effect.void,
      closeAttentionReports: () => Effect.void,
      markReferenceAdmissions: () => Effect.void,
      restoreAttentionReports: () => Effect.void,
      recordQueuedAttention: () => Effect.void,
      settleQueuedAttention: () => Effect.void,
      acknowledgeReports: () => Effect.void,
      withNoticeDelivery: (_recipientSessionId, _operation, effect) => effect,
      withNoticeDeliveryDeadline: (_recipientSessionId, _operation, effect) => effect,
      withNoticeDeliveryIfAvailable: (_recipientSessionId, _operation, effect) =>
        Effect.map(effect, Option.some),
      withUserDelivery: (_recipientSessionId, effect) => effect,
      takePendingUpdates: (_recipientSessionId, effect) => Effect.map(effect, Option.some),
      withdrawNotices: () => Effect.void,
      removeUnmaterializedChild: () => Effect.void,
      forgetDeletedSessions: () => Effect.void,
      removeProject: (projectPath) =>
        hooks.familyRemovalError
          ? Effect.fail(
              new SessionFamilyStorageError({
                operation: "removeProject",
                message: `Cannot remove families for ${projectPath}`,
              }),
            )
          : Effect.sync(() => hooks.onRemoveFamilyProject?.(projectPath)),
    }),
    makeCakeSessionRuntimesLayer(adapter).pipe(
      Layer.provideMerge(hooks.recoveryLayer ?? makeRuntimeRecoveryStorageTestLayer()),
    ),
    SubagentCoordinatorLive.pipe(Layer.provideMerge(makeSubagentStorageTestLayer())),
    fakeRendererRequestCoordinator(),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/agent",
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved-sessions",
    }),
    fakeProjectAccess({
      rememberSessionLocation: () => Effect.void,
      forgetSessionLocation: () => Effect.void,
      isAllowed: () => Effect.succeed(true),
    }),
    Layer.mock(ProjectSessionRuntimeHost, {
      prepare: () =>
        Effect.sync(() => {
          return {
            integrations: {
              requestUi: async () => undefined,
              requestApplicationControl: async () => ({ ok: true }),
              emitExtensionUiIntent: () => undefined,
              persistArtifact: async () => {
                throw new Error("Unexpected artifact persistence");
              },
              requestInterview: async () => undefined,
              generateInlineWidget: async () => {
                throw new Error("Unexpected widget generation");
              },
            },
            initialize: Effect.void,
            release: Effect.void,
          };
        }),
    }),
    fakePiModels(),
    Layer.mock(Electron, {
      requireRendererConnection: vi.fn(),
      windowsForWorkspace: () => [],
      centerTrafficLights: vi.fn(),
    }),
    Layer.mock(VsCodeServer, {
      runProjectScript: (_workingDirectory, _source, input) =>
        Effect.succeed({ status: "completed" as const, value: input }),
      leaseFor: () => undefined,
    }),
    Layer.mock(SubagentEnvironment, {
      location: (workingDirectory) =>
        Effect.succeed({
          workingDirectory: workingDirectory ?? "/home",
          agentDirectory: "/agent",
          sessionDirectory: "/subagents",
        }),
    }),
    Layer.mock(ArtifactGarbageCollector, {
      request: () => Effect.sync(() => hooks.onArtifactGarbageCollection?.()),
    }),
    Layer.mock(ArtifactStorage, {
      catalog: () => Effect.succeed({ lineages: [], links: [] }),
      read: (lineageId, artifactRevision) =>
        Effect.sync(() => {
          const pointer = hooks.forkArtifactPointers?.find(
            (candidate) =>
              candidate.lineageId === lineageId && candidate.revision === artifactRevision,
          );
          if (!pointer || artifactRevision === undefined) return undefined;
          return {
            lineageId,
            metadata: {
              revision: artifactRevision,
              digest: Schema.decodeUnknownSync(ArtifactDigest)(pointer.digest),
              kind: "markdown" as const,
              publishedAt: new Date(0).toISOString(),
              publishedBySessionId: "session-1",
              workingDirectory: "/project",
            },
            snapshot: {
              protocol: "cake.artifact/v1" as const,
              id: pointer.lineageId,
              sessionId: "session-1",
              revision: pointer.revision,
              kind: "markdown" as const,
              payload: { markdown: "Historical artifact" },
              fallback: { markdown: "Historical artifact" },
            },
          };
        }),
      putLink: (link) =>
        Effect.sync(() => {
          hooks.onArtifactLink?.(link);
          hooks.onInheritFork?.(
            "/project",
            "session-1",
            "/project",
            link.target.type === "session" ? link.target.sessionId : "family",
            hooks.forkArtifactPointers ?? [],
          );
        }),
      removeTargetLinks: (target) =>
        hooks.artifactRemovalFails?.(target)
          ? Effect.fail(
              new ArtifactStorageError({
                operation: "removeTargetLinks",
                message: "Cannot remove artifact links",
              }),
            )
          : Effect.sync(() => hooks.onRemoveArtifactTarget?.(target)),
    }),
    Layer.mock(ReviewStorage, {
      agentSessionDirectory: () => "/reviews/agent",
      reviewContextPath: () => "/reviews/context.md",
      discussionParentContextPath: () => "/reviews/discussion.md",
      listDiscussionRecords: () => Effect.succeed([]),
      deleteSession: () => Effect.void,
    }),
    Layer.succeed(
      SessionArchiveStorage,
      SessionArchiveStorage.of({
        projectTitles: (entries) =>
          Effect.succeed(
            new Map(
              entries.map((entry) => [
                entry.sessionId,
                hooks.resolvedProjectEntries?.find((item) => item.sessionId === entry.sessionId)
                  ?.title ??
                  entry.title ??
                  entry.sessionId,
              ]),
            ),
          ),
        locateMany: () =>
          Effect.die("Unexpected startup reconciliation in session-operation fixture"),
        relocate: () => Effect.void,
        resolve: () => Effect.succeed(false),
        restore: () => Effect.succeed(false),
        deleteResolved: () => Effect.void,
        deleteAuxiliary: (sessionId) => Effect.sync(() => hooks.onDeleteArchive?.(sessionId)),
        delete: (sessionId) =>
          hooks.archiveDeleteErrorSessionId === sessionId
            ? Effect.fail(
                new SessionArchiveStorageError({
                  operation: "delete",
                  sessionId,
                  message: `Cannot delete ${sessionId}`,
                }),
              )
            : Effect.sync(() => hooks.onDeleteArchive?.(sessionId)),
        locate: (sessionId, location) =>
          hooks.locate
            ? hooks.locate(sessionId, location)
            : Effect.succeed(
                hooks.sessionExists === false
                  ? undefined
                  : resolvedSessionIds.has(sessionId)
                    ? "resolved"
                    : "active",
              ),
        locateAcross(sessionId, candidates, locationOf) {
          return Effect.filter(candidates, (candidate) =>
            Effect.map(
              this.locate(sessionId, locationOf(candidate)),
              (namespace) => namespace !== undefined,
            ),
          );
        },
        resolutionSnapshot: () =>
          Effect.succeed({
            version: 1 as const,
            directories: {
              [sessionDirectoryPath({
                workingDirectory: hooks.family?.workingDirectory ?? "/project",
                root: "/sessions",
              })]: [
                ...resolvedSessionIds,
                ...(hooks.resolvedProjectEntries ?? []).map((entry) => entry.sessionId),
              ],
            },
          }),
        recordedResolvedIds: () => Effect.succeed(new Set(resolvedSessionIds)),
        resolvedIds: () =>
          Effect.succeed(
            new Set([
              ...resolvedSessionIds,
              ...(hooks.resolvedProjectEntries ?? []).map((entry) => entry.sessionId),
            ]),
          ),
        resolvedIdsAt(locations) {
          return Effect.forEach(locations, (location) =>
            this.resolvedIds(location).pipe(Effect.catch(() => Effect.succeed(undefined))),
          );
        },
        resolved: (location) => {
          hooks.onResolvedCatalog?.(location.cwd);
          if (hooks.resolvedCatalog) return hooks.resolvedCatalog(location.cwd);
          return hooks.sessionExists === false || resolvedSessionIds.size === 0
            ? Stream.empty
            : Stream.make({
                id: "session-1",
                title: "session-1",
                created: "2026-01-01T00:00:00.000Z",
                modified: "2026-01-02T00:00:00.000Z",
                messageCount: 0,
                resolved: true,
              });
        },
        resolvedEntry: (sessionId) => {
          const entry = hooks.resolvedProjectEntries?.find(
            (candidate) => candidate.sessionId === sessionId,
          );
          const resolved =
            resolvedSessionIds.has(sessionId) ||
            hooks.resolvedProjectEntries?.some((candidate) => candidate.sessionId === sessionId);
          return hooks.sessionExists === false || !resolved
            ? Effect.succeed(undefined)
            : Effect.succeed({
                id: sessionId,
                title: entry?.title ?? sessionId,
                created: "2026-01-01T00:00:00.000Z",
                modified: entry?.modifiedAt ?? "2026-01-02T00:00:00.000Z",
                messageCount: 0,
                resolved: true,
              });
        },
        resolveProject: (sessionId) =>
          hooks.archiveErrorSessionId === sessionId
            ? Effect.fail(
                new SessionArchiveStorageError({
                  operation: "resolveProject",
                  sessionId,
                  message: `Cannot archive ${sessionId}`,
                }),
              )
            : Effect.sync(() => {
                resolvedSessionIds.add(sessionId);
                hooks.onArchive?.(sessionId);
                return true;
              }),
        restoreProject: (sessionId) =>
          Effect.sync(() => {
            if (resolvedSessionIds.delete(sessionId)) hooks.onRestore?.(sessionId);
            return undefined;
          }),
        deleteResolvedProject: (sessionId) =>
          hooks.archiveDeleteErrorSessionId === sessionId
            ? Effect.fail(
                new SessionArchiveStorageError({
                  operation: "deleteResolvedProject",
                  sessionId,
                  message: `Cannot delete ${sessionId}`,
                }),
              )
            : Effect.sync(() => {
                resolvedSessionIds.delete(sessionId);
                hooks.onDeleteArchive?.(sessionId);
              }),
        resolvedProjects: (projectPath) => {
          hooks.onResolvedCatalog?.(projectPath);
          const entries = hooks.resolvedProjectEntries ?? [
            { sessionId: "session-1", modifiedAt: "2026-01-02T00:00:00.000Z" },
          ];
          return hooks.sessionExists === false || resolvedSessionIds.size === 0
            ? Stream.empty
            : Stream.fromIterable(
                entries.map((entry) => ({
                  version: 2 as const,
                  sessionId: entry.sessionId,
                  projectPath,
                  projectName: "Project",
                  workingDirectory: "/project",
                  activeRoot: "/sessions",
                  resolvedRoot: "/resolved-sessions",
                  createdAt: "2026-01-01T00:00:00.000Z",
                  modifiedAt: entry.modifiedAt,
                })),
              );
        },
        projectMigrationComplete: () => Effect.succeed(hooks.migrationComplete ?? true),
        migrateProject: (projectPath) => {
          hooks.onMigrateProject?.();
          return hooks.sessionExists === false || resolvedSessionIds.size === 0
            ? Stream.empty
            : Stream.make({
                version: 2 as const,
                sessionId: "session-1",
                projectPath,
                projectName: "Project",
                workingDirectory: "/project",
                activeRoot: "/sessions",
                resolvedRoot: "/resolved-sessions",
                createdAt: "2026-01-01T00:00:00.000Z",
                modifiedAt: "2026-01-02T00:00:00.000Z",
              });
        },
        resolvedProjectEntry: (sessionId) =>
          hooks.sessionExists === false || !resolvedSessionIds.has(sessionId)
            ? Effect.succeed(undefined)
            : Effect.succeed({
                version: 2 as const,
                sessionId,
                projectPath: hooks.locations?.[0]?.projectPath ?? "/project",
                projectName: hooks.locations?.[0]?.projectName ?? "Project",
                workingDirectory: hooks.locations?.[0]?.workingDirectory ?? "/project",
                activeRoot: "/sessions",
                resolvedRoot: "/resolved-sessions",
                createdAt: "2026-01-01T00:00:00.000Z",
                modifiedAt: "2026-01-02T00:00:00.000Z",
              }),
      }),
    ),
    fakeManagedWorktrees({
      records: () => {
        hooks.onLocations?.();
        return Effect.succeed(
          hooks.worktreeRecords ??
            hooks.locations
              ?.filter((location) => location.workingDirectory !== location.projectPath)
              .map((location) => ({
                projectPath: location.projectPath,
                worktreePath: location.workingDirectory,
                branch:
                  location.managedWorktree?.branch ?? `agent/${location.worktreeName ?? "test"}`,
                baseBranch: location.managedWorktree?.baseBranch ?? "main",
                state: location.managedWorktree?.state ?? ("active" as const),
                createdAt: location.managedWorktree?.createdAt ?? "2026-01-01T00:00:00.000Z",
              })) ??
            [],
        );
      },
      awaitSetup: () => hooks.deferredWorktreeSetup ?? Effect.void,
      cleanupResolved: (_cwd, { admit }) =>
        hooks.cleanupFailure
          ? Effect.fail(
              new ManagedWorktreeError({
                operation: "cleanupResolved",
                message: "Checkout cleanup failed",
              }),
            )
          : (admit ?? Effect.void).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  hooks.onCleanupResolved?.();
                  return true;
                }),
              ),
            ),
      restoreResolved: () =>
        Effect.sync(() => {
          hooks.onRestoreResolved?.();
          return undefined;
        }),
    }),
    Layer.succeed(
      Terminal,
      Terminal.of({
        open: () => Effect.die("Unexpected terminal open"),
        write: () => Effect.die("Unexpected terminal write"),
        resize: () => Effect.die("Unexpected terminal resize"),
        runningProgramCount: () => Effect.succeed(0),
        close: () => Effect.die("Unexpected terminal close"),
        closeWorkingDirectory: () =>
          Effect.sync(() => {
            hooks.onCloseWorkingDirectory?.();
          }),
        closeOwner: () => Effect.void,
        events: () => Stream.empty,
      }),
    ),
  );
};

const nestedFamily = {
  familyId: "nested-family",
  parentSessionId: "parent",
  projectPath: "/project",
  workingDirectory: "/project",
  createdAt: "2026-01-01T00:00:00.000Z",
  children: [
    {
      sessionId: "child",
      parentSessionId: "parent",
      requestId: "child-request",
      workingDirectory: "/child-tree",
      createdAt: "2026-01-01T00:00:01.000Z",
    },
    {
      sessionId: "grandchild",
      parentSessionId: "child",
      requestId: "grandchild-request",
      workingDirectory: "/grandchild-tree",
      createdAt: "2026-01-01T00:00:02.000Z",
    },
  ],
};
const nestedFamilyIds = ["parent", "child", "grandchild"];
const sessionSummary = (id: string): PiSessionSummary => ({
  id,
  title: id,
  created: "2026-01-01T00:00:00.000Z",
  modified: "2026-01-02T00:00:00.000Z",
  messageCount: 1,
  resolved: false,
});

describe("Project Sessions domain", () => {
  it.effect(
    "background signals read filename/recovery facts, never list details, and stream targeted changes",
    () => {
      let membershipReads = 0;
      let savedWebUrl = "https://agents.example.com/sessions/1?team=a%20b";
      const catalogRead = vi.fn();
      const titleRead = vi.fn(() => Effect.succeed(undefined));
      return Effect.gen(function* () {
        const recovery = yield* RuntimeRecoveryStorage;
        yield* recovery.update({
          sessionId: "failed",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          profile: "ProjectSession",
          transcriptPersisted: true,
          inputs: [],
          state: "failed",
        });
        const stream = yield* observeSignals();
        assert.equal(membershipReads, 0);
        const received = yield* Queue.unbounded<ProjectSessionSignalsUpdate>();
        yield* stream.pipe(
          Stream.runForEach((update) => Queue.offer(received, update)),
          Effect.forkScoped,
        );
        const initial = yield* Queue.take(received);
        assert.equal(initial._tag, "Snapshot");
        if (initial._tag !== "Snapshot") return;
        assert.deepEqual(
          initial.sessions.map((session) => session.sessionId),
          ["failed", "idle"],
        );
        assert.deepEqual(initial.resolvedSessionIds, ["archived"]);
        assert.equal(initial.sessions[0]?.latestTurnOutcome, "failed");
        assert.equal(initial.sessions[0]?.unread, true);
        assert.equal("title" in initial.sessions[0]!, false);
        assert.deepEqual(
          initial.sessions.map((session) => session.integration),
          [undefined, "aquifer"],
        );
        assert.deepEqual(
          initial.sessions.map((session) => session.webUrl),
          [undefined, "https://agents.example.com/sessions/1?team=a%20b"],
        );
        assert.equal(membershipReads, 1);
        assert.equal(catalogRead.mock.calls.length, 0);
        assert.equal(titleRead.mock.calls.length, 0);
        const changes = yield* SessionCatalogChanges;
        yield* changes.publish({
          _tag: "ProjectSessionActivityChanged",
          sessionId: "idle",
          projectPath: "/project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
        });
        const activity = yield* Queue.take(received);
        assert.equal(activity._tag, "Upserted");
        if (activity._tag === "Upserted") assert.equal(activity.session.sessionId, "idle");
        assert.equal(membershipReads, 1);
        // A changed link reaches windows that never opened the Sessions list. A damaged one is not shown.
        for (const [next, shown] of [
          ["https://agents.example.com/sessions/2", "https://agents.example.com/sessions/2"],
          ["javascript:alert(1)", undefined],
        ] as const) {
          savedWebUrl = next;
          yield* changes.publish({
            _tag: "ProjectSessionChanged",
            sessionId: "idle",
            projectPath: "/project",
            workingDirectory: "/project",
            resolved: false,
          });
          const changed = yield* Queue.take(received);
          if (changed._tag !== "Reconciled") return assert.fail("Expected a reconciled signal");
          assert.equal(changed.entries[0]?.session?.integration, "aquifer");
          assert.equal(changed.entries[0]?.session?.webUrl, shown);
        }
        yield* changes.publish({
          _tag: "ProjectSessionStatusChanged",
          sessionId: "idle",
          projectPath: "/project",
          workingDirectory: "/project",
          resolved: true,
          unread: false,
        });
        assert.deepEqual(yield* Queue.take(received), { _tag: "Resolved", sessionId: "idle" });
        yield* changes.publish({
          _tag: "ProjectSessionTitleChanged",
          sessionId: "failed",
          projectPath: "/project",
          title: "Live title",
        });
        assert.deepEqual(yield* Queue.take(received), {
          _tag: "TitleChanged",
          sessionId: "failed",
          title: "Live title",
        });
        assert.equal(titleRead.mock.calls.length, 0);
      }).pipe(
        Effect.provide(
          Layer.mock(SessionBindingStorage, {
            get: (sessionId) =>
              sessionId === "idle"
                ? Effect.succeed({
                    sessionId,
                    integration: "aquifer",
                    nativeRef: "ref",
                    webUrl: savedWebUrl,
                    workingDirectory: "/project",
                    sessionDirectory: "/sessions",
                    createdAt: 1,
                  })
                : Effect.fail(new SessionBindingError({ operation: "get", message: "damaged" })),
          }).pipe(
            Layer.provideMerge(
              makeLayer(
                {
                  ...defaultApplicationState(),
                  projects: [
                    {
                      path: "/project",
                      name: "Project",
                      addedAt: "2026-01-01",
                      lastOpenedAt: "2026-01-01",
                    },
                  ],
                  unreadSessionIds: ["failed"],
                },
                {
                  sessionIds: () => Stream.make("failed", "idle", "archived"),
                  initialResolvedSessionIds: ["archived"],
                  onSessionIds: () => {
                    membershipReads++;
                  },
                  onCatalog: catalogRead,
                  catalogEntry: titleRead,
                },
              ),
            ),
          ),
        ),
      );
    },
  );

  it.effect.each([false, true])(
    "exact-ID recovery preserves family routing, root-owned resolution and user metadata (resolved=%s)",
    (resolved) => {
      const state = {
        ...defaultApplicationState(),
        projects: [
          {
            path: "/project",
            name: "Project",
            addedAt: "2026-01-01",
            lastOpenedAt: "2026-01-01",
            workflow: {
              labels: [
                {
                  id: "10000000-0000-4000-8000-000000000001",
                  name: "Review",
                  color: "blue" as const,
                },
              ],
              assignments: [
                { sessionId: "child", labelIds: ["10000000-0000-4000-8000-000000000001"] },
              ],
              sessionDetails: [],
            },
          },
        ],
        unreadSessionIds: ["child"],
      };
      return Effect.gen(function* () {
        const application = yield* ApplicationState;
        const before = application.snapshot();
        const recovered = yield* projectSessionMetadata.lookup({ sessionId: "child" });
        assert.equal(recovered.familyId, "family");
        assert.equal(recovered.familyParentSessionId, "parent");
        assert.equal(recovered.familyDepth, 1);
        assert.equal(recovered.workingDirectory, "/retired-worktree");
        assert.equal(recovered.resolved, resolved);
        assert.equal(recovered.unread, true);
        assert.deepEqual(application.snapshot(), before);
      }).pipe(
        Effect.provide(
          makeLayer(state, {
            family: {
              familyId: "family",
              parentSessionId: "parent",
              projectPath: "/project",
              workingDirectory: "/project",
              createdAt: "2026-01-01",
              children: [
                {
                  sessionId: "child",
                  requestId: "request",
                  createdAt: "2026-01-01",
                  workingDirectory: "/retired-worktree",
                },
              ],
            },
            initialResolvedSessionIds: resolved ? ["parent"] : [],
            onCreateRuntime: () => {
              throw new Error("Lookup must not acquire a runtime");
            },
          }),
        ),
      );
    },
  );
  it.effect.each([false, true])(
    "publishes a new attachment worktree session at initial persistence and reconstructs it after completion (caller disconnected=%s)",
    (disconnect) =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const persist = yield* Deferred.make<void>();
        const finish = yield* Deferred.make<void>();
        const settled = yield* Deferred.make<void>();
        const disposed = yield* Deferred.make<void>();
        const ready = yield* Deferred.make<void>();
        const appeared = yield* Deferred.make<ProjectSessionSummary>();
        let durable = false;
        let returned = false;
        let streaming = false;
        let scans = 0;
        const attachment = {
          kind: "input" as const,
          id: "10000000-0000-4000-8000-000000000001",
          name: "notes.txt",
          mimeType: "text/plain",
          byteLength: 18,
        };
        const worktree: WorktreeRecord = {
          projectPath: "/project",
          worktreePath: "/worktree",
          branch: "agent/attachment-task",
          baseBranch: "main",
          createdAt: "2026-01-01",
          state: "active",
        };
        let item = sessionSummary("session-1");
        const layer = makeLayer(undefined, {
          worktreeRecords: [worktree],
          onCatalog: () => scans++,
          onRename: (title) => {
            item = { ...item, title };
          },
          catalog: (cwd) => (cwd === "/worktree" && durable ? Stream.make(item) : Stream.empty),
          catalogEntry: (query, id) =>
            Effect.succeed(
              durable && query.workingDirectory === "/worktree" && id === item.id
                ? item
                : undefined,
            ),
          locate: (id, location) =>
            Effect.succeed(
              durable && location.cwd === "/worktree" && id === item.id ? "active" : undefined,
            ),
          runtime: (options) => ({
            ...fakeRuntime(options, undefined, undefined, undefined, (title) => {
              item = { ...item, title };
            }),
            dispose: () => {
              Deferred.doneUnsafe(disposed, Effect.void);
            },
            get streaming() {
              return streaming;
            },
            prompt: async (_text, _delivery, attachments) => {
              assert.deepEqual(attachments, [attachment]);
              await Effect.runPromise(
                Effect.gen(function* () {
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(persist);
                  durable = true;
                  streaming = true;
                  options.onInitialTranscriptPersisted?.();
                  yield* Deferred.await(finish);
                  streaming = false;
                }),
              );
            },
          }),
        });
        yield* Effect.gen(function* () {
          const updates = yield* projectSessionMetadata.observeCatalog({
            projectPath: "/project",
            resolved: false,
          });
          yield* updates.pipe(
            Stream.runForEach((update) => {
              if (update._tag === "Snapshot") {
                assert.deepEqual(update.sessions, []);
                return Deferred.succeed(ready, undefined);
              }
              if (update.event._tag === "Upserted")
                return Deferred.succeed(appeared, update.event.session);
              // Settlement durably marks the finished turn unread on the cheap activity event.
              if (
                update.event._tag === "ActivityChanged" &&
                !update.event.running &&
                update.event.unread &&
                durable
              ) {
                assert.equal(update.event.workingStartedAt, null);
                return Deferred.succeed(settled, undefined);
              }
              return Effect.void;
            }),
            Effect.forkChild,
          );
          yield* Deferred.await(ready);
          const creation = yield* projectSessionOperations
            .start({
              sessionId: item.id,
              workingDirectory: "/worktree",
              text: "Read the attachment",
              attachments: [attachment],
              renderUserMessageAsMarkdown: false,
            })
            .pipe(
              Effect.scoped,
              Effect.tap(() =>
                Effect.sync(() => {
                  returned = true;
                }),
              ),
              Effect.forkChild,
            );
          yield* Deferred.await(entered);
          assert.equal(returned, false);
          assert.equal(durable, false);
          if (disconnect) yield* Fiber.interrupt(creation);
          yield* Deferred.succeed(persist, undefined);
          if (!disconnect) yield* Fiber.join(creation);
          const first = yield* Deferred.await(appeared);
          assert.equal(first.workingDirectory, "/worktree");
          assert.equal(first.projectPath, "/project");
          assert.equal(first.worktreeName, "attachment-task");
          assert.equal(first.running, true);
          assert.equal(first.workingStartedAt, 0); // Effect test clock at prompt acceptance.
          assert.equal(scans, 2); // One initial metadata scan per registered location, never a retry scan.
          yield* projectSessionMetadata.open({ sessionId: item.id });
          yield* projectSessionOperations
            .rename({ sessionId: item.id }, "Attachment task")
            .pipe(Effect.scoped);
          yield* Deferred.succeed(finish, undefined);
          yield* Deferred.await(settled);
          yield* Deferred.await(disposed);
          const reconstructed = yield* (yield* projectSessionMetadata.observeCatalog({
            projectPath: "/project",
            resolved: false,
          })).pipe(Stream.take(1), Stream.runCollect);
          assert.equal(reconstructed[0]?._tag, "Snapshot");
          assert.deepEqual(
            reconstructed[0]?._tag === "Snapshot"
              ? reconstructed[0].sessions.map((s) => [s.sessionId, s.workingDirectory, s.running])
              : [],
            [[item.id, "/worktree", false]],
          );
          assert.equal(
            reconstructed[0]?._tag === "Snapshot" ? reconstructed[0].sessions[0]?.unread : false,
            true,
          );
          const recovered = yield* projectSessionMetadata.lookup({
            sessionId: item.id,
            workingDirectory: "/project",
          });
          assert.equal(recovered.workingDirectory, "/worktree");
          assert.equal(recovered.running, false);
          assert.equal(recovered.workingStartedAt, undefined);
          assert.equal(recovered.title, "Attachment task");
          const tasks = yield* projectTodos.list("/project");
          assert.equal(tasks.items.length, 1);
          assert.deepEqual(tasks.items[0]?.associations, [
            { kind: "session", sessionId: item.id, title: "Read the attachment" },
          ]);
          assert.deepEqual((yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items, []);
          const unknown = yield* projectSessionMetadata
            .lookup({ sessionId: "missing" })
            .pipe(Effect.exit);
          assert.equal(unknown._tag, "Failure");
        }).pipe(Effect.provide(layer));
      }),
  );
  it.effect(
    "includes committed IDs and typed cleanup failures in a mixed Working Directory result",
    () => {
      const changes: SessionCatalogChange[] = [];
      return Effect.gen(function* () {
        const sessions = yield* CakeSessionRuntimes;
        const result = yield* projectSessionLifecycle.resolveWorkingDirectory("/project").pipe(
          Effect.provideService(CakeSessionRuntimes, {
            ...sessions,
            prepareResolution: (targets) =>
              targets.some((target) => target.sessionId === "busy")
                ? Effect.fail(
                    new SessionRuntimeError({
                      operation: "prepareResolution",
                      reason: "resolution-blocked",
                      message: "Work is still active",
                    }),
                  )
                : sessions.prepareResolution(targets),
          }),
        );
        assert.deepEqual(result.resolvedSessionIds, nestedFamilyIds);
        assert.deepEqual(
          result.failures.map((failure) => failure.sessionIds),
          [["busy"], ["io-failure"]],
        );
        assert.equal(result.cleanupFailures.length, 1);
        assert.deepEqual(result.cleanupFailures[0]?.resolvedSessionIds, nestedFamilyIds);
        assert.deepEqual(result.cleanupFailures[0]?.cleanupFailures, [
          {
            workingDirectory: "/grandchild-tree",
            kind: "retryable",
            message: "Checkout cleanup failed",
          },
        ]);
        assert.deepEqual(changes, [
          {
            _tag: "ProjectSessionsTransitioned",
            sessions: [{ sessionId: "parent", workingDirectory: "/project" }],
            projectPath: "/project",
            resolved: true,
          },
        ]);
        const failure = yield* projectSessionLifecycle
          .resolve({ sessionId: "io-failure" })
          .pipe(Effect.flip);
        assert.equal(failure._tag, "ProjectSessionError");
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family: nestedFamily,
            sessionIds: (cwd) =>
              cwd === "/project" ? Stream.make("busy", "parent", "io-failure") : Stream.empty,
            worktreeRecords: [
              {
                projectPath: "/project",
                worktreePath: "/grandchild-tree",
                branch: "agent/grandchild",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01",
              },
            ],
            cleanupFailure: true,
            archiveErrorSessionId: "io-failure",
            catalog: (cwd) =>
              Stream.make(sessionSummary(cwd === "/grandchild-tree" ? "grandchild" : "parent")),
            onCatalogChange: (change) => changes.push(change),
          }),
        ),
      );
    },
  );

  it.effect(
    "rejects deferred standalone resolution under the admission lock after family promotion",
    () =>
      Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let promoted = false;
        let locked = false;
        const fiber = yield* projectSessionLifecycle
          .resolveDeferredStandalone({ sessionId: "parent" })
          .pipe(
            Effect.provideService(SessionFamilyStorage, {
              ...storage,
              withMemberLock: (_id, effect) =>
                Effect.gen(function* () {
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(release);
                  locked = true;
                  return yield* effect;
                }),
              familyForMember: (id) => {
                if (promoted)
                  assert.equal(locked, true, "membership is rechecked inside admission");
                return promoted ? storage.familyForMember(id) : Effect.succeed(undefined);
              },
            }),
            Effect.result,
            Effect.forkChild,
          );
        yield* Deferred.await(entered);
        promoted = true;
        yield* Deferred.succeed(release, undefined);
        const result = yield* Fiber.join(fiber);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") {
          assert.ok(result.failure instanceof ResolutionRejected);
          assert.deepEqual(result.failure.sessionIds, ["parent"]);
        }
        for (const id of nestedFamilyIds)
          assert.equal((yield* projectSessionMetadata.inspect({ sessionId: id })).resolved, false);
      }).pipe(Effect.provide(makeLayer(undefined, { family: nestedFamily }))),
  );

  it.effect("resolves a still-standalone deferred request after its turn settles", () =>
    Effect.gen(function* () {
      yield* projectSessionLifecycle.resolveDeferredStandalone({ sessionId: "session-1" });
      assert.equal(
        (yield* projectSessionMetadata.inspect({ sessionId: "session-1" })).resolved,
        true,
      );
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "queues a local final report at settlement without acquiring a notification recipient",
    () =>
      Effect.gen(function* () {
        const queue = yield* ProjectTodoReports;
        const options = yield* acquireOptions({
          sessionId: "session-1",
          newSession: false,
          location: {
            projectPath: "/project",
            projectName: "Project",
            workingDirectory: "/project",
            sessionDirectory: "/sessions",
            resolvedSessionDirectory: "/resolved-sessions",
          },
        });
        assert.ok(options.onTurnSettled);
        yield* options.onTurnSettled({
          sessionId: "session-1",
          turnId: "local-turn",
          outcome: "complete",
          result: {
            stopReason: "stop",
            entryId: "report-entry",
            text: "Located the startup bottleneck; verification is pending.",
          },
        });
        const batches = yield* queue.reports().pipe(Stream.take(1), Stream.runCollect);
        assert.deepEqual(batches.flat(), [
          {
            projectPath: "/project",
            sessionId: "session-1",
            entryId: "report-entry",
            text: "Located the startup bottleneck; verification is pending.",
          },
        ]);
      }).pipe(Effect.provide(Layer.merge(makeLayer(), ProjectTodoReports.layer))),
  );

  it.effect.each([
    { deferred: true, cleanupFailure: false, promoted: false },
    { deferred: true, cleanupFailure: true, promoted: false },
    { deferred: false, cleanupFailure: true, promoted: false },
    { deferred: true, cleanupFailure: false, promoted: true },
  ])(
    "preserves real lifecycle outcomes through runtime callbacks and continuations (%j)",
    (scenario) => {
      const archived: string[] = [];
      return Effect.gen(function* () {
        const families = yield* SessionFamilyStorage;
        let promoted = false;
        const options = yield* acquireOptions({
          sessionId: "parent",
          newSession: false,
          location: {
            projectPath: "/project",
            projectName: "Project",
            workingDirectory: "/tree",
            sessionDirectory: "/sessions",
            resolvedSessionDirectory: "/resolved-sessions",
          },
        }).pipe(
          Effect.provideService(SessionFamilyStorage, {
            ...families,
            familyForMember: (id) =>
              promoted ? families.familyForMember(id) : Effect.succeed(undefined),
          }),
        );
        let streaming = scenario.deferred;
        const notices: Array<{ title: string; detail: string }> = [];
        const actions: string[] = [];
        const manager = SessionManager.inMemory("/tree");
        const continuation = createCakeSessionRuntimeContinuations({
          options: {
            ...options.runtime,
            cwd: "/tree",
            agentDir: "/agent",
            sessionDir: "/sessions",
            requestUi: async () => undefined,
            onEvent: () => undefined,
          },
          session: {
            sessionManager: manager,
            setSessionName: (name) => manager.appendSessionInfo(name),
            sessionFile: undefined,
            get isStreaming() {
              return streaming;
            },
            navigateTree: async () => ({ cancelled: false }),
            model: undefined,
            thinkingLevel: "off",
          },
          sessionId: "parent",
          isDisposed: () => false,
          emitSnapshot: async () => undefined,
          emitNotice: (notice) => {
            notices.push(notice);
          },
          drainReloads: () => undefined,
          handleSettledTurn: async () => undefined,
          reportAgentAction: async (action) => {
            actions.push(action);
          },
        });
        const receipt = yield* Effect.promise(() => continuation.setResolved(true));
        if (scenario.deferred) {
          assert.deepEqual(archived, []);
          promoted = scenario.promoted;
          streaming = false;
          yield* Effect.promise(() => continuation.finishSettledTurn());
        }
        assert.deepEqual(archived, scenario.promoted ? [] : ["parent"]);
        assert.deepEqual(actions, scenario.promoted ? [] : ["resolve"]);
        if (scenario.promoted) {
          assert.equal(notices[0]?.title, "Could not resolve session");
          assert.match(notices[0]?.detail ?? "", /family member/);
        } else if (scenario.cleanupFailure && scenario.deferred) {
          assert.equal(notices[0]?.title, "Session resolved; Working Directory cleanup failed");
          assert.match(notices[0]?.detail ?? "", /Resolved sessions: parent/);
          assert.match(notices[0]?.detail ?? "", /\/tree: Checkout cleanup failed/);
        } else {
          assert.deepEqual(notices, []);
          if (scenario.cleanupFailure)
            assert.deepEqual(receipt, {
              sessionId: "parent",
              resolved: true,
              resolveOnSettle: false,
              cleanupFailures: [
                {
                  workingDirectory: "/tree",
                  kind: "retryable",
                  message: "Checkout cleanup failed",
                },
              ],
            });
        }
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family: scenario.promoted ? { ...nestedFamily, workingDirectory: "/tree" } : undefined,
            catalog: () => Stream.make(sessionSummary("parent")),
            cleanupFailure: scenario.cleanupFailure,
            onArchive: (id) => archived.push(id),
            worktreeRecords: [
              {
                projectPath: "/project",
                worktreePath: "/tree",
                branch: "agent/test",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          }),
        ),
      );
    },
  );

  it.effect(
    "publishes a committed resolution despite caller interruption during finalization",
    () => {
      const changes: SessionCatalogChange[] = [];
      return Effect.gen(function* () {
        const archive = yield* SessionArchiveStorage;
        const committed = yield* Deferred.make<void>();
        const finish = yield* Deferred.make<void>();
        const fiber = yield* projectSessionLifecycle.resolve({ sessionId: "session-1" }).pipe(
          Effect.provideService(SessionArchiveStorage, {
            ...archive,
            resolveProject: (...args) =>
              archive.resolveProject(...args).pipe(
                Effect.tap(() => Deferred.succeed(committed, undefined)),
                Effect.tap(() => Deferred.await(finish)),
              ),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(committed);
        fiber.interruptUnsafe();
        yield* Deferred.succeed(finish, undefined);
        const exit = yield* Fiber.await(fiber);
        assert.equal(exit._tag, "Failure");
        assert.ok(
          changes.some(
            (change) => change._tag === "ProjectSessionStatusChanged" && change.resolved,
          ),
        );
        assert.equal(
          (yield* projectSessionMetadata.inspect({ sessionId: "session-1" })).resolved,
          true,
        );
      }).pipe(
        Effect.provide(makeLayer(undefined, { onCatalogChange: (change) => changes.push(change) })),
      );
    },
  );

  it.effect(
    "keeps long checkout cleanup interruptible without rolling back committed resolution",
    () =>
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const cleaning = yield* Deferred.make<void>();
        const fiber = yield* projectSessionLifecycle.resolve({ sessionId: "parent" }).pipe(
          Effect.provideService(ManagedWorktrees, {
            ...worktrees,
            cleanupResolved: () =>
              Deferred.succeed(cleaning, undefined).pipe(Effect.andThen(Effect.never)),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(cleaning);
        yield* Fiber.interrupt(fiber);
        assert.equal((yield* Fiber.await(fiber))._tag, "Failure");
        for (const id of nestedFamilyIds)
          assert.equal((yield* projectSessionMetadata.inspect({ sessionId: id })).resolved, true);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family: nestedFamily,
            catalog: (cwd) =>
              Stream.make(sessionSummary(cwd === "/grandchild-tree" ? "grandchild" : "parent")),
            worktreeRecords: [
              {
                projectPath: "/project",
                worktreePath: "/grandchild-tree",
                branch: "agent/grandchild",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01",
              },
            ],
          }),
        ),
      ),
  );

  describe("shared Resolve admission and queue retention", () => {
    const turn = {
      sessionId: "child",
      senderSessionId: "parent",
      turnId: "10000000-0000-4000-8000-000000000011",
      requestMessageId: "10000000-0000-4000-8000-000000000011",
      threadId: "10000000-0000-4000-8000-000000000012",
      reported: false,
      resultDelivery: "reply",
    } as const;
    const metadata = {
      version: 1,
      messageId: turn.requestMessageId,
      threadId: turn.threadId,
      sequence: 1,
      expectsResponse: true,
      resultDelivery: "reply",
      sender: { sessionId: "parent", title: "Parent", kind: "project-session" },
    } as const;
    const input = {
      turnId: turn.turnId,
      text: encodeCrossSessionMessage("Continue the assignment", metadata),
      delivery: "follow-up",
      markdown: false,
      attachments: [],
    } as const;
    const seed = Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      yield* storage.addChild({
        familyId: "family",
        parentSessionId: "parent",
        parentWorkingDirectory: "/project",
        childSessionId: "child",
        childWorkingDirectory: "/project",
        requestId: "request",
        projectPath: "/project",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      yield* storage.recordTurn(turn);
      const recovery = yield* RuntimeRecoveryStorage;
      for (const sessionId of ["parent", "child"])
        yield* recovery.update({
          sessionId,
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          profile: "ProjectSession",
          state: "stopped",
          transcriptPersisted: true,
          lastCompletedAt: 123,
          canceledInputIds: ["older"],
          inputs: sessionId === "child" ? [input] : [],
        });
      return { storage, recovery };
    });
    const resolve = (userInitiated: boolean) =>
      projectSessionHandlers["projectSessions.resolve"]({
        sessionId: "parent",
        workingDirectory: "/project",
        userInitiated,
      });

    it.effect(
      "withdraws only the saved follow-up in an eleven-member family without waking it on restore or restart",
      () =>
        Effect.gen(function* () {
          const { storage, recovery } = yield* seed;
          const root = yield* recovery.get("parent");
          assert.ok(root);
          yield* recovery.update({ ...root, canceledInputIds: ["first", "second", "third"] });
          for (let index = 0; index < 9; index++) {
            const sessionId = `sibling-${index}`;
            yield* storage.addChild({
              familyId: "family",
              parentSessionId: "parent",
              parentWorkingDirectory: "/project",
              childSessionId: sessionId,
              childWorkingDirectory: "/project",
              requestId: `request-${index}`,
              projectPath: "/project",
              createdAt: "2026-01-01T00:00:00.000Z",
            });
            yield* recovery.update({
              ...root,
              sessionId,
              state: index === 8 ? "complete" : "stopped",
            });
          }
          const unaffected = recovery
            .list()
            .pipe(
              Effect.map((records) => records.filter((record) => record.sessionId !== "child")),
            );
          const before = yield* unaffected;
          assert.equal(before.length, 10);
          yield* resolve(false);
          assert.equal(
            (yield* projectSessionMetadata.inspect({ sessionId: "parent" })).resolved,
            true,
          );
          assert.deepEqual((yield* storage.state()).turns, []);
          const saved = yield* recovery.get("child");
          assert.deepEqual(saved?.inputs, []);
          assert.deepEqual(saved?.canceledInputIds, ["older", turn.turnId]);
          assert.equal(saved?.lastCompletedAt, 123);
          assert.equal(saved?.transcriptPersisted, true);
          assert.deepEqual(yield* unaffected, before);
          yield* projectSessionUserLifecycle.setResolved({ sessionId: "parent" }, false);
          yield* runtimeRecovery.initialize();
          assert.deepEqual(yield* unaffected, before);
          assert.deepEqual((yield* storage.state()).turns, []);
          assert.deepEqual((yield* recovery.get("child"))?.inputs, []);
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                onCreateRuntime: () => assert.fail("Do not wake a stopped family"),
              }),
              familyStorageHarness().layer,
            ),
          ),
        ),
    );

    it.effect.each(["reply", "notice"] as const)(
      "parks the reported idle queued %s and its delivery evidence, without acknowledging or replaying it",
      (kind) => {
        const coordinationDisk = coordinationStorageHarness();
        const coordinationLayer = SessionCoordination.layer.pipe(
          Layer.provide(coordinationDisk.layer),
        );
        return Effect.gen(function* () {
          const coordination = Context.get(
            yield* Layer.build(Layer.fresh(coordinationLayer)),
            SessionCoordination,
          );
          yield* Effect.gen(function* () {
            const { storage, recovery } = yield* seed;
            const thread = yield* coordination.create("child", "parent");
            const saved = yield* recovery.get("parent");
            assert.ok(saved);
            const replyId = crypto.randomUUID();
            const receipt = {
              turnId: replyId,
              messageId: replyId,
              senderSessionId: "child",
              targetSessionId: "parent",
              status: "queued",
              delivery: "queue",
            } as const;
            yield* coordination.record(thread, receipt);
            const reply = {
              ...input,
              turnId: replyId,
              text: encodeCrossSessionMessage("Completed work; exact report text", {
                ...metadata,
                threadId: thread.threadId,
                messageId: replyId,
                expectsResponse: false,
                sender: { ...metadata.sender, sessionId: "child" },
                ...(kind === "reply"
                  ? { replyToMessageId: turn.requestMessageId }
                  : { generatedNotice: true }),
              }),
            };
            yield* recovery.update({ ...saved, inputs: [reply] });
            yield* storage.settleTurn(turn.turnId, "complete", {
              outcome: "result",
              text: "Completed work",
            });
            yield* storage.markNoticeAttempt(turn.turnId, replyId);
            yield* storage.markNoticeFailure(turn.turnId, "Previous delivery failed");
            yield* storage.deferPassiveNotice({
              id: "notice",
              recipientSessionId: "parent",
              text: "Unread text",
              crossSession: metadata,
            });
            const before = yield* storage.state();
            const first = yield* resolve(true).pipe(
              Effect.provideService(SessionCoordination, {
                ...coordination,
                settleTurn: (id, outcome, identity) =>
                  id === replyId
                    ? Effect.fail(
                        new SessionCoordinationStorageError({
                          operation: "save",
                          message: "Injected receipt write failure",
                        }),
                      )
                    : coordination.settleTurn(id, outcome, identity),
              }),
              Effect.flip,
            );
            assert.match(first.message, /Injected receipt write failure/);
            assert.equal(
              (yield* projectSessionMetadata.inspect({ sessionId: "parent" })).resolved,
              false,
            );
            assert.equal(yield* coordination.outcome(receipt), undefined);
            assert.deepEqual((yield* recovery.get("parent"))?.withdrawnInputs, [reply]);
            const retryCoordination = Context.get(
              yield* Layer.build(Layer.fresh(coordinationLayer)),
              SessionCoordination,
            );
            assert.equal(yield* retryCoordination.outcome(receipt), undefined);
            yield* resolve(true).pipe(
              Effect.provideService(SessionCoordination, retryCoordination),
            );
            assert.equal(
              (yield* projectSessionMetadata.inspect({ sessionId: "parent" })).resolved,
              true,
            );
            assert.equal(yield* retryCoordination.outcome(receipt), "aborted");
            const state = yield* storage.state();
            assert.deepEqual(state.turns, []);
            assert.deepEqual(state.retainedResolution?.turns, before.turns);
            assert.deepEqual(state.retainedResolution?.passiveNotices, before.passiveNotices);
            assert.equal(state.retainedResolution?.turns[0]?.reported, false);
            const retained = yield* recovery.get("parent");
            assert.deepEqual(retained?.inputs, []);
            assert.deepEqual(retained?.withdrawnInputs, [reply]);
            yield* projectSessionLifecycle.restore({ sessionId: "parent" });
            yield* runtimeRecovery.initialize();
            assert.deepEqual(yield* recovery.get("parent"), retained);
            assert.deepEqual((yield* storage.state()).turns, []);
            const reopened = Context.get(
              yield* Layer.build(Layer.fresh(coordinationLayer)),
              SessionCoordination,
            );
            assert.equal(yield* reopened.outcome(receipt), "aborted");
          }).pipe(Effect.provideService(SessionCoordination, coordination));
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                onCreateRuntime: () => assert.fail("Do not run a parked queue"),
              }),
              familyStorageHarness().layer,
            ),
          ),
        );
      },
    );

    it.effect.each(["complete", "aborted", "answer journal failure"] as const)(
      "retains truthful evidence when Pi clears a live queue: %s",
      (scenario) => {
        const outcome = scenario === "aborted" ? "aborted" : "complete";
        const files = new Map<string, string>();
        const answer = "The assignment is finished.";
        const entryId = "answer-entry";
        const queued = Promise.withResolvers<void>();
        const result = Promise.withResolvers<void>();
        let waiting = false;
        let savedAnswer = false;
        let submittedText = "";
        let failAnswerWrite = scenario === "answer journal failure";
        const recoveryLayer = Layer.effect(
          RuntimeRecoveryStorage,
          Effect.gen(function* () {
            const disk = yield* RuntimeRecoveryStorage;
            return RuntimeRecoveryStorage.of({
              ...disk,
              update: (record) => {
                if (!failAnswerWrite || !savedAnswer || record.sessionId !== "child")
                  return disk.update(record);
                failAnswerWrite = false;
                return Effect.fail(
                  new RuntimeRecoveryStorageError({
                    operation: "write",
                    message: "Injected late answer journal failure",
                  }),
                );
              },
            });
          }),
        ).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer()));
        const location = {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
        };
        const families = familyStorageHarness(files).layer;
        return Effect.gen(function* () {
          const { storage, recovery } = yield* seed;
          yield* storage.completeNotice(turn.turnId);
          yield* recovery.remove("child");
          const coordination = yield* SessionCoordination;
          const thread = yield* coordination.create("parent", "child");
          const receipt = {
            turnId: input.turnId,
            messageId: input.turnId,
            senderSessionId: "parent",
            targetSessionId: "child",
            status: "queued",
            delivery: "queue",
          } as const;
          yield* coordination.record(thread, receipt);
          const child = yield* projectSessionOperations.acquireTarget(location, "child", false);
          yield* child.submit({
            ...input,
            text: encodeCrossSessionMessage("Continue the assignment", {
              ...metadata,
              threadId: thread.threadId,
            }),
          });
          yield* Effect.promise(() => queued.promise);
          if (scenario === "answer journal failure") {
            const failed = yield* resolve(true).pipe(Effect.flip);
            assert.match(failed.message, /Injected late answer journal failure/);
            assert.equal(
              (yield* projectSessionMetadata.inspect({ sessionId: "parent" })).resolved,
              false,
            );
            assert.deepEqual((yield* storage.state()).pendingWithdrawals, ["parent", "child"]);
            assert.equal(
              (yield* storage.state()).retainedResolution?.turns[0]?.outcome,
              "complete",
            );
            assert.equal(yield* coordination.outcome(receipt), "complete");
          }
          yield* resolve(true);
          const state = yield* storage.state();
          const evidence = state.retainedResolution?.turns[0];
          assert.deepEqual(state.turns, []);
          assert.equal(evidence?.reported, false);
          // A withdrawal is not a response; the real answer, if any, belongs to the parked turn.
          assert.equal(evidence?.outcome, outcome === "complete" ? "complete" : undefined);
          assert.deepEqual(
            evidence?.report,
            outcome === "complete"
              ? {
                  outcome: "result",
                  text: answer,
                  resultMessageRef: messageReference("child", entryId),
                }
              : undefined,
          );
          assert.equal(yield* coordination.outcome(receipt), outcome);
          assert.equal(
            (yield* recovery.get("child"))?.canceledInputIds?.includes(input.turnId),
            outcome === "aborted",
          );
          assert.ok(child.inputReceipt);
          assert.equal(
            yield* child.inputReceipt(input.turnId),
            outcome === "complete" ? "consumed" : "canceled",
          );
          yield* projectSessionLifecycle.restore({ sessionId: "parent" });
          yield* runtimeRecovery.initialize();
          const reopened = yield* Effect.gen(function* () {
            return yield* (yield* SessionFamilyStorage).state();
          }).pipe(Effect.provide(Layer.fresh(families)));
          assert.deepEqual(reopened.retainedResolution?.turns, [evidence]);
          assert.deepEqual(reopened.turns, []);
          assert.deepEqual(reopened.completionInbox ?? [], []);
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                recoveryLayer,
                runtime: (options) => ({
                  ...fakeRuntime(options),
                  prompt: (text) => {
                    submittedText = text;
                    waiting = true;
                    queued.resolve();
                    return result.promise;
                  },
                  pendingRecoveryInputs: () => (waiting ? [{ ...input, text: submittedText }] : []),
                  listQueuedMessages: async () => ({
                    steering: [],
                    followUp: waiting ? [submittedText] : [],
                  }),
                  clearQueue: async () => {
                    waiting = false;
                    savedAnswer = outcome === "complete";
                    result.reject(new TurnCanceledError("Queue cleared"));
                    return { steering: [], followUp: [submittedText] };
                  },
                  savedResult: (id) =>
                    savedAnswer && id === input.turnId
                      ? { stopReason: "stop", respondsToSessionId: "parent", text: answer, entryId }
                      : undefined,
                  hasConsumedInput: (id) => savedAnswer && id === input.turnId,
                  abort: async () => assert.fail("Resolve must not Stop Pi"),
                }),
              }),
              families,
            ),
          ),
        );
      },
    );

    it.effect.each(["report", "coordination", "journal"] as const)(
      "recovers a cold Pi answer without replay and survives a failed %s write on Resolve retry",
      (failureAt) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "cake-cold-resolve-answer-" });
          const cwd = path.join(root, "project");
          const sessionDirectory = path.join(root, "sessions");
          const resolvedSessionDirectory = path.join(root, "legacy-archive");
          const directory = cakeWorkspaceSessionDirectory(cwd, sessionDirectory);
          const location = {
            projectPath: cwd,
            projectName: "Project",
            workingDirectory: cwd,
            sessionDirectory,
            resolvedSessionDirectory,
          };
          const target = { sessionId: "parent", workingDirectory: cwd };
          const timestamp = "2026-01-01T00:00:00.000Z";
          const entryId = "cold-answer";
          const answer = "The requested work is finished and verified.";
          const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
          const disk = makeRuntimeRecoveryStorageLive(path.join(root, "state")).pipe(
            Layer.provide(platform),
          );
          const families = familyStorageHarness().layer;
          const receipts = SessionCoordination.layer.pipe(
            Layer.provide(coordinationStorageHarness().layer),
          );
          const archives = makeSessionArchiveStorageLive(path.join(root, "archive"), {
            activeRoot: sessionDirectory,
            resolvedRoot: resolvedSessionDirectory,
          }).pipe(Layer.provide(platform));
          const useStores = <A, E, R>(program: Effect.Effect<A, E, R>) =>
            Effect.scoped(
              Effect.gen(function* () {
                // Each phase gets new in-memory authorities over the same durable files.
                const storage = Context.get(
                  yield* Layer.build(Layer.fresh(families)),
                  SessionFamilyStorage,
                );
                const coordination = Context.get(
                  yield* Layer.build(Layer.fresh(receipts)),
                  SessionCoordination,
                );
                const archive = Context.get(
                  yield* Layer.build(Layer.fresh(archives)),
                  SessionArchiveStorage,
                );
                return yield* program.pipe(
                  Effect.provideService(SessionFamilyStorage, storage),
                  Effect.provideService(SessionCoordination, coordination),
                  Effect.provideService(SessionArchiveStorage, archive),
                  Effect.provideService(ProjectSessionConfiguration, {
                    agentDirectory: path.join(root, "agent"),
                    sessionDirectory,
                    resolvedSessionDirectory,
                  }),
                );
              }),
            );
          let runtimeOpens = 0;
          const backend = (recoveryLayer: Layer.Layer<RuntimeRecoveryStorage>) =>
            makeLayer(defaultApplicationState(), {
              locations: [location],
              recoveryLayer,
              onCreateRuntime: () => {
                runtimeOpens++;
                assert.fail("Cold Resolve must not open Pi or wake the recipient");
              },
              catalog: () => Stream.make(sessionSummary("parent"), sessionSummary("child")),
            });
          const transcriptFile = (sessionId: string) =>
            path.join(directory, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`);
          const writeTranscript = (sessionId: string, entries: readonly object[]) =>
            fs.writeFileString(
              transcriptFile(sessionId),
              [{ type: "session", version: 3, id: sessionId, cwd, timestamp }, ...entries]
                .map((entry) => JSON.stringify(entry))
                .join("\n") + "\n",
            );
          yield* fs.makeDirectory(cwd, { recursive: true });
          yield* fs.makeDirectory(directory, { recursive: true });
          const { receipt, threadId, withdrawn } = yield* useStores(
            Effect.gen(function* () {
              const coordination = yield* SessionCoordination;
              const thread = yield* coordination.create("parent", "child");
              const receipt = {
                messageId: turn.requestMessageId,
                turnId: input.turnId,
                senderSessionId: "parent",
                targetSessionId: "child",
                status: "queued",
                delivery: "queue",
              } as const;
              yield* coordination.record(thread, receipt);
              const storage = yield* SessionFamilyStorage;
              yield* storage.addChild({
                familyId: "family",
                parentSessionId: "parent",
                parentWorkingDirectory: cwd,
                childSessionId: "child",
                childWorkingDirectory: cwd,
                requestId: "child-request",
                projectPath: cwd,
                createdAt: timestamp,
              });
              yield* storage.recordTurn({ ...turn, threadId: thread.threadId });
              yield* storage.fenceResolution(["parent", "child"], true);
              const withdrawn = {
                ...input,
                text: encodeCrossSessionMessage("Continue the assignment", {
                  ...metadata,
                  threadId: thread.threadId,
                }),
              };
              yield* (yield* RuntimeRecoveryStorage).update({
                sessionId: "child",
                workingDirectory: cwd,
                sessionDirectory,
                profile: "ProjectSession",
                transcriptPersisted: true,
                state: "stopped",
                inputs: [],
                withdrawnInputs: [withdrawn],
                canceledInputIds: [input.turnId],
                canceledRequests: [
                  {
                    turnId: input.turnId,
                    messageId: receipt.messageId,
                    threadId: thread.threadId,
                    senderSessionId: receipt.senderSessionId,
                  },
                ],
              });
              return { receipt, threadId: thread.threadId, withdrawn };
            }).pipe(Effect.provide(disk)),
          );
          // Pi appends the answer after withdrawal was durably fenced, then the
          // process exits before its onTurnSettled hook can repair the receipts.
          yield* writeTranscript("parent", [
            {
              type: "message",
              id: "parent-user",
              parentId: null,
              timestamp,
              message: { role: "user", content: "Delegate the work", timestamp: 0 },
            },
          ]);
          yield* writeTranscript("child", [
            {
              type: "custom",
              id: "marker",
              parentId: null,
              timestamp,
              customType: recoveryInputEntryType,
              data: { turnId: input.turnId, timestamp: 1, consumedAt: 1 },
            },
            {
              type: "message",
              id: "child-user",
              parentId: "marker",
              timestamp,
              message: { role: "user", content: withdrawn.text, timestamp: 1 },
            },
            {
              type: "message",
              id: entryId,
              parentId: "child-user",
              timestamp,
              message: {
                role: "assistant",
                content: [{ type: "text", text: answer }],
                stopReason: "stop",
                timestamp: 2,
              },
            },
          ]);
          const originalAnswer = yield* fs.readFileString(transcriptFile("child"));
          const failureJournal = Layer.effect(
            RuntimeRecoveryStorage,
            Effect.gen(function* () {
              const storage = yield* RuntimeRecoveryStorage;
              return RuntimeRecoveryStorage.of({
                ...storage,
                update: () =>
                  Effect.fail(
                    new RuntimeRecoveryStorageError({
                      operation: "write",
                      message: "Injected journal write failure",
                    }),
                  ),
              });
            }),
          ).pipe(Layer.provide(disk));
          yield* useStores(
            Effect.gen(function* () {
              const storage = yield* SessionFamilyStorage;
              const coordination = yield* SessionCoordination;
              yield* initializeFamilies(sessionDirectory, resolvedSessionDirectory, () =>
                Effect.succeed(false),
              );
              yield* runtimeRecovery.initialize();
              assert.equal(
                (yield* storage.state()).retainedResolution?.turns[0]?.outcome,
                undefined,
              );
              assert.equal(yield* coordination.outcome(receipt), undefined);
              const failure = yield* projectSessionLifecycle.resolve(target).pipe(
                Effect.provideService(
                  SessionFamilyStorage,
                  failureAt === "report"
                    ? {
                        ...storage,
                        settleTurn: () =>
                          Effect.fail(
                            new SessionFamilyStorageError({
                              operation: "settleTurn",
                              message: "Injected report write failure",
                            }),
                          ),
                      }
                    : storage,
                ),
                Effect.provideService(
                  SessionCoordination,
                  failureAt === "coordination"
                    ? {
                        ...coordination,
                        settleTurn: () =>
                          Effect.fail(
                            new SessionCoordinationStorageError({
                              operation: "settleTurn",
                              message: "Injected coordination write failure",
                            }),
                          ),
                      }
                    : coordination,
                ),
                Effect.flip,
              );
              assert.match(failure.message, new RegExp(`Injected ${failureAt} write failure`));
              assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, false);
              assert.deepEqual((yield* storage.state()).pendingWithdrawals, ["parent", "child"]);
              assert.deepEqual(
                (yield* (yield* RuntimeRecoveryStorage).get("child"))?.withdrawnInputs,
                [withdrawn],
              );
              assert.equal(
                (yield* storage.state()).retainedResolution?.turns[0]?.outcome,
                failureAt === "report" ? undefined : "complete",
              );
              assert.equal(
                yield* coordination.outcome(receipt),
                failureAt === "journal" ? "complete" : undefined,
              );
              yield* deliverFamilyNotices();
            }),
          ).pipe(Effect.provide(backend(failureAt === "journal" ? failureJournal : disk)));
          const expected = {
            ...turn,
            threadId,
            outcome: "complete",
            report: {
              outcome: "result",
              text: answer,
              resultMessageRef: messageReference("child", entryId),
            },
          };
          yield* useStores(
            Effect.gen(function* () {
              yield* runtimeRecovery.initialize();
              yield* projectSessionLifecycle.resolve(target);
              assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
            }),
          ).pipe(Effect.provide(backend(disk)));
          yield* useStores(
            Effect.gen(function* () {
              const storage = yield* SessionFamilyStorage;
              const coordination = yield* SessionCoordination;
              assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
              yield* projectSessionLifecycle.restore(target);
              yield* initializeFamilies(sessionDirectory, resolvedSessionDirectory, () =>
                Effect.succeed(false),
              );
              yield* runtimeRecovery.initialize();
              yield* deliverFamilyNotices();
              const state = yield* storage.state();
              assert.deepEqual(state.retainedResolution?.turns, [expected]);
              assert.deepEqual(state.turns, []);
              assert.deepEqual(state.completionInbox ?? [], []);
              assert.deepEqual(state.pendingWithdrawals, []);
              assert.equal(yield* coordination.outcome(receipt), "complete");
              const journal = yield* (yield* RuntimeRecoveryStorage).get("child");
              assert.deepEqual(journal?.inputs, []);
              assert.deepEqual(journal?.withdrawnInputs, []);
              assert.deepEqual(journal?.canceledInputIds, []);
              assert.deepEqual(journal?.canceledRequests, []);
              assert.equal(yield* fs.readFileString(transcriptFile("child")), originalAnswer);
              assert.equal(runtimeOpens, 0);
            }),
          ).pipe(Effect.provide(backend(disk)));
        }).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
    );

    it.effect.each(["parent", "child", "grandchild"] as const)(
      "rejects an executing %s without stopping it or parking any other work",
      (sessionId) => {
        const started = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        let executing = false;
        const location = {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
        };
        return Effect.gen(function* () {
          const { storage, recovery } = yield* seed;
          yield* storage.addChild({
            familyId: "family",
            parentSessionId: "child",
            parentWorkingDirectory: "/project",
            childSessionId: "grandchild",
            childWorkingDirectory: "/project",
            requestId: "grandchild",
            projectPath: "/project",
            createdAt: "2026-01-01T00:00:00.000Z",
          });
          const handle = yield* projectSessionOperations.acquireTarget(location, sessionId, false);
          yield* handle.prompt("Actual work");
          yield* Effect.promise(() => started.promise);
          const before = yield* recovery.list();
          for (const userInitiated of [true, false]) {
            const failure = yield* resolve(userInitiated).pipe(Effect.flip);
            assert.ok(failure instanceof ResolutionRejected);
            assert.match(failure.message, new RegExp(sessionId + ".*work is still active"));
            assert.deepEqual(yield* recovery.list(), before);
            assert.deepEqual((yield* storage.state()).turns, [turn]);
            assert.equal(
              (yield* projectSessionMetadata.inspect({ sessionId: "parent" })).resolved,
              false,
            );
          }
        }).pipe(
          Effect.ensuring(Effect.sync(() => finish.resolve())),
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                runtime: (options) => ({
                  ...fakeRuntime(options),
                  get streaming() {
                    return executing;
                  },
                  prompt: () => {
                    executing = true;
                    started.resolve();
                    return finish.promise.finally(() => {
                      executing = false;
                    });
                  },
                  abort: async () => assert.fail("Resolve must not abort actual work"),
                }),
              }),
              familyStorageHarness().layer,
            ),
          ),
        );
      },
    );

    for (const state of ["active", "blocked", "stopped", "failed", "complete"] as const) {
      it.effect(
        `withdraws idle ${state} standalone input without replaying or discarding the draft`,
        () =>
          Effect.gen(function* () {
            const recovery = yield* RuntimeRecoveryStorage;
            const storage = yield* SessionFamilyStorage;
            const sessionId = "session-1";
            const target = { sessionId, workingDirectory: "/project" };
            const draft = {
              ...input,
              text: "My unsent follow-up",
              turnId: "human",
              markdown: true,
            };
            const saved = {
              ...target,
              sessionDirectory: "/sessions",
              profile: "ProjectSession" as const,
              transcriptPersisted: true,
              state,
              canceledInputIds: ["prior"],
              inputs: [input, draft],
              lastCompletedAt: 321,
              ...(state === "blocked" ? { issue: "Interrupted" } : null),
            };
            yield* recovery.update(saved);
            yield* storage.recordTurn({ ...turn, sessionId });
            yield* projectSessionHandlers["projectSessions.resolve"]({
              ...target,
              userInitiated: true,
            });
            assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
            // Its requester still hears that nobody answered.
            assert.deepEqual(
              (yield* storage.state()).turns.map(({ turnId, outcome, report }) => [
                turnId,
                outcome,
                report?.outcome,
              ]),
              [[turn.turnId, "aborted", "stopped"]],
            );
            const record = yield* recovery.get(sessionId);
            assert.deepEqual(record?.inputs, []);
            assert.deepEqual(record?.withdrawnInputs, [input, draft]);
            assert.deepEqual(record?.canceledInputIds, ["prior", input.turnId, draft.turnId]);
            assert.equal(record?.issue, undefined);
            assert.equal(record?.lastCompletedAt, 321);
            yield* projectSessionUserLifecycle.setResolved(target, false);
            yield* runtimeRecovery.initialize();
            assert.deepEqual(yield* recovery.get(sessionId), record);
            assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, false);
          }).pipe(
            Effect.provide(
              Layer.merge(
                makeLayer(undefined, {
                  onCreateRuntime: () => assert.fail("Restore must not replay a withdrawn input"),
                  onCleanupResolved: () => assert.fail("The project folder is not a worktree"),
                }),
                familyStorageHarness().layer,
              ),
            ),
          ),
      );
    }

    it.effect(
      "retires an interrupted outside-Cake worktree, rejects a stale handle and retains the pending draft after new input",
      () => {
        let retired = 0;
        const tree = {
          projectPath: "/project",
          worktreePath: "/gateway",
          branch: "gateway",
          baseBranch: "main",
          state: "active" as const,
          createdAt: "2026-01-01T00:00:00.000Z",
        };
        const location = {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: tree.worktreePath,
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
          managedWorktree: tree,
        };
        const target = { sessionId: "session-1", workingDirectory: tree.worktreePath };
        let prompts = 0;
        const prompted = Promise.withResolvers<void>();
        return Effect.gen(function* () {
          const recovery = yield* RuntimeRecoveryStorage;
          const draft = { ...input, text: "Unsent human text" };
          const handle = yield* projectSessionOperations.acquireTarget(
            location,
            target.sessionId,
            false,
          );
          yield* recovery.update({
            ...target,
            sessionDirectory: "/sessions",
            transcriptPersisted: true,
            profile: "ProjectSession",
            state: "blocked",
            issue: "interrupted",
            inputs: [draft],
          });
          yield* projectSessionUserLifecycle.setResolved(target, true);
          assert.match(
            (yield* handle.prompt("stale send").pipe(Effect.flip)).message,
            /Restore session/,
          );
          assert.equal(prompts, 0);
          assert.equal(retired, 1);
          yield* projectSessionUserLifecycle.setResolved(target, false);
          yield* handle.prompt("new request");
          yield* Effect.promise(() => prompted.promise);
          assert.equal(prompts, 1);
          assert.deepEqual((yield* recovery.get(target.sessionId))?.withdrawnInputs, [draft]);
        }).pipe(
          Effect.provide(
            makeLayer(
              {
                ...defaultApplicationState(),
                projects: [
                  {
                    name: "Project",
                    path: "/project",
                    addedAt: tree.createdAt,
                    lastOpenedAt: tree.createdAt,
                    settings: { ...defaultProjectSettings(), worktreeLanding: "pull-request" },
                  },
                ],
              },
              {
                locations: [location],
                worktreeRecords: [tree],
                onCleanupResolved: () => retired++,
                prompt: async () => {
                  prompts++;
                  prompted.resolve();
                },
              },
            ),
          ),
        );
      },
    );

    for (const fault of [
      "root journal",
      "root clear",
      "child journal",
      "child clear",
      "archive",
    ] as const)
      for (const restart of [false, true])
        it.effect(
          `reconciles failed ${fault} ${restart ? "after restart" : "in process"} without replay or lost obligations`,
          () => {
            const files = new Map<string, string>();
            const location = {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: "/project",
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
            };
            const rootRequest = {
              ...turn,
              sessionId: "parent",
              senderSessionId: "child",
              turnId: crypto.randomUUID(),
              requestMessageId: crypto.randomUUID(),
            };
            const task = {
              ...input,
              turnId: rootRequest.turnId,
              text: encodeCrossSessionMessage("Check this", {
                ...metadata,
                messageId: rootRequest.requestMessageId,
                sender: { ...metadata.sender, sessionId: "child" },
              }),
            };
            const draft = {
              ...input,
              turnId: "human",
              text: "My unsent notes",
              attachments: [
                { kind: "text" as const, name: "notes.txt", text: "Exact text" },
                { kind: "image" as const, name: "scan.png", mimeType: "image/png", data: "YWJj" },
                { kind: "file" as const, name: "local.txt", path: "/fixture/local.txt" },
              ],
            };
            const queued = new Map<string, readonly RuntimeRecoveryRecord["inputs"][number][]>([
              ["parent", [task, draft]],
              ["child", [input]],
            ]);
            const fail = (step: string) => step === fault && injecting;
            let injecting = false;
            let prompts = 0;
            const recoveryLayer = Layer.effect(
              RuntimeRecoveryStorage,
              Effect.gen(function* () {
                const base = yield* RuntimeRecoveryStorage;
                return RuntimeRecoveryStorage.of({
                  ...base,
                  update: (record) =>
                    fail(record.sessionId === "parent" ? "root journal" : "child journal")
                      ? Effect.fail(
                          new RuntimeRecoveryStorageError({
                            operation: "write",
                            message: "Injected journal failure",
                          }),
                        )
                      : base.update(record),
                });
              }),
            ).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer()));
            const verify = Effect.gen(function* () {
              const storage = yield* SessionFamilyStorage;
              const recovery = yield* RuntimeRecoveryStorage;
              yield* initializeFamilies("/sessions", "/resolved-sessions", () =>
                Effect.succeed(false),
              );
              const runtimes = yield* CakeSessionRuntimes;
              yield* runtimeRecovery.initialize().pipe(
                Effect.provideService(CakeSessionRuntimes, {
                  ...runtimes,
                  hasTranscript: () => Effect.succeed(true),
                }),
              );
              assert.equal(prompts, 0);
              assert.deepEqual((yield* storage.state()).retainedResolution?.turns, [
                turn,
                rootRequest,
              ]);
              yield* resolve(true);
              assert.deepEqual((yield* storage.state()).turns, []);
              assert.deepEqual((yield* storage.state()).pendingWithdrawals, []);
              const saved = yield* recovery.get("parent");
              assert.deepEqual(saved?.withdrawnInputs, [task, draft]);
              assert.deepEqual(saved?.inputs, []);
              assert.deepEqual((yield* recovery.get("child"))?.withdrawnInputs, [input]);
              yield* projectSessionUserLifecycle.setResolved({ sessionId: "parent" }, false);
              yield* runtimeRecovery.initialize();
              assert.equal(prompts, 0);
            });
            return Effect.gen(function* () {
              const { storage, recovery } = yield* seed;
              const child = yield* recovery.get("child");
              assert.ok(child);
              yield* recovery.update({ ...child, state: "blocked", issue: "interrupted" });
              yield* recovery.update({ ...child, sessionId: "parent", inputs: [task, draft] });
              yield* storage.recordTurn(rootRequest);
              const parent = yield* projectSessionOperations.acquireTarget(
                location,
                "parent",
                false,
              );
              yield* projectSessionOperations.acquireTarget(location, "child", false);
              const archive = yield* SessionArchiveStorage;
              injecting = true;
              const refusal = yield* resolve(true).pipe(
                Effect.provideService(SessionArchiveStorage, {
                  ...archive,
                  resolveProject: (...args) =>
                    fail("archive")
                      ? Effect.fail(
                          new SessionArchiveStorageError({
                            operation: "resolve",
                            sessionId: "parent",
                            message: "Injected archive failure",
                          }),
                        )
                      : archive.resolveProject(...args),
                }),
                Effect.flip,
              );
              assert.match(refusal.message, /Injected/);
              assert.equal(
                (yield* projectSessionMetadata.inspect({ sessionId: "parent" })).resolved,
                false,
              );
              assert.deepEqual((yield* storage.state()).retainedResolution?.turns, [
                turn,
                rootRequest,
              ]);
              assert.deepEqual(
                new Set((yield* storage.state()).pendingWithdrawals),
                new Set(["parent", "child"]),
              );
              if (fault === "child journal") {
                assert.deepEqual(queued.get("parent"), []);
                assert.equal((yield* recovery.get("child"))?.state, "blocked");
              }
              injecting = false;
              assert.match(
                (yield* parent.prompt("Do not resume").pipe(Effect.flip)).message,
                /Retry Resolve/,
              );
              if (restart) {
                const restored = makeRuntimeRecoveryStorageTestLayer(
                  structuredClone(yield* recovery.list()),
                );
                yield* verify.pipe(
                  Effect.provide(
                    Layer.merge(
                      makeLayer(undefined, {
                        recoveryLayer: restored,
                        onCreateRuntime: () =>
                          assert.fail("Do not replay a partially withdrawn input"),
                      }),
                      familyStorageHarness(files).layer,
                    ),
                  ),
                );
              } else {
                yield* verify;
                assert.deepEqual([...queued.values()], [[], []]);
              }
            }).pipe(
              Effect.provide(
                Layer.merge(
                  makeLayer(undefined, {
                    recoveryLayer,
                    runtime: (options) => {
                      const id = options.sessionId!;
                      return {
                        ...fakeRuntime(options),
                        prompt: async () => {
                          prompts++;
                        },
                        recoverInput: async () => {
                          prompts++;
                        },
                        pendingRecoveryInputs: () =>
                          (queued.get(id) ?? []).map((item) => ({
                            ...item,
                            delivery: "follow-up" as const,
                          })),
                        listQueuedMessages: async () => ({
                          steering: [],
                          followUp: (queued.get(id) ?? []).map((item) => item.text),
                        }),
                        clearQueue: async () => {
                          if (fail(id === "parent" ? "root clear" : "child clear"))
                            throw new Error("Injected clear failure");
                          queued.set(id, []);
                          return { steering: [], followUp: [] };
                        },
                      };
                    },
                  }),
                  familyStorageHarness(files).layer,
                ),
              ),
            );
          },
        );
  });

  describe("human Resolve with an undelivered worker report", () => {
    const target = { sessionId: "session-1", workingDirectory: "/project" };
    const resolve = () =>
      projectSessionHandlers["projectSessions.resolve"]({
        ...target,
        userInitiated: true,
      });
    const seedWorker = Effect.fn("ProjectSessionsTest.seedWorker")(function* (
      status: SubagentRecord["status"] = "complete",
      continuation: SubagentRecord["continuation"] = "none",
      persistedOnly = false,
      activate: Effect.Effect<void> = Effect.never,
    ) {
      const coordinator = yield* SubagentCoordinator;
      const terminal = status !== "queued" && status !== "running";
      const { sessionDirectory: privateSessionDirectory, ...history } = subagentHistoryFixture();
      const record: SubagentRecord = {
        ...history,
        status,
        privateSessionDirectory,
        parentSessionDirectory: "/sessions",
        parentProfile: "ProjectSession",
        allowMutations: false,
        tools: [],
        inputReferences: [],
        messageReferences: [],
        continuation,
        notifyOnCompletion: true,
        completionId: "worker-completion",
        completionDisposition: terminal ? "notifying" : "pending",
        ...(status === "error" ? { error: "Worker fixture failed after Stop" } : null),
        ...(status === "aborted" ? { error: "Worker fixture was aborted after Stop" } : null),
        pendingInputs: terminal
          ? []
          : [
              {
                turnId: "worker-input",
                delivery: "prompt",
                text: "Do not cancel",
                attachments: [],
                markdown: false,
              },
            ],
      };
      yield* coordinator.storage.update(record);
      const location = (yield* projectSessionLocations.locations())[0];
      assert.ok(location);
      if (persistedOnly) return { coordinator, record, location };
      const options = yield* acquireOptions({
        location,
        sessionId: target.sessionId,
        newSession: false,
      });
      const run = Effect.runPromiseWith(yield* Effect.context<SubagentControlRequirements>());
      yield* restoreSubagent(
        record,
        makeSubagentParent(options, target.sessionId, location.workingDirectory, (effect, signal) =>
          run(effect, { signal }),
        ),
        true,
        activate,
      );
      return { coordinator, record, location };
    });
    const stoppedParent = Effect.fn("ProjectSessionsTest.stoppedParent")(function* (
      location: ProjectSessionLocation,
    ) {
      const recovery = yield* RuntimeRecoveryStorage;
      yield* recovery.update({
        ...target,
        sessionDirectory: location.sessionDirectory,
        profile: "ProjectSession",
        state: "complete",
        transcriptPersisted: true,
        inputs: [],
      });
      const parent = yield* projectSessionOperations.acquireTarget(
        location,
        target.sessionId,
        false,
      );
      yield* parent.abort({ by: "user" });
      assert.equal((yield* recovery.get(target.sessionId))?.state, "stopped");
      return { parent, recovery };
    });
    const fixtures = () =>
      Layer.merge(
        makeLayer(undefined, { prompt: async () => assert.fail("Resolve must not send a prompt") }),
        familyStorageHarness().layer,
      );

    it.effect(
      "keeps a queued worker fenced in process after the parent journal write fails",
      () => {
        const reachedRuntime = Promise.withResolvers<void>();
        let armed = false;
        let failNextWrite = false;
        let starts = 0;
        const recoveryLayer = Layer.effect(
          RuntimeRecoveryStorage,
          Effect.gen(function* () {
            const disk = yield* RuntimeRecoveryStorage;
            return RuntimeRecoveryStorage.of({
              ...disk,
              update: (record) => {
                if (!failNextWrite || record.sessionId !== target.sessionId)
                  return disk.update(record);
                failNextWrite = false;
                return Effect.fail(
                  new RuntimeRecoveryStorageError({
                    operation: "write",
                    message: "Injected journal write failure",
                  }),
                );
              },
            });
          }),
        ).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer()));
        return Effect.gen(function* () {
          const activate = yield* Deferred.make<void>();
          const { coordinator, record, location } = yield* seedWorker(
            "queued",
            "none",
            false,
            Deferred.await(activate),
          );
          const recovery = yield* RuntimeRecoveryStorage;
          const input = {
            turnId: "root-draft",
            text: "Park this draft",
            delivery: "follow-up",
            attachments: [],
            markdown: false,
          } as const;
          yield* recovery.update({
            ...target,
            profile: "ProjectSession",
            sessionDirectory: location.sessionDirectory,
            state: "stopped",
            transcriptPersisted: true,
            inputs: [input],
          });
          failNextWrite = true;
          const failed = yield* resolve().pipe(Effect.flip);
          assert.match(failed.message, /Injected journal write failure/);
          const families = yield* SessionFamilyStorage;
          assert.deepEqual((yield* families.state()).pendingWithdrawals, [target.sessionId]);
          assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, false);
          armed = true;
          yield* Deferred.succeed(activate, undefined);
          yield* Effect.promise(() => reachedRuntime.promise);
          yield* TestClock.adjust(0);
          const state = yield* SubscriptionRef.get(coordinator.state);
          assert.equal(workerResolutionFenced(state, target.sessionId), true);
          assert.equal(state.handles.get(record.handleId)?.status, "queued");
          assert.equal(starts, 0);
          assert.deepEqual((yield* recovery.get(target.sessionId))?.inputs, [input]);
          yield* resolve();
          assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
          assert.deepEqual(
            (yield* coordinator.storage.history.get(record.handleId))?.withdrawnInputs,
            record.pendingInputs,
          );
          yield* projectSessionLifecycle.restore(target);
          yield* runtimeRecovery.initialize();
          assert.equal(
            workerResolutionFenced(yield* SubscriptionRef.get(coordinator.state), target.sessionId),
            false,
          );
          assert.equal(starts, 0);
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                recoveryLayer,
                runtime: (options) => {
                  const runtime = fakeRuntime(options);
                  return {
                    ...runtime,
                    snapshot: async () => {
                      if (armed && options.auxiliary) reachedRuntime.resolve();
                      return runtime.snapshot();
                    },
                    prompt: async () => {
                      starts++;
                    },
                  };
                },
              }),
              familyStorageHarness().layer,
            ),
          ),
        );
      },
    );

    it.effect("parks saved workers on restart after an interrupted parent Resolve", () =>
      Effect.gen(function* () {
        const { coordinator, record } = yield* seedWorker("queued", "none", true);
        const storage = yield* SessionFamilyStorage;
        yield* storage.fenceResolution([record.parentSessionId], true);
        const resumeWorkers = yield* recoverPrivateWorkers().pipe(
          Effect.provideService(CakeChatConfiguration, {
            location: { workingDirectory: "/global", sessionDirectory: "/global/sessions" },
            agentDirectory: "/agent",
          }),
        );
        yield* resumeWorkers;
        assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 0);
        assert.equal(yield* coordinator.storage.get(record.handleId), undefined);
        assert.deepEqual(
          (yield* coordinator.storage.history.get(record.handleId))?.withdrawnInputs,
          record.pendingInputs,
        );
        yield* resolve();
        assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
      }).pipe(Effect.provide(fixtures())),
    );

    it.effect("does not release a running worker", () =>
      Effect.gen(function* () {
        const { coordinator, record } = yield* seedWorker("running");
        const failure = yield* resolve().pipe(Effect.flip);
        assert.match(failure.message, /active work/);
        assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, false);
        assert.deepEqual(yield* coordinator.storage.get(record.handleId), record);
        assert.deepEqual(yield* coordinator.storage.history.list(), []);
      }).pipe(
        Effect.provide(
          Layer.merge(
            makeLayer(undefined, {
              runtime: (options) => ({
                ...fakeRuntime(options),
                streaming: options.auxiliary === true,
              }),
            }),
            familyStorageHarness().layer,
          ),
        ),
      ),
    );

    it.effect.each(["queued", "running"] as const)(
      "parks an idle worker with %s bookkeeping without starting it",
      (status) =>
        Effect.gen(function* () {
          const { coordinator, record } = yield* seedWorker(status);
          yield* resolve();
          assert.equal(yield* coordinator.storage.get(record.handleId), undefined);
          assert.deepEqual(
            (yield* coordinator.storage.history.get(record.handleId))?.withdrawnInputs,
            record.pendingInputs,
          );
        }).pipe(Effect.provide(fixtures())),
    );

    it.effect.each(["error", "aborted"] as const)(
      "retains a %s result rejected after Stop without waking the parent",
      (status) =>
        Effect.gen(function* () {
          const { coordinator, record, location } = yield* seedWorker("running", "resume");
          const { recovery } = yield* stoppedParent(location);
          const storage = yield* SessionFamilyStorage;
          const error =
            status === "error" ? "Worker fixture failed after Stop" : "Subagent aborted";
          yield* completeHandle(record.handleId, {
            handleId: record.handleId,
            task: record.task,
            resolvedModel: record.resolvedModel,
            fastMode: false,
            status,
            error,
            streaming: false,
            parts: [],
          });
          const saved = yield* coordinator.storage.get(record.handleId);
          assert.equal(saved?.completionDisposition, "notified");
          assert.equal(saved?.status, status);
          assert.equal(saved?.error, error);
          assert.deepEqual((yield* recovery.get(target.sessionId))?.inputs, []);
          assert.equal((yield* recovery.get(target.sessionId))?.state, "stopped");
          const reports = (yield* storage.state()).deferredReferences;
          assert.equal(reports?.length, 1);
          assert.equal(reports?.[0]?.id, record.completionId);
          assert.equal(reports?.[0]?.text, `Subagent ${status}: ${error}`);
          yield* resolve();
          assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
          assert.equal((yield* coordinator.storage.history.get(record.handleId))?.error, error);
          assert.deepEqual((yield* storage.state()).deferredReferences, []);
          assert.deepEqual(
            (yield* storage.state()).retainedResolution?.deferredReferences,
            reports,
          );
        }).pipe(Effect.provide(fixtures())),
    );

    it.effect.each(["error", "aborted"] as const)(
      "allows human Resolve of a persisted %s handoff that never got a receipt",
      (status) =>
        Effect.gen(function* () {
          const { coordinator, record, location } = yield* seedWorker(status, "resume");
          yield* stoppedParent(location);
          yield* resolve();
          assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
          assert.equal(yield* coordinator.storage.get(record.handleId), undefined);
          const history = yield* coordinator.storage.history.get(record.handleId);
          assert.equal(history?.status, status);
          assert.equal(history?.error, record.error);
        }).pipe(Effect.provide(fixtures())),
    );

    it.effect(
      "retains the original persisted worker failure even without a worker transcript",
      () =>
        Effect.gen(function* () {
          const { coordinator, record, location } = yield* seedWorker("error", "resume");
          yield* stoppedParent(location);
          yield* deliverCompletion(record.handleId);
          const saved = yield* coordinator.storage.get(record.handleId);
          assert.equal(saved?.completionDisposition, "notified");
          assert.equal(saved?.error, record.error);
          const [report] = (yield* (yield* SessionFamilyStorage).state()).deferredReferences ?? [];
          assert.equal(report?.text, `Subagent error: ${record.error}`);
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                createRuntime: (options) =>
                  options.auxiliary
                    ? Effect.fail(
                        new SessionRuntimeError({
                          operation: "open",
                          message: "No worker transcript",
                        }),
                      )
                    : Effect.succeed(
                        fakeRuntime(options, async () => assert.fail("Do not wake the parent")),
                      ),
              }),
              familyStorageHarness().layer,
            ),
          ),
        ),
    );

    it.effect.each(["persisted handoff", "report write failure", "checkpoint failure"] as const)(
      "accepts a human worker follow-up after resume: %s",
      (scenario) => {
        const prompts: string[] = [];
        return Effect.gen(function* () {
          const { coordinator, record, location } = yield* seedWorker("complete", "resume");
          const { parent, recovery } = yield* stoppedParent(location);
          const storage = yield* SessionFamilyStorage;
          if (scenario !== "persisted handoff") {
            const error = yield* deliverCompletion(record.handleId).pipe(
              Effect.provideService(
                SessionFamilyStorage,
                scenario === "report write failure"
                  ? {
                      ...storage,
                      deferReferenceNotice: () =>
                        Effect.fail(
                          new SessionFamilyStorageError({
                            operation: "deferReferenceNotice",
                            message: "Report write failed",
                          }),
                        ),
                    }
                  : storage,
              ),
              Effect.provideService(
                SubagentCoordinator,
                scenario === "checkpoint failure"
                  ? {
                      ...coordinator,
                      storage: {
                        ...coordinator.storage,
                        update: () =>
                          Effect.fail(
                            new SubagentError({
                              operation: "checkpoint",
                              message: "Checkpoint failed",
                            }),
                          ),
                      },
                    }
                  : coordinator,
              ),
              Effect.flip,
            );
            assert.match(error.message, /failed/i);
          }
          assert.equal(
            (yield* coordinator.storage.get(record.handleId))?.completionDisposition,
            "notifying",
          );
          assert.equal(
            (yield* SubscriptionRef.get(coordinator.state)).handles.get(record.handleId)
              ?.completionDisposition,
            "notifying",
          );
          assert.deepEqual(prompts, []);
          yield* parent.prompt("Human resumes the Project Session");
          const resumed = yield* recovery.get(target.sessionId);
          assert.notEqual(resumed?.state, "stopped");
          // The quiet report is the receipt if the process lost its checkpoint.
          // Retrying delivery after the parent resumes must not replay it.
          if (scenario === "checkpoint failure") yield* deliverCompletion(record.handleId);
          yield* submitUserInput({
            parentSessionId: target.sessionId,
            handleId: record.handleId,
            text: "Human follow-up to the worker",
            renderUserMessageAsMarkdown: false,
          });
          yield* FiberMap.awaitEmpty(coordinator.fibers);
          assert.deepEqual(prompts, [
            "Human resumes the Project Session",
            "Human follow-up to the worker",
          ]);
          const reports = (yield* storage.state()).deferredReferences ?? [];
          assert.deepEqual(
            reports.map((item) => item.id),
            [record.completionId],
          );
          assert.ok(reports[0]?.text.trim());
          assert.notEqual(
            (yield* coordinator.storage.get(record.handleId))?.completionId,
            record.completionId,
          );
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                runtime: (options) => ({
                  ...fakeRuntime(options),
                  prompt: async (text) => {
                    prompts.push(text);
                  },
                }),
              }),
              familyStorageHarness().layer,
            ),
          ),
        );
      },
    );

    it.effect("parks an in-flight worker handoff without joining delivery or replaying it", () =>
      Effect.gen(function* () {
        const { coordinator, record } = yield* seedWorker();
        const storage = yield* SessionFamilyStorage;
        const started = yield* Deferred.make<void>();
        const finish = yield* Deferred.make<void>();
        const delivery = yield* deliverCompletion(record.handleId).pipe(
          Effect.provideService(SessionFamilyStorage, {
            ...storage,
            deferReferenceNotice: (...args) =>
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.andThen(storage.deferReferenceNotice(...args)),
              ),
          }),
          Effect.forkChild,
        );
        yield* Deferred.await(started);
        yield* resolve();
        assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
        yield* projectSessionLifecycle.restore(target);
        yield* Deferred.succeed(finish, undefined);
        yield* Fiber.join(delivery);
        const state = yield* storage.state();
        assert.deepEqual(state.deferredReferences ?? [], []);
        assert.deepEqual(
          state.retainedResolution?.deferredReferences.map((item) => item.id),
          [record.completionId],
        );
        assert.equal((yield* coordinator.storage.history.get(record.handleId))?.status, "complete");
      }).pipe(Effect.provide(fixtures())),
    );

    it.effect.each(["history write", "checkpoint removal"] as const)(
      "keeps the worker report recoverable when the %s fails, then resolves on retry",
      (stage) =>
        Effect.gen(function* () {
          const { coordinator, record } = yield* seedWorker();
          const storage = yield* SessionFamilyStorage;
          const fail = () =>
            Effect.fail(
              new SubagentError({ operation: "close", message: `injected ${stage} failure` }),
            );
          const failure = yield* resolve().pipe(
            Effect.provideService(SubagentCoordinator, {
              ...coordinator,
              storage: {
                ...coordinator.storage,
                ...(stage === "history write"
                  ? { history: { ...coordinator.storage.history, update: fail } }
                  : { remove: fail }),
              },
            }),
            Effect.flip,
          );
          assert.match(failure.message, /injected .* failure/);
          assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, false);
          assert.deepEqual(yield* coordinator.storage.get(record.handleId), record);
          const history = yield* coordinator.storage.history.get(record.handleId);
          assert.equal(
            history?.privateSessionId,
            stage === "history write" ? undefined : record.privateSessionId,
          );
          if (history) yield* deliverCompletion(record.handleId);
          assert.deepEqual((yield* storage.state()).deferredReferences ?? [], []);
          yield* resolve();
          assert.equal((yield* projectSessionMetadata.inspect(target)).resolved, true);
          assert.equal(yield* coordinator.storage.get(record.handleId), undefined);
          assert.deepEqual(
            (yield* coordinator.storage.history.list()).map((item) => item.handleId),
            [record.handleId],
          );
          assert.deepEqual((yield* storage.state()).deferredReferences ?? [], []);
        }).pipe(Effect.provide(fixtures())),
    );
  });

  it.effect(
    "projects metadata-only resolution into both catalog lanes while Pi files stay discoverable",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "cake-resolution-catalog-" });
        const cwd = path.join(root, "project");
        const sessionDirectory = path.join(root, "sessions");
        const resolvedSessionDirectory = path.join(root, "old-archives");
        const directory = cakeWorkspaceSessionDirectory(cwd, sessionDirectory);
        yield* fs.makeDirectory(directory, { recursive: true });
        const files: string[] = [];
        for (const id of ["session-1", "session-2"]) {
          const file = path.join(directory, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
          files.push(file);
          yield* fs.writeFileString(
            file,
            [
              { type: "session", version: 3, id, cwd, timestamp: "2026-01-01T00:00:00.000Z" },
              {
                type: "message",
                id: "user",
                parentId: null,
                timestamp: "2026-01-01T00:00:00.000Z",
                message: { role: "user", content: id, timestamp: 1 },
              },
            ]
              .map((entry) => JSON.stringify(entry))
              .join("\n") + "\n",
          );
        }
        const [sessionFile] = files;
        assert.ok(sessionFile);
        const original = yield* fs.readFileString(sessionFile);
        yield* Effect.gen(function* () {
          const archive = yield* SessionArchiveStorage;
          yield* Effect.gen(function* () {
            const model = SessionCatalog.create({});
            const received = yield* Queue.unbounded<SessionCatalogUpdate>();
            for (const resolved of [false, true]) {
              const query = { projectPath: cwd, resolved };
              const updates = yield* projectSessionMetadata.observeCatalog(query);
              yield* updates.pipe(
                Stream.runForEach((update) =>
                  Effect.sync(() => applySessionCatalogGroupUpdate(model, query, update)).pipe(
                    Effect.andThen(Queue.offer(received, update)),
                  ),
                ),
                Effect.forkScoped,
              );
            }
            yield* Queue.take(received);
            yield* Queue.take(received);
            assert.equal(model.find("session-1")?.resolved, false);
            assert.equal(model.find("session-2")?.resolved, false);
            yield* projectSessionLifecycle.resolve({
              sessionId: "session-1",
              workingDirectory: cwd,
            });
            yield* Queue.take(received);
            yield* Queue.take(received);
            assert.equal(model.find("session-1")?.resolved, true);
            assert.equal(model.find("session-2")?.resolved, false);
            // The file remains present: a late active notification must not
            // reintroduce it into the active lane.
            yield* (yield* SessionCatalogChanges).publish({
              _tag: "ProjectSessionChanged",
              sessionId: "session-1",
              projectPath: cwd,
              workingDirectory: cwd,
              resolved: false,
            });
            yield* Queue.take(received);
            yield* Queue.take(received);
            assert.equal(model.find("session-1")?.resolved, true);
            assert.equal(yield* fs.readFileString(sessionFile), original);
            assert.deepEqual(
              (yield* streamWorkspaceSessions(cwd, sessionDirectory).pipe(Stream.runCollect))
                .map((item) => item.id)
                .sort(),
              ["session-1", "session-2"],
            );
            // A fresh initial listing must use the persisted index, not old file placement.
            const fresh = yield* projectSessionMetadata.observeCatalog({
              projectPath: cwd,
              resolved: false,
            });
            const [initial] = yield* fresh.pipe(Stream.take(1), Stream.runCollect);
            assert.equal(initial?._tag, "Snapshot");
            if (initial?._tag === "Snapshot")
              assert.deepEqual(
                initial.sessions.map((item) => item.sessionId),
                ["session-2"],
              );
            yield* projectSessionLifecycle.restore({
              sessionId: "session-1",
              workingDirectory: cwd,
            });
            yield* Queue.take(received);
            yield* Queue.take(received);
            assert.equal(model.find("session-1")?.resolved, false);
            yield* (yield* SessionCatalogChanges).publish({
              _tag: "ProjectSessionChanged",
              sessionId: "session-1",
              projectPath: cwd,
              workingDirectory: cwd,
              resolved: true,
            });
            yield* Queue.take(received);
            yield* Queue.take(received);
            assert.equal(model.find("session-1")?.resolved, false);
            assert.equal(yield* fs.readFileString(sessionFile), original);
          }).pipe(
            Effect.provideService(SessionArchiveStorage, archive),
            Effect.provideService(ProjectSessionConfiguration, {
              agentDirectory: path.join(root, "agent"),
              sessionDirectory,
              resolvedSessionDirectory,
            }),
            Effect.provide(
              makeLayer(defaultApplicationState(), {
                locations: [
                  {
                    projectPath: cwd,
                    projectName: "Project",
                    workingDirectory: cwd,
                    sessionDirectory,
                    resolvedSessionDirectory,
                  },
                ],
                catalog: () => streamWorkspaceSessions(cwd, sessionDirectory),
              }),
            ),
          );
        }).pipe(
          Effect.provide(
            makeSessionArchiveStorageLive(path.join(root, "metadata"), {
              activeRoot: sessionDirectory,
              resolvedRoot: resolvedSessionDirectory,
            }),
          ),
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer))),
  );
  it.effect(
    "projects parent-only resolve and restore through both catalog lanes for the whole nested family",
    () => {
      const archived: string[] = [];
      const restored: string[] = [];
      return Effect.gen(function* () {
        const model = SessionCatalog.create({});
        const received = yield* Queue.unbounded<SessionCatalogUpdate>();
        for (const resolved of [false, true]) {
          const query = { projectPath: "/project", resolved };
          const updates = yield* projectSessionMetadata.observeCatalog(query);
          yield* updates.pipe(
            Stream.runForEach((update) =>
              Effect.sync(() => applySessionCatalogGroupUpdate(model, query, update)).pipe(
                Effect.andThen(Queue.offer(received, update)),
              ),
            ),
            Effect.forkScoped,
          );
        }
        yield* Queue.take(received);
        yield* Queue.take(received);
        const assertFamily = (resolved: boolean) => {
          for (const id of nestedFamilyIds) assert.equal(model.find(id)?.resolved, resolved, id);
          assert.equal(model.find("unrelated")?.resolved, false);
        };
        assertFamily(false);
        assert.equal(model.find("grandchild")?.familyParentSessionId, "child");
        const childUpdates = yield* Queue.unbounded<ConversationUpdate>();
        const childStream = yield* projectSessionOperations.observeConversation({
          sessionId: "grandchild",
        });
        yield* childStream.pipe(
          Stream.runForEach((update) => Queue.offer(childUpdates, update)),
          Effect.forkScoped,
        );
        const childInitial = yield* Queue.take(childUpdates);
        assert.equal(childInitial._tag, "Preview");
        assert.equal((yield* Queue.take(childUpdates))._tag, "Snapshot");
        if (childInitial._tag === "Preview")
          assert.equal(childInitial.snapshot.sessionId, "grandchild");

        yield* projectSessionLifecycle.resolve({ sessionId: "parent" });
        yield* Queue.take(received);
        yield* Queue.take(received);
        assertFamily(true);
        const childResolved = yield* Queue.take(childUpdates);
        assert.equal(childResolved._tag, "Preview");
        assert.deepEqual(archived, ["parent"]);
        for (const id of nestedFamilyIds)
          assert.equal((yield* projectSessionMetadata.inspect({ sessionId: id })).resolved, true);

        // A late child runtime notification must not reintroduce an active child.
        yield* (yield* SessionCatalogChanges).publish({
          _tag: "ProjectSessionChanged",
          sessionId: "grandchild",
          projectPath: "/project",
          workingDirectory: "/grandchild-tree",
          resolved: false,
        });
        yield* Queue.take(received);
        yield* Queue.take(received);
        assertFamily(true);

        // Notifications invalidate projections; their payload is not another
        // resolution authority, even if it describes an older root transition.
        yield* (yield* SessionCatalogChanges).publish({
          _tag: "ProjectSessionsTransitioned",
          sessions: [{ sessionId: "parent", workingDirectory: "/project" }],
          projectPath: "/project",
          resolved: false,
        });
        yield* Queue.take(received);
        yield* Queue.take(received);
        assertFamily(true);

        yield* projectSessionLifecycle.restore({ sessionId: "parent" });
        yield* Queue.take(received);
        yield* Queue.take(received);
        assertFamily(false);
        const childRestored = yield* Queue.take(childUpdates);
        assert.equal(childRestored._tag, "Preview");
        assert.equal((yield* Queue.take(childUpdates))._tag, "Snapshot");
        if (childRestored._tag === "Preview")
          assert.equal(childRestored.snapshot.sessionId, "grandchild");
        assert.deepEqual(restored, ["parent"]);
        for (const id of nestedFamilyIds)
          assert.equal((yield* projectSessionMetadata.inspect({ sessionId: id })).resolved, false);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family: nestedFamily,
            catalog: (cwd) =>
              Stream.fromIterable(
                cwd === "/project"
                  ? [
                      sessionSummary("parent"),
                      { ...sessionSummary("unrelated"), parentSessionId: "parent" },
                    ]
                  : [],
              ),
            onArchive: (id) => archived.push(id),
            onRestore: (id) => restored.push(id),
          }),
        ),
      );
    },
  );

  it.effect("rejects lifecycle actions addressed to a family child", () =>
    Effect.gen(function* () {
      for (const action of [projectSessionLifecycle.resolve, projectSessionLifecycle.restore]) {
        const failure = yield* action({ sessionId: "child" }).pipe(Effect.flip);
        assert.match(failure.message, /only session family parent parent/i);
        assert.equal(
          failure._tag,
          action === projectSessionLifecycle.resolve ? "ResolutionRejected" : "ProjectSessionError",
        );
      }
    }).pipe(Effect.provide(makeLayer(undefined, { family: nestedFamily }))),
  );

  it.effect("does not use projected pending state as a descendant Resolve gate", () =>
    Effect.gen(function* () {
      const sessions = yield* CakeSessionRuntimes;
      yield* projectSessionLifecycle.resolve({ sessionId: "parent" }).pipe(
        Effect.provideService(CakeSessionRuntimes, {
          ...sessions,
          currentStatus: () => Effect.succeed({ streaming: false, pending: true, persisted: true }),
        }),
      );
      for (const id of nestedFamilyIds)
        assert.equal((yield* projectSessionMetadata.inspect({ sessionId: id })).resolved, true);
    }).pipe(Effect.provide(makeLayer(undefined, { family: nestedFamily }))),
  );

  it.effect(
    "keeps the entire family resolved and publishes its authority even when checkout cleanup fails",
    () => {
      const changes: SessionCatalogChange[] = [];
      const cleanupAttempts: string[] = [];
      return Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const failure = yield* projectSessionLifecycle.resolve({ sessionId: "parent" }).pipe(
          Effect.provideService(ManagedWorktrees, {
            ...worktrees,
            cleanupResolved: (cwd, options) =>
              Effect.sync(() => cleanupAttempts.push(cwd)).pipe(
                Effect.andThen(
                  cwd === "/grandchild-tree"
                    ? worktrees.cleanupResolved(cwd, options)
                    : Effect.succeed(true),
                ),
              ),
          }),
          Effect.flip,
        );
        assert.deepEqual(cleanupAttempts, ["/grandchild-tree", "/child-tree"]);
        assert.ok(failure instanceof ResolutionCleanupFailed);
        assert.deepEqual(failure.resolvedSessionIds, nestedFamilyIds);
        assert.deepEqual(failure.cleanupFailures, [
          {
            workingDirectory: "/grandchild-tree",
            kind: "retryable",
            message: "Checkout cleanup failed",
          },
        ]);
        assert.match(failure.message, /Checkout cleanup failed/);
        assert.deepEqual(changes, [
          {
            _tag: "ProjectSessionsTransitioned",
            sessions: [{ sessionId: "parent", workingDirectory: "/project" }],
            projectPath: "/project",
            resolved: true,
          },
        ]);
        const model = SessionCatalog.create({});
        for (const resolved of [false, true]) {
          const query = { projectPath: "/project", resolved };
          const stream = yield* projectSessionMetadata.observeCatalog(query);
          const [initial] = yield* stream.pipe(Stream.take(1), Stream.runCollect);
          assert.ok(initial);
          applySessionCatalogGroupUpdate(model, query, initial);
        }
        for (const id of nestedFamilyIds) assert.equal(model.find(id)?.resolved, true, id);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family: nestedFamily,
            cleanupFailure: true,
            onCatalogChange: (change) => changes.push(change),
            worktreeRecords: [
              {
                projectPath: "/project",
                worktreePath: "/child-tree",
                branch: "agent/child",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01",
              },
              {
                projectPath: "/project",
                worktreePath: "/grandchild-tree",
                parentWorktreePath: "/child-tree",
                branch: "agent/grandchild",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01",
              },
            ],
            catalog: (cwd) =>
              cwd === "/grandchild-tree"
                ? Stream.make(sessionSummary("grandchild"))
                : Stream.make(sessionSummary("parent")),
          }),
        ),
      );
    },
  );

  for (const rootResolved of [false, true]) {
    it.effect(
      `derives every descendant from the root when stored namespaces disagree (root resolved: ${rootResolved})`,
      () =>
        Effect.gen(function* () {
          const model = SessionCatalog.create({});
          for (const resolved of [false, true]) {
            const query = { projectPath: "/project", resolved };
            const updates = yield* projectSessionMetadata.observeCatalog(query);
            const [initial] = yield* updates.pipe(Stream.take(1), Stream.runCollect);
            assert.ok(initial);
            applySessionCatalogGroupUpdate(model, query, initial);
          }
          for (const id of nestedFamilyIds) {
            assert.equal(model.find(id)?.resolved, rootResolved, id);
            assert.equal(
              (yield* projectSessionMetadata.inspect({ sessionId: id })).resolved,
              rootResolved,
            );
          }
          // Opening a physically active descendant of an archived root stays read-only.
          if (rootResolved) {
            const updates = yield* projectSessionOperations.observeConversation({
              sessionId: "grandchild",
            });
            const [initial] = yield* updates.pipe(Stream.take(1), Stream.runCollect);
            assert.equal(initial?._tag, "Preview");
            if (initial?._tag === "Preview") assert.equal(initial.snapshot.sessionId, "grandchild");
          }
        }).pipe(
          Effect.provide(
            makeLayer(undefined, {
              family: nestedFamily,
              initialResolvedSessionIds: rootResolved ? ["parent"] : ["child", "grandchild"],
              catalog: () => Stream.make(sessionSummary("parent")),
              resolvedProjectEntries: (rootResolved ? ["parent"] : ["child", "grandchild"]).map(
                (sessionId) => ({ sessionId, modifiedAt: "2026-01-02T00:00:00.000Z" }),
              ),
            }),
          ),
        ),
    );
  }

  it.effect("assigns ordered labels to active sessions", () =>
    Effect.gen(function* () {
      const labelId = "b925b5dd-9661-4f1a-9f40-406be3c96c27";
      const workflow = yield* projectSessionLifecycle.setWorkflowSessionLabels({
        projectPath: "/project",
        sessionId: "session-1",
        workingDirectory: "/project",
        labelIds: [labelId],
      });
      assert.deepEqual(workflow.assignments, [{ sessionId: "session-1", labelIds: [labelId] }]);
    }).pipe(
      Effect.provide(
        makeLayer({
          ...defaultApplicationState(),
          projects: [
            {
              path: "/project",
              name: "Project",
              addedAt: "2026-01-01T00:00:00.000Z",
              lastOpenedAt: "2026-01-01T00:00:00.000Z",
              workflow: {
                labels: [
                  {
                    id: "b925b5dd-9661-4f1a-9f40-406be3c96c27",
                    name: "Review",
                    color: "violet",
                  },
                ],
                assignments: [],
                sessionDetails: [],
              },
            },
          ],
        }),
      ),
    ),
  );

  it.effect("rejects label changes for resolved sessions", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        projectSessionLifecycle.setWorkflowSessionLabels({
          projectPath: "/project",
          sessionId: "session-1",
          workingDirectory: "/project",
          labelIds: [],
        }),
      );
      assert.equal(failure.message, "Only active sessions can have their labels changed");
    }).pipe(Effect.provide(makeLayer(undefined, { resolvedOnDisk: true }))),
  );

  it.effect("rejects unknown labels and Draft label changes through the domain", () =>
    Effect.gen(function* () {
      const missingLabel = yield* Effect.flip(
        projectSessionLifecycle.setWorkflowSessionLabels({
          projectPath: "/project",
          sessionId: "session-1",
          workingDirectory: "/project",
          labelIds: ["b925b5dd-9661-4f1a-9f40-406be3c96c27"],
        }),
      );
      assert.equal(missingLabel.message, "A selected label no longer exists");
      const draftLabels = yield* Effect.flip(
        projectSessionLifecycle.setWorkflowSessionLabels({
          projectPath: "/project",
          sessionId: "session-1",
          workingDirectory: "/project",
          labelIds: [],
        }),
      );
      assert.equal(draftLabels.message, "Only active sessions can have their labels changed");
      const directResolution = yield* Effect.flip(
        projectSessionLifecycle.resolve({ sessionId: "session-1", workingDirectory: "/project" }),
      );
      assert.equal(directResolution.message, "Activate a Draft before resolving it");
    }).pipe(Effect.provide(makeLayer(undefined, { sessionExists: false }))),
  );

  it.effect(
    "UI resolve completes linked to-dos and parks passive context without waking work; restore reopens automatic completion",
    () => {
      const transitions: string[] = [];
      return Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        const noticeId = "49300a23-59d8-4dd5-b680-0e8694240a79";
        yield* storage.recordBoardDelivery({
          boardId: "family-board",
          sequences: [1],
          through: 1,
          recipientSessionId: "session-1",
          turnId: noticeId,
          status: "deferred",
        });
        yield* storage.deferPassiveNotice({
          id: noticeId,
          recipientSessionId: "session-1",
          text: "Optional review.",
          crossSession: {
            version: 1,
            messageId: noticeId,
            threadId: noticeId,
            sequence: 1,
            expectsResponse: false,
            resultDelivery: "ignore",
            sender: { sessionId: "session-2", title: "Review", kind: "project-session" },
          },
        });
        const item = yield* projectTodos.create("/project", {
          title: "Review report",
          description: "Review report.",
          status: "Awaiting review",
          associations: [{ kind: "session", sessionId: "session-1", title: "Session one" }],
        });
        yield* projectSessionHandlers["projectSessions.resolve"]({
          sessionId: "session-1",
          userInitiated: true,
        });
        let current = yield* projectTodos.list("/project");
        assert.equal(current.items[0]?.state, "done");
        assert.equal(current.items.filter((item) => item.state === "open").length, 0);
        assert.deepEqual(
          current.pending.map((change) => change._tag),
          ["SessionState", "ItemState"],
        );
        assert.ok(current.pending[0]?._tag === "SessionState" && current.pending[0].resolved);
        const receipt = current.sequence;
        yield* projectSessionUserLifecycle.setResolved({ sessionId: "session-1" }, true);
        assert.equal((yield* projectTodos.list("/project")).sequence, receipt);
        assert.equal((yield* projectTodos.read("/project", item.id)).revision, 1);
        yield* projectSessionUserLifecycle.setResolved({ sessionId: "session-1" }, false);
        current = yield* projectTodos.list("/project");
        assert.equal(current.items[0]?.state, "open");
        assert.ok(
          current.pending.some(
            (change) =>
              change._tag === "SessionState" &&
              change.sessionId === "session-1" &&
              !change.resolved,
          ),
        );
        assert.deepEqual(transitions, ["resolve:session-1", "restore:session-1"]);
        const state = yield* storage.state();
        assert.equal(state.boardDeliveries?.[0]?.status, "retired");
        assert.deepEqual(state.passiveNotices, []);
        assert.equal(state.retainedResolution?.passiveNotices[0]?.text, "Optional review.");
        assert.notEqual(state.retainedResolution?.passiveNotices[0]?.delivered, true);
      }).pipe(
        Effect.provide(
          Layer.merge(
            makeLayer(undefined, {
              onArchive: (id) => transitions.push(`resolve:${id}`),
              onRestore: (id) => transitions.push(`restore:${id}`),
              onCreateRuntime: () =>
                assert.fail("Resolution must not start or wake an agent for acknowledgment"),
            }),
            familyStorageHarness().layer,
          ),
        ),
      );
    },
  );

  it.effect(
    "sessions.resolve native RPC completes multiple linked sessions only when all resolve; sources do not veto",
    () =>
      Effect.gen(function* () {
        const associations = [
          { kind: "session" as const, sessionId: "session-1", title: "First implementation" },
          { kind: "session" as const, sessionId: "session-2", title: "Second implementation" },
        ];
        const item = yield* projectTodos.create("/project", {
          title: "Combined implementation",
          description: "Combined implementation.",
          status: "In progress",
          associations,
        });
        // Historical duplicate owners must still close safely on native resolution.
        const mixed = yield* seedHistoricalTodo("/project", {
          title: "Discuss report",
          description: "Discuss report.",
          status: "Awaiting review",
          associations: [
            ...associations,
            {
              kind: "source",
              ref: "cake://session/session-1?message=report",
              title: "Investigator report",
            },
          ],
        });
        yield* projectSessionHandlers["projectSessions.resolve"]({
          sessionId: "session-1",
          userInitiated: false,
        });
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "open");
        yield* projectSessionHandlers["projectSessions.resolve"]({
          sessionId: "session-2",
          userInitiated: false,
        });
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "done");
        assert.equal((yield* projectTodos.read("/project", mixed.id)).state, "done");
        assert.equal(
          (yield* projectTodos.list("/project")).items.filter((item) => item.state === "open")
            .length,
          0,
        );
        yield* projectSessionLifecycle.restore({ sessionId: "session-1" });
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "open");
        assert.equal((yield* projectTodos.read("/project", mixed.id)).state, "open");
      }).pipe(Effect.provide(makeLayer())),
  );

  it.effect.each(
    ["/project", CAKE_CHAT_TODO_SCOPE].flatMap((scope) =>
      [undefined, "Review still pending"].map((remainingWork) => ({ scope, remainingWork })),
    ),
  )(
    "human Done in $scope commits real session resolution before completion and retries are idempotent (remainingWork=$remainingWork)",
    ({ scope, remainingWork }) => {
      const archived: string[] = [];
      let resolved = false;
      let retired = 0;
      return Effect.gen(function* () {
        const item = yield* projectTodos.create(scope, {
          title: "Review implementation",
          description: "Review implementation.",
          ...(remainingWork ? { remainingWork } : null),
          associations: [{ kind: "session", sessionId: "session-1", title: "Implementation" }],
        });
        const request = {
          scope,
          mutation: {
            _tag: "SetState" as const,
            id: item.id,
            expectedRevision: 0,
            state: "done" as const,
          },
        };
        yield* projectTodoHandlers["projectTodos.mutateUser"](request);
        assert.equal(
          yield* (yield* SessionArchiveStorage).locate("session-1", {
            cwd: "/tree",
            activeRoot: "/sessions",
            resolvedRoot: "/resolved-sessions",
          }),
          "resolved",
        );
        const done = yield* projectTodos.read(scope, item.id);
        assert.equal(done.state, "done");
        assert.equal(done.remainingWork, undefined);
        assert.equal(done.completion?.by, "user");
        assert.equal(done.revision, 1);
        yield* projectTodoHandlers["projectTodos.mutateUser"](request);
        assert.equal((yield* projectTodos.read(scope, item.id)).revision, done.revision);
        assert.deepEqual(archived, ["session-1"]);
        assert.equal(retired, 1);
        // A retry of an already-done item must not undo a later explicit session restore.
        yield* projectSessionLifecycle.restore({ sessionId: "session-1" });
        yield* projectTodoHandlers["projectTodos.mutateUser"](request);
        assert.deepEqual(archived, ["session-1"]);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            onArchive: (id) => {
              archived.push(id);
              resolved = true;
            },
            onRestore: () => {
              resolved = false;
            },
            locate: (_id, location) =>
              Effect.succeed(
                location.cwd === "/tree"
                  ? resolved
                    ? ("resolved" as const)
                    : ("active" as const)
                  : undefined,
              ),
            onCreateRuntime: () => assert.fail("Done must not start an agent"),
            onDeleteArchive: () => assert.fail("Done must not delete sessions"),
            onCleanupResolved: () => retired++,
            sessionIds: (cwd) => (cwd === "/tree" ? Stream.make("session-1") : Stream.empty),
            locations: [
              {
                projectPath: "/project",
                projectName: "Project",
                workingDirectory: "/tree",
                sessionDirectory: "/sessions",
                resolvedSessionDirectory: "/resolved-sessions",
              },
            ],
            worktreeRecords: [
              {
                projectPath: "/project",
                worktreePath: "/tree",
                branch: "agent/test",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          }),
        ),
      );
    },
  );

  it.effect("human Done completes although Cake keeps the worktree of its session", () => {
    let resolved = false;
    return Effect.gen(function* () {
      const item = yield* projectTodos.create("/project", {
        title: "Reviewed",
        description: "Reviewed.",
        associations: [{ kind: "session", sessionId: "session-1", title: "Work" }],
      });
      yield* projectTodoHandlers["projectTodos.mutateUser"]({
        scope: "/project",
        mutation: { _tag: "SetState", id: item.id, expectedRevision: 0, state: "done" },
      });
      assert.equal(resolved, true);
      assert.equal((yield* projectTodos.read("/project", item.id)).state, "done");
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          cleanupFailure: true,
          onArchive: () => {
            resolved = true;
          },
          locate: (_id, location) =>
            Effect.succeed(location.cwd !== "/tree" ? undefined : resolved ? "resolved" : "active"),
          sessionIds: (cwd) => (cwd === "/tree" ? Stream.make("session-1") : Stream.empty),
          locations: [
            {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: "/tree",
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
            },
          ],
          worktreeRecords: [
            {
              projectPath: "/project",
              worktreePath: "/tree",
              branch: "agent/test",
              baseBranch: "main",
              state: "active",
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      ),
    );
  });

  it.effect("human Done on unlinked or already-resolved work remains idempotent", () =>
    Effect.gen(function* () {
      for (const associations of [
        [],
        [{ kind: "session" as const, sessionId: "session-1", title: "Resolved" }],
      ]) {
        const item = yield* projectTodos.create("/project", {
          title: "Reviewed",
          description: "Reviewed.",
          associations,
        });
        const request = {
          scope: "/project",
          mutation: {
            _tag: "SetState" as const,
            id: item.id,
            expectedRevision: 0,
            state: "done" as const,
          },
        };
        yield* projectTodoHandlers["projectTodos.mutateUser"](request);
        yield* projectTodoHandlers["projectTodos.mutateUser"](request);
        const done = yield* projectTodos.read("/project", item.id);
        assert.equal(done.state, "done");
        assert.equal(done.revision, 1);
      }
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          onArchive: () => assert.fail("Already resolved links must be skipped"),
        }),
      ),
    ),
  );

  it.effect("human Done exposes active work and leaves linked work open", () =>
    Effect.gen(function* () {
      const item = yield* projectTodos.create("/project", {
        title: "Blocked",
        description: "Blocked.",
        associations: [{ kind: "session", sessionId: "session-1", title: "Busy" }],
      });
      const sessions = yield* CakeSessionRuntimes;
      const failure = yield* projectTodoHandlers["projectTodos.mutateUser"]({
        scope: "/project",
        mutation: { _tag: "SetState", id: item.id, expectedRevision: 0, state: "done" },
      }).pipe(
        Effect.provideService(CakeSessionRuntimes, {
          ...sessions,
          prepareResolution: () =>
            Effect.fail(
              new SessionRuntimeError({
                operation: "prepareResolution",
                reason: "resolution-blocked",
                message: "Work is still active",
              }),
            ),
        }),
        Effect.flip,
      );
      assert.match(failure.message, /active/);
      assert.equal((yield* projectTodos.read("/project", item.id)).state, "open");
      assert.equal(
        (yield* projectSessionMetadata.lookup({ sessionId: "session-1" })).resolved,
        false,
      );
    }).pipe(
      Effect.provide(
        makeLayer(undefined, { onArchive: () => assert.fail("Blocked work must not resolve") }),
      ),
    ),
  );

  it.effect(
    "human Done retains honest partial resolution across multiple links and retry completes the remainder",
    () => {
      const archived: string[] = [];
      return Effect.gen(function* () {
        const item = yield* projectTodos.create("/project", {
          title: "Combined",
          description: "Combined.",
          associations: [
            { kind: "session", sessionId: "session-1", title: "First" },
            { kind: "session", sessionId: "session-2", title: "Second" },
            { kind: "source", ref: "https://example.com/findings", title: "Context only" },
          ],
        });
        const sessions = yield* CakeSessionRuntimes;
        const request = {
          scope: "/project",
          mutation: {
            _tag: "SetState" as const,
            id: item.id,
            expectedRevision: 0,
            state: "done" as const,
          },
        };
        const failure = yield* projectTodoHandlers["projectTodos.mutateUser"](request).pipe(
          Effect.provideService(CakeSessionRuntimes, {
            ...sessions,
            prepareResolution: (targets) =>
              targets.some((target) => target.sessionId === "session-2")
                ? Effect.fail(
                    new SessionRuntimeError({
                      operation: "prepareResolution",
                      reason: "resolution-blocked",
                      message: "Work is still active",
                    }),
                  )
                : sessions.prepareResolution(targets),
          }),
          Effect.flip,
        );
        assert.match(failure.message, /active/);
        assert.deepEqual(archived, ["session-1"]);
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "open");
        yield* projectTodoHandlers["projectTodos.mutateUser"](request);
        assert.deepEqual(archived, ["session-1", "session-2"]);
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "done");
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            sessionIds: () => Stream.make("session-1", "session-2"),
            onArchive: (id) => archived.push(id),
          }),
        ),
      );
    },
  );

  it.effect(
    "human Done exposes archive failures, unknown links and stale revisions without false completion",
    () =>
      Effect.gen(function* () {
        for (const sessionId of ["session-1", "unknown-session"]) {
          const item = yield* projectTodos.create("/project", {
            title: "Blocked",
            description: "Blocked.",
            associations: [{ kind: "session", sessionId, title: "Work" }],
          });
          const failure = yield* projectTodoHandlers["projectTodos.mutateUser"]({
            scope: "/project",
            mutation: { _tag: "SetState", id: item.id, expectedRevision: 0, state: "done" },
          }).pipe(Effect.flip);
          assert.match(failure.message, /Cannot archive|Unknown or ambiguous/);
          assert.equal((yield* projectTodos.read("/project", item.id)).state, "open");
          yield* projectTodos.update("/project", {
            id: item.id,
            expectedRevision: 0,
            title: "Edited",
          });
          const stale = yield* projectTodoHandlers["projectTodos.mutateUser"]({
            scope: "/project",
            mutation: { _tag: "SetState", id: item.id, expectedRevision: 0, state: "done" },
          }).pipe(Effect.flip);
          assert.match(stale.message, /current revision 1/);
        }
      }).pipe(Effect.provide(makeLayer(undefined, { archiveErrorSessionId: "session-1" }))),
  );

  it.effect("attention dismissal and snooze are not Done and never resolve linked sessions", () =>
    Effect.gen(function* () {
      const item = yield* projectTodos.create("/project", {
        title: "Review",
        description: "Review.",
        needsAttention: true,
        attentionReason: "Please review",
        associations: [{ kind: "session", sessionId: "session-1", title: "Work" }],
      });
      yield* projectTodoHandlers["projectTodos.mutateUser"]({
        scope: "/project",
        mutation: { _tag: "SetAttention", id: item.id, expectedRevision: 0, needsAttention: false },
      });
      yield* projectTodoHandlers["projectTodos.mutateUser"]({
        scope: "/project",
        mutation: {
          _tag: "Snooze",
          id: item.id,
          expectedRevision: 1,
          until: "2099-01-01T00:00:00.000Z",
        },
      });
      assert.equal((yield* projectTodos.read("/project", item.id)).state, "open");
      assert.equal(
        (yield* projectSessionMetadata.lookup({ sessionId: "session-1" })).resolved,
        false,
      );
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          onArchive: () => assert.fail("Dismissal must not resolve sessions"),
        }),
      ),
    ),
  );

  it.effect(
    "human Done resolves a family root once for linked parent and child work; restore preserves Done",
    () => {
      const family = {
        familyId: "linked-family",
        parentSessionId: "parent-1",
        projectPath: "/project",
        workingDirectory: "/project",
        createdAt: "2026-01-01T00:00:00.000Z",
        children: [
          { sessionId: "session-1", requestId: "child-1", createdAt: "2026-01-01T00:00:00.000Z" },
        ],
      };
      const archived: string[] = [];
      return Effect.gen(function* () {
        const item = yield* projectTodos.create("/project", {
          title: "Family implementation",
          description: "Family implementation.",
          status: "Report available; still open",
          associations: [
            { kind: "session", sessionId: "parent-1", title: "Parent" },
            { kind: "session", sessionId: "session-1", title: "Child implementation" },
          ],
        });
        const sessions = yield* CakeSessionRuntimes;
        const blocked = yield* projectTodoHandlers["projectTodos.mutateUser"]({
          scope: "/project",
          mutation: { _tag: "SetState", id: item.id, expectedRevision: 0, state: "done" },
        }).pipe(
          Effect.provideService(CakeSessionRuntimes, {
            ...sessions,
            prepareResolution: (targets) =>
              targets.some((target) => target.sessionId === "session-1")
                ? Effect.fail(
                    new SessionRuntimeError({
                      operation: "prepareResolution",
                      reason: "resolution-blocked",
                      message: "Child work is active",
                    }),
                  )
                : sessions.prepareResolution(targets),
          }),
          Effect.flip,
        );
        assert.match(blocked.message, /active/);
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "open");
        assert.deepEqual(archived, []);
        yield* projectTodoHandlers["projectTodos.mutateUser"]({
          scope: "/project",
          mutation: { _tag: "SetState", id: item.id, expectedRevision: 0, state: "done" },
        });
        assert.deepEqual(archived, ["parent-1"]);
        assert.equal(
          (yield* projectSessionMetadata.lookup({ sessionId: "parent-1" })).resolved,
          true,
        );
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "done");
        yield* projectSessionLifecycle.restore({ sessionId: "parent-1" });
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "done");
      }).pipe(
        Effect.provide(makeLayer(undefined, { family, onArchive: (id) => archived.push(id) })),
      );
    },
  );

  it.effect(
    "canonicalizes launched session suffixes and keeps optional useful non-session links",
    () => {
      const sessionId = "86778ccd-a805-4ff4-8767-93b5a558842c";
      return Effect.gen(function* () {
        const item = yield* projectTodoAssociations.create("/project", {
          title: "Startup",
          description: "Find the startup bottleneck.",
          associations: [
            { kind: "session", sessionId: "a558842c", title: "Implementation" },
            { kind: "source", ref: "cake://artifact/startup@r2", title: "Design" },
            { kind: "source", ref: "https://example.com/report", title: "Reference" },
            { kind: "source", ref: "docs/startup.md#L2", title: "Notes" },
          ],
        });
        assert.equal(
          item.associations[0]?.kind === "session" && item.associations[0].sessionId,
          sessionId,
        );
        assert.equal(item.associations.length, 4);
      }).pipe(Effect.provide(makeLayer(undefined, { sessionIds: () => Stream.make(sessionId) })));
    },
  );

  it.effect(
    "late creation/association to distinct resolved sessions persists done immediately and returns the current revision",
    () => {
      const sessionId = "86778ccd-a805-4ff4-8767-93b5a558842c";
      const otherSessionId = "86778ccd-a805-4ff4-8767-93b5a558843d";
      return Effect.gen(function* () {
        const created = yield* projectTodoAssociations.create("/project", {
          title: "Already implemented",
          description: "Track the implementation.",
          associations: [{ kind: "session", sessionId: "a558842c", title: "Work" }],
        });
        assert.equal(created.state, "done");
        assert.equal(
          created.associations[0]?.kind === "session" && created.associations[0].sessionId,
          sessionId,
        );
        const unlinked = yield* projectTodos.create("/project", {
          title: "Discussion",
          description: "Discuss the design.",
        });
        const updated = yield* projectTodoAssociations.update("/project", {
          id: unlinked.id,
          expectedRevision: 0,
          associations: [{ kind: "session", sessionId: otherSessionId, title: "Work" }],
        });
        assert.equal(updated.state, "done");
        assert.equal(updated.revision, 1);
        assert.equal(
          (yield* projectTodos.list("/project")).items.filter((item) => item.state === "open")
            .length,
          0,
        );
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            initialResolvedSessionIds: [sessionId, otherSessionId],
            sessionIds: () => Stream.make(sessionId, otherSessionId),
          }),
        ),
      );
    },
  );

  it.effect(
    "session resolution completes linked items before checkout cleanup errors, without a runtime",
    () =>
      Effect.gen(function* () {
        const item = yield* projectTodos.create("/project", {
          title: "Implementation",
          description: "Finish implementation.",
          associations: [{ kind: "session", sessionId: "session-1", title: "Work" }],
        });
        const result = yield* projectSessionHandlers["projectSessions.resolve"]({
          sessionId: "session-1",
          workingDirectory: "/tree",
          userInitiated: false,
        }).pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        assert.equal((yield* projectTodos.read("/project", item.id)).state, "done");
        yield* projectTodoAssociations.list("/project", {});
        assert.equal((yield* projectTodos.read("/project", item.id)).revision, 1);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            cleanupFailure: true,
            sessionIds: () => Stream.make("session-1"),
            worktreeRecords: [
              {
                projectPath: "/project",
                worktreePath: "/tree",
                branch: "agent/work",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01",
              },
            ],
            locations: [
              {
                projectPath: "/project",
                projectName: "Project",
                workingDirectory: "/tree",
                sessionDirectory: "/sessions",
                resolvedSessionDirectory: "/resolved-sessions",
              },
            ],
            onCreateRuntime: () => {
              throw new Error("Must not acquire a runtime");
            },
          }),
        ),
      ),
  );

  it.effect("rejects session and source associations belonging to another project", () =>
    Effect.gen(function* () {
      for (const association of [
        { kind: "session" as const, sessionId: "session-1", title: "Other project session" },
        {
          kind: "source" as const,
          ref: "cake://session/session-1?message=report",
          title: "Other project report",
        },
      ]) {
        const failure = yield* projectTodoAssociations
          .create("/other", {
            title: "Wrong project",
            description: "Wrong project.",
            status: "",
            associations: [association],
          })
          .pipe(Effect.flip);
        assert.match(failure.message, /must belong to this Project Chat.s project/);
      }
      assert.deepEqual((yield* projectTodos.list("/project")).items, []);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("blocked user resolution leaves no Project Chat lifecycle delta", () =>
    Effect.gen(function* () {
      const failure = yield* projectSessionUserLifecycle
        .setResolved({ sessionId: "session-1" }, true)
        .pipe(Effect.result);
      assert.equal(failure._tag, "Failure");
      assert.deepEqual((yield* projectTodos.list("/project")).pending, []);
    }).pipe(Effect.provide(makeLayer(undefined, { archiveErrorSessionId: "session-1" }))),
  );

  it.effect("rejects child lifecycle requests instead of routing them to the parent", () => {
    const transitions: string[] = [];
    const family = {
      familyId: "family-1",
      parentSessionId: "parent-1",
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          sessionId: "session-1",
          requestId: "request-1",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    return Effect.gen(function* () {
      const failure = yield* projectSessionLifecycle
        .resolve({ sessionId: "session-1", workingDirectory: "/project" })
        .pipe(Effect.flip);
      assert.match(failure.message, /only session family parent parent-1/i);
      assert.deepEqual(transitions, []);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          family,
          onArchive: (sessionId) => transitions.push(`resolve:${sessionId}`),
          onRestore: (sessionId) => transitions.push(`restore:${sessionId}`),
        }),
      ),
    );
  });

  it.effect("loads resolved metadata without consulting Pi or project environments", () => {
    let piCatalogs = 0;
    let locations = 0;
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: true,
      });
      const first = yield* updates.pipe(Stream.take(1), Stream.runCollect);
      assert.equal(first[0]?._tag, "Snapshot");
      assert.equal(piCatalogs, 0);
      assert.equal(locations, 0);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          onCatalog: () => piCatalogs++,
          onLocations: () => locations++,
        }),
      ),
    );
  });

  it.effect("familyCatalogReadsSharedMetadataOnce", () => {
    let locationReads = 0;
    let familyReads = 0;
    const families = ["one", "two"].map((suffix) => ({
      familyId: `family-${suffix}`,
      parentSessionId: `parent-${suffix}`,
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          sessionId: `child-${suffix}`,
          parentSessionId: `parent-${suffix}`,
          requestId: `request-${suffix}`,
          workingDirectory: "/project",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }));
    return Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      const observe = projectSessionMetadata
        .observeCatalog({
          projectPath: "/project",
          resolved: false,
        })
        .pipe(Effect.flatMap((updates) => updates.pipe(Stream.take(1), Stream.runCollect)));
      const first = yield* observe.pipe(
        Effect.provideService(SessionFamilyStorage, {
          ...storage,
          state: () =>
            Effect.sync(() => {
              familyReads++;
              return { families, turns: [], spawnedSessions: [] };
            }),
          list: () => Effect.die("Catalog must use the shared family snapshot"),
          familyForMember: () => Effect.die("Known family roots need no rediscovery"),
        }),
      );
      assert.equal(first[0]?._tag, "Snapshot");
      if (first[0]?._tag !== "Snapshot") return;
      assert.deepEqual(
        first[0].sessions.map((item) => item.sessionId),
        ["parent-one", "child-one", "parent-two", "child-two"],
      );
      assert.equal(first[0].sessions[1]?.familyParentSessionId, "parent-one");
      assert.equal(first[0].sessions[1]?.familyDepth, 1);
      assert.equal(familyReads, 1);
      assert.equal(locationReads, 1);
      // A later request must reload authoritative state, not reuse a global cache.
      yield* observe.pipe(
        Effect.provideService(SessionFamilyStorage, {
          ...storage,
          state: () =>
            Effect.sync(() => {
              familyReads++;
              return { families: [], turns: [], spawnedSessions: [] };
            }),
        }),
      );
      assert.equal(familyReads, 2);
      assert.equal(locationReads, 2);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          catalog: () => Stream.empty,
          onLocations: () => locationReads++,
        }),
      ),
    );
  });

  it.effect("bounds family member reads while preserving batches across an event burst", () =>
    Effect.gen(function* () {
      const ids = Array.from({ length: 17 }, (_, index) => `member-${index}`);
      const started = yield* Queue.unbounded<{ id: string; release: Deferred.Deferred<void> }>();
      const received = yield* Queue.unbounded<SessionCatalogUpdate>();
      let active = 0;
      let peak = 0;
      let reads = 0;
      const completed: string[] = [];
      const layer = makeLayer(undefined, {
        family: {
          familyId: "family",
          parentSessionId: "member-0",
          projectPath: "/project",
          workingDirectory: "/project",
          createdAt: "2026-01-01",
          children: ids.slice(1).map((sessionId) => ({
            sessionId,
            requestId: sessionId,
            workingDirectory: `/tree/${sessionId}`,
            createdAt: "2026-01-01",
          })),
        },
        catalog: () => Stream.empty,
        catalogEntry: (query, id) =>
          Effect.gen(function* () {
            assert.equal(query.workingDirectory, id === "member-0" ? "/project" : `/tree/${id}`);
            const release = yield* Deferred.make<void>();
            active++;
            reads++;
            peak = Math.max(peak, active);
            yield* Queue.offer(started, { id, release });
            yield* Deferred.await(release).pipe(Effect.ensuring(Effect.sync(() => active--)));
            completed.push(id);
            // A missing transcript must not leave a hole or scramble later rows.
            return id === "member-6"
              ? undefined
              : {
                  id,
                  title: `Title ${id}`,
                  created: "2026-01-01",
                  modified: "2026-01-02",
                  messageCount: 0,
                  resolved: false,
                };
          }),
      });
      yield* Effect.gen(function* () {
        const catalogs = yield* SessionCatalogChanges;
        const updates = yield* projectSessionMetadata.observeCatalog({
          projectPath: "/project",
          resolved: false,
        });
        const fiber = yield* updates.pipe(
          Stream.take(4),
          Stream.runForEach((update) => Queue.offer(received, update)),
          Effect.forkChild,
        );
        const firstWave = yield* Effect.forEach(Array.from({ length: 8 }), () =>
          Queue.take(started),
        );
        // Queue a burst behind the initial read. Catalog events must stay serial,
        // even though the independent members within each batch run concurrently.
        for (const change of [
          { _tag: "ProjectSessionChanged", sessionId: "member-1", workingDirectory: "/project" },
          {
            _tag: "ProjectSessionStatusChanged",
            sessionId: "member-2",
            workingDirectory: "/project",
            unread: false,
          },
          {
            _tag: "ProjectSessionsTransitioned",
            sessions: [{ sessionId: "member-0", workingDirectory: "/project" }],
          },
        ] as const) {
          yield* catalogs.publish({
            ...change,
            projectPath: "/project",
            resolved: false,
          });
        }
        for (let batch = 0; batch < 4; batch++) {
          for (const [waveIndex, size] of [8, 8, 1].entries()) {
            const wave =
              batch === 0 && waveIndex === 0
                ? firstWave
                : yield* Effect.forEach(Array.from({ length: size }), () => Queue.take(started));
            assert.equal(active, size);
            assert.equal(reads, batch * 17 + (completed.length % 17) + size);
            for (const { release } of wave.reverse()) yield* Deferred.succeed(release, undefined);
          }
          const update = yield* Queue.take(received);
          assert.equal(update.revision, batch + 1);
          const rows =
            update._tag === "Snapshot"
              ? update.sessions
              : update.event._tag === "UpsertedBatch"
                ? update.event.sessions
                : [];
          assert.deepEqual(
            rows.map((row) => row.sessionId),
            ids.filter((id) => id !== "member-6"),
          );
          assert.equal(rows[1]?.familyParentSessionId, "member-0");
          assert.equal(rows[1]?.workingDirectory, "/tree/member-1");
          assert.equal(rows[1]?.title, "Title member-1");
        }
        yield* Fiber.join(fiber);
        assert.equal(peak, 8);
        assert.equal(active, 0);
        assert.equal(reads, 68);
        assert.notDeepEqual(completed.slice(0, 17), ids);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("cancels in-flight family reads without retaining work in a later observer", () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<string>();
      let active = 0;
      let reads = 0;
      let block = true;
      yield* Effect.gen(function* () {
        const observe = projectSessionMetadata.observeCatalog({
          projectPath: "/project",
          resolved: false,
        });
        const first = yield* observe.pipe(
          Effect.flatMap((updates) => Stream.runDrain(updates)),
          Effect.forkChild,
        );
        yield* Queue.take(started);
        yield* Queue.take(started);
        assert.equal(active, 2);
        yield* Fiber.interrupt(first);
        assert.equal(active, 0);
        assert.equal(reads, 2);
        block = false;
        const snapshot = (yield* (yield* observe).pipe(Stream.take(1), Stream.runCollect))[0];
        assert.equal(snapshot?._tag, "Snapshot");
        assert.deepEqual(
          snapshot?._tag === "Snapshot" && snapshot.sessions.map((row) => row.sessionId),
          ["parent", "child"],
        );
        assert.equal(reads, 4);
        assert.equal(active, 0);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family: {
              familyId: "family",
              parentSessionId: "parent",
              projectPath: "/project",
              workingDirectory: "/project",
              createdAt: "2026-01-01",
              children: [{ sessionId: "child", requestId: "request", createdAt: "2026-01-01" }],
            },
            catalog: () => Stream.empty,
            catalogEntry: (_query, id) =>
              Effect.gen(function* () {
                active++;
                reads++;
                yield* Queue.offer(started, id);
                yield* (block ? Effect.never : Effect.void).pipe(
                  Effect.ensuring(Effect.sync(() => active--)),
                );
                return {
                  id,
                  title: id,
                  created: "2026-01-01",
                  modified: "2026-01-02",
                  messageCount: 0,
                  resolved: false,
                };
              }),
          }),
        ),
      );
    }),
  );

  it.effect("refreshes family membership and lifecycle independently for each observer", () => {
    const child = (id: string) => ({
      sessionId: id,
      parentSessionId: "parent",
      requestId: id,
      workingDirectory: "/project",
      createdAt: "2026-01-01",
    });
    let family = {
      familyId: "family",
      parentSessionId: "parent",
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01",
      children: [child("child")],
    };
    let resolved = false;
    let title = "Initial";
    let reads = 0;
    return Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      yield* Effect.gen(function* () {
        const catalogs = yield* SessionCatalogChanges;
        const active = yield* Queue.unbounded<SessionCatalogUpdate>();
        const archived = yield* Queue.unbounded<SessionCatalogUpdate>();
        const open = Effect.fn("test.openFamilyCatalog")(function* (
          resolved: boolean,
          received: Queue.Queue<SessionCatalogUpdate>,
        ) {
          return yield* (yield* projectSessionMetadata.observeCatalog({
            projectPath: "/project",
            resolved,
          })).pipe(
            Stream.runForEach((update) => Queue.offer(received, update)),
            Effect.forkChild,
          );
        });
        const activeFiber = yield* open(false, active);
        const resolvedFiber = yield* open(true, archived);
        const initial = yield* Queue.take(active);
        assert.deepEqual(
          initial._tag === "Snapshot" && initial.sessions.map((row) => row.sessionId),
          ["parent", "child"],
        );
        const empty = yield* Queue.take(archived);
        assert.deepEqual(empty._tag === "Snapshot" && empty.sessions, []);
        assert.equal(reads, 2);
        const change = { projectPath: "/project", workingDirectory: "/project", resolved: false };
        yield* catalogs.publish({
          _tag: "ProjectSessionChanged",
          ...change,
          projectPath: "/other",
          sessionId: "parent",
        });
        title = "Renamed";
        yield* catalogs.publish({
          _tag: "ProjectSessionTitleChanged",
          projectPath: "/project",
          sessionId: "child",
          title,
        });
        const renamed = yield* Queue.take(active);
        assert.deepEqual(renamed._tag === "Event" && renamed.event, {
          _tag: "TitleChanged",
          sessionId: "child",
          title,
        });
        assert.equal(reads, 2, "title and foreign-project events must not rescan the family");

        const expectBatch = Effect.fn("test.expectFamilyBatch")(function* (
          queue: Queue.Queue<SessionCatalogUpdate>,
          ids: string[],
          removed = false,
        ) {
          const update = yield* Queue.take(queue);
          if (queue === archived) {
            assert.ok(update._tag === "Snapshot");
            assert.equal(update.hasMore, false);
            assert.deepEqual(
              update.sessions.map((row) => row.sessionId),
              removed ? [] : ids,
            );
            assert.ok(
              update.sessions.every((row) => row.title === title && row.resolved === resolved),
            );
            return;
          }
          assert.equal(update._tag, "Event");
          if (update._tag !== "Event") return;
          if (removed) assert.deepEqual(update.event, { _tag: "RemovedBatch", sessionIds: ids });
          else {
            assert.equal(update.event._tag, "UpsertedBatch");
            if (update.event._tag !== "UpsertedBatch") return;
            assert.deepEqual(
              update.event.sessions.map((row) => row.sessionId),
              ids,
            );
            assert.ok(
              update.event.sessions.every(
                (row) => row.title === title && row.resolved === resolved,
              ),
            );
          }
        });
        family = { ...family, children: [...family.children, child("added")] };
        yield* catalogs.publish({ _tag: "ProjectSessionChanged", ...change, sessionId: "added" });
        yield* expectBatch(active, ["parent", "child", "added"]);
        assert.equal(
          yield* Queue.size(archived),
          0,
          "active membership edits do not rebuild the resolved page",
        );
        family = {
          ...family,
          children: family.children.filter((member) => member.sessionId !== "child"),
        };
        yield* catalogs.publish({
          _tag: "ProjectSessionRemoved",
          sessionId: "child",
          projectPath: "/project",
        });
        for (const queue of [active, archived]) {
          const removed = yield* Queue.take(queue);
          if (queue === archived) {
            assert.ok(removed._tag === "Snapshot");
            assert.deepEqual(removed.sessions, []);
            assert.equal(removed.hasMore, false);
          } else {
            assert.deepEqual(removed._tag === "Event" && removed.event, {
              _tag: "Removed",
              sessionId: "child",
            });
          }
        }
        yield* catalogs.publish({ _tag: "ProjectSessionChanged", ...change, sessionId: "parent" });
        yield* expectBatch(active, ["parent", "added"]);
        assert.equal(
          yield* Queue.size(archived),
          0,
          "active edits do not rebuild the resolved page",
        );

        const application = yield* ApplicationState;
        yield* application.transact((state) =>
          Effect.succeed({ ...state, unreadSessionIds: ["added"] }),
        );
        yield* catalogs.publish({
          _tag: "ProjectSessionStatusChanged",
          ...change,
          sessionId: "added",
          unread: true,
        });
        const status = yield* Queue.take(active);
        assert.equal(
          status._tag === "Event" &&
            status.event._tag === "UpsertedBatch" &&
            status.event.sessions.find((row) => row.sessionId === "added")?.unread,
          true,
        );
        yield* expectBatch(archived, ["parent", "added"], true);
        for (const next of [true, false]) {
          resolved = next;
          yield* catalogs.publish({
            _tag: "ProjectSessionStatusChanged",
            ...change,
            sessionId: "parent",
            resolved,
            unread: false,
          });
          yield* expectBatch(active, ["parent", "added"], resolved);
          yield* expectBatch(archived, ["parent", "added"], !resolved);
        }
        yield* Fiber.interrupt(activeFiber);
        const before = reads;
        title = "After close";
        yield* catalogs.publish({ _tag: "ProjectSessionChanged", ...change, sessionId: "added" });
        yield* TestClock.adjust(0);
        assert.equal(yield* Queue.size(archived), 0);
        assert.equal(reads, before, "closing the active observer must stop its member reads");
        const fresh = (yield* (yield* projectSessionMetadata.observeCatalog({
          projectPath: "/project",
          resolved: false,
        })).pipe(Stream.take(1), Stream.runCollect))[0];
        assert.deepEqual(
          fresh?._tag === "Snapshot" && fresh.sessions.map((row) => [row.sessionId, row.title]),
          [
            ["parent", title],
            ["added", title],
          ],
        );
        yield* Fiber.interrupt(resolvedFiber);
      }).pipe(
        Effect.provideService(SessionFamilyStorage, {
          ...storage,
          state: () => Effect.sync(() => ({ families: [family], turns: [], spawnedSessions: [] })),
        }),
        Effect.provideService(SessionArchiveStorage, {
          ...(yield* SessionArchiveStorage),
          resolvedIds: () => Effect.sync(() => new Set(resolved ? ["parent", "added"] : [])),
        }),
      );
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          family,
          catalog: () => Stream.empty,
          locate: () => Effect.sync(() => (resolved ? "resolved" : "active")),
          catalogEntry: (_query, id) =>
            Effect.sync(() => {
              reads++;
              return {
                id,
                title,
                created: "2026-01-01",
                modified: "2026-01-02",
                messageCount: 0,
                resolved: false,
              };
            }),
        }),
      ),
    );
  });

  it.effect("activeFamilyTitleOpenedOnce", () => {
    const titleReads: string[] = [];
    const item = (id: string): PiSessionSummary => ({
      id,
      title: `Title ${id}`,
      created: "2026-01-01",
      modified: "2026-01-02",
      messageCount: 0,
      resolved: false,
    });
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const first = (yield* updates.pipe(Stream.take(1), Stream.runCollect))[0];
      assert.equal(first?._tag, "Snapshot");
      if (first?._tag !== "Snapshot") return;
      assert.deepEqual(
        first.sessions.map((session) => [session.sessionId, session.title]),
        [
          ["ordinary", "Title ordinary"],
          ["parent", "Title parent"],
          ["child", "Title child"],
        ],
      );
      assert.deepEqual(titleReads, ["ordinary", "parent", "child"]);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          family: {
            familyId: "family",
            parentSessionId: "parent",
            projectPath: "/project",
            workingDirectory: "/project",
            createdAt: "2026-01-01",
            children: [{ sessionId: "child", requestId: "request", createdAt: "2026-01-01" }],
          },
          catalog: (_cwd, excluded = []) =>
            Stream.fromIterable(["ordinary", "parent", "child"]).pipe(
              Stream.filter((id) => !excluded.includes(id)),
              Stream.map((id) => {
                titleReads.push(id);
                return item(id);
              }),
            ),
          catalogEntry: (_query, id) =>
            Effect.sync(() => {
              titleReads.push(id);
              return item(id);
            }),
        }),
      ),
    );
  });

  it.effect.each([false, true])(
    "filters families before opening transcripts when resolved=%s",
    (resolved) => {
      let titleReads = 0;
      let locationReads = 0;
      return Effect.gen(function* () {
        const updates = yield* projectSessionMetadata.observeCatalog({
          projectPath: "/project",
          resolved,
        });
        const first = (yield* updates.pipe(Stream.take(1), Stream.runCollect))[0];
        assert.equal(first?._tag, "Snapshot");
        assert.deepEqual(first?._tag === "Snapshot" ? first.sessions : undefined, []);
        assert.equal(titleReads, 0);
        assert.equal(locationReads, resolved ? 0 : 1);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family: {
              familyId: "family",
              parentSessionId: "parent",
              projectPath: "/project",
              workingDirectory: "/project",
              createdAt: "2026-01-01",
              children: [],
            },
            initialResolvedSessionIds: resolved ? [] : ["parent"],
            catalog: () => Stream.empty,
            catalogEntry: () =>
              Effect.sync(() => {
                titleReads++;
                return undefined;
              }),
            onLocations: () => locationReads++,
          }),
        ),
      );
    },
  );

  it.effect("bounds existing archive titles before catalog serialization", () => {
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: true,
      });
      const first = yield* updates.pipe(Stream.take(1), Stream.runCollect);
      assert.equal(first[0]?._tag, "Snapshot");
      if (first[0]?._tag !== "Snapshot") return;
      assert.equal(first[0].sessions.length, 2);
      assert.equal(
        first[0].sessions.find((item) => item.sessionId === "long")?.title,
        "x".repeat(144),
      );
      assert.equal(first[0].sessions.find((item) => item.sessionId === "normal")?.title, "Normal");
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          resolvedProjectEntries: [
            { sessionId: "long", title: "x".repeat(500), modifiedAt: "2026-01-02" },
            { sessionId: "normal", title: "Normal", modifiedAt: "2026-01-01" },
          ],
        }),
      ),
    );
  });

  it.effect("pages resolved roots by date across purposes before loading titles", () => {
    const entries = Array.from({ length: 12 }, (_, index) => ({
      sessionId: `session-${index}`,
      modifiedAt: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
    }));
    return Effect.gen(function* () {
      const archive = yield* SessionArchiveStorage;
      const families = yield* SessionFamilyStorage;
      for (const [index, entry] of entries.entries()) {
        const purpose = index % 2 === 0 ? "user" : "delegated";
        yield* families.registerPurpose({
          sessionId: entry.sessionId,
          projectPath: "/project",
          purpose,
          createdPurpose: purpose,
        });
      }
      const titlePages: string[][] = [];
      const page = (limit: number) =>
        projectSessionMetadata
          .observeCatalog({
            projectPath: "/project",
            resolved: true,
            limit,
          })
          .pipe(
            Effect.flatMap((updates) => updates.pipe(Stream.take(1), Stream.runCollect)),
            Effect.provideService(SessionArchiveStorage, {
              ...archive,
              projectTitles: (entries) => {
                titlePages.push(entries.map((entry) => entry.sessionId));
                return archive.projectTitles(entries);
              },
            }),
          );
      const [collapsed] = yield* page(0);
      assert.ok(collapsed?._tag === "Snapshot");
      assert.equal(collapsed.total, 12);
      assert.deepEqual(collapsed.sessions, []);
      assert.equal(titlePages.length, 0);

      const [first] = yield* page(10);
      assert.ok(first?._tag === "Snapshot");
      const expectedOrder = entries.map((entry) => entry.sessionId).reverse();
      assert.deepEqual(
        first.sessions.map((row) => row.sessionId),
        expectedOrder.slice(0, 10),
      );
      assert.deepEqual(
        first.sessions.slice(0, 2).map((row) => row.purpose),
        ["delegated", "user"],
      );
      assert.equal(first.hasMore, true);
      assert.equal(first.total, 12);
      const [second] = yield* page(20);
      assert.ok(second?._tag === "Snapshot");
      assert.deepEqual(
        second.sessions.map((row) => row.sessionId),
        expectedOrder,
      );
      assert.equal(second.hasMore, false);
      assert.deepEqual(
        titlePages.map((page) => page.length),
        [10, 12],
      );
    }).pipe(
      Effect.provide(
        makeLayer(undefined, { resolvedOnDisk: true, resolvedProjectEntries: entries }),
      ),
    );
  });

  it.effect("pages resolved roots without splitting their family members", () =>
    Effect.gen(function* () {
      const firstPage = (limit: number) =>
        projectSessionMetadata
          .observeCatalog({ projectPath: "/project", resolved: true, limit })
          .pipe(Effect.flatMap((updates) => updates.pipe(Stream.take(1), Stream.runCollect)));
      const [collapsed] = yield* firstPage(0);
      assert.ok(collapsed?._tag === "Snapshot");
      assert.deepEqual(collapsed.sessions, []);
      assert.equal(collapsed.total, nestedFamilyIds.length + 1);

      const [page] = yield* firstPage(1);
      assert.ok(page?._tag === "Snapshot");
      assert.deepEqual(
        page.sessions.map((row) => row.sessionId),
        nestedFamilyIds,
      );
      assert.equal(page.hasMore, true);
      // The Resolved count spans every archived session, including family children.
      assert.equal(page.total, nestedFamilyIds.length + 1);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          family: nestedFamily,
          initialResolvedSessionIds: [...nestedFamilyIds, "other"],
          resolvedProjectEntries: [
            ...nestedFamilyIds.map((sessionId) => ({ sessionId, modifiedAt: "2026-01-03" })),
            { sessionId: "other", modifiedAt: "2026-01-01" },
          ],
        }),
      ),
    ),
  );

  it.effect("restores into the active catalog without any hydrated archive row", () =>
    Effect.gen(function* () {
      const query = { projectPath: "/project", resolved: false };
      const catalog = SessionCatalog.create();
      const received = yield* Queue.unbounded<SessionCatalogUpdate>();
      const updates = yield* projectSessionMetadata.observeCatalog(query);
      const fiber = yield* updates.pipe(
        Stream.take(2),
        Stream.runForEach((update) => {
          applySessionCatalogGroupUpdate(catalog, query, update);
          return Queue.offer(received, update);
        }),
        Effect.forkChild,
      );
      yield* Queue.take(received);
      assert.equal(catalog.find("session-1"), undefined);
      yield* projectSessionLifecycle.restore({ sessionId: "session-1" });
      const restored = yield* Queue.take(received);
      assert.ok(restored._tag === "Event" && restored.event._tag === "Upserted");
      assert.equal(catalog.find("session-1")?.resolved, false);
      assert.equal(catalog.find("session-1")?.title, "Active branch");
      yield* Fiber.join(fiber);
    }).pipe(Effect.provide(makeLayer(undefined, { resolvedOnDisk: true }))),
  );

  it.effect("refills bounded archive pages and hasMore after restore and resolve", () => {
    const entries = [1, 2, 3].map((index) => ({
      sessionId: `session-${index}`,
      modifiedAt: `2026-01-0${index}`,
    }));
    return Effect.gen(function* () {
      const changes = yield* SessionCatalogChanges;
      const received = yield* Queue.unbounded<SessionCatalogUpdate>();
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: true,
        limit: 2,
      });
      const fiber = yield* updates.pipe(
        Stream.take(3),
        Stream.runForEach((update) => Queue.offer(received, update)),
        Effect.forkChild,
      );
      const first = yield* Queue.take(received);
      assert.ok(first._tag === "Snapshot");
      assert.deepEqual(
        first.sessions.map((row) => row.sessionId),
        ["session-3", "session-2"],
      );
      assert.equal(first.hasMore, true);
      entries.pop();
      yield* changes.publish({
        _tag: "ProjectSessionStatusChanged",
        sessionId: "session-3",
        projectPath: "/project",
        workingDirectory: "/project",
        resolved: false,
        unread: false,
      });
      const restored = yield* Queue.take(received);
      assert.ok(restored._tag === "Snapshot");
      assert.deepEqual(
        restored.sessions.map((row) => row.sessionId),
        ["session-2", "session-1"],
      );
      assert.equal(restored.hasMore, false);
      entries.push({ sessionId: "session-4", modifiedAt: "2026-01-04" });
      yield* changes.publish({
        _tag: "ProjectSessionStatusChanged",
        sessionId: "session-4",
        projectPath: "/project",
        workingDirectory: "/project",
        resolved: true,
        unread: false,
      });
      const resolved = yield* Queue.take(received);
      assert.ok(resolved._tag === "Snapshot");
      assert.deepEqual(
        resolved.sessions.map((row) => row.sessionId),
        ["session-4", "session-2"],
      );
      assert.equal(resolved.hasMore, true);
      yield* Fiber.join(fiber);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          resolvedProjectEntries: entries,
        }),
      ),
    );
  });

  it.effect("migrates legacy resolved metadata when its project catalog initializes", () => {
    let locations = 0;
    let migrations = 0;
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: true,
      });
      const first = yield* updates.pipe(Stream.take(1), Stream.runCollect);
      assert.equal(first[0]?._tag, "Snapshot");
      assert.equal(locations, 1);
      assert.equal(migrations, 1);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          migrationComplete: false,
          onLocations: () => locations++,
          onMigrateProject: () => migrations++,
        }),
      ),
    );
  });

  it.effect("does not touch resolved storage for an active catalog stream", () => {
    let resolvedCatalogs = 0;
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      yield* updates.pipe(Stream.take(1), Stream.runDrain);
      assert.equal(resolvedCatalogs, 0);
    }).pipe(Effect.provide(makeLayer(undefined, { onResolvedCatalog: () => resolvedCatalogs++ })));
  });

  it.effect("publishes project-root and worktree metadata in one initial update", () =>
    Effect.gen(function* () {
      const releaseWorktree = yield* Deferred.make<void>();
      const rootScanned = yield* Deferred.make<void>();
      const session = (id: string): PiSessionSummary => ({
        id,
        title: id,
        created: "2026-01-01T00:00:00.000Z",
        modified: "2026-01-02T00:00:00.000Z",
        messageCount: 0,
        resolved: false,
      });
      const locations: ReadonlyArray<ProjectSessionLocation> = [
        {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
        },
        {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/worktree",
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
        },
      ];
      const layer = makeLayer(undefined, {
        locations,
        catalog: (workingDirectory) =>
          workingDirectory === "/project"
            ? Stream.make(session("root-session")).pipe(
                Stream.ensuring(Deferred.succeed(rootScanned, undefined)),
              )
            : Stream.fromEffect(
                Deferred.await(releaseWorktree).pipe(Effect.as(session("worktree-session"))),
              ),
      });

      yield* Effect.gen(function* () {
        const updates = yield* projectSessionMetadata.observeCatalog({
          projectPath: "/project",
          resolved: false,
        });
        const published = yield* Queue.unbounded<SessionCatalogUpdate>();
        const firstUpdate = yield* updates.pipe(
          Stream.take(1),
          Stream.runForEach((update) => Queue.offer(published, update)),
          Effect.forkChild,
        );

        yield* Deferred.await(rootScanned);
        yield* TestClock.adjust("16 millis");
        assert.equal(yield* Queue.size(published), 0);

        yield* Deferred.succeed(releaseWorktree, undefined);
        yield* Fiber.join(firstUpdate);
        const observed = yield* Queue.take(published);
        assert.deepEqual(
          observed._tag === "Snapshot"
            ? observed.sessions.map(({ sessionId, workingDirectory }) => ({
                sessionId,
                workingDirectory,
              }))
            : [],
          [
            { sessionId: "root-session", workingDirectory: "/project" },
            { sessionId: "worktree-session", workingDirectory: "/worktree" },
          ],
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("publishes the complete active catalog in one initial snapshot", () => {
    const sessions = Array.from({ length: 150 }, (_, index): PiSessionSummary => ({
      id: `session-${index}`,
      title: `Session ${index}`,
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-02T00:00:00.000Z",
      messageCount: 0,
      resolved: false,
    }));
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const observed = Array.from(yield* updates.pipe(Stream.take(1), Stream.runCollect));
      assert.equal(observed[0]?._tag, "Snapshot");
      if (observed[0]?._tag !== "Snapshot") return;
      assert.equal(observed[0].sessions.length, sessions.length);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          catalog: () => Stream.fromIterable(sessions),
        }),
      ),
    );
  });

  it.effect(
    "retains a blocked recovery across catalog hydration and lookup without acquiring a runtime, then explicitly clears it",
    () => {
      let acquisitions = 0;
      const issue = "A tool was interrupted. Confirm its result before continuing.";
      return Effect.gen(function* () {
        const storage = yield* RuntimeRecoveryStorage;
        yield* storage.update({
          sessionId: "session-1",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          profile: "ProjectSession",
          transcriptPersisted: true,
          state: "blocked",
          issue,
          inputs: [],
        });
        const query = { projectPath: "/project", resolved: false };
        for (let reopen = 0; reopen < 2; reopen += 1) {
          const updates = yield* projectSessionMetadata.observeCatalog(query);
          const initial = (yield* updates.pipe(Stream.take(1), Stream.runCollect))[0];
          assert.equal(initial?._tag === "Snapshot" && initial.sessions[0]?.recoveryIssue, issue);
          assert.equal(initial?._tag === "Snapshot" && initial.sessions[0]?.running, false);
        }
        assert.equal(
          (yield* projectSessionMetadata.lookup({ sessionId: "session-1" })).recoveryIssue,
          issue,
        );
        assert.equal(acquisitions, 0);

        const received = yield* Queue.unbounded<SessionCatalogUpdate>();
        const updates = yield* projectSessionMetadata.observeCatalog(query);
        yield* updates.pipe(
          Stream.runForEach((update) => Queue.offer(received, update)),
          Effect.forkChild,
        );
        yield* Queue.take(received);
        yield* storage.remove("session-1");
        yield* (yield* SessionCatalogChanges).publish({
          _tag: "ProjectSessionActivityChanged",
          sessionId: "session-1",
          projectPath: "/project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
        });
        const update = yield* Queue.take(received);
        assert.equal(
          update._tag === "Event" &&
            update.event._tag === "ActivityChanged" &&
            update.event.recoveryIssue,
          null,
        );
        assert.equal(
          (yield* projectSessionMetadata.lookup({ sessionId: "session-1" })).recoveryIssue,
          undefined,
        );
        assert.equal(acquisitions, 0);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            onRuntimeOptions: () => {
              acquisitions += 1;
            },
          }).pipe(Layer.provide(coordinationStorageHarness().layer)),
        ),
      );
    },
  );

  it.effect.each([
    { state: "complete", outcome: "complete" },
    { state: "failed", outcome: "failed" },
    { state: "stopped", outcome: "aborted" },
  ] as const)(
    "projects retained $state status through a fresh catalog and lookup without runtime acquisition",
    ({ state, outcome }) => {
      let acquisitions = 0;
      return Effect.gen(function* () {
        yield* (yield* RuntimeRecoveryStorage).update({
          sessionId: "session-1",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          profile: "ProjectSession",
          transcriptPersisted: true,
          state,
          inputs: [],
        });
        const query = { projectPath: "/project", resolved: false };
        const initial = (yield* (yield* projectSessionMetadata.observeCatalog(query)).pipe(
          Stream.take(1),
          Stream.runCollect,
        ))[0];
        assert.equal(
          initial?._tag === "Snapshot" && initial.sessions[0]?.latestTurnOutcome,
          outcome,
        );
        assert.equal(initial?._tag === "Snapshot" && initial.sessions[0]?.running, false);
        assert.equal(
          (yield* projectSessionMetadata.lookup({ sessionId: "session-1" })).latestTurnOutcome,
          outcome,
        );
        assert.equal(acquisitions, 0);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            onRuntimeOptions: () => {
              acquisitions += 1;
            },
          }).pipe(Layer.provide(coordinationStorageHarness().layer)),
        ),
      );
    },
  );

  it.effect(
    "projects one settled session to two background windows without rescanning 250 sessions",
    () => {
      const ids = Array.from({ length: 250 }, (_, index) => `session-${index}`);
      const target = {
        sessionId: "session-1",
        workingDirectory: "/project",
        sessionDirectory: "/sessions",
      };
      const statusReads: string[] = [];
      let familyReads = 0;
      let membershipReads = 0;
      return Effect.gen(function* () {
        const runtimes = yield* CakeSessionRuntimes;
        const families = yield* SessionFamilyStorage;
        const recovery = yield* RuntimeRecoveryStorage;
        const hooks = yield* makeTurnLifecycle({
          sessionId: target.sessionId,
          location: {
            ...target,
            projectPath: "/project",
            projectName: "Project",
            resolvedSessionDirectory: "/resolved-sessions",
          },
        });
        const observeWindow = Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProjectSessionSignalsUpdate>();
          yield* (yield* observeSignals()).pipe(
            Stream.runForEach((update) => Queue.offer(queue, update)),
            Effect.forkScoped,
          );
          const snapshot = yield* Queue.take(queue);
          assert.equal(snapshot._tag === "Snapshot" && snapshot.sessions.length, 250);
          return queue;
        }).pipe(
          Effect.provideService(SessionFamilyStorage, {
            ...families,
            state: () => Effect.sync(() => familyReads++).pipe(Effect.andThen(families.state())),
          }),
          Effect.provideService(CakeSessionRuntimes, {
            ...runtimes,
            currentStatus: (target) =>
              Effect.sync(() => statusReads.push(target.sessionId)).pipe(
                Effect.andThen(runtimes.currentStatus(target)),
              ),
          }),
        );
        const first = yield* observeWindow;
        const second = yield* observeWindow;
        assert.equal(familyReads, 2);
        assert.equal(membershipReads, 2);
        assert.equal(statusReads.length, 500);
        familyReads = 0;
        membershipReads = 0;
        statusReads.length = 0;
        yield* recovery.update({
          ...target,
          inputs: [],
          profile: "ProjectSession",
          transcriptPersisted: true,
          state: "complete",
        });
        yield* hooks.onTurnSettled({
          sessionId: target.sessionId,
          turnId: "settled-turn",
          outcome: "complete",
        });
        for (const queue of [first, second]) {
          const update = yield* Queue.take(queue);
          assert.equal(update._tag, "Upserted");
          if (update._tag !== "Upserted") continue;
          assert.equal(update.session.sessionId, target.sessionId);
          assert.equal(update.session.latestTurnOutcome, "complete");
          assert.equal(update.session.unread, true);
          assert.equal(update.session.running, false);
        }
        assert.equal(familyReads, 2);
        assert.equal(membershipReads, 0);
        assert.deepEqual(statusReads, [target.sessionId, target.sessionId]);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            sessionIds: () => Stream.fromIterable(ids),
            onSessionIds: () => {
              membershipReads++;
            },
            onCatalog: () => assert.fail("Signals must not read catalog summaries"),
          }),
        ),
      );
    },
  );

  it.effect.each(["aborted", "failed", "complete"] as const)(
    "settles a %s transcript-less first turn without leaving background membership",
    (outcome) => {
      const target = {
        sessionId: "first-turn",
        workingDirectory: "/project",
        sessionDirectory: "/sessions",
      };
      let membershipReads = 0;
      let running = false;
      const located: string[] = [];
      return Effect.gen(function* () {
        const runtimes = yield* CakeSessionRuntimes;
        const families = yield* SessionFamilyStorage;
        yield* families.registerPurpose({
          sessionId: target.sessionId,
          projectPath: "/project",
          purpose: "user",
          createdPurpose: "user",
        });
        const hooks = yield* makeTurnLifecycle({
          sessionId: target.sessionId,
          location: {
            ...target,
            projectPath: "/project",
            projectName: "Project",
            resolvedSessionDirectory: "/resolved-sessions",
          },
        });
        yield* Effect.gen(function* () {
          const queue = yield* Queue.unbounded<ProjectSessionSignalsUpdate>();
          const stream = yield* observeSignals();
          yield* stream.pipe(
            Stream.runForEach((update) => Queue.offer(queue, update)),
            Effect.forkScoped,
          );
          const model = SessionCatalog.create();
          applySessionSignalsUpdate(model, yield* Queue.take(queue));
          const initialReads = membershipReads;
          assert.equal(model.signals.find(target.sessionId), undefined);
          assert.ok(model.signals.find("persisted"));
          running = true;
          yield* hooks.onTurnActivityChanged;
          applySessionSignalsUpdate(model, yield* Queue.take(queue));
          assert.equal(model.signals.find(target.sessionId)?.running, true);
          running = false;
          yield* hooks.onTurnSettled({ sessionId: target.sessionId, turnId: "first", outcome });
          applySessionSignalsUpdate(model, yield* Queue.take(queue));
          assert.equal(model.signals.find(target.sessionId), undefined);
          yield* hooks.onTurnActivityChanged;
          applySessionSignalsUpdate(model, yield* Queue.take(queue));
          assert.equal(membershipReads, initialReads);
          assert.ok(located.length > 0);
          assert.deepEqual([...new Set(located)], [target.sessionId]);
          const [reconnected] = yield* stream.pipe(Stream.take(1), Stream.runCollect);
          assert.equal(reconnected?._tag, "Snapshot");
          assert.deepEqual([...model.signals.sessions], reconnected.sessions);
          assert.deepEqual({ ...model.signals.purposes }, reconnected.purposes);
        }).pipe(
          Effect.provideService(CakeSessionRuntimes, {
            ...runtimes,
            currentStatus: (item) =>
              item.sessionId === target.sessionId
                ? Effect.sync(() => ({ streaming: running, pending: false, persisted: false }))
                : runtimes.currentStatus(item),
          }),
        );
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            sessionIds: () => Stream.make("persisted"),
            onSessionIds: () => {
              membershipReads++;
            },
            locate: (sessionId) =>
              Effect.sync(() => {
                located.push(sessionId);
                return sessionId === "persisted" ? "active" : undefined;
              }),
          }),
        ),
      );
    },
  );

  it.effect(
    "marks running family child details unavailable until the first transcript lands",
    () => {
      const child = {
        sessionId: "new-child",
        workingDirectory: "/project",
        sessionDirectory: "/sessions",
      };
      let persisted = false;
      return Effect.gen(function* () {
        const catalogs = yield* SessionCatalogChanges;
        const queue = yield* Queue.unbounded<ProjectSessionSignalsUpdate>();
        yield* (yield* observeSignals()).pipe(
          Stream.runForEach((update) => Queue.offer(queue, update)),
          Effect.forkScoped,
        );
        const initial = yield* Queue.take(queue);
        assert.ok(initial._tag === "Snapshot");
        assert.equal(initial.sessions.length, 1);
        const identity = { ...child, projectPath: "/project" };
        yield* catalogs.publish({ ...identity, _tag: "ProjectSessionActivityChanged" });
        const live = yield* Queue.take(queue);
        if (live._tag !== "Upserted") return assert.fail("Expected a live child signal");
        assert.equal(live.session.familyParentSessionId, "session-1");
        assert.equal(live.session.running, true);
        assert.equal(live.session.awaitingTranscript, true);
        const missing = yield* Effect.flip(
          projectSessionMetadata.lookup({ sessionId: child.sessionId }),
        );
        assert.equal(missing.operation, "lookup");
        assert.equal(missing.message, "Cake could not find Project Session new-child");

        persisted = true;
        // The runtime publishes this catalog change after Pi persists its first message.
        yield* catalogs.publish({ ...identity, _tag: "ProjectSessionChanged", resolved: false });
        const durable = yield* Queue.take(queue);
        if (durable._tag !== "Reconciled") return assert.fail("Expected durable membership");
        const signal = durable.entries.find(
          ({ sessionId }) => sessionId === child.sessionId,
        )?.session;
        assert.equal(signal?.running, true);
        assert.equal(signal?.awaitingTranscript, undefined);
        const summary = yield* projectSessionMetadata.lookup({ sessionId: child.sessionId });
        assert.equal(summary.title, "New delegated work");
        assert.equal(summary.familyParentSessionId, "session-1");
      }).pipe(
        Effect.provideServiceEffect(
          CakeSessionRuntimes,
          Effect.map(CakeSessionRuntimes, (runtimes) => ({
            ...runtimes,
            currentStatus: (target) =>
              target.sessionId === child.sessionId
                ? Effect.succeed({ streaming: true, pending: false, persisted })
                : runtimes.currentStatus(target),
          })),
        ),
        Effect.provide(
          makeLayer(undefined, {
            family: {
              familyId: "family",
              projectPath: "/project",
              workingDirectory: child.workingDirectory,
              parentSessionId: "session-1",
              createdAt: "2026-01-01",
              children: [{ ...child, requestId: "request", createdAt: "2026-01-01" }],
            },
            locate: (id) =>
              Effect.succeed(id === child.sessionId && !persisted ? undefined : "active"),
            catalogEntry: (_query, id) =>
              Effect.succeed(
                id === child.sessionId && persisted
                  ? {
                      id,
                      title: "New delegated work",
                      created: "2026-01-01T00:00:00Z",
                      modified: "2026-01-01T00:00:00Z",
                      messageCount: 1,
                      resolved: false,
                    }
                  : undefined,
              ),
          }),
        ),
      );
    },
  );

  it.effect(
    "reconciles family resolution, relocated members, and explicit archived purposes without a scan",
    () => {
      let membershipReads = 0;
      let resolved = false;
      const family = {
        familyId: "family",
        projectPath: "/project",
        workingDirectory: "/project",
        parentSessionId: "root",
        createdAt: "2026-01-01",
        children: [
          {
            sessionId: "child",
            requestId: "child",
            createdAt: "2026-01-01",
            workingDirectory: "/child",
          },
        ],
      };
      return Effect.gen(function* () {
        const changes = yield* SessionCatalogChanges;
        const families = yield* SessionFamilyStorage;
        const queue = yield* Queue.unbounded<ProjectSessionSignalsUpdate>();
        yield* (yield* observeSignals()).pipe(
          Stream.runForEach((update) => Queue.offer(queue, update)),
          Effect.forkScoped,
        );
        const initial = yield* Queue.take(queue);
        assert.equal(initial._tag === "Snapshot" && initial.sessions.length, 3);
        const model = SessionCatalog.create();
        applySessionSignalsUpdate(model, initial);
        const unrelated = model.signals.find("unrelated");
        const initialReads = membershipReads;
        yield* families.registerPurpose({
          sessionId: "child",
          projectPath: "/project",
          purpose: "delegated",
          createdPurpose: "delegated",
        });
        resolved = true;
        const transition = {
          _tag: "ProjectSessionsTransitioned",
          projectPath: "/project",
          sessions: [{ sessionId: "root", workingDirectory: "/project" }],
          resolved: true,
        } as const;
        yield* changes.publish(transition);
        const archived = yield* Queue.take(queue);
        assert.deepEqual(archived, {
          _tag: "Reconciled",
          entries: [
            { sessionId: "root", resolved: true },
            { sessionId: "child", resolved: true, purpose: "delegated" },
          ],
        });
        applySessionSignalsUpdate(model, archived);
        assert.equal(model.signals.find("child"), undefined);
        assert.equal(model.signals.isResolved("child"), true);
        assert.equal(model.signals.purposes["child"], "delegated");
        resolved = false;
        yield* changes.publish({ ...transition, resolved: false });
        const after = yield* Queue.take(queue);
        assert.equal(after._tag, "Reconciled");
        if (after._tag !== "Reconciled") return;
        assert.deepEqual(
          after.entries.map((entry) => [
            entry.sessionId,
            entry.session?.workingDirectory,
            entry.session?.familyParentSessionId,
            entry.purpose,
            entry.resolved,
          ]),
          [
            ["root", "/project", "root", undefined, false],
            ["child", "/child", "root", "delegated", false],
          ],
        );
        // A generic metadata change uses durable member routing instead of a stale producer location.
        yield* changes.publish({
          _tag: "ProjectSessionChanged",
          projectPath: "/project",
          sessionId: "child",
          workingDirectory: "/old-child",
          resolved: false,
        });
        assert.deepEqual(yield* Queue.take(queue), after);
        assert.equal(membershipReads, initialReads);
        applySessionSignalsUpdate(model, after);
        assert.equal(model.signals.find("child")?.workingDirectory, "/child");
        assert.equal(model.signals.isResolved("child"), false);
        assert.equal(model.signals.find("unrelated"), unrelated);

        yield* (yield* ApplicationState).transact((state) =>
          Effect.succeed({ ...state, projects: [] }),
        );
        const unregistered = yield* Queue.take(queue);
        assert.equal(unregistered._tag, "Snapshot");
        applySessionSignalsUpdate(model, unregistered);
        assert.equal(model.signals.find("child"), undefined);
        assert.equal(model.signals.purposes["child"], undefined);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            family,
            sessionIds: (directory) =>
              directory === "/project" ? Stream.make("root", "unrelated") : Stream.make("child"),
            onSessionIds: () => {
              membershipReads++;
            },
            locate: (id) => Effect.succeed(id === "root" && resolved ? "resolved" : "active"),
          }),
        ),
      );
    },
  );

  it.effect("subscribes before the signal scan and replaces it after an explicit feed resync", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let ids = ["before"];
      let scans = 0;
      yield* Effect.gen(function* () {
        const queue = yield* Queue.unbounded<ProjectSessionSignalsUpdate>();
        yield* (yield* observeSignals()).pipe(
          Stream.runForEach((update) => Queue.offer(queue, update)),
          Effect.forkScoped,
        );
        yield* Deferred.await(started);
        const changes = yield* SessionCatalogChanges;
        ids = ["after"];
        for (let i = 0; i < 1_025; i++)
          yield* changes.publish({
            _tag: "ProjectSessionChanged",
            sessionId: "after",
            projectPath: "/project",
            workingDirectory: "/project",
            resolved: false,
          });
        yield* Deferred.succeed(release, undefined);
        for (const id of ["before", "after"]) {
          const update = yield* Queue.take(queue);
          assert.deepEqual(
            update._tag === "Snapshot" && update.sessions.map((item) => item.sessionId),
            [id],
          );
        }
        assert.equal(scans, 2);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            sessionIds: () => {
              const items = ids;
              scans++;
              return scans === 1
                ? Stream.fromEffect(
                    Deferred.succeed(started, undefined).pipe(
                      Effect.andThen(Deferred.await(release)),
                    ),
                  ).pipe(Stream.flatMap(() => Stream.fromIterable(items)))
                : Stream.fromIterable(items);
            },
          }),
        ),
      );
    }),
  );

  it.live.each([1, 2, 8])("bounds send/settle fan-out across %i windows", (windows) => {
    const started = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    return Effect.gen(function* () {
      const runtimes = yield* CakeSessionRuntimes;
      const families = yield* SessionFamilyStorage;
      const archive = yield* SessionArchiveStorage;
      const changes = yield* SessionCatalogChanges;
      const counts = {
        discovery: 0,
        status: 0,
        family: 0,
        familyMember: 0,
        archiveEntry: 0,
        locate: 0,
        pages: 0,
        titles: 0,
        publications: 0,
        settlements: 0,
      };
      const count = <A, E, R>(key: keyof typeof counts, effect: Effect.Effect<A, E, R>) =>
        Effect.sync(() => counts[key]++).pipe(Effect.andThen(effect));
      yield* Effect.gen(function* () {
        const active = yield* Effect.forEach(Array.from({ length: windows }), () =>
          Queue.unbounded<SessionCatalogUpdate>(),
        );
        const resolved = yield* Effect.forEach(Array.from({ length: windows }), () =>
          Queue.unbounded<SessionCatalogUpdate>(),
        );
        for (let i = 0; i < windows; i++) {
          for (const [lane, queue] of [
            [false, active[i]!],
            [true, resolved[i]!],
          ] as const) {
            yield* (yield* projectSessionMetadata.observeCatalog({
              projectPath: "/project",
              resolved: lane,
            })).pipe(
              Stream.runForEach((update) => Queue.offer(queue, update)),
              Effect.forkScoped,
            );
            yield* Queue.take(queue);
          }
          const conversation = yield* Queue.unbounded<unknown>();
          yield* (yield* projectSessionOperations.observeConversation({
            sessionId: "session-1",
          })).pipe(
            Stream.runForEach((update) => Queue.offer(conversation, update)),
            Effect.forkScoped,
          );
          yield* Queue.take(conversation);
        }
        for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = 0;
        const start = performance.now();
        const loop = performance.eventLoopUtilization();
        const takeUpsert = Effect.fn("CatalogFanoutTest.takeUpsert")(function* (
          queue: Queue.Queue<SessionCatalogUpdate>,
        ) {
          while (true) {
            const update = yield* Queue.take(queue);
            if (
              update._tag === "Event" &&
              (update.event._tag === "Upserted" || update.event._tag === "UpsertedBatch")
            )
              return update;
          }
        });
        yield* projectSessionOperations.sendAutomatically({
          sessionId: "session-1",
          text: "Measure",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        });
        yield* Effect.promise(() => started.promise);
        for (const queue of active) yield* takeUpsert(queue);
        finished.resolve();
        for (const queue of active) yield* takeUpsert(queue);
        // test-time: measurement — Report actual session operation latency for the scale fixture.
        const elapsedMs = performance.now() - start;
        const eventLoop = performance.eventLoopUtilization(loop);
        console.log(
          "catalog-fanout",
          JSON.stringify({
            windows,
            ...counts,
            elapsedMs: +elapsedMs.toFixed(3),
            eventLoopActiveMs: +eventLoop.active.toFixed(3),
          }),
        );
        assert.equal(counts.publications, 1);
        assert.equal(counts.settlements, 1);
        assert.ok(counts.discovery <= 2);
        // Includes fixed command/admission/settlement reads, not just projection reads.
        assert.ok(counts.archiveEntry <= 7);
        assert.ok(counts.family <= 7);
        assert.ok(counts.familyMember <= 7);
        assert.ok(counts.status <= 6);
        assert.equal(counts.pages, 0);
        assert.equal(counts.titles, 0);
        for (const queue of resolved) assert.equal(yield* Queue.size(queue), 0);
      }).pipe(
        Effect.provideService(CakeSessionRuntimes, {
          ...runtimes,
          catalogEntry: (query, id, fileSnapshot) =>
            count("discovery", runtimes.catalogEntry(query, id, fileSnapshot)),
          currentStatus: (target) => count("status", runtimes.currentStatus(target)),
        }),
        Effect.provideService(SessionFamilyStorage, {
          ...families,
          state: () => count("family", families.state()),
          familyForMember: (id) => count("familyMember", families.familyForMember(id)),
        }),
        Effect.provideService(SessionArchiveStorage, {
          ...archive,
          resolvedProjectEntry: (id) => count("archiveEntry", archive.resolvedProjectEntry(id)),
          locate: (id, location) => count("locate", archive.locate(id, location)),
          resolvedProjects: (path) =>
            Stream.fromEffect(count("pages", Effect.void)).pipe(
              Stream.flatMap(() => archive.resolvedProjects(path)),
            ),
          projectTitles: (entries) => count("titles", archive.projectTitles(entries)),
        }),
        Effect.provideService(SessionCatalogChanges, {
          ...changes,
          publish: (change) =>
            change._tag === "ProjectSessionChanged"
              ? count("publications", changes.publish(change))
              : change._tag === "ProjectSessionTurnSettled"
                ? count("settlements", changes.publish(change))
                : changes.publish(change),
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeLayer(undefined, {
          prompt: () => {
            started.resolve();
            return finished.promise;
          },
        }),
      ),
    );
  });

  it.effect("shares a bounded archive page only with equal limits", () => {
    let pages = 0;
    const entries = [1, 2, 3].map((index) => ({
      sessionId: `session-${index}`,
      modifiedAt: `2026-01-0${index}`,
    }));
    return Effect.gen(function* () {
      const changes = yield* SessionCatalogChanges;
      const queues = yield* Effect.forEach([1, 1, 2], (limit) =>
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<SessionCatalogUpdate>();
          yield* (yield* projectSessionMetadata.observeCatalog({
            projectPath: "/project",
            resolved: true,
            limit,
          })).pipe(
            Stream.runForEach((update) => Queue.offer(queue, update)),
            Effect.forkScoped,
          );
          yield* Queue.take(queue);
          return queue;
        }),
      );
      pages = 0;
      entries.push({ sessionId: "session-4", modifiedAt: "2026-01-04" });
      yield* changes.publish({
        _tag: "ProjectSessionChanged",
        projectPath: "/project",
        sessionId: "session-4",
        workingDirectory: "/project",
        resolved: true,
      });
      const received = yield* Effect.forEach(queues, Queue.take);
      assert.equal(pages, 2);
      assert.deepEqual(received[0], received[1]);
      assert.deepEqual(
        received.map(
          (update) => update._tag === "Snapshot" && update.sessions.map((row) => row.sessionId),
        ),
        [["session-4"], ["session-4"], ["session-4", "session-3"]],
      );
      assert.ok(received.every((update) => update._tag === "Snapshot" && update.hasMore));
    }).pipe(
      Effect.scoped,
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          resolvedProjectEntries: entries,
          onResolvedCatalog: () => pages++,
        }),
      ),
    );
  });

  it.effect("shares one family snapshot and one member discovery across active windows", () =>
    Effect.gen(function* () {
      const changes = yield* SessionCatalogChanges;
      const families = yield* SessionFamilyStorage;
      const runtimes = yield* CakeSessionRuntimes;
      const archive = yield* SessionArchiveStorage;
      let familyReads = 0;
      let memberReads = 0;
      let archiveReads = 0;
      yield* Effect.gen(function* () {
        const queues = yield* Effect.forEach([1, 2, 3], () =>
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<SessionCatalogUpdate>();
            yield* (yield* projectSessionMetadata.observeCatalog({
              projectPath: "/project",
              resolved: false,
            })).pipe(
              Stream.runForEach((update) => Queue.offer(queue, update)),
              Effect.forkScoped,
            );
            yield* Queue.take(queue);
            return queue;
          }),
        );
        familyReads = memberReads = archiveReads = 0;
        yield* changes.publish({
          _tag: "ProjectSessionChanged",
          projectPath: "/project",
          sessionId: "child",
          workingDirectory: "/child-tree",
          resolved: false,
        });
        for (const queue of queues) {
          const update = yield* Queue.take(queue);
          assert.deepEqual(
            update._tag === "Event" &&
              update.event._tag === "UpsertedBatch" &&
              update.event.sessions.map((row) => row.sessionId),
            nestedFamilyIds,
          );
        }
        assert.equal(familyReads, 1);
        assert.equal(memberReads, nestedFamilyIds.length);
        assert.equal(archiveReads, nestedFamilyIds.length);
      }).pipe(
        Effect.provideService(SessionFamilyStorage, {
          ...families,
          state: () => Effect.sync(() => familyReads++).pipe(Effect.andThen(families.state())),
        }),
        Effect.provideService(CakeSessionRuntimes, {
          ...runtimes,
          catalogEntry: (query, id, fileSnapshot) =>
            Effect.sync(() => memberReads++).pipe(
              Effect.andThen(runtimes.catalogEntry(query, id, fileSnapshot)),
            ),
        }),
        Effect.provideService(SessionArchiveStorage, {
          ...archive,
          resolvedProjectEntry: (id) =>
            Effect.sync(() => archiveReads++).pipe(
              Effect.andThen(archive.resolvedProjectEntry(id)),
            ),
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(makeLayer(undefined, { family: nestedFamily }))),
  );

  it.effect("reads initial state when subscribed, not when a stream is constructed", () =>
    Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      yield* (yield* ApplicationState).transact((state) =>
        Effect.succeed({ ...state, unreadSessionIds: ["session-1"] }),
      );
      const [snapshot] = yield* updates.pipe(Stream.take(1), Stream.runCollect);
      assert.ok(snapshot?._tag === "Snapshot" && snapshot.sessions[0]?.unread);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "skips foreign project changes, including removal, before storage or status reads",
    () =>
      Effect.gen(function* () {
        const changes = yield* SessionCatalogChanges;
        const families = yield* SessionFamilyStorage;
        const runtimes = yield* CakeSessionRuntimes;
        const archive = yield* SessionArchiveStorage;
        let reads = 0;
        const track = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.sync(() => reads++).pipe(Effect.andThen(effect));
        yield* Effect.gen(function* () {
          const active = yield* Queue.unbounded<SessionCatalogUpdate>();
          const resolved = yield* Queue.unbounded<SessionCatalogUpdate>();
          for (const [lane, queue] of [
            [false, active],
            [true, resolved],
          ] as const) {
            yield* (yield* projectSessionMetadata.observeCatalog({
              projectPath: "/project",
              resolved: lane,
            })).pipe(
              Stream.runForEach((update) => Queue.offer(queue, update)),
              Effect.forkScoped,
            );
            yield* Queue.take(queue);
          }
          reads = 0;
          const target = {
            projectPath: "/foreign",
            sessionId: "foreign",
            workingDirectory: "/foreign",
            resolved: true,
          };
          const events: SessionCatalogChange[] = [
            { ...target, _tag: "ProjectSessionChanged" },
            { ...target, _tag: "ProjectSessionStatusChanged", unread: true },
            { ...target, _tag: "ProjectSessionActivityChanged", sessionDirectory: "/sessions" },
            { ...target, _tag: "ProjectSessionTitleChanged", title: "Foreign" },
            { ...target, _tag: "ProjectSessionRemoved" },
            {
              ...target,
              _tag: "ProjectSessionsTransitioned",
              sessions: [{ sessionId: "foreign", workingDirectory: "/foreign" }],
            },
          ];
          for (const event of events) yield* changes.publish(event);
          yield* changes.publish({
            _tag: "ProjectSessionTitleChanged",
            projectPath: "/project",
            sessionId: "session-1",
            title: "Barrier",
          });
          const barrier = yield* Queue.take(active);
          assert.ok(barrier._tag === "Event" && barrier.event._tag === "TitleChanged");
          yield* TestClock.adjust(0);
          assert.equal(yield* Queue.size(resolved), 0);
          assert.equal(reads, 0);
        }).pipe(
          Effect.provideService(SessionFamilyStorage, {
            ...families,
            state: () => track(families.state()),
          }),
          Effect.provideService(CakeSessionRuntimes, {
            ...runtimes,
            currentStatus: (target) => track(runtimes.currentStatus(target)),
          }),
          Effect.provideService(SessionArchiveStorage, {
            ...archive,
            resolvedProjects: (path) =>
              Stream.fromEffect(track(Effect.void)).pipe(
                Stream.flatMap(() => archive.resolvedProjects(path)),
              ),
            resolvedProjectEntry: (id) => track(archive.resolvedProjectEntry(id)),
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(makeLayer())),
  );

  it.effect("updates one catalog entry without restarting its initial scan", () => {
    let catalogScans = 0;
    return Effect.gen(function* () {
      const catalogs = yield* SessionCatalogChanges;
      const application = yield* ApplicationState;
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const ready = yield* Deferred.make<void>();
      const fiber = yield* updates.pipe(
        Stream.tap((update) =>
          update.revision === 1 ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(ready);
      yield* application.transact((state) => Effect.succeed({ ...state, fastModeSessionIds: [] }));
      yield* catalogs.publish({
        _tag: "ProjectSessionChanged",
        sessionId: "session-1",
        projectPath: "/project",
        workingDirectory: "/project",
        resolved: false,
      });
      const observed = Array.from(yield* Fiber.join(fiber));
      assert.deepEqual(
        observed.map((update) => update._tag),
        ["Snapshot", "Event"],
      );
      assert.deepEqual(
        observed.flatMap((update) => (update._tag === "Event" ? [update.event._tag] : [])),
        ["Upserted"],
      );
      assert.equal(catalogScans, 1);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          onCatalog: () => catalogScans++,
          catalogModifiedAt: (() => {
            let revision = 1;
            return () => `2026-01-0${revision++}T00:00:00.000Z`;
          })(),
        }),
      ),
    );
  });

  it.effect("projects a live title before the first assistant message creates a session file", () =>
    Effect.gen(function* () {
      const catalogs = yield* SessionCatalogChanges;
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const ready = yield* Deferred.make<void>();
      const fiber = yield* updates.pipe(
        Stream.tap((update) =>
          update.revision === 1 ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(ready);
      yield* catalogs.publish({
        _tag: "ProjectSessionTitleChanged",
        projectPath: "/project",
        sessionId: "not-yet-persisted",
        title: "Generated title",
      });
      const observed = Array.from(yield* Fiber.join(fiber));
      assert.deepEqual(observed[1], {
        _tag: "Event",
        revision: 2,
        event: { _tag: "TitleChanged", sessionId: "not-yet-persisted", title: "Generated title" },
      });
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "moves a resolved session in place without restarting the active metadata stream",
    () => {
      return Effect.gen(function* () {
        const updates = yield* projectSessionMetadata.observeCatalog({
          projectPath: "/project",
          resolved: false,
        });
        const ready = yield* Deferred.make<void>();
        const fiber = yield* updates.pipe(
          Stream.tap((update) =>
            update.revision === 1 ? Deferred.succeed(ready, undefined) : Effect.void,
          ),
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Deferred.await(ready);
        yield* projectSessionLifecycle.resolve({
          sessionId: "session-1",
          workingDirectory: "/project",
        });
        const observed = Array.from(yield* Fiber.join(fiber));
        assert.deepEqual(observed[1], {
          _tag: "Event",
          revision: 2,
          event: {
            _tag: "StatusChanged",
            sessionId: "session-1",
            resolved: true,
            unread: false,
          },
        });
      }).pipe(Effect.provide(makeLayer()));
    },
  );

  it.effect.each(["complete", "failed", "aborted"] as const)(
    "clears unopened family child activity when Pi stops before %s bookkeeping",
    (outcome) =>
      Effect.gen(function* () {
        const finished = yield* Deferred.make<void, Error>();
        const started = yield* Deferred.make<void>();
        let streaming = false;
        let executingIds: string[] = [];
        let stopPi = () => undefined;
        const layer = makeLayer(undefined, {
          family: {
            familyId: "family",
            parentSessionId: "parent",
            projectPath: "/project",
            workingDirectory: "/project",
            createdAt: "2026-01-01",
            children: [{ sessionId: "session-1", requestId: "child", createdAt: "2026-01-01" }],
          },
          catalog: () => Stream.make(sessionSummary("parent"), sessionSummary("session-1")),
          runtime: (options) => {
            stopPi = () => {
              streaming = false;
              options.onEvent({ type: "streaming", sessionId: "session-1", streaming: false });
            };
            return {
              ...fakeRuntime(options),
              get streaming() {
                return streaming;
              },
              executingTurnIds: () => executingIds,
              prompt: (_text, _delivery, _attachments, _markdown, turnId) => {
                executingIds = turnId ? [turnId] : [];
                streaming = true;
                options.onEvent({ type: "streaming", sessionId: "session-1", streaming: true });
                return Effect.runPromise(
                  Deferred.succeed(started, undefined).pipe(
                    Effect.andThen(Deferred.await(finished)),
                  ),
                );
              },
            };
          },
        });
        yield* Effect.gen(function* () {
          const query = { projectPath: "/project", resolved: false };
          const updates = yield* projectSessionMetadata.observeCatalog(query);
          const received = yield* Queue.unbounded<SessionCatalogUpdate>();
          yield* updates.pipe(
            Stream.runForEach((update) => Queue.offer(received, update)),
            Effect.forkChild,
          );
          const catalog = SessionCatalog.create();
          const initial = yield* Queue.take(received);
          applySessionCatalogGroupUpdate(catalog, query, initial);
          assert.equal(catalog.find("session-1")?.running, false);
          const runtimes = yield* CakeSessionRuntimes;
          const options = yield* acquireOptions({
            sessionId: "session-1",
            newSession: false,
            location: {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: "/project",
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved",
            },
          });
          const handle = yield* runtimes.acquire(options);
          yield* handle.prompt("Work in the background");
          const accepted = yield* Queue.take(received);
          applySessionCatalogGroupUpdate(catalog, query, accepted);
          assert.equal(catalog.find("session-1")?.running, true);
          assert.equal(catalog.find("parent")?.running, false);
          // A reconnect while the child is already active must have the same indicator.
          const reconnect = yield* (yield* projectSessionMetadata.observeCatalog(query)).pipe(
            Stream.take(1),
            Stream.runCollect,
          );
          assert.equal(
            reconnect[0]?._tag === "Snapshot" &&
              reconnect[0].sessions.find((session) => session.sessionId === "session-1")?.running,
            true,
          );
          yield* Deferred.await(started);
          // Consume the activity notification for Pi's start, then stop Pi while
          // the accepted prompt still awaits its completion bookkeeping.
          applySessionCatalogGroupUpdate(catalog, query, yield* Queue.take(received));
          stopPi();
          applySessionCatalogGroupUpdate(catalog, query, yield* Queue.take(received));
          assert.equal(catalog.find("session-1")?.running, false);
          assert.equal((yield* handle.currentTurnIds()).length, 1);
          const idleReconnect = yield* (yield* projectSessionMetadata.observeCatalog(query)).pipe(
            Stream.take(1),
            Stream.runCollect,
          );
          assert.equal(
            idleReconnect[0]?._tag === "Snapshot" &&
              idleReconnect[0].sessions.find((session) => session.sessionId === "session-1")
                ?.running,
            false,
          );
          if (outcome === "complete") yield* Deferred.succeed(finished, undefined);
          else
            yield* Deferred.fail(
              finished,
              outcome === "aborted" ? new TurnCanceledError("Canceled") : new Error("Model failed"),
            );
          const settled = yield* Queue.take(received);
          applySessionCatalogGroupUpdate(catalog, query, settled);
          assert.equal(catalog.find("session-1")?.running, false);
          catalog[Symbol.dispose]();
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("streams Project and Working Directory metadata above CakeSessionRuntimes", () =>
    Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const observed = Array.from(yield* updates.pipe(Stream.take(1), Stream.runCollect));
      const first = observed[0];
      assert.equal(first?._tag, "Snapshot");
      const sessions = first?._tag === "Snapshot" ? first.sessions : [];
      assert.deepEqual(
        sessions.map(({ sessionId, projectPath, workingDirectory }) => ({
          sessionId,
          projectPath,
          workingDirectory,
        })),
        [{ sessionId: "session-1", projectPath: "/project", workingDirectory: "/project" }],
      );
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("tool-prunes without changing session identity or Fast mode", () => {
    let runtimeConstructions = 0;
    let compacted = false;
    return Effect.gen(function* () {
      const result = yield* projectSessionContinuations.toolPrune({
        target: { sessionId: "session-1", workingDirectory: "/project" },
        entryId: "assistant-entry",
      });
      assert.equal(result.sessionId, "session-1");
      assert.equal(compacted, true);
      assert.equal(runtimeConstructions, 1);
      const state = yield* getState();
      assert.deepEqual(state.fastModeSessionIds, ["session-1"]);
    }).pipe(
      Effect.provide(
        makeLayer(
          {
            ...defaultApplicationState(),
            projects: [
              {
                path: "/project",
                name: "Project",
                addedAt: "2026-01-01T00:00:00.000Z",
                lastOpenedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            fastModeSessionIds: ["session-1"],
          },
          {
            onCreateRuntime: () => runtimeConstructions++,
            onToolPrune: () => {
              compacted = true;
            },
          },
        ),
      ),
    );
  });

  it.effect("announces prompted tool pruning and its settled turn once each", () => {
    const changes: SessionCatalogChange[] = [];
    const changed = Promise.withResolvers<void>();
    return Effect.gen(function* () {
      yield* projectSessionContinuations.toolPrune({
        target: { sessionId: "session-1", workingDirectory: "/project" },
        entryId: "assistant-entry",
        prompt: "Continue",
      });
      const announced = () =>
        changes
          .filter(
            (change) =>
              (change._tag === "ProjectSessionChanged" ||
                change._tag === "ProjectSessionTurnSettled") &&
              change.sessionId === "session-1",
          )
          .map(({ _tag }) => _tag);
      // The delivered prompt is announced after admission, off the send path; wait for it,
      // then make sure nothing announces it again.
      yield* Effect.promise(() => changed.promise);
      yield* TestClock.adjust(0);

      assert.deepEqual(announced().sort(), ["ProjectSessionChanged", "ProjectSessionTurnSettled"]);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          onCatalogChange: (change) => {
            changes.push(change);
            if (
              changes.filter(
                (item) =>
                  (item._tag === "ProjectSessionChanged" ||
                    item._tag === "ProjectSessionTurnSettled") &&
                  item.sessionId === "session-1",
              ).length >= 2
            )
              changed.resolve();
          },
        }),
      ),
    );
  });

  it.effect(
    "40 open and 960 done: My Sessions start once and create or link their actual task",
    () => {
      const full = fullProjectTodos();
      const initialTodos = {
        ...full,
        items: full.items.map((item, index) =>
          index < 40 ? item : { ...item, state: "done" as const },
        ),
      };
      const warnings: string[] = [];
      const prompts: string[] = [];
      return Effect.gen(function* () {
        const manual = yield* projectTodos.create("/project", {
          title: "New outcome",
          description: "New work",
        });
        const input = {
          workingDirectory: "/project",
          text: "Investigate startup",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        };
        yield* projectSessionOperations.start({ ...input, sessionId: "new-outcome" });
        assert.deepEqual(prompts, ["new-outcome"]);
        const admitted = (yield* projectTodos.list("/project")).items;
        assert.equal(admitted.length, 1002);
        assert.deepEqual(admitted.slice(0, -1), [...initialTodos.items, manual]);
        assert.deepEqual(admitted.at(-1)?.associations, [
          { kind: "session", sessionId: "new-outcome", title: input.text },
        ]);
        assert.deepEqual((yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items, []);
        const existing = initialTodos.items[0];
        assert.ok(existing);
        yield* projectSessionOperations.start({
          ...input,
          sessionId: "known-outcome",
          todoId: existing.id,
          name: "Startup",
        });
        const { items } = yield* projectTodos.list("/project");
        assert.deepEqual(items[0]?.associations, [
          { kind: "session", sessionId: "known-outcome", title: "Startup" },
        ]);
        assert.deepEqual(items.slice(1), admitted.slice(1));
        assert.deepEqual(prompts, ["new-outcome", "known-outcome"]);
        assert.deepEqual(warnings, []);
      }).pipe(
        Effect.provide(
          Layer.merge(
            makeLayer(undefined, {
              applicationLayer: projectTodoLayer({ initialTodos }),
              runtime: (options) =>
                fakeRuntime(options, async () => {
                  prompts.push(options.sessionId ?? "unknown");
                }),
            }),
            Logger.layer([
              Logger.make(({ message }) => {
                if (String(message).includes("Accepted session could not be recorded"))
                  warnings.push(String(message));
              }),
            ]),
          ),
        ),
      );
    },
  );

  for (const failure of ["full list", "storage failure"] as const) {
    const bookkeepingLayer = () =>
      projectTodoLayer({
        ...(failure === "full list"
          ? { initialTodos: fullProjectTodos(), initialCakeChatTodos: fullProjectTodos() }
          : { failSave: true }),
      });

    const clientId = "0f4a7d2e-3b1c-4e5f-8a9b-1c2d3e4f5a6b";
    it.effect(`returns the accepted ordinary turn despite to-do ${failure}`, () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const started = yield* Deferred.make<void>();
        let starts = 0;
        const logs: unknown[] = [];
        yield* Effect.gen(function* () {
          const turnId = yield* projectSessionOperations.start({
            sessionId: "accepted-session",
            workingDirectory: "/project",
            text: "Do the work",
            attachments: [],
            renderUserMessageAsMarkdown: false,
            ...(failure === "full list" ? { clientId } : null),
          });
          if (failure === "full list") assert.equal(turnId, clientId);
          yield* Deferred.await(started);
          const record = yield* (yield* RuntimeRecoveryStorage).get("accepted-session");
          assert.equal(record?.sessionId, "accepted-session");
          assert.deepEqual(
            record?.inputs.map((input) => input.turnId),
            [turnId],
          );
          assert.equal(starts, 1);
          const warnings = logs
            .map(String)
            .filter((message) => message.includes("Accepted session could not be recorded"));
          assert.equal(warnings.length, 1);
          assert.match(
            warnings[0]!,
            failure === "full list" ? /To-do list is full/ : /To-do disk unavailable/,
          );
          yield* Deferred.succeed(gate, undefined);
        }).pipe(
          Effect.provide(
            makeLayer(undefined, {
              applicationLayer: bookkeepingLayer(),
              prompt: () => {
                starts += 1;
                return Effect.runPromise(
                  Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(gate))),
                );
              },
            }).pipe(
              Layer.provideMerge(
                Logger.layer([
                  Logger.make((entry) => {
                    logs.push(entry.message);
                  }),
                ]),
              ),
            ),
          ),
        );
      }),
    );

    it.effect(`returns the created fork despite to-do ${failure}`, () => {
      let forks = 0;
      const logs: unknown[] = [];
      return Effect.gen(function* () {
        const result = yield* projectSessionContinuations.fork({
          target: { sessionId: "session-1", workingDirectory: "/project" },
          entryId: "entry-1",
        });
        assert.deepEqual(result, { sessionId: "forked" });
        assert.equal(forks, 1);
        const warnings = logs
          .map(String)
          .filter((message) => message.includes("Accepted session could not be recorded"));
        assert.equal(warnings.length, 1);
        assert.match(
          warnings[0]!,
          failure === "full list" ? /To-do list is full/ : /To-do disk unavailable/,
        );
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            applicationLayer: bookkeepingLayer(),
            onForkTitle: () => {
              forks += 1;
            },
          }).pipe(
            Layer.provideMerge(
              Logger.layer([
                Logger.make((entry) => {
                  logs.push(entry.message);
                }),
              ]),
            ),
          ),
        ),
      );
    });

    it.effect(
      `returns a started independent session despite project/global to-do ${failure}`,
      () => {
        let starts = 0;
        let createdSessionId: string | undefined;
        const logs: unknown[] = [];
        return Effect.gen(function* () {
          const result = yield* createPrompted({
            projectPath: "/project",
            name: "Independent work",
            initialPrompt: "Do the work",
            model: { provider: "test", modelId: "test", thinkingLevel: "off", fastMode: false },
            requester: { kind: "cake-chat", sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
          });
          assert.equal(result.ok, true);
          assert.equal(result.status, "started");
          assert.equal(result.sessionId, createdSessionId);
          assert.equal(result.deepLink, `cake://session/${createdSessionId}`);
          assert.equal(starts, 1);
          // The same unavailable storage can also warn while marking the finished turn unread.
          const bookkeepingLogs = logs.filter((log) =>
            String(log).includes("Accepted session could not be recorded"),
          );
          assert.equal(bookkeepingLogs.length, 2);
          for (const log of bookkeepingLogs)
            assert.match(
              String(log),
              failure === "full list" ? /To-do list is full/ : /To-do disk unavailable/,
            );
        }).pipe(
          Effect.provide(
            makeLayer(undefined, {
              applicationLayer: bookkeepingLayer(),
              runtime: (options) => {
                createdSessionId = options.sessionId;
                return fakeRuntime(options, async () => {
                  starts += 1;
                });
              },
            }).pipe(
              Layer.provideMerge(
                Logger.layer([
                  Logger.make((entry) => {
                    logs.push(entry.message);
                  }),
                ]),
              ),
            ),
          ),
        );
      },
    );
  }

  it.effect.each(["global", "project"] as const)(
    "explicit todoId admits concurrent sessions into one %s outcome without phase tasks",
    (scopeKind) =>
      Effect.gen(function* () {
        const scope = scopeKind === "global" ? CAKE_CHAT_TODO_SCOPE : "/project";
        const task = yield* projectTodos.create(scope, {
          title: "One outcome",
          description: "Investigate, implement and review.",
        });
        const results = yield* Effect.all(
          ["Implementation", "Review"].map((name) =>
            createPrompted({
              projectPath: "/project",
              todoId: task.id,
              name,
              initialPrompt: "Complete this phase of the outcome.",
              model: { provider: "test", modelId: "test", thinkingLevel: "off", fastMode: false },
              source: {
                kind: "cake-chat",
                sessionId:
                  scopeKind === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project"),
                title: "Chat",
              },
              requester: {
                kind: "cake-chat",
                sessionId:
                  scopeKind === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project"),
                title: "Chat",
              },
            }),
          ),
          { concurrency: "unbounded" },
        );
        const items = [
          ...(yield* projectTodos.list("/project")).items,
          ...(yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items,
        ];
        assert.equal(items.length, 1);
        assert.equal(items[0]?.id, task.id);
        assert.deepEqual(
          new Set(
            items[0]?.associations.map((link) =>
              link.kind === "session" ? link.sessionId : "wrong-kind",
            ),
          ),
          new Set(results.map((result) => result.sessionId)),
        );
        assert.equal(items[0]?.state, "open");
      }).pipe(Effect.provide(makeLayer(undefined, { applicationLayer: projectTodoLayer() }))),
  );

  it.effect.each(["a source", "the user closed", "another project's", "a peer's"] as const)(
    "work that a session starts stays out of %s to-do",
    (kind) =>
      Effect.gen(function* () {
        const caller = crypto.randomUUID();
        const link = { kind: "session" as const, sessionId: caller, title: "Design" };
        yield* upsertProject("/other", "Other");
        const scope = kind === "another project's" ? "/other" : "/project";
        const task = yield* seedHistoricalTodo(scope, {
          title: "Design",
          description: "",
          associations: [
            kind === "a source"
              ? { kind: "source", ref: sessionLink(caller), title: "Design" }
              : kind === "a peer's"
                ? { ...link, sessionId: crypto.randomUUID() }
                : link,
          ],
        });
        if (kind === "the user closed")
          yield* projectTodos.update(
            scope,
            { id: task.id, expectedRevision: task.revision, state: "done" },
            true,
          );
        const before = yield* projectTodos.read(scope, task.id);
        const result = yield* createPrompted({
          projectPath: "/project",
          name: "Build",
          initialPrompt: "Build it.",
          model: { provider: "test", modelId: "test", thinkingLevel: "off", fastMode: false },
          source: { kind: "project-session", sessionId: caller, title: "Design" },
        });
        assert.equal("todoId" in result, false);
        assert.deepEqual(yield* projectTodos.read(scope, task.id), before);
        const own = yield* projectTodos.ofSession(result.sessionId);
        assert.equal(own?.title, "Build");
        assert.notEqual(own?.id, task.id);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            applicationLayer: projectTodoLayer(),
            locate: (_id, { cwd }) => Effect.succeed(cwd === "/project" ? "active" : undefined),
          }),
        ),
      ),
  );

  it.effect.each(["invalid", "unknown", "done", "wrong-project", "inaccessible"] as const)(
    "explicit %s todoId fails before any runtime/session/task admission",
    (kind) => {
      let constructions = 0;
      return Effect.gen(function* () {
        const task = yield* projectTodos.create(
          kind === "inaccessible" ? CAKE_CHAT_TODO_SCOPE : "/project",
          { title: "Existing", description: "Keep the original." },
        );
        if (kind === "done")
          yield* projectTodos.update("/project", {
            id: task.id,
            expectedRevision: task.revision,
            state: "done",
          });
        const before = (yield* ApplicationState).snapshot();
        const failure = yield* createPrompted({
          projectPath: "/project",
          todoId:
            kind === "invalid" ? "not-a-uuid" : kind === "unknown" ? crypto.randomUUID() : task.id,
          source: {
            kind: "cake-chat",
            sessionId: projectChatSessionId(kind === "wrong-project" ? "/other" : "/project"),
            title: "Chat",
          },
          name: "Do not launch",
          initialPrompt: "Invalid task reference.",
          model: { provider: "test", modelId: "test", thinkingLevel: "off", fastMode: false },
        }).pipe(Effect.flip);
        assert.ok(failure.message);
        assert.equal(constructions, 0);
        assert.deepEqual((yield* ApplicationState).snapshot(), before);
        assert.equal((yield* (yield* SessionFamilyStorage).state()).spawnedSessions.length, 0);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            applicationLayer: projectTodoLayer(),
            runtime: (options) => {
              constructions++;
              return fakeRuntime(options);
            },
          }),
        ),
      );
    },
  );

  it.effect.each([
    { integration: "cloud", capabilities: { remoteWorkspace: true } },
    { integration: "local", capabilities: { tools: true } },
  ])(
    "gates local worktree creation for a $integration integration",
    ({ integration, capabilities }) => {
      let checkouts = 0;
      return Effect.gen(function* () {
        yield* (yield* IntegrationRegistry).register({
          id: integration,
          name: integration,
          capabilities,
          open: async () => {
            throw new Error("must not open");
          },
        });
        const worktrees = yield* ManagedWorktrees;
        const failure = yield* createPrompted({
          projectPath: "/project",
          name: "Remote work",
          initialPrompt: "Work in the cloud",
          worktreeName: "remote-work",
          model: {
            integration,
            provider: "",
            modelId: "",
            thinkingLevel: "off",
            fastMode: false,
          },
        }).pipe(
          Effect.provideService(ManagedWorktrees, {
            ...worktrees,
            createCheckout: () => {
              checkouts++;
              return Effect.fail(
                new ManagedWorktreeError({ operation: "create", message: "checkout attempted" }),
              );
            },
          }),
          Effect.flip,
        );
        if (integration === "cloud") {
          assert.match(failure.message, /cloud workspace; omit worktreeName/);
          assert.equal(checkouts, 0);
        } else {
          assert.match(failure.message, /checkout attempted/);
          assert.equal(checkouts, 1);
        }
      }).pipe(Effect.provide(makeLayer()));
    },
  );

  it.effect.each(["sessions", "user"] as const)(
    "explicit todoId on %s-completed work reopens only automatic completion for the next wave",
    (by) => {
      let constructions = 0;
      return Effect.gen(function* () {
        const first = crypto.randomUUID();
        const task = yield* projectTodos.create("/project", {
          title: "Multi-wave outcome",
          description: "The first wave is resolved.",
          associations: [{ kind: "session", sessionId: first, title: "First wave" }],
        });
        if (by === "sessions") yield* projectTodos.completeResolved("/project", [task]);
        else
          yield* projectTodos.mutateUser("/project", {
            _tag: "SetState",
            id: task.id,
            expectedRevision: task.revision,
            state: "done",
          });
        assert.equal((yield* projectTodos.read("/project", task.id)).completion?.by, by);
        const before = (yield* ApplicationState).snapshot();
        const chat = {
          kind: "cake-chat" as const,
          sessionId: projectChatSessionId("/project"),
          title: "Chat",
        };
        const launch = createPrompted({
          projectPath: "/project",
          todoId: task.id,
          source: chat,
          requester: chat,
          name: "Second wave",
          initialPrompt: "Continue the outcome.",
          model: { provider: "test", modelId: "test", thinkingLevel: "off", fastMode: false },
        });
        if (by === "user") {
          const failure = yield* launch.pipe(Effect.flip);
          assert.match(failure.message, /Human Done/);
          assert.equal(constructions, 0);
          assert.deepEqual((yield* ApplicationState).snapshot(), before);
          return;
        }
        const { sessionId } = yield* launch;
        const item = yield* projectTodos.read("/project", task.id);
        assert.equal(item.state, "open");
        assert.equal(item.completion, undefined);
        assert.deepEqual(
          item.associations.map((link) => (link.kind === "session" ? link.sessionId : link.kind)),
          [first, sessionId],
        );
        assert.equal((yield* projectTodos.list("/project")).items.length, 1);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            applicationLayer: projectTodoLayer(),
            runtime: (options) => {
              constructions++;
              return fakeRuntime(options);
            },
          }),
        ),
      );
    },
  );

  it.effect(
    "explicit renderer start reuses an existing outcome through the application boundary",
    () =>
      Effect.gen(function* () {
        const task = yield* projectTodos.create("/project", {
          title: "Existing",
          description: "Do not split phases.",
        });
        yield* projectSessionOperations.start({
          sessionId: "explicit-start",
          renderUserMessageAsMarkdown: true,
          workingDirectory: "/project",
          todoId: task.id,
          text: "Implementation",
          attachments: [],
          name: "Implementation",
        });
        const items = (yield* projectTodos.list("/project")).items;
        assert.equal(items.length, 1);
        assert.deepEqual(items[0]?.associations, [
          { kind: "session", sessionId: "explicit-start", title: "Implementation" },
        ]);
      }).pipe(Effect.provide(makeLayer(undefined, { applicationLayer: projectTodoLayer() }))),
  );

  it.effect.each(["global chat", "project chat", "user", "on behalf"] as const)(
    "sessions.create from %s creates exactly one Project-owned to-do and queues the original task once",
    (source) => {
      const requests: ProjectTodoInitialDescription[] = [];
      let launches = 0;
      return Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        yield* Effect.gen(function* () {
          const result = yield* createPrompted({
            projectPath: "/project",
            name: "Startup improvement",
            ...(source === "on behalf" ? { purpose: "user" as const } : null),
            initialPrompt: "Reduce startup latency without changing behavior.",
            model: { provider: "test", modelId: "test", thinkingLevel: "off", fastMode: false },
            ...(source === "user"
              ? {}
              : {
                  requester: {
                    kind: "cake-chat" as const,
                    sessionId:
                      source === "global chat"
                        ? CAKE_CHAT_SESSION_ID
                        : projectChatSessionId("/project"),
                    title: "Chat",
                  },
                }),
          });
          const items = (yield* projectTodos.list("/project")).items;
          assert.equal(items.length, 1);
          assert.deepEqual(items[0]?.associations, [
            { kind: "session", sessionId: result.sessionId, title: "Startup improvement" },
          ]);
          assert.equal((yield* projectTodos.list(CAKE_CHAT_TODO_SCOPE)).items.length, 0);
          assert.equal(requests.length, 1);
          assert.equal(requests[0]?.scope, "/project");
          assert.equal(requests[0]?.id, items[0]?.id);
          assert.equal(requests[0]?.brief, "Reduce startup latency without changing behavior.");
          assert.equal(result.status, "started");
          assert.equal(
            (yield* (yield* SessionFamilyStorage).state()).sessionPurposes?.find(
              (item) => item.sessionId === result.sessionId,
            )?.purpose,
            source === "user" || source === "on behalf" ? "user" : "delegated",
          );
          // The accepted runtime turn starts independently of description work.
          const record = yield* (yield* RuntimeRecoveryStorage).get(result.sessionId);
          assert.ok(record);
          yield* Deferred.await(started);
          assert.equal(launches, 1);
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(undefined, {
                applicationLayer: projectTodoLayer(),
                runtime: (options) =>
                  fakeRuntime(options, async () => {
                    launches++;
                    await Effect.runPromise(Deferred.succeed(started, undefined));
                  }),
              }),
              Layer.mock(ProjectTodoReports, {
                offerInitial: (request) =>
                  Effect.sync(() => {
                    requests.push(request);
                  }),
              }),
            ),
          ),
        );
      });
    },
  );

  it.effect("preserves ordinary pre-admission configuration failure without starting work", () => {
    let starts = 0;
    return Effect.gen(function* () {
      const error = yield* projectSessionOperations
        .start({
          sessionId: "not-admitted",
          workingDirectory: "/project",
          text: "Do the work",
          attachments: [],
          renderUserMessageAsMarkdown: false,
          configuration: {
            provider: "test",
            modelId: "test",
            thinkingLevel: "off",
            fastMode: false,
          },
        })
        .pipe(Effect.flip);
      assert.equal(error._tag, "ProjectSessionError");
      assert.match(error.message, /Configuration unavailable/);
      assert.equal(starts, 0);
      assert.equal(yield* (yield* RuntimeRecoveryStorage).get("not-admitted"), undefined);
      assert.deepEqual((yield* projectTodos.list("/project")).items, []);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          sessionExists: false,
          applicationLayer: projectTodoLayer(),
          runtime: (options) => ({
            ...fakeRuntime(options, async () => {
              starts += 1;
            }),
            applyConfiguration: async () => {
              throw new Error("Configuration unavailable");
            },
          }),
        }),
      ),
    );
  });

  it.effect(
    "a failed explicit launch releases only its reservation and keeps the existing outcome and findings",
    () =>
      Effect.gen(function* () {
        const original = {
          kind: "source" as const,
          ref: "https://example.test/findings",
          title: "Findings",
        };
        const task = yield* projectTodos.create("/project", {
          title: "Outcome",
          description: "Keep findings.",
          associations: [original],
        });
        const failure = yield* createPrompted({
          projectPath: "/project",
          todoId: task.id,
          name: "Implementation",
          initialPrompt: "Implement findings.",
          model: { provider: "test", modelId: "test", thinkingLevel: "off", fastMode: false },
        }).pipe(Effect.flip);
        assert.match(failure.message, /Configuration unavailable/);
        const items = (yield* projectTodos.list("/project")).items;
        assert.equal(items.length, 1);
        assert.equal(items[0]?.state, "open");
        assert.deepEqual(items[0]?.associations, [original]);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            sessionExists: false,
            applicationLayer: projectTodoLayer(),
            runtime: (options) => ({
              ...fakeRuntime(options),
              applyConfiguration: async () => {
                throw new Error("Configuration unavailable");
              },
            }),
          }),
        ),
      ),
  );

  it.effect("preserves fork creation failure without to-do bookkeeping", () => {
    let forks = 0;
    return Effect.gen(function* () {
      const error = yield* projectSessionContinuations
        .fork({
          target: { sessionId: "session-1", workingDirectory: "/project" },
          entryId: "entry-1",
        })
        .pipe(Effect.flip);
      assert.equal(error._tag, "ProjectSessionError");
      assert.match(error.message, /Fork unavailable/);
      assert.equal(forks, 1);
      assert.equal((yield* projectTodos.list("/project")).items.length, 0);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          runtime: (options) => ({
            ...fakeRuntime(options),
            fork: async () => {
              forks += 1;
              throw new Error("Fork unavailable");
            },
          }),
        }),
      ),
    );
  });

  it.effect("gives forks the next numbered copy title", () => {
    let forkTitle: string | undefined;
    const activeCatalogs: string[] = [];
    const resolvedCatalogs: string[] = [];
    const catalogEntry = (id: string, title: string): PiSessionSummary => ({
      id,
      title,
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-02T00:00:00.000Z",
      messageCount: 2,
      resolved: false,
    });

    return Effect.gen(function* () {
      yield* projectSessionContinuations.fork({
        target: { sessionId: "session-1", workingDirectory: "/project" },
        entryId: "assistant-entry",
      });

      assert.equal(forkTitle, "Renamed source (3)");
      const items = (yield* projectTodos.list("/project")).items;
      assert.equal(items.length, 1);
      assert.equal(items[0]?.title, forkTitle);
      assert.deepEqual(items[0]?.associations, [
        { kind: "session", sessionId: "forked", title: forkTitle },
      ]);
      assert.deepEqual(activeCatalogs, ["/project"]);
      assert.deepEqual(resolvedCatalogs, ["/project"]);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          catalog: () =>
            Stream.fromIterable([
              catalogEntry("unrelated-title", "Unrelated title"),
              catalogEntry("fork-1", "Renamed source (1)"),
            ]),
          resolvedCatalog: () => Stream.make(catalogEntry("fork-2", "Renamed source (2)")),
          catalogTitle: () => "Renamed source",
          onCatalog: (workingDirectory) => activeCatalogs.push(workingDirectory),
          onResolvedCatalog: (workingDirectory) => resolvedCatalogs.push(workingDirectory),
          worktreeRecords: [
            {
              projectPath: "/project",
              worktreePath: "/project-worktree",
              branch: "agent/unrelated",
              baseBranch: "main",
              createdAt: "2026-01-01T00:00:00.000Z",
              state: "active",
            },
          ],
          onForkTitle: (title) => {
            forkTitle = title;
          },
        }),
      ),
    );
  });

  it.effect(
    "uses the agent fork title for its linked to-do fallback and queues its continuation brief",
    () => {
      const requests: ProjectTodoInitialDescription[] = [];
      return Effect.gen(function* () {
        yield* projectSessionContinuations.fork({
          target: { sessionId: "session-1", workingDirectory: "/project" },
          entryId: "assistant-entry",
          title: "Implement startup fix",
          prompt: "Implement the measured startup improvement and verify it.",
        });
        const [item] = (yield* projectTodos.list("/project")).items;
        assert.equal(item?.title, "Implement startup fix");
        assert.equal(item?.description, "");
        assert.equal(requests.length, 1);
        assert.equal(
          requests[0]?.brief,
          "Implement the measured startup improvement and verify it.",
        );
      }).pipe(
        Effect.provide(
          Layer.merge(
            makeLayer(),
            Layer.mock(ProjectTodoReports, {
              offerInitial: (request) =>
                Effect.sync(() => {
                  requests.push(request);
                }),
            }),
          ),
        ),
      );
    },
  );

  it.effect("associates only the fork runtime's reachable artifact revisions", () => {
    const pointer: ArtifactPointer = {
      protocol: "cake.artifact/v1",
      lineageId: "artifact-before-entry",
      revision: 2,
      kind: "table",
      digest: "a".repeat(64),
      stableRef: "cake://artifact/artifact-before-entry",
      exactRef: "cake://artifact/artifact-before-entry@r2",
    };
    let inherited: ReadonlyArray<ArtifactPointer> | undefined;
    let link: ArtifactLink | undefined;

    return Effect.gen(function* () {
      yield* projectSessionContinuations.fork({
        target: { sessionId: "session-1", workingDirectory: "/project" },
        entryId: "assistant-entry",
      });

      assert.deepEqual(inherited, [pointer]);
      assert.deepEqual(link?.target, { type: "session", sessionId: "forked" });
      assert.deepEqual(link?.selection, { mode: "pinned", revision: 2 });
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          forkArtifactPointers: [pointer],
          onArtifactLink: (createdLink) => {
            link = createdLink;
          },
          onInheritFork: (
            sourceWorkingDirectory,
            sourceSessionId,
            destinationWorkingDirectory,
            destinationSessionId,
            pointers,
          ) => {
            assert.equal(sourceWorkingDirectory, "/project");
            assert.equal(sourceSessionId, "session-1");
            assert.equal(destinationWorkingDirectory, "/project");
            assert.equal(destinationSessionId, "forked");
            inherited = pointers;
          },
        }),
      ),
    );
  });

  it.effect("keeps a fork from a family member standalone with exact pinned links", () => {
    const pointer: ArtifactPointer = {
      protocol: "cake.artifact/v1",
      lineageId: "family-artifact",
      revision: 3,
      kind: "markdown",
      digest: "b".repeat(64),
      stableRef: "cake://artifact/family-artifact",
      exactRef: "cake://artifact/family-artifact@r3",
    };
    let inherited: ReadonlyArray<ArtifactPointer> | undefined;
    let link: ArtifactLink | undefined;

    return Effect.gen(function* () {
      const result = yield* projectSessionContinuations.fork({
        target: { sessionId: "session-1", workingDirectory: "/project" },
        entryId: "assistant-entry",
      });

      assert.equal(result.sessionId, "forked");
      assert.deepEqual(inherited, [pointer]);
      assert.deepEqual(link?.target, { type: "session", sessionId: "forked" });
      assert.deepEqual(link?.selection, { mode: "pinned", revision: 3 });
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          family: {
            familyId: "family-1",
            parentSessionId: "session-1",
            projectPath: "/project",
            workingDirectory: "/project",
            createdAt: "2026-01-01T00:00:00.000Z",
            children: [
              {
                sessionId: "child",
                requestId: "request-child",
                createdAt: "2026-01-01T00:00:01.000Z",
              },
            ],
          },
          forkArtifactPointers: [pointer],
          onArtifactLink: (createdLink) => {
            link = createdLink;
          },
          onInheritFork: (_sourcePath, _sourceId, _destinationPath, destinationId, pointers) => {
            assert.equal(destinationId, "forked");
            inherited = pointers;
          },
        }),
      ),
    );
  });

  it.effect(
    "forks a resolved session into an active copy while keeping its source resolved",
    () => {
      let runtimeConstructions = 0;
      let restores = 0;
      let archives = 0;
      const copy = vi
        .spyOn(projectSessionLocations, "forkToWorkingDirectory")
        .mockImplementation((input) =>
          Effect.sync(() => {
            assert.equal(input.source.sessionDirectory, "/sessions");
            assert.equal(input.destination.sessionDirectory, "/sessions");
            return {
              sessionId: "forked",
              sessionFile: "/sessions/forked.jsonl",
              artifactPointers: [],
            };
          }),
        );
      return Effect.gen(function* () {
        const target = { sessionId: "session-1", workingDirectory: "/project" };
        const result = yield* projectSessionContinuations.fork({
          target,
          entryId: "assistant-entry",
        });
        const source = yield* projectSessionMetadata.inspect(target);

        assert.equal(result.sessionId, "forked");
        assert.equal(source.resolved, true);
        assert.equal(runtimeConstructions, 0);
        assert.equal(restores, 0);
        assert.equal(archives, 0);
        assert.equal(copy.mock.calls.length, 1);
      }).pipe(
        Effect.ensuring(Effect.sync(() => copy.mockRestore())),
        Effect.provide(
          makeLayer(defaultApplicationState(), {
            resolvedOnDisk: true,
            onCreateRuntime: () => runtimeConstructions++,
            onRestore: () => restores++,
            onArchive: () => archives++,
          }),
        ),
      );
    },
  );

  it.effect("restores a resolved session before tool pruning", () => {
    let runtimeConstructions = 0;
    let restores = 0;
    return Effect.gen(function* () {
      const target = { sessionId: "session-1", workingDirectory: "/project" };
      const result = yield* projectSessionContinuations.toolPrune({
        target,
        entryId: "assistant-entry",
      });
      const source = yield* projectSessionMetadata.inspect(target);

      assert.equal(result.sessionId, "session-1");
      assert.equal(source.resolved, false);
      assert.equal(runtimeConstructions, 1);
      assert.equal(restores, 1);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          resolvedOnDisk: true,
          onCreateRuntime: () => runtimeConstructions++,
          onRestore: () => restores++,
        }),
      ),
    );
  });

  it.effect("maps restore location failures to the restore operation", () =>
    Effect.gen(function* () {
      const failure = yield* projectSessionLifecycle
        .restore({ sessionId: "missing", workingDirectory: "/missing" })
        .pipe(Effect.flip);
      assert.equal(failure.operation, "restore");
      assert.match(failure.message, /could not find Project Session missing/);
    }).pipe(Effect.provide(makeLayer(undefined, { sessionExists: false }))),
  );

  it.effect(
    "resolves a located idle session and records resolution without a Pi runtime or merge",
    () => {
      let runtimeConstructions = 0;
      let archives = 0;
      const activity: ActivityKind[] = [];
      return Effect.gen(function* () {
        yield* projectSessionLifecycle.resolve({
          sessionId: "session-1",
          workingDirectory: "/project",
        });
        assert.equal(runtimeConstructions, 0);
        assert.equal(archives, 1);
        assert.deepEqual(activity, ["resolution"]);
      }).pipe(
        Effect.provideService(ActivityHistory, {
          record: ({ kind }) => {
            activity.push(kind);
          },
          list: () => Effect.succeed([]),
        }),
        Effect.provide(
          makeLayer(defaultApplicationState(), {
            onCreateRuntime: () => runtimeConstructions++,
            onArchive: () => archives++,
          }),
        ),
      );
    },
  );

  it.effect(
    "resolves multiple standalone sessions from IDs and publishes one coherent transition",
    () => {
      const archived: string[] = [];
      const changes: SessionCatalogChange[] = [];
      let idScans = 0;
      let catalogScans = 0;
      let scansBeforeResolving: number | undefined;
      return Effect.gen(function* () {
        const result = yield* projectSessionLifecycle.resolveWorkingDirectory("/worktree");
        assert.equal(result.projectPath, "/project");
        assert.deepEqual(result.resolvedSessionIds, ["worktree-1", "worktree-2"]);
        assert.deepEqual(result.failures, []);
        assert.deepEqual(archived, ["worktree-1", "worktree-2"]);
        assert.equal(idScans, 1);
        // Only cleanup asks the catalog, for sessions that still use the worktree.
        assert.equal(scansBeforeResolving, 0);
        assert.deepEqual(changes, [
          {
            _tag: "ProjectSessionsTransitioned",
            sessions: [
              { sessionId: "worktree-1", workingDirectory: "/worktree" },
              { sessionId: "worktree-2", workingDirectory: "/worktree" },
            ],
            projectPath: "/project",
            resolved: true,
          },
        ]);
      }).pipe(
        Effect.provide(
          makeLayer(defaultApplicationState(), {
            locations: [
              {
                projectPath: "/project",
                projectName: "Project",
                workingDirectory: "/worktree",
                sessionDirectory: "/worktree-sessions",
                resolvedSessionDirectory: "/resolved-sessions",
              },
              {
                projectPath: "/other",
                projectName: "Other",
                workingDirectory: "/other",
                sessionDirectory: "/other-sessions",
                resolvedSessionDirectory: "/resolved-sessions",
              },
            ],
            sessionIds: (workingDirectory) =>
              workingDirectory === "/worktree"
                ? Stream.fromIterable(["worktree-1", "worktree-2"])
                : Stream.make("other-1"),
            onSessionIds: () => idScans++,
            onCatalog: () => catalogScans++,
            onCatalogChange: (change) => changes.push(change),
            onArchive: (sessionId) => {
              scansBeforeResolving ??= catalogScans;
              archived.push(sessionId);
            },
          }),
        ),
      );
    },
  );

  it.effect(
    "publishes standalone batch committed IDs even when the last checkout cleanup fails",
    () => {
      const changes: SessionCatalogChange[] = [];
      return Effect.gen(function* () {
        const result = yield* projectSessionLifecycle.resolveWorkingDirectory("/worktree");
        assert.deepEqual(result.resolvedSessionIds, ["first", "second"]);
        assert.deepEqual(result.failures, []);
        assert.equal(result.cleanupFailures.length, 1);
        assert.deepEqual(result.cleanupFailures[0]?.resolvedSessionIds, ["second"]);
        assert.deepEqual(changes, [
          {
            _tag: "ProjectSessionsTransitioned",
            projectPath: "/project",
            sessions: [
              { sessionId: "first", workingDirectory: "/worktree" },
              { sessionId: "second", workingDirectory: "/worktree" },
            ],
            resolved: true,
          },
        ]);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            locations: [
              {
                projectPath: "/project",
                projectName: "Project",
                workingDirectory: "/worktree",
                sessionDirectory: "/sessions",
                resolvedSessionDirectory: "/resolved-sessions",
              },
            ],
            worktreeRecords: [
              {
                projectPath: "/project",
                worktreePath: "/worktree",
                branch: "agent/work",
                baseBranch: "main",
                state: "landed",
                createdAt: "2026-01-01",
              },
            ],
            sessionIds: () => Stream.make("first", "second"),
            catalog: () => Stream.make(sessionSummary("first"), sessionSummary("second")),
            cleanupFailure: true,
            onCatalogChange: (change) => changes.push(change),
          }),
        ),
      );
    },
  );

  it.effect("resolves a family by archiving only its root", () => {
    const events: string[] = [];
    const family = {
      familyId: "family-1",
      parentSessionId: "parent",
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          sessionId: "child",
          requestId: "request-1",
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    return Effect.gen(function* () {
      const result = yield* projectSessionLifecycle.resolveWorkingDirectory("/project");
      assert.deepEqual(result.resolvedSessionIds, ["parent", "child"]);
      assert.deepEqual(result.failures, []);
      assert.deepEqual(events, ["archive:parent"]);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          family,
          sessionIds: () => Stream.fromIterable(["child", "parent"]),
          onArchive: (sessionId) => events.push(`archive:${sessionId}`),
        }),
      ),
    );
  });

  describe("resolution closes reported results", () => {
    const coordinator = projectChatSessionId("/project");
    const report = (sessionId: string, id: string, entry = "final") =>
      completionInbox.queue({
        id,
        coordinatorSessionId: coordinator,
        sessionId,
        title: `Task ${sessionId}`,
        summary: "Ready to merge",
        resultMessageRef: `cake://session/${sessionId}?message=${entry}`,
        reportedAt: "2026-01-01T00:00:00.000Z",
        status: "completed",
        kind: "ready",
      });
    const open = Effect.gen(function* () {
      const state = yield* (yield* SessionFamilyStorage).state();
      return {
        results: (state.completionInbox ?? []).flatMap((item) =>
          item.closed ? [] : [item.sessionId],
        ),
        digest: (state.coordinatorDigest ?? []).map((item) => item.sessionId),
      };
    });

    it.effect(
      "the landing resolution (auto-merge, merge-and-resolve) ends the review, not the delivery; restore keeps it closed",
      () =>
        Effect.gen(function* () {
          yield* report("worktree-1", "turn-1");
          yield* report("other-1", "turn-other");
          assert.deepEqual(yield* open, {
            results: ["worktree-1", "other-1"],
            digest: ["worktree-1", "other-1"],
          });
          // WorktreeLandingCompletion resolves landed work through exactly this operation.
          const result = yield* projectSessionLifecycle.resolveWorkingDirectory("/worktree");
          assert.deepEqual(result.resolvedSessionIds, ["worktree-1"]);
          const afterResolve = {
            results: ["other-1"],
            digest: ["worktree-1", "other-1"],
          };
          assert.deepEqual(yield* open, afterResolve);
          // Restoring reopens the conversation, not results of already-landed work.
          yield* projectSessionLifecycle.restore({
            sessionId: "worktree-1",
            workingDirectory: "/worktree",
          });
          assert.deepEqual(yield* open, afterResolve);
          // Work after the restore reports a new result.
          yield* report("worktree-1", "turn-2", "after-restore");
          assert.deepEqual((yield* open).results, ["other-1", "worktree-1"]);
        }).pipe(
          Effect.provide(
            Layer.merge(
              makeLayer(defaultApplicationState(), {
                locations: [
                  {
                    projectPath: "/project",
                    projectName: "Project",
                    workingDirectory: "/worktree",
                    sessionDirectory: "/worktree-sessions",
                    resolvedSessionDirectory: "/resolved-sessions",
                  },
                ],
                sessionIds: (workingDirectory) =>
                  workingDirectory === "/worktree" ? Stream.make("worktree-1") : Stream.empty,
              }),
              familyStorageHarness().layer,
            ),
          ),
        ),
    );

    it.effect("sessions.resolve on a family root ends the review of every member's results", () =>
      Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        yield* storage.addChild({
          familyId: "family-1",
          parentSessionId: "parent",
          parentWorkingDirectory: "/project",
          childSessionId: "child",
          childWorkingDirectory: "/project",
          requestId: "request-1",
          projectPath: "/project",
          createdAt: "2026-01-01T00:00:00.000Z",
        });
        yield* report("parent", "parent-turn");
        yield* report("child", "child-turn");
        yield* projectSessionLifecycle.resolve({ sessionId: "parent" });
        assert.deepEqual(yield* open, { results: [], digest: ["parent", "child"] });
      }).pipe(Effect.provide(Layer.merge(makeLayer(), familyStorageHarness().layer))),
    );
  });

  it.effect("publishes one active-catalog removal for a resolved Session Family", () => {
    const family = {
      familyId: "family-1",
      parentSessionId: "parent",
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          sessionId: "child",
          requestId: "request-1",
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    const session = (id: string): PiSessionSummary => ({
      id,
      title: id,
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-02T00:00:00.000Z",
      messageCount: 1,
      resolved: false,
    });
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const ready = yield* Deferred.make<void>();
      const fiber = yield* updates.pipe(
        Stream.tap((update) =>
          update._tag === "Snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(ready);

      yield* projectSessionLifecycle.resolve({ sessionId: "parent" });

      const observed = Array.from(yield* Fiber.join(fiber));
      assert.equal(observed[1]?._tag, "Event");
      if (observed[1]?._tag !== "Event") return;
      assert.deepEqual(observed[1].event, {
        _tag: "RemovedBatch",
        sessionIds: ["parent", "child"],
      });
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          family,
          catalog: () => Stream.fromIterable([session("parent"), session("child")]),
        }),
      ),
    );
  });

  it.effect("restores legacy child storage before making the root active", () => {
    const events: string[] = [];
    const family = {
      familyId: "family-1",
      parentSessionId: "parent",
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          sessionId: "child",
          requestId: "request-1",
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    return projectSessionLifecycle.restore({ sessionId: "parent" }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          assert.deepEqual(events, ["restore:child", "restore:parent"]);
        }),
      ),
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          family,
          initialResolvedSessionIds: ["parent", "child"],
          onRestore: (sessionId) => events.push(`restore:${sessionId}`),
        }),
      ),
    );
  });

  it.effect("resolving an already archived root never synchronizes child namespaces", () => {
    const archived: string[] = [];
    const family = {
      familyId: "family-1",
      parentSessionId: "parent",
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          sessionId: "child",
          requestId: "request-1",
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    return projectSessionLifecycle.resolve({ sessionId: "parent" }).pipe(
      Effect.tap(() =>
        Effect.gen(function* () {
          assert.deepEqual(archived, []);
          assert.deepEqual((yield* getState()).unreadSessionIds, []);
        }),
      ),
      Effect.provide(
        makeLayer(
          { ...defaultApplicationState(), unreadSessionIds: ["parent"] },
          {
            family,
            initialResolvedSessionIds: ["parent"],
            onArchive: (sessionId) => archived.push(sessionId),
          },
        ),
      ),
    );
  });

  it.effect("publishes only the root authority when restoring a family", () => {
    const changes: SessionCatalogChange[] = [];
    const family = {
      familyId: "family-1",
      parentSessionId: "parent",
      projectPath: "/project",
      workingDirectory: "/project",
      createdAt: "2026-01-01T00:00:00.000Z",
      children: [
        {
          sessionId: "child",
          requestId: "request-1",
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    return projectSessionLifecycle.restore({ sessionId: "parent" }).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          assert.deepEqual(changes, [
            {
              _tag: "ProjectSessionsTransitioned",
              sessions: [{ sessionId: "parent", workingDirectory: "/project" }],
              projectPath: "/project",
              resolved: false,
            },
          ]);
        }),
      ),
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          family,
          initialResolvedSessionIds: ["child"],
          onCatalogChange: (change) => changes.push(change),
        }),
      ),
    );
  });

  it.effect(
    "resolution preserves owned worker history, while explicit parent deletion removes only that ownership",
    () => {
      const deleted: string[] = [];
      return Effect.gen(function* () {
        const storage = (yield* SubagentCoordinator).storage;
        const owned = subagentHistoryFixture();
        const unrelated = subagentHistoryFixture({
          handleId: Schema.decodeUnknownSync(subagentsHandleId)(
            "00000000-0000-4000-8000-000000000002",
          ),
          privateSessionId: "other-private",
          parentSessionId: "other-parent",
        });
        yield* storage.history.update(owned);
        yield* storage.history.update(unrelated);
        yield* projectSessionLifecycle.resolve({ sessionId: "session-1" });
        assert.equal((yield* storage.history.list()).length, 2);
        assert.deepEqual(deleted, []);
        yield* projectSessionLifecycle.deleteResolved("session-1");
        assert.deepEqual(yield* storage.history.list(), [unrelated]);
        assert.deepEqual(deleted, ["session-1", owned.privateSessionId]);
      }).pipe(Effect.provide(makeLayer(undefined, { onDeleteArchive: (id) => deleted.push(id) })));
    },
  );

  it.effect(
    "project deletion cleans released workers owned by both active and resolved parents",
    () => {
      const deleted: string[] = [];
      return Effect.gen(function* () {
        const storage = (yield* SubagentCoordinator).storage;
        const owned = subagentHistoryFixture();
        const resolved = subagentHistoryFixture({
          handleId: Schema.decodeUnknownSync(subagentsHandleId)(
            "00000000-0000-4000-8000-000000000002",
          ),
          privateSessionId: "resolved-private",
          parentSessionId: "resolved-parent",
        });
        yield* storage.history.update(owned);
        yield* storage.history.update(resolved);
        yield* projectSessionLifecycle.deleteProjectSessions("/project", []);
        assert.deepEqual(yield* storage.history.list(), []);
        assert.ok(deleted.includes(owned.privateSessionId));
        assert.ok(deleted.includes(resolved.privateSessionId));
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            initialResolvedSessionIds: ["resolved-parent"],
            resolvedProjectEntries: [
              { sessionId: "resolved-parent", modifiedAt: "2026-01-02T00:00:00.000Z" },
            ],
            onDeleteArchive: (id) => deleted.push(id),
          }),
        ),
      );
    },
  );

  it.effect("preserves direct artifact links when resolved transcript deletion fails", () => {
    const removedArtifactTargets: ArtifactLinkTarget[] = [];
    let garbageCollections = 0;
    return Effect.gen(function* () {
      const workers = (yield* SubagentCoordinator).storage;
      const owned = subagentHistoryFixture();
      yield* workers.history.update(owned);
      const failure = yield* projectSessionLifecycle.deleteResolved("session-1").pipe(Effect.flip);
      assert.match(failure.message, /Cannot delete session-1/);
      assert.deepEqual(yield* workers.history.list(), [owned]);
      assert.deepEqual(removedArtifactTargets, []);
      assert.equal(garbageCollections, 0);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          resolvedOnDisk: true,
          archiveDeleteErrorSessionId: "session-1",
          onRemoveArtifactTarget: (target) => removedArtifactTargets.push(target),
          onArtifactGarbageCollection: () => garbageCollections++,
        }),
      ),
    );
  });

  it.effect("preserves family artifact links when family metadata deletion fails", () => {
    const removedArtifactTargets: ArtifactLinkTarget[] = [];
    let garbageCollections = 0;
    return Effect.gen(function* () {
      const failure = yield* projectSessionLifecycle
        .deleteProjectSessions("/project", [])
        .pipe(Effect.flip);
      assert.match(failure.message, /Cannot remove families for \/project/);
      assert.deepEqual(removedArtifactTargets, []);
      assert.equal(garbageCollections, 0);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          sessionExists: false,
          familyRemovalError: true,
          family: {
            familyId: "family-1",
            parentSessionId: "parent",
            projectPath: "/project",
            workingDirectory: "/project",
            createdAt: "2026-01-01T00:00:00.000Z",
            children: [],
          },
          onRemoveArtifactTarget: (target) => removedArtifactTargets.push(target),
          onArtifactGarbageCollection: () => garbageCollections++,
        }),
      ),
    );
  });

  it.effect("cleans session and family links only after their authorities commit", () => {
    const lifecycleOrder: string[] = [];
    return projectSessionLifecycle.deleteProjectSessions("/project", []).pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          assert.deepEqual(lifecycleOrder, [
            "session-authority:session-1",
            "session-link:session-1",
            "gc",
            "family-authority",
            "family-link:family-1",
            "gc",
          ]);
        }),
      ),
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          family: {
            familyId: "family-1",
            parentSessionId: "parent",
            projectPath: "/project",
            workingDirectory: "/project",
            createdAt: "2026-01-01T00:00:00.000Z",
            children: [],
          },
          onDeleteArchive: (sessionId) => lifecycleOrder.push(`session-authority:${sessionId}`),
          onRemoveArtifactTarget: (target) =>
            lifecycleOrder.push(
              target.type === "session"
                ? `session-link:${target.sessionId}`
                : `family-link:${target.familyId}`,
            ),
          onRemoveFamilyProject: () => lifecycleOrder.push("family-authority"),
          onArtifactGarbageCollection: () => lifecycleOrder.push("gc"),
        }),
      ),
    );
  });

  it.effect("requests conservative cleanup when link removal fails after deletion commits", () => {
    const lifecycleOrder: string[] = [];
    return Effect.gen(function* () {
      const failure = yield* projectSessionLifecycle.deleteResolved("session-1").pipe(Effect.flip);
      assert.match(failure.message, /Cannot remove artifact links/);
      assert.deepEqual(lifecycleOrder, ["session-authority", "link-cleanup-attempt", "gc"]);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          resolvedOnDisk: true,
          onDeleteArchive: () => lifecycleOrder.push("session-authority"),
          artifactRemovalFails: (target) => {
            if (target.type === "session") lifecycleOrder.push("link-cleanup-attempt");
            return target.type === "session";
          },
          onArtifactGarbageCollection: () => lifecycleOrder.push("gc"),
        }),
      ),
    );
  });

  it.effect("reports partial Working Directory resolution failures and batches successes", () => {
    const archived: string[] = [];
    const changes: SessionCatalogChange[] = [];
    return Effect.gen(function* () {
      const result = yield* projectSessionLifecycle.resolveWorkingDirectory("/project");
      assert.deepEqual(result.resolvedSessionIds, ["session-1"]);
      assert.deepEqual(result.failures, [
        { sessionIds: ["session-2"], message: "Cannot archive session-2" },
      ]);
      assert.deepEqual(archived, ["session-1"]);
      assert.deepEqual(changes, [
        {
          _tag: "ProjectSessionsTransitioned",
          sessions: [{ sessionId: "session-1", workingDirectory: "/project" }],
          projectPath: "/project",
          resolved: true,
        },
      ]);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          sessionIds: () => Stream.fromIterable(["session-1", "session-2"]),
          archiveErrorSessionId: "session-2",
          onArchive: (sessionId) => archived.push(sessionId),
          onCatalogChange: (change) => changes.push(change),
        }),
      ),
    );
  });

  it.effect("retires a landed Managed Worktree after its final session is resolved", () => {
    let cleanups = 0;
    let terminalClosures = 0;
    const worktree: WorktreeRecord = {
      projectPath: "/project",
      worktreePath: "/worktree",
      branch: "agent/finished",
      baseBranch: "main",
      state: "landed",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    return Effect.gen(function* () {
      yield* projectSessionLifecycle.resolve({
        sessionId: "session-1",
        workingDirectory: worktree.worktreePath,
      });
      assert.equal(cleanups, 1);
      assert.equal(terminalClosures, 1);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          locations: [
            {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: worktree.worktreePath,
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
              managedWorktree: worktree,
            },
          ],
          worktreeRecords: [worktree],
          onCleanupResolved: () => cleanups++,
          onCloseWorkingDirectory: () => terminalClosures++,
        }),
      ),
    );
  });

  it.effect("keeps a landed Managed Worktree while another session remains active", () => {
    let cleanups = 0;
    const worktree: WorktreeRecord = {
      projectPath: "/project",
      worktreePath: "/worktree",
      branch: "agent/shared",
      baseBranch: "main",
      state: "landed",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    return Effect.gen(function* () {
      yield* projectSessionLifecycle.resolve({
        sessionId: "session-1",
        workingDirectory: worktree.worktreePath,
      });
      assert.equal(cleanups, 0);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          locations: [
            {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: worktree.worktreePath,
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
              managedWorktree: worktree,
            },
          ],
          catalog: () =>
            Stream.make({
              id: "session-2",
              title: "Still active",
              created: "2026-01-01T00:00:00.000Z",
              modified: "2026-01-02T00:00:00.000Z",
              messageCount: 1,
              resolved: false,
            }),
          worktreeRecords: [worktree],
          onCleanupResolved: () => cleanups++,
        }),
      ),
    );
  });

  it.effect("recreates a resolved Managed Worktree before restoring its session", () => {
    const events: string[] = [];
    const worktree: WorktreeRecord = {
      projectPath: "/project",
      worktreePath: "/worktree",
      branch: "agent/finished",
      baseBranch: "main",
      state: "resolved",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    return Effect.gen(function* () {
      yield* projectSessionLifecycle.restore({
        sessionId: "session-1",
        workingDirectory: worktree.worktreePath,
      });
      assert.deepEqual(events, ["worktree", "session"]);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          resolvedOnDisk: true,
          locations: [
            {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: worktree.worktreePath,
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
              managedWorktree: worktree,
            },
          ],
          worktreeRecords: [worktree],
          onRestoreResolved: () => events.push("worktree"),
          onRestore: () => events.push("session"),
        }),
      ),
    );
  });

  for (const legacyActiveTranscript of [false, true]) {
    it.effect(
      `reopens and sends after landed checkout cleanup${legacyActiveTranscript ? " with an already-reactivated transcript" : ""}`,
      () => {
        const events: string[] = [];
        const prompted = Deferred.makeUnsafe<void>();
        const records: WorktreeRecord[] = [
          {
            projectPath: "/project",
            worktreePath: "/worktree",
            branch: "agent/finished",
            baseBranch: "main",
            state: "landed",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ];
        let resolved = false;
        const target = { sessionId: "session-1", workingDirectory: "/worktree" };
        return Effect.gen(function* () {
          yield* projectSessionLifecycle.resolve(target);
          assert.equal(records[0]?.state, "resolved");
          assert.deepEqual(events, ["archive", "cleanup"]);
          if (legacyActiveTranscript) {
            // Reproduce the old send path: transcript restored, checkout still retired.
            yield* projectSessionLocations.restore(
              target.sessionId,
              yield* projectSessionMetadata.findLocation(target),
            );
          }
          events.length = 0;

          // Exact-ID routing and a fresh catalog must work without an existing
          // runtime or renderer cache, including the older partial-restore state.
          const lookup = yield* projectSessionMetadata.lookup({ sessionId: target.sessionId });
          assert.equal(lookup.workingDirectory, "/worktree");
          assert.equal(lookup.resolved, !legacyActiveTranscript);
          yield* projectSessionMetadata.open({ sessionId: target.sessionId });
          const updates = yield* projectSessionMetadata.observeCatalog({
            projectPath: "/project",
            resolved: !legacyActiveTranscript,
          });
          const [initial] = yield* updates.pipe(Stream.take(1), Stream.runCollect);
          assert.equal(initial?._tag, "Snapshot");
          if (initial?._tag === "Snapshot")
            assert.deepEqual(
              initial.sessions.map((item) => item.sessionId),
              [target.sessionId],
            );
          assert.equal(events.length, 0); // Merely opening never recreates a checkout.

          if (legacyActiveTranscript) {
            const observation = yield* projectSessionOperations.observeConversation(target);
            yield* observation.pipe(
              Stream.filter((update) => update._tag === "Snapshot"),
              Stream.take(1),
              Stream.runDrain,
              Effect.scoped,
            );
            assert.deepEqual(events.slice(0, 2), ["checkout", "runtime"]);
            events.length = 0;
          }
          yield* projectSessionOperations
            .sendAutomatically({
              ...target,
              text: "Continue",
              attachments: [],
              renderUserMessageAsMarkdown: false,
            })
            .pipe(Effect.scoped);
          if (!legacyActiveTranscript)
            assert.deepEqual(events.slice(0, 3), ["checkout", "transcript", "runtime"]);
          yield* Deferred.await(prompted);
          assert.equal(records[0]?.state, "landed");
          assert.equal(resolved, false);
          assert.ok(events.includes("prompt"));
          // A subsequent cold open/observation uses the same ID, cwd and history.
          yield* projectSessionMetadata.open({ sessionId: target.sessionId });
          const observation = yield* projectSessionOperations.observeConversation(target);
          const [reopened] = yield* observation.pipe(Stream.take(1), Stream.runCollect);
          assert.equal(reopened?._tag, "Preview");
          if (reopened?._tag === "Preview") {
            assert.equal(reopened.snapshot.sessionId, target.sessionId);
            assert.deepEqual(reopened.snapshot.parts, snapshot.parts.map(toJsonValue));
          }
          const missing = yield* projectSessionMetadata
            .lookup({ sessionId: "missing" })
            .pipe(Effect.flip);
          assert.match(missing.message, /could not find Project Session missing/);
        }).pipe(
          Effect.provide(
            makeLayer(undefined, {
              worktreeRecords: records,
              locations: [
                {
                  projectPath: "/project",
                  projectName: "Project",
                  workingDirectory: "/worktree",
                  sessionDirectory: "/sessions",
                  resolvedSessionDirectory: "/resolved-sessions",
                },
              ],
              locate: (id, location) =>
                Effect.succeed(
                  id === target.sessionId && location.cwd === "/worktree"
                    ? resolved
                      ? "resolved"
                      : "active"
                    : undefined,
                ),
              catalog: (cwd) =>
                cwd === "/worktree" ? Stream.make(sessionSummary(target.sessionId)) : Stream.empty,
              onArchive: () => {
                resolved = true;
                events.push("archive");
              },
              onCleanupResolved: () => {
                const record = records[0];
                assert.ok(record);
                records.splice(0, 1, { ...record, state: "resolved", resolvedFrom: "landed" });
                events.push("cleanup");
              },
              onRestoreResolved: () => {
                const record = records[0];
                assert.ok(record);
                records.splice(0, 1, { ...record, state: "landed" });
                events.push("checkout");
              },
              onRestore: () => {
                resolved = false;
                events.push("transcript");
              },
              onRuntimeOptions: (newSession) => {
                assert.equal(newSession, false);
                assert.equal(records[0]?.state, "landed");
                events.push("runtime");
              },
              onOperation: (operation) => events.push(operation),
              prompt: () =>
                Effect.runPromise(Deferred.succeed(prompted, undefined)).then(() => undefined),
            }),
          ),
        );
      },
    );
  }

  it.effect("keeps a cleaned-up session resolved when implicit checkout restoration fails", () => {
    let transcriptRestores = 0;
    let runtimes = 0;
    return Effect.gen(function* () {
      const worktrees = yield* ManagedWorktrees;
      const failure = yield* projectSessionOperations
        .sendAutomatically({
          sessionId: "session-1",
          workingDirectory: "/worktree",
          text: "Continue",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        })
        .pipe(
          Effect.provideService(ManagedWorktrees, {
            ...worktrees,
            restoreResolved: () =>
              Effect.fail(
                new ManagedWorktreeError({
                  operation: "restoreResolved",
                  message: "Cannot restore checkout",
                }),
              ),
          }),
          Effect.flip,
        );
      assert.match(failure.message, /Cannot restore checkout/);
      assert.equal(
        (yield* projectSessionMetadata.lookup({ sessionId: "session-1" })).resolved,
        true,
      );
      assert.equal(transcriptRestores, 0);
      assert.equal(runtimes, 0);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          worktreeRecords: [
            {
              projectPath: "/project",
              worktreePath: "/worktree",
              branch: "agent/finished",
              baseBranch: "main",
              state: "resolved",
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          locations: [
            {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: "/worktree",
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
            },
          ],
          onRestore: () => transcriptRestores++,
          onCreateRuntime: () => runtimes++,
        }),
      ),
    );
  });

  it.effect("resolves a session from an inactive Managed Worktree location", () => {
    let archives = 0;
    return Effect.gen(function* () {
      yield* projectSessionLifecycle.resolve({
        sessionId: "session-1",
        workingDirectory: "/discarded-worktree",
      });
      assert.equal(archives, 1);
    }).pipe(
      Effect.provide(
        makeLayer(defaultApplicationState(), {
          locations: [
            {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: "/discarded-worktree",
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
              managedWorktree: {
                projectPath: "/project",
                worktreePath: "/discarded-worktree",
                branch: "agent/discarded",
                baseBranch: "main",
                state: "discarded",
                createdAt: "2026-01-01T00:00:00.000Z",
              },
            },
          ],
          onArchive: () => archives++,
        }),
      ),
    );
  });

  it.effect(
    "rejects command-only creation when an opaque legacy ID belongs to another checkout",
    () =>
      Effect.gen(function* () {
        const target = { sessionId: "old:session:one", workingDirectory: "/project" };
        const config = {
          integration: "other",
          provider: "",
          modelId: "",
          thinkingLevel: "off" as const,
          fastMode: false,
        };
        yield* (yield* IntegrationRegistry).register({
          id: "other",
          name: "Other",
          open: async () => {
            throw new Error("must not open");
          },
        });
        const stream = yield* projectSessionOperations.observeConversation(target, true, config);
        const lifecycle = yield* projectSessionOperations.observeLifecycle(target, true, config);
        assert.match((yield* Effect.flip(Stream.runHead(stream))).message, /already belongs/);
        assert.match((yield* Effect.flip(Stream.runHead(lifecycle))).message, /already belongs/);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            locations: [
              {
                projectPath: "/project",
                projectName: "Project",
                workingDirectory: "/another",
                sessionDirectory: "/sessions",
                resolvedSessionDirectory: "/resolved-sessions",
              },
            ],
            catalogEntry: () => Effect.succeed(undefined),
            locate: (_id, location) =>
              Effect.succeed(location.cwd === "/another" ? ("active" as const) : undefined),
            onCreateRuntime: () => assert.fail("must not open"),
          }),
        ),
      ),
  );

  it.effect(
    "a default the integration no longer offers reserves nothing and names the preset",
    () => {
      const preset = {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Everyday",
        integration: "other",
        provider: "acme",
        modelId: "withdrawn",
        thinkingLevel: "off" as const,
        fastMode: false,
      };
      const message =
        "Other can’t use acme/withdrawn from the default preset “Everyday”: Unknown model acme/withdrawn. Cake did not switch to another model. Choose another model, or change the preset in Settings → Models.";
      return Effect.gen(function* () {
        yield* (yield* IntegrationRegistry).register({
          id: "other",
          name: "Other",
          open: async () => {
            throw new Error("must not open");
          },
          models: {
            catalog: async () => ({
              providers: [{ id: "acme", name: "Acme" }],
              models: [{ provider: "acme", id: "current", name: "Current" }],
            }),
          },
        });
        const worktrees = yield* ManagedWorktrees;
        const refused = yield* createPrompted({
          projectPath: "/project",
          name: "Delegated",
          initialPrompt: "Work",
          worktreeName: "delegated",
          model: { ...preset, preset: { id: preset.id } },
        }).pipe(
          Effect.provideService(ManagedWorktrees, {
            ...worktrees,
            createCheckout: () => Effect.die("must not reserve a worktree"),
          }),
          Effect.flip,
        );
        assert.equal(refused.message, message);
      }).pipe(
        Effect.provide(
          makeLayer({
            ...defaultApplicationState(),
            projects: [
              {
                path: "/project",
                name: "Project",
                addedAt: "2026-01-01T00:00:00.000Z",
                lastOpenedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
            modelPresets: [preset],
            defaultModelPresetId: preset.id,
          }),
        ),
      );
    },
  );

  it.effect("does not open or replay named or blocked unpersisted sessions at startup", () =>
    Effect.gen(function* () {
      const storage = yield* RuntimeRecoveryStorage;
      for (const state of ["blocked", "active"] as const)
        yield* storage.update({
          sessionId: state,
          profile: "ProjectSession",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          state,
          transcriptPersisted: false,
          inputs: [
            {
              turnId: state,
              text: "Do not repeat",
              delivery: "prompt",
              markdown: false,
              attachments: [],
            },
          ],
        });
      const before = yield* storage.list();
      // A Pi journal is not this owner's journal, and the owner accepted no turn.
      const named = {
        sessionId: "active",
        integration: "other",
        nativeRef: "ref",
        workingDirectory: "/project",
        sessionDirectory: "/sessions",
        createdAt: 1,
        pendingTurns: [],
      };
      yield* runtimeRecovery.initialize().pipe(
        Effect.provide(
          Layer.mock(SessionBindingStorage, {
            get: (id) => Effect.succeed(id === "active" ? named : undefined),
            list: () => Effect.succeed([named]),
          }),
        ),
      );
      assert.deepEqual(yield* storage.list(), before);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          onCreateRuntime: () => assert.fail("must not open"),
          onLocations: () => assert.fail("must not discover project locations"),
        }),
      ),
    ),
  );

  it.effect("observation starts a new identity with the configuration chosen for it", () => {
    const configuration = {
      provider: "fixture-provider",
      modelId: "fixture-model",
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const started: unknown[] = [];
    return Effect.gen(function* () {
      const stream = yield* projectSessionOperations.observeConversation(
        { sessionId: "session-1", workingDirectory: "/project" },
        true,
        configuration,
      );
      const snapshot = yield* stream.pipe(
        Stream.filter((update) => update._tag === "Snapshot"),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.equal(Array.from(snapshot).length, 1);
      // Without a saved model or default preset, Pi can start only with this choice.
      assert.deepEqual(started, [configuration]);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          sessionExists: false,
          createRuntime: (options) =>
            Effect.sync(() => {
              started.push(options.initialConfiguration);
              return fakeRuntime(options);
            }),
        }),
      ),
    );
  });

  it.effect(
    "observation retains a command-only new identity across start, commands, and its first message",
    () => {
      let creations = 0;
      let disposals = 0;
      const inputs: string[] = [];
      return Effect.gen(function* () {
        const ready = yield* Deferred.make<void>();
        const settled = yield* Queue.unbounded<void>();
        const stream = yield* projectSessionOperations.observeConversation(
          { sessionId: "session-1", workingDirectory: "/project" },
          true,
        );
        const observation = yield* stream.pipe(
          Stream.runForEach((update) =>
            update._tag === "Snapshot"
              ? Deferred.succeed(ready, undefined)
              : update._tag === "Event" && update.event._tag === "TurnSettled"
                ? Queue.offer(settled, undefined)
                : Effect.void,
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(ready);
        yield* projectSessionOperations
          .start({
            sessionId: "session-1",
            workingDirectory: "/project",
            text: "/mcp",
            attachments: [],
            renderUserMessageAsMarkdown: false,
          })
          .pipe(Effect.scoped);
        yield* Queue.take(settled);
        for (const text of ["/mcp login fixture", "First normal message"]) {
          yield* sessionChats
            .deliver(
              { sessionId: "session-1", text, attachments: [], renderUserMessageAsMarkdown: false },
              "prompt",
            )
            .pipe(Effect.scoped);
          yield* Queue.take(settled);
        }
        assert.deepEqual(inputs, ["/mcp", "/mcp login fixture", "First normal message"]);
        assert.equal(creations, 1);
        assert.equal(disposals, 0);
        yield* Fiber.interrupt(observation);
        assert.equal(disposals, 1);
        // Leaving and later reopening follows scoped observation policy: no
        // leaked lease and a known still-unpersisted identity can start again.
        const reopened = yield* projectSessionOperations.observeConversation(
          { sessionId: "session-1", workingDirectory: "/project" },
          true,
        );
        const updates = yield* reopened.pipe(Stream.take(1), Stream.runCollect);
        assert.equal(updates[0]?._tag, "Snapshot");
        if (updates[0]?._tag === "Snapshot") assert.deepEqual(updates[0].snapshot.parts, []);
        assert.equal(creations, 2);
        assert.equal(disposals, 2);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            sessionExists: false,
            runtime: (options) => {
              creations += 1;
              return {
                ...fakeRuntime(options),
                snapshot: async () => ({ ...snapshot, parts: [], sessionListed: false }),
                prompt: async (text) => {
                  inputs.push(text);
                },
                dispose: async () => {
                  disposals += 1;
                },
              };
            },
          }),
        ),
      );
    },
  );

  it.effect(
    "new command observation waits for checkout setup rather than inspecting a nonexistent transcript",
    () =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const setupReady = yield* Deferred.make<void>();
        let created = 0;
        let inspected = 0;
        yield* Effect.gen(function* () {
          const updates = yield* projectSessionOperations.observeConversation(
            { sessionId: "session-1", workingDirectory: "/project" },
            true,
          );
          const observation = yield* updates.pipe(
            Stream.take(1),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Deferred.await(setupEntered);
          assert.equal(created, 0);
          assert.equal(inspected, 0);
          yield* Deferred.succeed(setupReady, undefined);
          const result = yield* Fiber.join(observation);
          assert.equal(result[0]?._tag, "Snapshot");
          assert.equal(created, 1);
          assert.equal(inspected, 0);
        }).pipe(
          Effect.provide(
            makeLayer(undefined, {
              sessionExists: false,
              deferredWorktreeSetup: Deferred.succeed(setupEntered, undefined).pipe(
                Effect.andThen(Deferred.await(setupReady)),
              ),
              onCreateRuntime: () => {
                created += 1;
              },
              onInspect: () => {
                inspected += 1;
              },
            }),
          ),
        );
      }),
  );

  it.effect(
    "a known new identity reopens Pi's persisted transcript rather than creating an empty replacement",
    () => {
      const modes: boolean[] = [];
      return Effect.gen(function* () {
        const stream = yield* projectSessionOperations.observeConversation(
          { sessionId: "session-1" },
          true,
        );
        const updates = yield* stream.pipe(Stream.take(2), Stream.runCollect);
        assert.deepEqual(modes, [false]);
        assert.deepEqual(
          updates.map((update) => update._tag),
          ["Preview", "Snapshot"],
        );
        for (const update of updates)
          if (update._tag === "Preview" || update._tag === "Snapshot")
            assert.deepEqual(update.snapshot.parts, JSON.parse(JSON.stringify(snapshot.parts)));
      }).pipe(
        Effect.provide(makeLayer(undefined, { onRuntimeOptions: (mode) => modes.push(mode) })),
      );
    },
  );

  it.effect("displays persisted history while cold runtime initialization is blocked", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const initialize = yield* Deferred.make<void>();
      const received = yield* Queue.unbounded<ConversationUpdate>();
      let constructions = 0;
      let disposals = 0;
      yield* Effect.gen(function* () {
        const stream = yield* projectSessionOperations.observeConversation({
          sessionId: "session-1",
        });
        const observation = yield* stream.pipe(
          Stream.runForEach((update) => Queue.offer(received, update)),
          Effect.forkChild,
        );
        const preview = yield* Queue.take(received);
        assert.equal(preview._tag, "Preview");
        if (preview._tag === "Preview")
          assert.deepEqual(preview.snapshot.parts, snapshot.parts.map(toJsonValue));
        yield* Deferred.await(entered);
        assert.equal(constructions, 0);
        yield* Deferred.succeed(initialize, undefined);
        const live = yield* Queue.take(received);
        assert.equal(live._tag, "Snapshot");
        assert.equal(live.revision, 2);
        assert.equal(constructions, 1);
        assert.equal(disposals, 0);
        yield* Fiber.interrupt(observation);
        assert.equal(disposals, 1);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            createRuntime: (options) =>
              Effect.gen(function* () {
                yield* Deferred.succeed(entered, undefined);
                yield* Deferred.await(initialize);
                constructions += 1;
                return {
                  ...fakeRuntime(options),
                  dispose: async () => {
                    disposals += 1;
                  },
                };
              }),
          }),
        ),
      );
    }),
  );

  it.effect("warm observation prefers the live runtime without inspecting disk history", () => {
    let inspections = 0;
    let constructions = 0;
    return Effect.gen(function* () {
      yield* projectSessionOperations.acquireTarget(
        {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
        },
        "session-1",
        false,
      );
      const stream = yield* projectSessionOperations.observeConversation({
        sessionId: "session-1",
      });
      const [first] = yield* stream.pipe(Stream.take(1), Stream.runCollect);
      assert.equal(first?._tag, "Snapshot");
      if (first?._tag === "Snapshot") assert.equal(first.snapshot.streaming, true);
      assert.equal(inspections, 0);
      assert.equal(constructions, 1);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          onCreateRuntime: () => {
            constructions += 1;
          },
          onInspect: () => {
            inspections += 1;
          },
          runtime: (options) => ({
            ...fakeRuntime(options),
            snapshot: async () => ({ ...snapshot, streaming: true }),
          }),
        }),
      ),
    );
  });

  it.effect("releases a cold runtime when observation is cancelled during initialization", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const initialize = yield* Deferred.make<void>();
      const received: string[] = [];
      let attempts = 0;
      let disposals = 0;
      yield* Effect.gen(function* () {
        const stream = yield* projectSessionOperations.observeConversation({
          sessionId: "session-1",
        });
        const observation = yield* stream.pipe(
          Stream.runForEach((update) =>
            Effect.sync(() => {
              received.push(update._tag);
            }),
          ),
          Effect.forkChild,
        );
        yield* Deferred.await(entered);
        // Resource acquisition finishes uninterruptibly, then the cancelled
        // observation releases its lease without publishing a live snapshot.
        const cancellation = yield* Fiber.interrupt(observation).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(initialize, undefined);
        yield* Fiber.join(cancellation);
        assert.equal(disposals, 1);
        assert.deepEqual(received, ["Preview"]);
        const reopened = yield* projectSessionOperations.observeConversation({
          sessionId: "session-1",
        });
        const updates = yield* reopened.pipe(Stream.take(2), Stream.runCollect);
        assert.deepEqual(
          updates.map((update) => update._tag),
          ["Preview", "Snapshot"],
        );
        assert.equal(attempts, 2);
        assert.equal(disposals, 2);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            createRuntime: (options) =>
              Effect.gen(function* () {
                attempts += 1;
                if (attempts === 1) {
                  yield* Deferred.succeed(entered, undefined);
                  yield* Deferred.await(initialize);
                }
                return {
                  ...fakeRuntime(options),
                  dispose: async () => {
                    disposals += 1;
                  },
                };
              }),
          }),
        ),
      );
    }),
  );

  it.effect(
    "reports initialization failure after preview and supports a fresh observation retry",
    () =>
      Effect.gen(function* () {
        const initialize = yield* Deferred.make<void, PiSdkError>();
        const received = yield* Queue.unbounded<ConversationUpdate>();
        let attempts = 0;
        yield* Effect.gen(function* () {
          const stream = yield* projectSessionOperations.observeConversation({
            sessionId: "session-1",
          });
          const observation = yield* stream.pipe(
            Stream.runForEach((update) => Queue.offer(received, update)),
            Effect.result,
            Effect.forkChild,
          );
          assert.equal((yield* Queue.take(received))._tag, "Preview");
          yield* Deferred.fail(
            initialize,
            piSdkError("createRuntime")("Extension initialization failed"),
          );
          const failed = yield* Fiber.join(observation);
          assert.equal(failed._tag, "Failure");
          if (failed._tag === "Failure")
            assert.match(failed.failure.message, /Extension initialization failed/);
          const retry = yield* projectSessionOperations.observeConversation({
            sessionId: "session-1",
          });
          const updates = yield* retry.pipe(Stream.take(2), Stream.runCollect);
          assert.deepEqual(
            updates.map((update) => update._tag),
            ["Preview", "Snapshot"],
          );
          assert.equal(attempts, 2);
        }).pipe(
          Effect.provide(
            makeLayer(undefined, {
              createRuntime: (options) =>
                Effect.gen(function* () {
                  attempts += 1;
                  if (attempts === 1) yield* Deferred.await(initialize);
                  return fakeRuntime(options);
                }),
            }),
          ),
        );
      }),
  );

  it.effect("emits a Cake snapshot and returns an accepted Turn ID", () =>
    Effect.gen(function* () {
      const stream = yield* projectSessionOperations.observeConversation({
        sessionId: "session-1",
      });
      const initial = yield* stream.pipe(
        Stream.filter((update) => update._tag === "Snapshot"),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.equal(initial[0]?._tag, "Snapshot");
      yield* projectSessionOperations.acquireTarget(
        {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
        },
        "session-1",
        false,
      );
      const turnId = yield* sessionChats.deliver(
        {
          sessionId: "session-1",
          text: "Implement it",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        },
        "prompt",
      );
      assert.match(turnId, /^[0-9a-f-]{36}$/);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "preserves compacted work logs across active, resolved, and reopened Conversation observation",
    () => {
      let inspections = 0;
      let disposals = 0;
      return Effect.gen(function* () {
        const updates = yield* projectSessionOperations.observeConversation({
          sessionId: "session-1",
        });
        const received = yield* Queue.unbounded<ConversationUpdate>();
        const fiber = yield* updates.pipe(
          Stream.tap((update) => Queue.offer(received, update)),
          Stream.take(5),
          Stream.runCollect,
          Effect.forkChild,
        );
        assert.equal((yield* Queue.take(received))._tag, "Preview");
        assert.equal((yield* Queue.take(received))._tag, "Snapshot");

        yield* projectSessionLifecycle.resolve({ sessionId: "session-1" });
        assert.equal((yield* Queue.take(received))._tag, "Preview");
        yield* projectSessionLifecycle.restore({ sessionId: "session-1" });

        const observed = Array.from(yield* Fiber.join(fiber));
        assert.deepEqual(
          observed.map((update) => update._tag),
          ["Preview", "Snapshot", "Preview", "Preview", "Snapshot"],
        );
        for (const update of observed) {
          if (update._tag !== "Preview" && update._tag !== "Snapshot") continue;
          assert.deepEqual(update.snapshot.parts[1], {
            id: "compacted-tool",
            kind: "tool",
            name: "read",
            input: "README.md",
            output: "historical result",
            state: "success",
            origin: "compacted",
          });
        }
        if (observed[2]?._tag === "Preview") {
          assert.equal(observed[2].revision, 3);
          assert.equal(observed[2].snapshot.sessionId, "session-1");
          assert.deepEqual(observed[2].snapshot.parts[0], {
            id: "user-message",
            kind: "text",
            role: "user",
            text: "Hello",
            status: "complete",
          });
        }
        assert.equal(inspections, 3);
        assert.equal(disposals, 2);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            onInspect: () => inspections++,
            onDispose: () => disposals++,
          }),
        ),
      );
    },
  );

  it.effect("previews a continuation while setup blocks runtime acquisition and turns", () => {
    let runtimeConstructions = 0;
    return Effect.gen(function* () {
      const setup = yield* Deferred.make<void, ManagedWorktreeError>();
      const layer = makeLayer(undefined, {
        locations: [
          {
            projectPath: "/project",
            projectName: "Project",
            workingDirectory: "/worktree",
            sessionDirectory: "/sessions",
            resolvedSessionDirectory: "/resolved-sessions",
            managedWorktree: {
              projectPath: "/project",
              worktreePath: "/worktree",
              branch: "agent/background",
              baseBranch: "main",
              state: "active",
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          },
        ],
        deferredWorktreeSetup: Deferred.await(setup),
        onCreateRuntime: () => runtimeConstructions++,
      });
      yield* Effect.gen(function* () {
        const updates = yield* projectSessionOperations.observeConversation({
          sessionId: "session-1",
          workingDirectory: "/worktree",
        });
        const initial = Array.from(yield* updates.pipe(Stream.take(1), Stream.runCollect));
        assert.equal(initial[0]?._tag, "Preview");
        assert.equal(runtimeConstructions, 0);

        const turn = yield* projectSessionOperations
          .sendAutomatically({
            sessionId: "session-1",
            workingDirectory: "/worktree",
            text: "Continue after setup",
            attachments: [],
            renderUserMessageAsMarkdown: false,
          })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        assert.equal(runtimeConstructions, 0);

        yield* Deferred.succeed(setup, undefined);
        yield* Fiber.join(turn);
        assert.equal(runtimeConstructions, 1);
      }).pipe(Effect.provide(layer));
    });
  });

  it.effect(
    "starts a Project Session whose saved model is unavailable with the configuration the user chose",
    () => {
      const configuration = {
        provider: "fixture-provider",
        modelId: "fixture-model",
        thinkingLevel: "medium" as const,
        fastMode: false,
      };
      const started: unknown[] = [];
      const operations: string[] = [];
      return Effect.gen(function* () {
        // Opening the history could not start Pi: the saved model is gone.
        const opened = yield* projectSessionOperations
          .acquireTarget(
            {
              projectPath: "/project",
              projectName: "Project",
              workingDirectory: "/project",
              sessionDirectory: "/sessions",
              resolvedSessionDirectory: "/resolved-sessions",
            },
            "session-1",
            false,
          )
          .pipe(Effect.flip);
        assert.match(opened.message, /is unavailable/);
        yield* sessionChats.applyConfiguration({ sessionId: "session-1" }, configuration);
        assert.deepEqual(started, [configuration]);
        assert.deepEqual(operations, ["configuration"]);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            onOperation: (operation) => operations.push(operation),
            createRuntime: (options) =>
              options.initialConfiguration
                ? Effect.sync(() => {
                    started.push(options.initialConfiguration);
                    return fakeRuntime(
                      options,
                      undefined,
                      undefined,
                      undefined,
                      undefined,
                      (operation) => operations.push(operation),
                    );
                  })
                : Effect.fail(
                    piSdkError("createRuntime")("Selected model anthropic/retired is unavailable."),
                  ),
          }),
        ),
      );
    },
  );

  it.effect(
    "routes matching conversation controls through one acquired Project Session runtime",
    () => {
      const operations: string[] = [];
      let runtimeConstructions = 0;
      const target = { sessionId: "session-1" };
      return Effect.gen(function* () {
        yield* projectSessionOperations.acquireTarget(
          {
            projectPath: "/project",
            projectName: "Project",
            workingDirectory: "/project",
            sessionDirectory: "/sessions",
            resolvedSessionDirectory: "/resolved-sessions",
          },
          target.sessionId,
          false,
        );
        yield* sessionChats.compact(target, "Keep the architecture notes");
        yield* sessionChats.editMessage({
          ...target,
          entryId: "user-message",
          text: "Updated",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        });
        yield* sessionChats.applyConfiguration(target, {
          provider: "fixture-provider",
          modelId: "fixture-model",
          thinkingLevel: "medium",
          fastMode: false,
        });
        yield* sessionChats.setModel(target, "fixture-provider", "fixture-model");
        yield* sessionChats.setThinkingLevel(target, "high");
        yield* sessionChats.setFastMode(target, true);
        yield* sessionChats.setPiSetting(target, { key: "retryEnabled", value: false });
        yield* sessionChats.listQueuedMessages(target);
        yield* sessionChats.clearQueue(target);
        yield* sessionChats.cancelSteering(target);
        yield* sessionChats.removeQueuedMessage(target, "queued-part");
        yield* sessionChats.steerQueuedMessage(target, "queued-part");
        yield* sessionChats.abort({ ...target, stop: { by: "user" } });

        assert.equal(runtimeConstructions, 1);
        assert.deepEqual(operations, [
          "compact",
          "edit",
          "prompt",
          "configuration",
          "model",
          "thinking",
          "fast",
          "setting",
          "list-queue",
          "clear-queue",
          "cancel-steering",
          "remove-queued",
          "steer-queued",
          "abort",
        ]);
      }).pipe(
        Effect.provide(
          makeLayer(undefined, {
            onCreateRuntime: () => runtimeConstructions++,
            onOperation: (operation) => operations.push(operation),
          }),
        ),
      );
    },
  );

  it.effect("publishes an authoritative catalog update when a new session starts", () =>
    Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const ready = yield* Deferred.make<void>();
      const fiber = yield* updates.pipe(
        Stream.tap((update) =>
          update.revision === 1 ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.filter((update) => update._tag === "Snapshot" || update.event._tag === "Upserted"),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(ready);

      yield* projectSessionOperations.start({
        sessionId: "session-1",
        workingDirectory: "/project",
        text: "First message",
        labelIds: ["00000000-0000-4000-8000-000000000001"],
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });

      const project = (yield* getState()).projects.find(
        (candidate) => candidate.path === "/project",
      );
      assert.equal(project?.todos?.items.length, 1);
      assert.equal(project?.todos?.items[0]?.title, "First message");
      assert.equal(project?.todos?.items[0]?.description, "");
      assert.deepEqual(project?.todos?.items[0]?.associations, [
        { kind: "session", sessionId: "session-1", title: "First message" },
      ]);
      assert.deepEqual(project?.workflow?.assignments, [
        {
          sessionId: "session-1",
          labelIds: ["00000000-0000-4000-8000-000000000001"],
        },
      ]);
      const observed = Array.from(yield* Fiber.join(fiber));
      assert.equal(observed[1]?._tag, "Event");
      assert.equal(observed[1]?._tag === "Event" ? observed[1].event._tag : undefined, "Upserted");
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("looks up a resolved title retained in the archive index without a Pi file", () =>
    Effect.gen(function* () {
      const archive = yield* SessionArchiveStorage;
      const target = { sessionId: "session-1" };
      const entry = yield* archive.resolvedProjectEntry(target.sessionId);
      if (!entry) return assert.fail("The fixture must have a resolved archive entry");
      const title = "Archived source report";
      const session = yield* projectSessionMetadata.lookup(target).pipe(
        Effect.provideService(SessionArchiveStorage, {
          ...archive,
          resolvedProjectEntry: (id) =>
            id === target.sessionId
              ? Effect.succeed({ ...entry, title })
              : archive.resolvedProjectEntry(id),
          resolvedEntry: () => Effect.succeed(undefined),
        }),
      );
      assert.equal(session.sessionId, target.sessionId);
      assert.equal(session.title, title);
      assert.equal(session.resolved, true);
    }).pipe(Effect.provide(makeLayer(undefined, { resolvedOnDisk: true }))),
  );

  it.effect("refreshes archived title metadata on rename without restoring the session", () => {
    const titles: string[] = [];
    const refreshed: string[] = [];
    let restored = false;
    return Effect.gen(function* () {
      yield* projectSessionOperations.rename({ sessionId: "session-1" }, "Renamed archive");
      assert.deepEqual(titles, ["Renamed archive"]);
      assert.deepEqual(refreshed, ["session-1"]);
      assert.equal(restored, false);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          resolvedOnDisk: true,
          onRename: (title) => titles.push(title),
          onArchive: (id) => refreshed.push(id),
          onRestore: () => {
            restored = true;
          },
        }),
      ),
    );
  });

  it.effect("publishes a renamed title before the active turn settles", () => {
    let title = "Active branch";
    return Effect.gen(function* () {
      const updates = yield* projectSessionMetadata.observeCatalog({
        projectPath: "/project",
        resolved: false,
      });
      const ready = yield* Deferred.make<void>();
      const fiber = yield* updates.pipe(
        Stream.tap((update) =>
          update.revision === 1 ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(ready);

      yield* projectSessionOperations.rename({ sessionId: "session-1" }, "Renamed while running");

      const observed = Array.from(yield* Fiber.join(fiber));
      const renamed = observed[1];
      assert.equal(renamed?._tag, "Event");
      assert.equal(
        renamed?._tag === "Event" && renamed.event._tag === "Upserted"
          ? renamed.event.session.title
          : undefined,
        "Renamed while running",
      );
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          catalogTitle: () => title,
          onRename: (name) => {
            title = name;
          },
        }),
      ),
    );
  });

  it.effect("observes a newly started runtime before its session file is discoverable", () => {
    let finishPrompt!: () => void;
    const prompt = new Promise<void>((resolve) => {
      finishPrompt = resolve;
    });
    return Effect.gen(function* () {
      yield* projectSessionOperations.start({
        sessionId: "session-1",
        workingDirectory: "/project",
        text: "First message",
        attachments: [],
        renderUserMessageAsMarkdown: false,
      });

      const updates = yield* projectSessionOperations.observeConversation({
        sessionId: "session-1",
        workingDirectory: "/project",
      });
      const initial = Array.from(yield* updates.pipe(Stream.take(1), Stream.runCollect));

      assert.equal(initial[0]?._tag, "Snapshot");
      finishPrompt();
    }).pipe(
      Effect.ensuring(Effect.sync(() => finishPrompt?.())),
      Effect.provide(makeLayer(undefined, { sessionExists: false, prompt: () => prompt })),
    );
  });

  it.effect("never materializes a new Pi Session through observation", () => {
    const creationModes: boolean[] = [];
    return Effect.gen(function* () {
      const stream = yield* projectSessionOperations.observeConversation({
        sessionId: "session-1",
        workingDirectory: "/project",
      });
      yield* stream.pipe(
        Stream.filter((update) => update._tag === "Snapshot"),
        Stream.take(1),
        Stream.runDrain,
      );
      assert.deepEqual(creationModes, [false]);
    }).pipe(
      Effect.provide(
        makeLayer(undefined, {
          onRuntimeOptions: (newSession) => creationModes.push(newSession),
        }),
      ),
    );
  });

  it.effect("opens an unresolved session without catalog churn or a Pi runtime", () => {
    let runtimeConstructions = 0;
    const changes: SessionCatalogChange[] = [];
    return Effect.gen(function* () {
      yield* projectSessionMetadata.open({ sessionId: "session-1" });
      assert.equal(runtimeConstructions, 0);
      assert.deepEqual(changes, []);
    }).pipe(
      Effect.provide(
        makeLayer(
          {
            ...defaultApplicationState(),
            projects: [
              {
                path: "/project",
                name: "Project",
                addedAt: "2026-01-01T00:00:00.000Z",
                lastOpenedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
          {
            onCreateRuntime: () => runtimeConstructions++,
            onCatalogChange: (change) => changes.push(change),
          },
        ),
      ),
    );
  });

  it.effect("previews a resolved session without restoring or constructing its runtime", () => {
    let runtimeConstructions = 0;
    let inspections = 0;
    let restores = 0;
    return Effect.gen(function* () {
      yield* projectSessionMetadata.open({ sessionId: "session-1" });
      assert.equal(runtimeConstructions, 0);
      assert.equal(restores, 0);

      const updates = yield* projectSessionOperations.observeConversation({
        sessionId: "session-1",
      });
      const preview = Array.from(yield* updates.pipe(Stream.take(1), Stream.runCollect));
      assert.equal(preview[0]?._tag, "Preview");
      const first = preview[0];
      if (first?._tag === "Preview")
        assert.deepEqual(first.snapshot.parts[0], {
          id: "user-message",
          kind: "text",
          role: "user",
          text: "Hello",
          status: "complete",
        });
      assert.equal(runtimeConstructions, 0);
      assert.equal(inspections, 1);
      assert.equal(restores, 0);
    }).pipe(
      Effect.provide(
        makeLayer(
          {
            ...defaultApplicationState(),
            projects: [
              {
                path: "/project",
                name: "Project",
                addedAt: "2026-01-01T00:00:00.000Z",
                lastOpenedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
          {
            onCreateRuntime: () => runtimeConstructions++,
            onInspect: () => inspections++,
            onRestore: () => restores++,
            resolvedOnDisk: true,
          },
        ),
      ),
    );
  });

  it.effect("restores a resolved session when a message is submitted", () => {
    let runtimeConstructions = 0;
    let restores = 0;
    return Effect.gen(function* () {
      yield* projectSessionLifecycle.restore({ sessionId: "session-1" });
      yield* projectSessionOperations.acquireTarget(
        {
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
          resolvedSessionDirectory: "/resolved-sessions",
        },
        "session-1",
        false,
      );
      yield* sessionChats.deliver(
        {
          sessionId: "session-1",
          text: "Continue",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        },
        "prompt",
      );
      assert.equal(restores, 1);
      assert.equal(runtimeConstructions, 1);
    }).pipe(
      Effect.provide(
        makeLayer(
          {
            ...defaultApplicationState(),
            projects: [
              {
                path: "/project",
                name: "Project",
                addedAt: "2026-01-01T00:00:00.000Z",
                lastOpenedAt: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
          {
            onCreateRuntime: () => runtimeConstructions++,
            onRestore: () => restores++,
            resolvedOnDisk: true,
          },
        ),
      ),
    );
  });

  it.effect("rejects an unresolved session that is missing from its Working Directory", () =>
    Effect.gen(function* () {
      const error = yield* projectSessionMetadata
        .open({ sessionId: "missing", workingDirectory: "/project" })
        .pipe(Effect.flip);
      assert.equal(error.operation, "open");
      assert.match(error.message, /could not find Project Session missing/);
    }).pipe(Effect.provide(makeLayer(undefined, { sessionExists: false }))),
  );
});

describe("attach an existing integration session", () => {
  const attachWith =
    (attached: boolean, calls: unknown[]): NonNullable<CakeSessionRuntimes["Service"]["attach"]> =>
    (request) =>
      Effect.sync(() => {
        calls.push(request);
        return { sessionId: "attached-1", attached };
      });

  it.effect("binds under the registered Project root and publishes only a new attachment", () => {
    const changes: SessionCatalogChange[] = [];
    const calls: unknown[] = [];
    return Effect.gen(function* () {
      const runtimes = yield* CakeSessionRuntimes;
      // Through the RPC handler, so the wiring is covered with the operation.
      const attach = (attached: boolean) =>
        projectSessionHandlers["projectSessions.attach"]({
          projectPath: "/project",
          integration: "ext",
          nativeRef: "thread_1",
        }).pipe(
          Effect.provideService(CakeSessionRuntimes, {
            ...runtimes,
            attach: attachWith(attached, calls),
          }),
        );
      assert.deepEqual(yield* attach(true), {
        sessionId: "attached-1",
        projectPath: "/project",
        workingDirectory: "/project",
        attached: true,
      });
      assert.deepEqual(calls, [
        {
          integration: "ext",
          nativeRef: "thread_1",
          workingDirectory: "/project",
          sessionDirectory: "/sessions",
        },
      ]);
      assert.deepEqual(changes, [
        {
          _tag: "ProjectSessionChanged",
          sessionId: "attached-1",
          projectPath: "/project",
          workingDirectory: "/project",
          resolved: false,
        },
      ]);
      const { sessionPurposes } = yield* (yield* SessionFamilyStorage).state();
      assert.deepEqual(
        sessionPurposes?.filter((record) => record.sessionId === "attached-1"),
        [
          {
            sessionId: "attached-1",
            projectPath: "/project",
            purpose: "user",
            createdPurpose: "user",
          },
        ],
      );
      // A repeat attach reports the existing session without another catalog change.
      assert.equal((yield* attach(false)).attached, false);
      assert.equal(changes.length, 1);
    }).pipe(Effect.provide(makeLayer(undefined, { onCatalogChange: (c) => changes.push(c) })));
  });

  it.effect("rejects unregistered Projects and runtime failures without publishing", () => {
    const changes: SessionCatalogChange[] = [];
    return Effect.gen(function* () {
      const runtimes = yield* CakeSessionRuntimes;
      const missing = yield* Effect.flip(
        projectSessionOperations.attach({
          projectPath: "/unknown",
          integration: "ext",
          nativeRef: "thread_1",
        }),
      );
      assert.equal(missing.operation, "attach");
      assert.match(missing.message, /registered project/);
      const failed = yield* Effect.flip(
        projectSessionOperations
          .attach({ projectPath: "/project", integration: "ext", nativeRef: "nope" })
          .pipe(
            Effect.provideService(CakeSessionRuntimes, {
              ...runtimes,
              attach: () =>
                Effect.fail(
                  new SessionRuntimeError({
                    operation: "attach",
                    message: "External has no session nope in /project",
                  }),
                ),
            }),
          ),
      );
      assert.equal(failed.operation, "attach");
      assert.match(failed.message, /no session nope/);
      assert.deepEqual(changes, []);
    }).pipe(Effect.provide(makeLayer(undefined, { onCatalogChange: (c) => changes.push(c) })));
  });
});

describe("custom-integration Project Session restart recovery", () => {
  const sessionId = "integration-session";
  const location = {
    projectPath: "/project",
    projectName: "Project",
    workingDirectory: "/project",
    sessionDirectory: "/sessions",
    resolvedSessionDirectory: "/resolved-sessions",
  };
  const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
  /** Native state outlives each backend lifetime, like a cloud service or local database. */
  const nativeOwner = (recoverable: boolean) => {
    const turns = new Map<string, { text: string; reply?: string }>();
    const calls = {
      opens: 0,
      submits: [] as string[],
      recovers: [] as Array<{ ids: readonly string[]; paused: boolean }>,
    };
    let emit: Parameters<CakeIntegration["open"]>[0]["emit"] = () => undefined;
    const complete = (turnId: string) => {
      const turn = turns.get(turnId);
      if (turn) turn.reply = `Done: ${turn.text}`;
      return turn?.reply;
    };
    const integration = (): CakeIntegration => ({
      id: "restartable",
      name: "Restartable",
      capabilities: recoverable ? { recover: true } : {},
      async open(request) {
        calls.opens++;
        emit = request.emit;
        const session: IntegrationSession = {
          async snapshot() {
            return {
              streaming: false,
              messages: [...turns].flatMap(([turnId, turn]) => [
                { id: `user-${turnId}`, role: "user" as const, text: turn.text, turnId },
                ...(turn.reply
                  ? [
                      {
                        id: `reply-${turnId}`,
                        role: "assistant" as const,
                        text: turn.reply,
                        turnId,
                      },
                    ]
                  : []),
              ]),
            };
          },
          async submit(input) {
            calls.submits.push(input.turnId);
            if (input.text === "Reject") throw new Error("Rejected by the owner");
            turns.set(input.turnId, { text: input.text });
          },
          async receipt(turnId) {
            return turns.has(turnId) ? "consumed" : undefined;
          },
          async stop() {},
          async close() {},
        };
        return recoverable
          ? {
              ...session,
              async recover(inputs, paused) {
                calls.recovers.push({ ids: inputs.map((input) => input.turnId), paused });
                // Reconcile against native receipts: admit only unknown inputs, then resume.
                for (const input of inputs)
                  if (!turns.has(input.turnId)) turns.set(input.turnId, { text: input.text });
                if (paused) return;
                for (const input of inputs) {
                  const result = complete(input.turnId);
                  queueMicrotask(() =>
                    emit({ type: "settled", turnId: input.turnId, outcome: "complete", result }),
                  );
                }
              },
            }
          : session;
      },
    });
    return { turns, calls, complete, integration };
  };
  /** One backend lifetime over the same state directory: new services, same files. */
  const lifetime = <A, E, R>(
    root: string,
    owner: ReturnType<typeof nativeOwner>,
    program: Effect.Effect<A, E, R>,
  ) => {
    const base = makeLayer(undefined, {
      recoveryLayer: makeRuntimeRecoveryStorageLive(root).pipe(Layer.provide(platform)),
    });
    const deps = Layer.merge(base, makeIntegrationStorageLive(root).pipe(Layer.provide(platform)));
    const sessions = IntegrationSessionsLive.pipe(Layer.provide(deps));
    return Effect.gen(function* () {
      yield* (yield* IntegrationRegistry).register(owner.integration());
      return yield* program;
    }).pipe(Effect.provide(Layer.merge(deps, sessions)));
  };
  const bind = (pendingTurns?: ReadonlyArray<{ turnId: string }>) =>
    Effect.gen(function* () {
      const bindings = yield* SessionBindingStorage;
      yield* bindings.bind({
        sessionId,
        integration: "restartable",
        nativeRef: "native://session",
        workingDirectory: "/project",
        sessionDirectory: "/sessions",
        createdAt: 1,
      });
      if (pendingTurns) yield* bindings.updateMetadata(sessionId, { pendingTurns });
    });
  const eventually = processState;
  const pendingTurns = Effect.gen(function* () {
    return (yield* (yield* SessionBindingStorage).get(sessionId))?.pendingTurns ?? [];
  });
  const journal = Effect.gen(function* () {
    return yield* (yield* RuntimeRecoveryStorage).get(sessionId);
  });
  const input = (turnId: string, text: string) => ({
    turnId,
    text,
    delivery: "prompt" as const,
    attachments: [],
    markdown: false,
  });

  it.live(
    "hands off twice across restarts, refuses concurrent and stale writes, and keeps the original readable",
    () =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const owner = nativeOwner(false);
        const install = Effect.gen(function* () {
          const registry = yield* IntegrationRegistry;
          for (const id of ["restartable", "second", "third", "broken"]) {
            yield* registry.replace({
              ...owner.integration(),
              id,
              ...(id === "broken"
                ? {
                    create: async () => {
                      throw new Error("could not create");
                    },
                  }
                : null),
              history: {
                inspect: async () => ({
                  streaming: false,
                  messages: [
                    { role: "user", id: "u", text: "question-" + id },
                    { role: "assistant", id: "a", text: "answer-" + id },
                  ],
                }),
              },
            });
          }
        });
        const move = (id: string, integration: string) =>
          handoff({
            sessionId: id,
            configuration: {
              integration,
              provider: "",
              modelId: "",
              thinkingLevel: "off",
              fastMode: false,
            },
          });
        const second = yield* lifetime(
          root,
          owner,
          Effect.scoped(
            Effect.gen(function* () {
              yield* install;
              yield* bind();
              const held = yield* projectSessionOperations.acquireTarget(
                location,
                sessionId,
                false,
              );
              const storage = yield* SessionBindingStorage;
              assert.match(
                (yield* Effect.flip(move(sessionId, "broken"))).message,
                /could not create/,
              );
              assert.deepEqual((yield* handoffChain(sessionId)).sessionIds, [sessionId]);
              yield* storage.withAdmission(
                sessionId,
                "write",
                Effect.gen(function* () {
                  assert.match((yield* Effect.flip(move(sessionId, "second"))).message, /busy/);
                }),
              );
              yield* storage.updateMetadata(sessionId, { pendingTurns: [{ turnId: "queued" }] });
              assert.match((yield* Effect.flip(move(sessionId, "second"))).message, /queued/);
              assert.equal((yield* storage.get(sessionId))?.pendingTurns?.[0]?.turnId, "queued");
              yield* storage.updateMetadata(sessionId, { pendingTurns: [] });
              const next = yield* move(sessionId, "second");
              assert.match((yield* Effect.flip(held.prompt("stale"))).message, /read-only/);
              assert.match(
                (yield* Effect.flip(held.recover([input("resume", "stale")]))).message,
                /read-only/,
              );
              assert.match(
                (yield* Effect.flip(held.submit(input("agent", "stale")))).message,
                /read-only/,
              );
              assert.match(
                (yield* Effect.flip(
                  projectSessionOperations.sendAutomatically({
                    sessionId,
                    text: "automated",
                    attachments: [],
                    renderUserMessageAsMarkdown: false,
                  }),
                )).message,
                /read-only/,
              );
              assert.match(
                (yield* Effect.flip(projectSessionOperations.prepareAgentCommand({ sessionId })))
                  .message,
                /read-only/,
              );
              assert.deepEqual(owner.calls.submits, []);
              return next.sessionId;
            }),
          ),
        );
        yield* lifetime(
          root,
          owner,
          Effect.scoped(
            Effect.gen(function* () {
              yield* install;
              const latest = (yield* move(second, "third")).sessionId;
              assert.deepEqual(yield* handoffChain(sessionId), {
                currentSessionId: latest,
                sessionIds: [sessionId, second, latest],
              });
              assert.equal(
                (yield* projectSessionMetadata.lookup({ sessionId })).handoff?.currentSessionId,
                latest,
              );
              const preview = yield* projectSessionMetadata.inspect({ sessionId });
              assert.ok(
                preview.parts.some(
                  (part) =>
                    typeof part === "object" &&
                    part !== null &&
                    "kind" in part &&
                    part.kind === "text" &&
                    part.text === "answer-restartable",
                ),
              );
              const options = yield* acquireOptions({
                location,
                sessionId: latest,
                newSession: false,
              });
              const dialogue = options.runtime.handoffDialogue;
              assert.ok(dialogue);
              const prompt = yield* Effect.promise(() => dialogue());
              assert.equal(prompt.split("question-restartable").length, 2);
              assert.ok(prompt.indexOf("answer-restartable") < prompt.indexOf("question-second"));
              const current = yield* projectSessionOperations.acquireTarget(
                location,
                latest,
                false,
              );
              yield* current.prompt("new work");
              assert.equal(owner.calls.submits.length, 1);
            }),
          ),
        );
      }).pipe(Effect.provide(platform)),
  );

  it.live(
    "journals inputs for a recover-capable owner and replays them once after restart, without history",
    () =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const owner = nativeOwner(true);
        // Lifetime 1: two accepted turns are left unfinished when the backend stops.
        const [held, answered] = yield* lifetime(
          root,
          owner,
          Effect.scoped(
            Effect.gen(function* () {
              yield* bind();
              // The owner has no history, so Cake cannot verify a transcript for it.
              const sessions = yield* CakeSessionRuntimes;
              assert.match(
                (yield* Effect.flip(
                  sessions.hasTranscript({
                    sessionId,
                    workingDirectory: "/project",
                    sessionDirectory: "/sessions",
                  }),
                )).message,
                /Cannot verify history/,
              );
              const handle = yield* projectSessionOperations.acquireTarget(
                location,
                sessionId,
                false,
              );
              const held = yield* handle.prompt("Keep working");
              const answered = yield* handle.prompt("Answer while Cake is down");
              assert.match((yield* Effect.flip(handle.prompt("Reject"))).message, /Rejected/);
              const saved = yield* journal;
              assert.equal(saved?.integration, "restartable");
              assert.equal(saved?.profile, "ProjectSession");
              assert.equal(saved?.state, "active");
              assert.deepEqual(
                saved?.inputs.map((item) => item.text),
                ["Keep working", "Answer while Cake is down"],
              );
              assert.deepEqual(
                (yield* pendingTurns).map((turn) => turn.turnId),
                [held, answered],
              );
              return [held, answered] as const;
            }),
          ),
        );
        // While Cake was down the owner finished one turn natively; another input was saved
        // just before a crash, so the owner never received it.
        owner.complete(answered);
        const unsent = "10000000-0000-4000-8000-0000000000aa";
        yield* lifetime(
          root,
          owner,
          Effect.gen(function* () {
            const storage = yield* RuntimeRecoveryStorage;
            const saved = yield* journal;
            assert.ok(saved);
            yield* storage.update({
              ...saved,
              inputs: [...saved.inputs, input(unsent, "Saved before the crash")],
            });
          }),
        );
        const submitted = owner.calls.submits.length;
        // Lifetime 2: restart recovery reopens the owner and replays only unsettled inputs.
        yield* lifetime(
          root,
          owner,
          Effect.gen(function* () {
            yield* runtimeRecovery.initialize();
            assert.deepEqual(owner.calls.recovers, [{ ids: [held, unsent], paused: false }]);
            const settled = yield* eventually(
              journal,
              (record) => record?.inputs.length === 0 && record.state === "complete",
            );
            assert.deepEqual(settled?.canceledInputIds, []);
            assert.ok(settled?.lastCompletedAt);
            assert.deepEqual(yield* eventually(pendingTurns, (turns) => turns.length === 0), []);
          }),
        );
        // Lifetime 3: settled work is never submitted or replayed again.
        yield* lifetime(root, owner, runtimeRecovery.initialize());
        assert.equal(owner.calls.recovers.length, 1);
        assert.equal(owner.calls.submits.length, submitted);
        assert.deepEqual(
          [...owner.turns.values()].map((turn) => turn.reply),
          ["Done: Keep working", "Done: Answer while Cake is down", "Done: Saved before the crash"],
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.live("keeps a stopped owner's journaled inputs paused across restart", () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const owner = nativeOwner(true);
      const turnId = yield* lifetime(
        root,
        owner,
        Effect.scoped(
          Effect.gen(function* () {
            yield* bind();
            const handle = yield* projectSessionOperations.acquireTarget(
              location,
              sessionId,
              false,
            );
            const turnId = yield* handle.prompt("Hold until resumed");
            yield* handle.abort();
            assert.equal((yield* journal)?.state, "stopped");
            return turnId;
          }),
        ),
      );
      yield* lifetime(
        root,
        owner,
        Effect.gen(function* () {
          yield* runtimeRecovery.initialize();
          assert.deepEqual(owner.calls.recovers, [{ ids: [turnId], paused: true }]);
          const saved = yield* journal;
          assert.equal(saved?.state, "stopped");
          assert.deepEqual(
            saved?.inputs.map((item) => item.turnId),
            [turnId],
          );
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.live(
    "reconnects an owner without recover or history from its accepted turns alone, never resubmitting them",
    () =>
      Effect.gen(function* () {
        const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
        const owner = nativeOwner(false);
        const turnId = yield* lifetime(
          root,
          owner,
          Effect.scoped(
            Effect.gen(function* () {
              yield* bind();
              const handle = yield* projectSessionOperations.acquireTarget(
                location,
                sessionId,
                false,
              );
              const turnId = yield* handle.prompt("Cloud work");
              // Full input text is journaled only for owners that can replay it.
              assert.equal(yield* journal, undefined);
              return turnId;
            }),
          ),
        );
        owner.complete(turnId);
        const opens = owner.calls.opens;
        yield* lifetime(
          root,
          owner,
          Effect.gen(function* () {
            yield* runtimeRecovery.initialize();
            assert.equal(owner.calls.opens, opens + 1);
            assert.deepEqual(yield* eventually(pendingTurns, (turns) => turns.length === 0), []);
          }),
        );
        assert.deepEqual(owner.calls.submits, [turnId]);
        // Nothing remains owed, so the next restart does not open the owner.
        yield* lifetime(root, owner, runtimeRecovery.initialize());
        assert.equal(owner.calls.opens, opens + 1);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.live("never replays another owner's journal or reopens a session that owes nothing", () =>
    Effect.gen(function* () {
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const owner = nativeOwner(true);
      yield* lifetime(
        root,
        owner,
        Effect.gen(function* () {
          yield* bind([]);
          // A Pi-shaped journal (no integration) for this ID is not the owner's intent.
          yield* (yield* RuntimeRecoveryStorage).update({
            sessionId,
            workingDirectory: "/project",
            sessionDirectory: "/sessions",
            profile: "ProjectSession",
            transcriptPersisted: true,
            state: "active",
            inputs: [input("10000000-0000-4000-8000-0000000000bb", "Not yours")],
          });
          yield* runtimeRecovery.initialize();
        }),
      );
      assert.equal(owner.calls.opens, 0);
      assert.deepEqual(owner.calls.recovers, []);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );
});
