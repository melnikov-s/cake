import { SpeechEndHealth } from "../../../src/services/dictation/SpeechEndHealth";
import { fakeSavedImages } from "../../helpers/fakes/linkedImages";
import { AgentControlTestLive } from "../../app/helpers/agentControlTestLayer";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { projectPiSettings } from "../../../src/services/pi/runtime/settings-translation";
import { VsCodeServer } from "../../../src/services/vscode/VsCodeServer";
import { unusedAutomationEndpointCapabilities } from "../../app/helpers/automationEndpointCapabilities";
import { DiscussionSessionEnvironment } from "../../../src/services/discussion-sessions/DiscussionSessionEnvironment";
import { WorktreeLandingAgent } from "../../../src/services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../../src/services/worktrees/WorktreeLandingCompletion";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { ClientConnectionsLive } from "../../../src/services/clients/ClientConnections";
import { Context, Deferred, Effect, Layer, Option, Queue, Stream } from "effect";
import {
  RendererConnection,
  type RendererConnectionInfo,
} from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { AgentAvailability } from "../../../src/services/pi/AgentAvailability";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";
import { ClientWorkspacesLive } from "../../../src/services/clients/ClientWorkspacesLive";
import {
  makeCakeSessionRuntimesLayer,
  type CakeSessionRuntimesAdapter,
} from "../../../src/services/pi/CakeSessionRuntimes";
import type { PiModels } from "../../../src/services/pi/PiModels";
import type { PiModel } from "../../../src/contracts/pi/model-data";
import { McpSettings } from "../../../src/services/pi/McpSettings";
import { fakeAppearanceStorage } from "../../helpers/fakes/appearanceStorage";
import { LocalMcpServer } from "../../../src/services/local-mcp/LocalMcpServer";
import { LocalMcpSettings } from "../../../src/services/storage/LocalMcpSettings";
import { PiSettings } from "../../../src/services/pi/PiSettings";
import { WidgetPackages } from "../../../src/services/widgets/WidgetPackages";
import { makeInlineWidgetsLive } from "../../../src/services/widgets/InlineWidgetsLive";
import { makeWidgetBrowserOutputsLive } from "../../../src/services/widgets/WidgetBrowserOutputsLive";
import {
  publishInlineWidget,
  revokeInlineWidget,
} from "../../../src/services/widgets/inline-widget-document-registry";
import { PiAgentResources } from "../../../src/services/pi/PiAgentResources";
import { ProjectSessionRuntimeHost } from "../../../src/services/pi/ProjectSessionRuntimeHost";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import { makeWorkspaceFilesLive } from "../../../src/services/filesystem/WorkspaceFilesLive";
import type { RecordedDictation } from "../../../src/services/dictation/RecordedDictation";
import { makePageSpeechEngineLive } from "../../../src/services/dictation/PageSpeechEngine";
import { RecordedDictationLive } from "../../../src/services/dictation/RecordedDictationLive";
import { ChatVoicePresence } from "../../../src/services/cake-chats/ChatVoicePresence";
import type { VoiceMode } from "../../../src/services/voice-mode/VoiceMode";
import { VoiceModeLive } from "../../../src/services/voice-mode/VoiceModeLive";
import { makeAttachmentUploadsLive } from "../../../src/services/filesystem/AttachmentUploadsLive";
import { makeTaskInputStorageLive } from "../../../src/services/storage/TaskInputStorageLive";
import { tmpdir } from "node:os";
import { rm } from "node:fs/promises";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { ClientReports } from "../../../src/services/diagnostics/ClientReports";
import { AbandonedHelpers } from "../../../src/services/diagnostics/AbandonedHelpers";
import { DiskWrites } from "../../../src/services/diagnostics/DiskWrites";
import { Freezes } from "../../../src/services/diagnostics/Freezes";
import { NetworkUse } from "../../../src/services/diagnostics/NetworkUse";
import { ProcessUse } from "../../../src/services/diagnostics/ProcessUse";
import { WidgetErrorsLive } from "../../../src/services/widgets/WidgetErrors";
import { ResourceIncidents } from "../../../src/services/diagnostics/ResourceIncidents";
import { makeActivityHistoryLive } from "../../../src/services/storage/ActivityHistory";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { makeProjectAccessLive } from "../../../src/services/projects/ProjectAccessLive";
import { ProjectConfiguration } from "../../../src/services/projects/ProjectConfiguration";
import {
  RendererRequestCoordinator,
  RendererRequestCoordinatorLive,
} from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";
import { modelPresetPromptsTestLayer } from "../../app/helpers/modelPresetPrompts";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";
import { MessageBoardStorage } from "../../../src/services/storage/MessageBoardStorage";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { ArtifactProjection } from "../../../src/services/artifacts/ArtifactProjection";
import { ArtifactGarbageCollector } from "../../../src/services/artifacts/ArtifactGarbageCollector";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { ScheduledMessages } from "../../../src/services/scheduled-messages/ScheduledMessages";
import { Git } from "../../../src/services/git/Git";
import { makeSubagentStorageLive } from "../../../src/services/storage/SubagentStorage";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { SubagentEnvironment } from "../../../src/services/subagents/SubagentEnvironment";
import { Terminal } from "../../../src/services/terminal/Terminal";
import {
  makeRuntimeRecoveryStorageTestLayer,
  fakeRuntime,
  snapshot,
} from "../../app/helpers/piRuntimeFixture";
import type {
  Attachment,
  ConversationSnapshot,
} from "../../../src/contracts/conversations/session-contract";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { TokenUsages } from "../../../src/services/integrations/TokenUsages";
import { PlanUsages } from "../../../src/services/integrations/PlanUsages";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { emptyMergeQueueStorage } from "../../helpers/fakes/mergeQueueStorage";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { inMemoryDeliveredMessages } from "../../helpers/deliveredMessages";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";

/** A mechanism fixture, NOT proof of production graph acquisition. Real RPC/domain policy,
 * ApplicationState, connection authorities and CakeSessionRuntimes; controlled Pi/storage/worktree
 * boundaries. The separate headless Node tests acquire the production graph with Electron forbidden.
 */
export const makeNetworkTestBackend = Effect.fn("NetworkTest.backend")(function* (options?: {
  adapter?: CakeSessionRuntimesAdapter;
  models?: ReadonlyArray<typeof PiModel.Type>;
  modelService?: PiModels["Service"];
  onPrompt?: (text: string, attachments: ReadonlyArray<Attachment>) => void;
  onSessionRename?: () => Promise<void>;
  projectPath?: string;
  vscode?: Partial<VsCodeServer["Service"]>;
  terminal?: Partial<Terminal["Service"]>;
  artifacts?: Layer.Layer<ArtifactStorage>;
  /** Without one, this backend has no speech engine and says so. */
  recordedDictation?: Layer.Layer<RecordedDictation>;
  voiceMode?: Layer.Layer<VoiceMode>;
}) {
  const projectPath = options?.projectPath ?? "/project";
  const directory = join(tmpdir(), `cake-test-state-${randomUUID()}`);
  yield* Effect.addFinalizer(() =>
    Effect.tryPromise(() => rm(directory, { recursive: true, force: true })).pipe(Effect.ignore),
  );
  const activity = makeActivityHistoryLive(directory);
  const started = yield* Queue.unbounded<string>();
  const finish = yield* Deferred.make<void>();
  const settled = yield* Queue.unbounded<void>();
  const cleaned = yield* Queue.unbounded<number>();
  const metadata = yield* Queue.unbounded<RendererConnectionInfo>();
  const subscriptionClosed = yield* Queue.unbounded<number>();
  const stats = {
    acquisitions: 0,
    releases: 0,
    turns: 0,
    aborted: 0,
    saves: 0,
    backendClosed: false,
  };
  let current: ConversationSnapshot = {
    ...snapshot,
    sessionId: "00000000-0000-4000-8000-000000000001",
  };
  const onPrompt = options?.onPrompt;
  const onSessionRename = options?.onSessionRename;
  const runtimes = makeCakeSessionRuntimesLayer(
    options?.adapter ?? {
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: (target) =>
        Effect.sync(() =>
          stats.acquisitions > 0 && target.sessionId === current.sessionId ? current : undefined,
        ),
      changelog: () => Effect.succeed("# Test changelog"),
      createRuntime: (options) =>
        Effect.sync(() => {
          stats.acquisitions++;
          return {
            ...fakeRuntime(options, () => {
              stats.releases++;
            }),
            sessionId: current.sessionId,
            ...(onSessionRename ? { rename: onSessionRename } : null),
            get streaming() {
              return current.streaming;
            },
            snapshot: async () => current,
            prompt: (
              text: string,
              _delivery: "prompt" | "steer" | "follow-up",
              attachments: Attachment[],
            ) =>
              Effect.runPromise(
                Effect.gen(function* () {
                  stats.turns++;
                  onPrompt?.(text, attachments);
                  current = { ...current, streaming: true };
                  options.onInitialTranscriptPersisted?.();
                  yield* Queue.offer(started, text);
                  yield* Deferred.await(finish);
                  current = {
                    ...current,
                    streaming: false,
                    parts: [
                      {
                        id: "answer",
                        kind: "text",
                        role: "assistant",
                        status: "complete",
                        text: "Completed while disconnected",
                      },
                    ],
                  };
                  options.onEvent({ type: "snapshot", snapshot: current });
                  yield* Queue.offer(settled, undefined);
                }),
              ),
            abort: () =>
              Effect.runPromise(
                Effect.sync(() => {
                  stats.aborted++;
                }).pipe(Effect.andThen(Deferred.succeed(finish, undefined)), Effect.asVoid),
              ),
          };
        }),
    },
  ).pipe(Layer.provideMerge(makeRuntimeRecoveryStorageTestLayer()));
  const application = ApplicationState.layer.pipe(
    Layer.provide(
      Layer.succeed(ApplicationStorage, {
        load: () =>
          Effect.succeed({
            source: "missing" as const,
            state: {
              ...defaultApplicationState(),
              projects: [
                {
                  path: projectPath,
                  name: "Test",
                  addedAt: "2026-01-01T00:00:00.000Z",
                  lastOpenedAt: "2026-01-01T00:00:00.000Z",
                },
              ],
            },
          }),
        save: () =>
          Effect.sync(() => {
            stats.saves++;
          }),
      }),
    ),
  );
  const observedEvents = Layer.effect(
    ClientEvents,
    Effect.map(ClientEvents, (events) =>
      ClientEvents.of({
        ...events,
        application: (id) =>
          events.application(id).pipe(Stream.ensuring(Queue.offer(subscriptionClosed, id))),
      }),
    ),
  ).pipe(Layer.provide(ClientEventsLive.pipe(Layer.provide(activity))));
  const clients = Layer.mergeAll(
    ClientConnectionsLive,
    observedEvents,
    ClientWorkspacesLive,
    ClientReports.layer.pipe(Layer.provide(ClientConnectionsLive)),
  );
  const worktrees = fakeManagedWorktrees();
  const access = Layer.effect(
    ProjectAccess,
    Effect.map(ProjectAccess, (service) =>
      ProjectAccess.of({
        ...service,
        allow: (path) =>
          Effect.gen(function* () {
            const connection = yield* Effect.serviceOption(RendererConnection);
            if (Option.isSome(connection)) yield* Queue.offer(metadata, connection.value);
            yield* service.allow(path);
          }),
      }),
    ),
  ).pipe(
    Layer.provide(
      makeProjectAccessLive({
        projectSessionDirectory: "/sessions",
        resolvedProjectSessionDirectory: "/resolved",
      }).pipe(Layer.provide(Layer.merge(application, worktrees))),
    ),
  );
  const coordinator = Layer.effect(
    RendererRequestCoordinator,
    Effect.map(RendererRequestCoordinator, (service) =>
      RendererRequestCoordinator.of({
        ...service,
        releaseConnection: (id) =>
          service.releaseConnection(id).pipe(Effect.andThen(Queue.offer(cleaned, id))),
      }),
    ),
  ).pipe(Layer.provide(RendererRequestCoordinatorLive), Layer.provide(clients));
  const host = Layer.effect(
    ProjectSessionRuntimeHost,
    Effect.gen(function* () {
      const requests = yield* RendererRequestCoordinator;
      const integrations = {
        requestUi: async () => undefined,
        requestApplicationControl: async () => ({ ok: false, error: "No UI" }),
        emitExtensionUiIntent: () => undefined,
        persistArtifact: async () => {
          throw new Error("Unused artifact storage");
        },
        requestInterview: async () => undefined,
        generateInlineWidget: async () => {
          throw new Error("Unavailable capture");
        },
      };
      return ProjectSessionRuntimeHost.of({
        prepare: (_workingDirectory, sessionId) =>
          Effect.succeed({
            integrations,
            initialize: requests.registerProjectSession(sessionId, projectPath).pipe(Effect.orDie),
            release: requests.releaseSession({ _tag: "ProjectSession", sessionId }),
          }),
        stopWorkingDirectory: () => Effect.void,
      });
    }),
  ).pipe(Layer.provide(coordinator));
  const layer = Layer.mergeAll(
    modelPresetPromptsTestLayer,
    inMemoryDeliveredMessages,
    unusedAutomationEndpointCapabilities,
    AgentControlTestLive,
    Layer.mock(VsCodeServer, {
      leaseFor: () => undefined,
      releaseConnection: () => Effect.void,
      ...options?.vscode,
    }),
    Layer.mock(DiscussionSessionEnvironment, {
      list: () => Effect.succeed([]),
    }),
    Layer.mock(WorktreeLandingAgent, {}),
    Layer.mock(WorktreeLandingCompletion, {}),
    WorktreeLandingCoordinatorLive,
    emptyMergeQueueStorage(),
    application,
    activity,
    Layer.mock(AbandonedHelpers, {}),
    Layer.mock(DiskWrites, {}),
    Layer.mock(Freezes, {}),
    Layer.mock(NetworkUse, {}),
    Layer.mock(ProcessUse, {}),
    Layer.mock(ResourceIncidents, {}),
    WidgetErrorsLive,
    clients,
    coordinator,
    host,
    runtimes,
    SessionCatalogChanges.layer,
    SpeechEndHealth.layer,
    ChatVoicePresence.layer,
    SubagentCoordinatorLive.pipe(
      Layer.provideMerge(
        makeSubagentStorageLive(join(tmpdir(), `cake-test-workers-${randomUUID()}`)).pipe(
          Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
        ),
      ),
    ),
    AgentAvailability.layer,
    Layer.effectDiscard(
      Effect.addFinalizer(() =>
        Effect.sync(() => {
          stats.backendClosed = true;
        }),
      ),
    ),
    access,
    makeWorkspaceFilesLive("/agent", "/cake-chat").pipe(
      Layer.provide(Layer.merge(access, fakeSavedImages())),
    ),
    makeTaskInputStorageLive(join(tmpdir(), `cake-test-inputs-${randomUUID()}`)),
    makeAttachmentUploadsLive(
      join(tmpdir(), `cake-test-uploads-${randomUUID()}`),
      join(tmpdir(), `cake-test-accepted-${randomUUID()}`),
    ).pipe(Layer.provide(clients)),
    options?.recordedDictation ??
      Layer.fresh(RecordedDictationLive).pipe(Layer.provide(makePageSpeechEngineLive())),
    options?.voiceMode ??
      Layer.fresh(VoiceModeLive).pipe(Layer.provide(makePageSpeechEngineLive())),
    worktrees,
    Layer.mock(Git, {}),
    Layer.succeed(ProjectConfiguration, { agentDirectory: "/agent" }),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/agent",
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved",
    }),
    fakeSessionFamilyStorage(),
    Layer.mock(SessionBindingStorage, {
      list: () => Effect.succeed([]),
      get: () => Effect.succeed(undefined),
      resolve: (sessionId) => Effect.succeed({ integration: "pi", nativeRef: sessionId }),
      withAdmission: (_id, _mode, effect) => effect,
    }),
    fakeSessionArchiveStorage({ locate: () => Effect.succeed("active" as const) }),
    Layer.mock(Terminal, {
      closeWorkingDirectory: () => Effect.void,
      closeOwner: () => Effect.void,
      ...options?.terminal,
    }),
    Layer.mock(SubagentEnvironment, {}),
    options?.artifacts ?? Layer.mock(ArtifactStorage, {}),
    Layer.mock(WidgetPackages, { directory: "/backend/widget-packages" }),
    makeInlineWidgetsLive({ publish: publishInlineWidget, revoke: revokeInlineWidget }).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(WidgetPackages, { directory: join(directory, "packages") }),
          makeWidgetBrowserOutputsLive(join(directory, "browser-outputs")),
          clients,
        ),
      ),
    ),
    Layer.mock(MessageBoardStorage, {}),
    Layer.mock(ArtifactProjection, {}),
    Layer.mock(ArtifactGarbageCollector, {}),
    Layer.mock(ReviewStorage, {
      subscribeChanges: () => Effect.succeed(Stream.never),
      agentSessionDirectory: () => {
        throw new Error("Unused reviews");
      },
      reviewContextPath: () => {
        throw new Error("Unused reviews");
      },
      discussionParentContextPath: () => {
        throw new Error("Unused reviews");
      },
    }),
    Layer.mock(IntegrationPlugins, {}),
    Layer.mock(PlanUsages, {}),
    Layer.mock(TokenUsages, {}),
    fakePiModels(options?.modelService ?? { list: () => Effect.succeed(options?.models ?? []) }),
    Layer.mock(PiSettings, {
      load: () => Effect.succeed(projectPiSettings(SettingsManager.inMemory())),
    }),
    Layer.mock(McpSettings, {}),
    fakeAppearanceStorage(),
    Layer.mock(LocalMcpServer, {}),
    Layer.mock(LocalMcpSettings, {}),
    Layer.mock(PiAgentResources, {
      loadPromptResources: () => Effect.succeed({ skills: [], promptTemplates: [] }),
    }),
    Layer.mock(ScheduledMessages, {
      snapshot: () => ({ revision: 0, messages: [] }),
      changes: () => Stream.concat(Stream.succeed({ revision: 0, messages: [] }), Stream.never),
    }),
  );
  const context = yield* Layer.build(layer);
  yield* Context.get(context, ApplicationState).initialize();
  yield* Context.get(context, ProjectAccess).allow(projectPath);
  return { context, stats, started, finish, settled, cleaned, subscriptionClosed, metadata };
});
