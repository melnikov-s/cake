import { SpeechEndHealth } from "../services/dictation/SpeechEndHealth";
import { makeAppearanceStorageLive } from "../services/storage/AppearanceStorage";
import { makeAutomationNotesLive } from "../services/storage/AutomationNotes";
import { makeStateOwnershipLive } from "../services/storage/StateOwnership";
import * as discussionTitles from "../domain/discussion-sessions/discussionTitles";
import * as subagentTitles from "../domain/subagents/subagentTitles";
import { DiscussionTitleRequests } from "../services/discussion-sessions/DiscussionTitleRequests";
import * as modelCatalogChanges from "../domain/model-preferences/model-catalog-changes";
import * as projectTodoUpdates from "../domain/projects/projectTodoUpdates";
import { ProjectTodoReports } from "../services/projects/ProjectTodoReports";
import * as projectTodoSnoozes from "../domain/projects/projectTodoSnoozes";
import { join } from "node:path";
import { makeVsCodeServerLive } from "../services/vscode/VsCodeServerLive";
import { companionAssets } from "../services/vscode/companion-assets";
import { Config, Effect, Layer, Schedule, Schema } from "effect";
import { startupDiagnostics } from "../services/diagnostics/startup-diagnostics";
import type { CakePaths } from "../config/CakePaths";
import * as scheduledMessages from "../domain/scheduled-messages/scheduledMessages";
import * as autoMerge from "../domain/worktrees/autoMerge";
import * as managedWorktrees from "../domain/worktrees/managedWorktrees";
import * as afterMerge from "../domain/worktrees/afterMerge";
import * as mergeQueueWorker from "../domain/worktrees/mergeQueueWorker";
import * as delegatedStalls from "../domain/session-families/delegatedStalls";
import * as delegatedCompletionReviews from "../domain/worktrees/delegatedCompletionReviews";
import * as sessionFamilies from "../domain/session-families/sessionFamilies";
import * as runtimeRecovery from "../domain/project-sessions/runtimeRecovery";
import { resolveClosedFocusSessions } from "../domain/project-sessions/closedFocusSessions";
import * as subagentRecovery from "../domain/subagents/subagentRecovery";
import { SubagentStorage, makeSubagentStorageLive } from "../services/storage/SubagentStorage";
import {
  RuntimeRecoveryStorage,
  makeRuntimeRecoveryStorageLive,
} from "../services/storage/RuntimeRecoveryStorage";
import { makeSessionCoordinationStorageLive } from "../services/storage/SessionCoordinationStorage";
import { makeDiscussionSessionEnvironmentLive } from "../layers/DiscussionSessionEnvironmentLive";
import { makeSubagentEnvironmentLive } from "../layers/SubagentEnvironmentLive";
import { WorktreeLandingAgentLive } from "../layers/WorktreeLandingAgentLive";
import { WorktreeLandingCompletionLive } from "../layers/WorktreeLandingCompletionLive";
import { AgentAvailability } from "../services/pi/AgentAvailability";
import { ClientConnectionsLive } from "../services/clients/ClientConnections";
import { ClientEventsLive } from "../services/clients/ClientEventsLive";
import { ClientWorkspacesLive } from "../services/clients/ClientWorkspacesLive";
import { makeGeneratedImagesLive } from "../services/filesystem/GeneratedImages";
import { makeSavedImagesLive } from "../services/filesystem/SavedImages";
import { makeWorkspaceFilesLive } from "../services/filesystem/WorkspaceFilesLive";
import { makeAttachmentUploadsLive } from "../services/filesystem/AttachmentUploadsLive";
import { makeTaskInputStorageLive } from "../services/storage/TaskInputStorageLive";
import { makeGitLive } from "../services/git/GitLive";
import { makePiAgentResourcesLive } from "../services/pi/live/PiAgentResourcesLive";
import { makePiModelsLive } from "../services/pi/live/PiModelsLive";
import { makeMcpSettingsLayer } from "../services/pi/McpSettings";
import { makePiSettingsLive } from "../services/pi/live/PiSettingsLive";
import { makeWidgetTemplatesLive } from "../services/widgets/WidgetTemplatesLive";
import { makeWidgetPackagesLive } from "../services/widgets/WidgetPackagesLive";
import { PermanentChatsLive } from "../layers/PermanentChats";
import {
  IntegrationSessionsLive,
  makeIntegrationRegistryLive,
} from "../layers/IntegrationSessions";
import type { BuiltinIntegration } from "../services/integrations/builtin/builtinIntegrations";
import { TokenUsagesLive } from "../layers/TokenUsagesLive";
import { PlanUsages } from "../services/integrations/PlanUsages";
import { IntegrationPluginsLive } from "../services/integrations/plugins/IntegrationPlugins";
import {
  makeSessionBindingStorageLive,
  SessionBindingStorage,
} from "../services/storage/SessionBindingStorage";
import { makeSessionCardStorageLive } from "../services/storage/SessionCardStorage";
import { makeCakeSessionRuntimesLive } from "../services/pi/CakeSessionRuntimes";
import { createProjectSessionRuntime } from "../layers/CakeOperations";
import { makeProjectSessionRuntimeHostLive } from "../layers/ProjectSessionRuntimeHostLive";
import { ProjectSessionConfiguration } from "../services/project-sessions/ProjectSessionConfiguration";
import { makeProjectAccessLive } from "../services/projects/ProjectAccessLive";
import { ProjectConfiguration } from "../services/projects/ProjectConfiguration";
import { RendererRequestCoordinatorLive } from "../services/renderer-requests/RendererRequestCoordinator";
import { ScheduledMessages } from "../services/scheduled-messages/ScheduledMessages";
import { CheckRunner } from "../services/triggers/CheckRunner";
import * as triggerWorker from "../domain/triggers/triggerWorker";
import { PlanLimits } from "../services/plan-limits/PlanLimits";
import { makeDesktopChatStorageLive } from "../services/storage/DesktopChatStorage";
import { makePlanLimitStorageLive } from "../services/storage/PlanLimitStorage";
import { codexReport, codexTurnReport } from "../contracts/triggers/plan-limits";
import { SessionCatalogChanges } from "../services/session-catalogs/SessionCatalogChanges";
import { makeMessageBoardStorageLive } from "../services/storage/MessageBoardStorageLive";
import { makeArtifactStorageLive } from "../services/storage/ArtifactStorageLive";
import { ArtifactRuntimeLive } from "../services/artifact-runtime/ArtifactRuntimeLive";
import { WidgetRunGate } from "../services/artifact-runtime/WidgetRunGate";
import { ArtifactViewsLive } from "../services/artifacts/ArtifactViews";
import { WidgetErrorsLive } from "../services/widgets/WidgetErrors";
import { ArtifactRuntimeHostLive } from "../layers/ArtifactRuntimeHostLive";
import { WidgetCakeOperationsLive } from "../layers/WidgetCakeOperationsLive";
import * as globalArtifacts from "../domain/artifacts/globalArtifacts";
import { ArtifactGarbageCollectorLive } from "../layers/ArtifactGarbageCollectorLive";
import { makeArtifactProjectionLive } from "../services/artifacts/ArtifactProjectionLive";
import { makeApplicationStorageLive } from "../services/storage/ApplicationStorage";
import { makeModelPresetPromptsLive } from "../services/storage/ModelPresetPrompts";
import { ApplicationState } from "../services/storage/ApplicationState";
import { makeReviewStorageLive } from "../services/storage/ReviewStorageLive";
import { makeScheduledMessageStorageLive } from "../services/storage/ScheduledMessageStorage";
import { makeSessionArchiveStorageLive } from "../services/storage/SessionArchiveStorageLive";
import { makeSessionFamilyStorageLive } from "../services/storage/SessionFamilyStorage";
import { CakeChatComposerPresence } from "../services/session-catalogs/CakeChatComposerPresence";
import { makeWorktreeStorageLive } from "../services/storage/WorktreeStorageLive";
import { SubagentCoordinatorLive } from "../services/subagents/SubagentCoordinator";
import { makeTerminalLive } from "../services/terminal/TerminalLive";
import { makePageSpeechEngineLive } from "../services/dictation/PageSpeechEngine";
import { RecordedDictationLive } from "../services/dictation/RecordedDictationLive";
import { VoiceModeLive } from "../services/voice-mode/VoiceModeLive";
import { makeInlineWidgetsLive } from "../services/widgets/InlineWidgetsLive";
import { makeWidgetBrowserOutputsLive } from "../services/widgets/WidgetBrowserOutputsLive";
import { RemoteRenderedWidgetCaptureLive } from "../services/widgets/RemoteRenderedWidgetCaptureLive";
import { RemoteBrowserLive } from "../services/browser/RemoteBrowserLive";
import { PreviewLeases, PreviewLeasesLive } from "../services/browser/PreviewLeases";
import { RendererRequestCoordinator } from "../services/renderer-requests/RendererRequestCoordinator";
import { SessionCoordination } from "../services/session-catalogs/SessionCoordination";
import {
  publishInlineWidget,
  revokeInlineWidget,
} from "../services/widgets/inline-widget-document-registry";
import { ManagedWorktreesLive } from "../services/worktrees/ManagedWorktreesLive";
import { makeMergeCheckProcessesLive } from "../services/worktrees/MergeCheckProcessesLive";
import { makeWorktreeCommandsLive } from "../services/worktrees/WorktreeCommandsLive";
import { WorktreeLandingCoordinatorLive } from "../services/worktrees/WorktreeLandingCoordinator";
import { loadReviewSessionProjection } from "../services/pi/runtime/sidecar-runtime";
import { BootstrapLive } from "../main/BootstrapLive";
import { initializeBackend } from "./initializeBackend";
import * as sessionLaunches from "../domain/project-sessions/sessionLaunches";
import {
  makeSessionLaunchStorageLive,
  SessionLaunchStorage,
} from "../services/storage/SessionLaunchStorage";
import { makeBackendRecoveryLive } from "../services/startup/BackendRecovery";
import * as localMcp from "../domain/mcp/localMcp";
import { LocalMcpServer } from "../services/local-mcp/LocalMcpServer";
import { makeLocalMcpSettingsLive } from "../services/storage/LocalMcpSettings";

import { ChatVoicePresence } from "../services/cake-chats/ChatVoicePresence";
import { DurableChatImports } from "../services/cake-chats/DurableChatImports";
import { runMemoryRecovery } from "../domain/project-sessions/sessionMemoryRecovery";
import { importDurableChats } from "../domain/cake-chats/importDurableChats";
import { CakeChatConfiguration } from "../services/cake-chats/CakeChatConfiguration";
import {
  chatCommandSeconds,
  ChatShells,
  makeLimitShell,
} from "../services/cake-chats/limitedShell";
import * as cakeChatLocations from "../domain/cake-chats/cakeChatLocations";
import { resourceLogFile, runResourceMonitor } from "../domain/application/resourceUse";
import type { ResourceLimits } from "../contracts/application/resource-use";
import { makeAbandonedHelpersLive } from "../services/diagnostics/AbandonedHelpers";
import { makeDiskWritesLive } from "../services/diagnostics/DiskWrites";
import { makeFreezesLive } from "../services/diagnostics/Freezes";
import { makeNetworkUseLive } from "../services/diagnostics/NetworkUse";
import { noHostProcesses, type HostProcesses } from "../services/diagnostics/HostProcesses";
import { ClientReports } from "../services/diagnostics/ClientReports";
import { makeProcessMeterLive, ProcessMeter } from "../services/diagnostics/ProcessMeter";
import { makeProcessUseLive } from "../services/diagnostics/ProcessUse";
import { makeResourceIncidentsLive } from "../services/diagnostics/ResourceIncidents";
import { makeActivityHistoryLive } from "../services/storage/ActivityHistory";
import { makeMergeQueueStorageLive } from "../services/storage/MergeQueueStorage";
import { makeDeliveredMessagesLive } from "../services/storage/DeliveredMessages";
import { makeChatMemoryStorageLive } from "../services/storage/ChatMemoryStorage";
import { makeAutomationStorageLive } from "../services/storage/AutomationStorage";
import { AutomationRecords } from "../services/automations/AutomationRecords";
import { AutomationConfiguration } from "../services/automations/AutomationConfiguration";
import { AutomationEvents } from "../services/automations/AutomationEvents";
import * as automationWorker from "../domain/automations/automationWorker";
import { openGitHubWebhookListener } from "../services/automations/GitHubWebhookListener";

export interface BackendLiveOptions {
  readonly paths: CakePaths;
  /** The user's home directory: global Cake Chat and global automations run here. */
  readonly homeDirectory: string;
  readonly remoteCapture?: boolean;
  /** A desktop's windows and helpers, for Cake's own resource use. */
  readonly hostProcesses?: HostProcesses;
  /** Tests cannot wait for the shipped limits. */
  readonly resourceLimits?: Partial<ResourceLimits>;
  readonly chatCommandSeconds?: number;
  /** True while an earlier build may still run after this one. Saved data must stay readable for
   * that build until then. */
  readonly previousBuildMayReturn?: () => boolean;
  /** Tests replace the shipped built-in integrations. */
  readonly builtinIntegrations?: readonly BuiltinIntegration[];
}

const makeBackendFoundationLive = (options: BackendLiveOptions) => {
  const { paths, hostProcesses = noHostProcesses, resourceLimits: limits } = options;
  const PlatformLive = Layer.mergeAll(
    BootstrapLive,
    Layer.succeed(CakeChatConfiguration, cakeChatLocations.configuration(options)),
    Layer.succeed(ProjectConfiguration, { agentDirectory: paths.piAgent }),
    Layer.effect(
      AutomationConfiguration,
      Effect.gen(function* () {
        const webhookPort = yield* Config.option(
          Config.schema(
            Schema.NumberFromString.check(
              Schema.isInt(),
              Schema.isBetween({ minimum: 1, maximum: 65535 }),
            ),
            "CAKE_GITHUB_WEBHOOK_PORT",
          ),
        ).pipe(Effect.orDie);
        return {
          homeDirectory: options.homeDirectory,
          ...(webhookPort._tag === "Some" ? { webhookPort: webhookPort.value } : null),
        };
      }),
    ),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: paths.piAgent,
      sessionDirectory: paths.piSessions,
      resolvedSessionDirectory: paths.piResolvedSessions,
    }),
  );

  const mayChangeFormat = () => !options.previousBuildMayReturn?.();
  const applicationStorage = makeApplicationStorageLive(paths.state, paths.prompts, {
    mayStartJournal: mayChangeFormat,
  });
  const scheduledMessageStorage = makeScheduledMessageStorageLive(paths.state);
  const automationStorage = makeAutomationStorageLive(paths.state);
  const BindingsLive = Layer.merge(
    makeSessionBindingStorageLive(paths.state),
    makeSessionCardStorageLive(paths.state),
  );
  const StorageLive = Layer.mergeAll(
    BindingsLive,
    applicationStorage,
    makeActivityHistoryLive(paths.state),
    makeMergeQueueStorageLive(paths.state),
    makeDeliveredMessagesLive(paths.state),
    Layer.mergeAll(
      makeDiskWritesLive({
        stateDirectory: paths.state,
        systemBytes: Effect.fnUntraced(function* () {
          const reading = yield* (yield* ProcessMeter).read();
          return reading?.usage.processes.find(({ pid }) => pid === process.pid)?.bytesWritten;
        }),
      }),
      makeProcessUseLive({
        stateDirectory: paths.state,
        host: hostProcesses,
        ...(limits ? { limits } : null),
      }),
      makeNetworkUseLive({
        stateDirectory: paths.state,
        host: hostProcesses,
        ...(limits?.network ? { limits: limits.network } : null),
      }),
      makeAbandonedHelpersLive({
        stateDirectory: paths.state,
        ...(limits?.helpers ? { limits: limits.helpers } : null),
      }),
      makeFreezesLive({
        stateDirectory: paths.state,
        host: hostProcesses,
        ...(limits?.freezes ? { limits: limits.freezes } : null),
        ...(limits?.checkSeconds ? { startAfter: limits.checkSeconds * 500 } : null),
      }),
      makeResourceIncidentsLive(paths.state),
    ).pipe(Layer.provide(makeProcessMeterLive(hostProcesses))),
    makeChatMemoryStorageLive(paths.state),
    makeModelPresetPromptsLive(paths.prompts),
    makeWidgetTemplatesLive(paths.widgetTemplates),
    makeAppearanceStorageLive(paths.state),
    makeLocalMcpSettingsLive(paths.state),
    LocalMcpServer.layer,
    ProjectTodoReports.layer,
    DiscussionTitleRequests.layer,
    DurableChatImports.layer,
    ApplicationState.layer.pipe(Layer.provide(applicationStorage)),
    scheduledMessageStorage,
    automationStorage,
    makeAutomationNotesLive(paths.state),
    AutomationRecords.layer.pipe(Layer.provide(automationStorage)),
    AutomationEvents.layer,
    makeRuntimeRecoveryStorageLive(paths.state),
    makeSessionLaunchStorageLive(paths.state),
    makeDesktopChatStorageLive(paths.state),
    makeSubagentStorageLive(paths.state),
    makeSessionCoordinationStorageLive(join(paths.state, "session-coordination.json")),
    ScheduledMessages.layer.pipe(Layer.provide(scheduledMessageStorage)),
    CheckRunner.layer,
    PlanLimits.layer.pipe(Layer.provide(makePlanLimitStorageLive(paths.state))),
    makeSessionFamilyStorageLive(paths.sessionFamilies, mayChangeFormat),
    makeSessionArchiveStorageLive(paths.resolvedProjectMetadata, {
      activeRoot: paths.piSessions,
      resolvedRoot: paths.piResolvedSessions,
    }).pipe(Layer.provide(BindingsLive)),
    makeArtifactStorageLive(paths.artifacts, mayChangeFormat),
    makeWidgetBrowserOutputsLive(join(paths.artifacts, "browser-outputs")),
    makeMessageBoardStorageLive(paths.artifacts),
    makeReviewStorageLive(paths.reviews, paths.piReviewSessions, (record) =>
      Effect.tryPromise(() => loadReviewSessionProjection(record, paths.piReviewSessions)),
    ),
    makeWorktreeStorageLive(paths.worktrees),
    makeSavedImagesLive(paths.savedImages),
    makeGeneratedImagesLive(paths.generatedImages),
    SessionCatalogChanges.layer,
    CakeChatComposerPresence.layer,
    ChatVoicePresence.layer,
    SpeechEndHealth.layer,
  ).pipe(Layer.provide(BootstrapLive));

  const ModelsLive = makePiModelsLive(paths.piAgent);
  const NativeLive = Layer.unwrap(
    Effect.gen(function* () {
      const { report } = yield* PlanLimits;
      return makeCakeSessionRuntimesLive((setup) =>
        createProjectSessionRuntime({
          ...setup,
          onProviderAnswer: (answer) => {
            const said = codexReport(answer, Date.now());
            if (said) report(said);
          },
          onTurnResult: (turnId, result) => {
            const refused = codexTurnReport(turnId, result, Date.now(), setup.sessionId);
            if (refused) report(refused);
            setup.onTurnResult?.(turnId, result);
          },
        }),
      );
    }),
  ).pipe(Layer.provide(StorageLive));
  const RegistryLive = makeIntegrationRegistryLive({
    projectSessions: [paths.piSessions, paths.piResolvedSessions],
    cakeSessions: paths.piCakeSessions,
  }).pipe(Layer.provide(Layer.mergeAll(PlatformLive, ModelsLive, NativeLive)));
  const PluginsLive = IntegrationPluginsLive(
    paths.state,
    paths.integrationData,
    options.builtinIntegrations,
  ).pipe(Layer.provide(Layer.merge(RegistryLive, BootstrapLive)));
  const GitLive = makeGitLive();
  const AgentResourcesLive = makePiAgentResourcesLive(paths.piAgent);
  const PiLive = Layer.mergeAll(
    ModelsLive,
    RegistryLive,
    PlanUsages.layer.pipe(Layer.provide(RegistryLive)),
    TokenUsagesLive.pipe(Layer.provide(Layer.mergeAll(RegistryLive, PluginsLive, StorageLive))),
    PluginsLive,
    PermanentChatsLive.pipe(
      Layer.provide(
        Layer.succeed(ChatShells, {
          limit: makeLimitShell(
            join(paths.state, "limited-shells"),
            options.chatCommandSeconds ?? chatCommandSeconds,
          ),
        }),
      ),
      Layer.provide(
        IntegrationSessionsLive.pipe(
          Layer.provide(
            Layer.mergeAll(RegistryLive, StorageLive, NativeLive, GitLive, AgentResourcesLive),
          ),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(PlatformLive, StorageLive, ModelsLive, AgentResourcesLive, RegistryLive),
      ),
    ),
    makeWidgetPackagesLive({ directory: join(paths.home, "widget-packages") }).pipe(
      Layer.provide(BootstrapLive),
    ),
    makePiSettingsLive(paths.piAgent).pipe(Layer.provide(BootstrapLive)),
    makeMcpSettingsLayer(paths.piAgent),
    AgentResourcesLive,
    AgentAvailability.layer,
  );
  const ManagedWorktreesCapabilityLive = ManagedWorktreesLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        BootstrapLive,
        GitLive,
        StorageLive,
        makeWorktreeCommandsLive(paths.worktreeLogs).pipe(Layer.provide(BootstrapLive)),
        makeMergeCheckProcessesLive(paths.worktreeLogs).pipe(Layer.provide(BootstrapLive)),
      ),
    ),
  );
  const ClientStateLive = Layer.mergeAll(
    ClientConnectionsLive,
    ClientEventsLive.pipe(Layer.provide(StorageLive)),
    ClientWorkspacesLive,
    ClientReports.layer.pipe(Layer.provide(ClientConnectionsLive)),
  );
  const WidgetRunGateLive = WidgetRunGate.layer.pipe(Layer.provide(StorageLive));
  // Shared composites need their own memoization boundary: leaf Services alone
  // do not prevent repeated traversal and retained Scope bookkeeping in a diamond graph.
  const FoundationLive = Layer.suspend(() =>
    Layer.mergeAll(
      PlatformLive,
      StorageLive,
      PiLive,
      ClientStateLive,
      WidgetRunGateLive,
      ArtifactRuntimeLive.pipe(
        Layer.provide(Layer.mergeAll(StorageLive, ClientStateLive, WidgetRunGateLive)),
      ),
      ArtifactViewsLive.pipe(Layer.provide(ClientStateLive)),
      WidgetErrorsLive,
      PreviewLeasesLive.pipe(Layer.provide(ClientStateLive)),
      GitLive,
      ManagedWorktreesCapabilityLive,
      makeProjectAccessLive({
        projectSessionDirectory: paths.piSessions,
        resolvedProjectSessionDirectory: paths.piResolvedSessions,
      }).pipe(Layer.provide(Layer.merge(StorageLive, ManagedWorktreesCapabilityLive))),
    ),
  );
  return Layer.suspend(() =>
    Layer.merge(
      FoundationLive,
      Layer.mergeAll(
        makeTerminalLive(),
        makeVsCodeServerLive({ root: join(paths.cache, "vscode-editor"), ...companionAssets }),
        makeWorkspaceFilesLive(paths.piAgent, paths.cakeChat).pipe(Layer.provide(FoundationLive)),
        makeAttachmentUploadsLive(paths.cache, paths.state).pipe(Layer.provide(FoundationLive)),
        makeTaskInputStorageLive(paths.state),
        makeArtifactProjectionLive(paths.cache),
      ).pipe(Layer.provide(FoundationLive)),
    ),
  ).pipe(Layer.provide(makeStateOwnershipLive(paths.state)));
};

type BackendFoundationLive = ReturnType<typeof makeBackendFoundationLive>;

/** One process-scoped authority graph. Hosts may add actual native capabilities;
 * no host is required, and no endpoint or native implementation is imported here.
 * Reuse this Layer value for every endpoint in the hosting process.
 */
export const makeBackendLive = <HostServices, HostError>(
  options: BackendLiveOptions,
  makeHostLive: (foundation: BackendFoundationLive) => Layer.Layer<HostServices, HostError>,
) => {
  const paths = options.paths;
  const homeDirectory = options.homeDirectory;
  const FoundationLive = makeBackendFoundationLive(options);
  const HostLive = Layer.suspend(() => makeHostLive(FoundationLive));
  const ApplicationCapabilitiesLive = Layer.suspend(() => Layer.merge(FoundationLive, HostLive));
  const RendererRequestsLive = RendererRequestCoordinatorLive.pipe(
    Layer.provide(ApplicationCapabilitiesLive),
  );
  const SubagentEnvironmentLive = makeSubagentEnvironmentLive({
    homeDirectory,
    agentDirectory: paths.piAgent,
    sessionDirectory: paths.piSubagentSessions,
  });
  const SessionCoreLive = Layer.mergeAll(
    SessionCoordination.layer,
    SubagentCoordinatorLive,
    WorktreeLandingCoordinatorLive,
    RendererRequestsLive,
    Layer.effectDiscard(
      Effect.gen(function* () {
        const requests = yield* RendererRequestCoordinator;
        const previews = yield* PreviewLeases;
        yield* requests.setPreviewBridge(previews);
      }),
    ).pipe(Layer.provide(Layer.merge(ApplicationCapabilitiesLive, RendererRequestsLive))),
    ...(options.remoteCapture
      ? [
          RemoteRenderedWidgetCaptureLive.pipe(
            Layer.provide(Layer.merge(ApplicationCapabilitiesLive, RendererRequestsLive)),
          ),
          RemoteBrowserLive.pipe(
            Layer.provide(Layer.merge(ApplicationCapabilitiesLive, RendererRequestsLive)),
          ),
        ]
      : []),
    makeInlineWidgetsLive({ publish: publishInlineWidget, revoke: revokeInlineWidget }),
    // Without a desktop host there is no speech engine, and it says so.
    Layer.merge(RecordedDictationLive, VoiceModeLive).pipe(
      Layer.provide(makePageSpeechEngineLive()),
    ),
    SubagentEnvironmentLive,
    ArtifactGarbageCollectorLive,
  ).pipe(Layer.provide(ApplicationCapabilitiesLive));

  const SessionFoundationLive = Layer.suspend(() =>
    Layer.merge(ApplicationCapabilitiesLive, SessionCoreLive),
  );
  const RuntimeHostLive = makeProjectSessionRuntimeHostLive({
    agentDirectory: paths.piAgent,
    sessionDirectory: paths.piSessions,
    widgetSessionDirectory: paths.piWidgetSessions,
  }).pipe(Layer.provide(SessionFoundationLive));
  const SessionRuntimeLive = Layer.suspend(() =>
    Layer.merge(SessionFoundationLive, RuntimeHostLive),
  );

  const SessionEnvironmentsLive = makeDiscussionSessionEnvironmentLive({
    agentDirectory: paths.piAgent,
    parentSessionDirectory: paths.piSessions,
  }).pipe(Layer.provide(SessionRuntimeLive));
  const SessionWorkflowsLive = Layer.suspend(() =>
    Layer.mergeAll(
      SessionRuntimeLive,
      SessionEnvironmentsLive,
      WorktreeLandingAgentLive.pipe(Layer.provide(SessionRuntimeLive)),
      WorktreeLandingCompletionLive.pipe(Layer.provide(SessionRuntimeLive)),
    ),
  );

  const InitializedLive = Layer.merge(
    Layer.effectDiscard(startupDiagnostics.measure("backend-initialize", initializeBackend())),
    ArtifactRuntimeHostLive.pipe(Layer.provideMerge(WidgetCakeOperationsLive)),
  ).pipe(Layer.provide(SessionWorkflowsLive));
  const RecoveryLive = makeBackendRecoveryLive(
    Effect.gen(function* () {
      const recovery = yield* RuntimeRecoveryStorage;
      const coordination = yield* SessionCoordination;
      const workers = yield* SubagentStorage;
      const launches = yield* SessionLaunchStorage;
      // This runs before the sessions close, which interrupts the calls of their agents.
      yield* Effect.addFinalizer(() => launches.close);
      // Missing/corrupt recovery evidence must never be interpreted as no
      // unfinished work. Keep the app usable, but start no automatic work or
      // orphan-abort reconciliation until all recovery authorities can be read.
      const ready = yield* startupDiagnostics
        .measure(
          "recovery-storage-check",
          Effect.all([
            coordination.checkStorage(),
            recovery
              .list()
              .pipe((effect) => startupDiagnostics.measure("recovery-records-list", effect)),
            workers.list(),
            launches.interrupted(),
          ]),
        )
        .pipe(Effect.result);
      if (ready._tag === "Failure") {
        yield* Effect.logWarning(
          "Automatic restart recovery is paused. Repair the reported metadata file and restart; saved conversations remain available.",
          ready.failure,
        );
        yield* startupDiagnostics.mark("backend-recovery-paused");
        return;
      }
      const bindings = yield* SessionBindingStorage;
      const recoverable = Effect.fn("Backend.recoverable")(function* (
        sessionId: string,
        turnId?: string,
      ) {
        // Its prompt can still go out, or be reported as undone.
        if ((yield* launches.interrupted()).some((launch) => launch.sessionId === sessionId))
          return true;
        const binding = yield* bindings.get(sessionId);
        if (binding)
          return (
            binding.pendingTurns?.some(
              (input) => turnId === undefined || input.turnId === turnId,
            ) ?? false
          );
        return yield* recovery
          .get(sessionId)
          .pipe(
            Effect.map(
              (record) =>
                record?.inputs.some((input) => turnId === undefined || input.turnId === turnId) ??
                false,
            ),
          );
      });
      yield* startupDiagnostics.measure(
        "session-families-initialize",
        sessionFamilies
          .initialize(paths.piSessions, paths.piResolvedSessions, recoverable)
          .pipe(Effect.orDie),
      );
      const resumeWorkers = yield* startupDiagnostics.measure(
        "subagent-recovery-initialize",
        subagentRecovery.initialize().pipe(Effect.orDie),
      );
      yield* startupDiagnostics.measure(
        "runtime-recovery-initialize",
        runtimeRecovery.initialize().pipe(Effect.orDie),
      );
      yield* startupDiagnostics.measure("subagent-resume-workers", resumeWorkers);
      // After the callers go on, so that they can be told. A worktree's setup can take minutes.
      yield* sessionLaunches.resume().pipe(
        Effect.catch((error) =>
          Effect.logError("Interrupted session launches were not finished", error),
        ),
        Effect.forkScoped,
      );
      yield* sessionFamilies.runWorker.pipe(Effect.forkScoped);
      yield* autoMerge.runPass().pipe(
        Effect.catch((error) => Effect.logError("Auto-merge pass failed", error)),
        Effect.repeat(Schedule.spaced("1 second")),
        Effect.forkScoped,
      );
      yield* mergeQueueWorker.run.pipe(Effect.forkScoped);
      yield* afterMerge.runWorker.pipe(Effect.forkScoped);
      yield* delegatedCompletionReviews.makeReconciler().pipe(
        Effect.catch((error) => Effect.logError("Delegated completion review pass failed", error)),
        Effect.repeat(Schedule.spaced("1 second")),
        Effect.forkScoped,
      );
      yield* delegatedStalls.runWorker.pipe(Effect.forkScoped);
      // Resolving can open the integration that owns a session, so Cake doesn't wait for it.
      yield* resolveClosedFocusSessions(recoverable).pipe(
        Effect.catch((error) => Effect.logError("Closed Focus sessions were not resolved", error)),
        Effect.forkScoped,
      );
      // Reads every resolved session and runs Git in each checkout, so not while Cake starts.
      yield* managedWorktrees.retryResolved().pipe(
        Effect.delay("30 seconds"),
        Effect.catch((error) => Effect.logError("Worktree cleanup retry failed", error)),
        Effect.forkScoped,
      );
      yield* startupDiagnostics.mark("backend-recovery-ready");
    }),
  ).pipe(Layer.provide(Layer.merge(SessionWorkflowsLive, InitializedLive)));
  const BackgroundWorkersLive = Layer.mergeAll(
    Layer.effectDiscard(
      Effect.gen(function* () {
        yield* startupDiagnostics.measure(
          "automation-records-initialize",
          (yield* AutomationRecords).initialize().pipe(Effect.orDie),
        );
        yield* automationWorker.runEventWorker.pipe(Effect.forkScoped);
        yield* startupDiagnostics.measure(
          "automation-recover",
          automationWorker.recover().pipe(Effect.orDie),
        );
        const { webhookPort } = yield* AutomationConfiguration;
        if (webhookPort !== undefined) {
          yield* openGitHubWebhookListener(webhookPort).pipe(Effect.orDie);
          yield* Effect.logInfo(`GitHub webhook ingress listening on 127.0.0.1:${webhookPort}`);
        }
        // Previously accepted work remains owned by the backend even if ingress is disabled.
        yield* automationWorker.runWebhookWorker.pipe(Effect.forkScoped);
        yield* automationWorker
          .runScheduleWorker((schedule) =>
            globalArtifacts.callTool({
              lineageId: schedule.lineageId,
              name: schedule.handler,
              input: schedule.input,
            }),
          )
          .pipe(Effect.forkScoped);
      }),
    ),
    Layer.effectDiscard(startupDiagnostics.measure("local-mcp-initialize", localMcp.initialize())),
    Layer.effectDiscard(
      startupDiagnostics.measure("todo-snoozes-initialize", projectTodoSnoozes.initialize()),
    ),
    Layer.effectDiscard(
      startupDiagnostics.measure("todo-updates-initialize", projectTodoUpdates.initialize()),
    ),
    Layer.effectDiscard(
      runResourceMonitor({
        host: options.hostProcesses ?? noHostProcesses,
        logFile: resourceLogFile(paths.logs),
        ...(options.resourceLimits?.checkSeconds
          ? { checkSeconds: options.resourceLimits.checkSeconds }
          : null),
      }).pipe(Effect.forkScoped),
    ),
    Layer.effectDiscard(modelCatalogChanges.runCatalogWorker().pipe(Effect.forkScoped)),
    Layer.effectDiscard(
      Effect.gen(function* () {
        const { location } = yield* CakeChatConfiguration;
        yield* importDurableChats(location).pipe(Effect.forkScoped);
      }),
    ),
    Layer.effectDiscard(runMemoryRecovery(paths.piSubagentSessions).pipe(Effect.forkScoped)),
    Layer.effectDiscard(discussionTitles.initialize()),
    Layer.effectDiscard(subagentTitles.initialize()),
    Layer.effectDiscard(
      Effect.gen(function* () {
        yield* startupDiagnostics.measure(
          "scheduled-messages-initialize",
          scheduledMessages.initialize().pipe(Effect.orDie),
        );
        yield* scheduledMessages.runWorker.pipe(Effect.forkScoped);
        yield* triggerWorker.runWorker.pipe(Effect.forkScoped);
      }),
    ),
  ).pipe(Layer.provide(Layer.mergeAll(SessionWorkflowsLive, InitializedLive, RecoveryLive)));

  return startupDiagnostics.layer(
    "backend-graph",
    Layer.suspend(() =>
      Layer.mergeAll(SessionWorkflowsLive, InitializedLive, RecoveryLive, BackgroundWorkersLive),
    ),
  );
};
