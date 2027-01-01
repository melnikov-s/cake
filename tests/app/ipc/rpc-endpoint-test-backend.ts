import { makeSubagentStorageTestLayer } from "../helpers/subagentStorageFixture";
import { unusedAutomationEndpointCapabilities } from "../helpers/automationEndpointCapabilities";
import { ClientConnectionsLive } from "../../../src/services/clients/ClientConnections";
import { DesktopHost } from "../../../src/services/electron/DesktopHost";
import { DesktopSharing } from "../../../src/services/electron/DesktopSharing";
import { RecordedDictation } from "../../../src/services/dictation/RecordedDictation";
import { ChatVoicePresence } from "../../../src/services/cake-chats/ChatVoicePresence";
import { VoiceMode } from "../../../src/services/voice-mode/VoiceMode";
import { Dictation } from "../../../src/services/dictation/Dictation";
import { Effect, Layer } from "effect";
import { ClientReports } from "../../../src/services/diagnostics/ClientReports";
import { AbandonedHelpers } from "../../../src/services/diagnostics/AbandonedHelpers";
import { DiskWrites } from "../../../src/services/diagnostics/DiskWrites";
import { Freezes } from "../../../src/services/diagnostics/Freezes";
import { NetworkUse } from "../../../src/services/diagnostics/NetworkUse";
import { ProcessUse } from "../../../src/services/diagnostics/ProcessUse";
import { WidgetErrorsLive } from "../../../src/services/widgets/WidgetErrors";
import { ResourceIncidents } from "../../../src/services/diagnostics/ResourceIncidents";
import { ActivityHistory } from "../../../src/services/storage/ActivityHistory";
import { AgentAvailability } from "../../../src/services/pi/AgentAvailability";
import { MessageBoardStorage } from "../../../src/services/storage/MessageBoardStorage";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { ArtifactProjection } from "../../../src/services/artifacts/ArtifactProjection";
import { Browser } from "../../../src/services/browser/Browser";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { SubagentEnvironment } from "../../../src/services/subagents/SubagentEnvironment";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { Git } from "../../../src/services/git/Git";
import { Electron } from "../../../src/services/electron/Electron";
import { ProjectSessionRuntimeHost } from "../../../src/services/pi/ProjectSessionRuntimeHost";
import { VsCodeServer } from "../../../src/services/vscode/VsCodeServer";
import { VsCodeViews } from "../../../src/services/vscode/VsCodeViews";
import { Terminal } from "../../../src/services/terminal/Terminal";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";
import { DiscussionSessionEnvironment } from "../../../src/services/discussion-sessions/DiscussionSessionEnvironment";
import { WindowStateStorage } from "../../../src/services/storage/WindowStateStorage";
import { InlineWidgets } from "../../../src/services/widgets/InlineWidgets";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { WorktreeLandingCompletion } from "../../../src/services/worktrees/WorktreeLandingCompletion";
import { WorktreeLandingAgent } from "../../../src/services/worktrees/WorktreeLandingAgent";
import { McpSettings } from "../../../src/services/pi/McpSettings";
import { fakeAppearanceStorage } from "../../helpers/fakes/appearanceStorage";
import { LocalMcpServer } from "../../../src/services/local-mcp/LocalMcpServer";
import { LocalMcpSettings } from "../../../src/services/storage/LocalMcpSettings";
import { PiSettings } from "../../../src/services/pi/PiSettings";
import { TriggerTestLive } from "../helpers/triggerTestLayer";
import { TokenUsages } from "../../../src/services/integrations/TokenUsages";
import { PlanUsages } from "../../../src/services/integrations/PlanUsages";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { RuntimeRecoveryStorage } from "../../../src/services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { WidgetPackages } from "../../../src/services/widgets/WidgetPackages";
import { ScheduledMessages } from "../../../src/services/scheduled-messages/ScheduledMessages";
import { WorkspaceFiles } from "../../../src/services/filesystem/WorkspaceFiles";
import { NativeAttachments } from "../../../src/services/filesystem/NativeAttachments";
import { AttachmentUploads } from "../../../src/services/filesystem/AttachmentUploads";
import { ProjectConfiguration } from "../../../src/services/projects/ProjectConfiguration";
import { PiAgentResources } from "../../../src/services/pi/PiAgentResources";
import { ArtifactGarbageCollector } from "../../../src/services/artifacts/ArtifactGarbageCollector";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { emptyMergeQueueStorage } from "../../helpers/fakes/mergeQueueStorage";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";

const unexpectedCapability = (): never => {
  throw new Error("Unrelated endpoint capability invoked");
};

// Build the complete production endpoint, not a test-only RPC group. These unrelated external
// capabilities fail if called; the tests supply real ApplicationState/ClientEvents authorities.
export const unusedEndpointServices = Layer.mergeAll(
  TriggerTestLive,
  unusedAutomationEndpointCapabilities,
  ClientConnectionsLive,
  ClientReports.layer.pipe(Layer.provide(ClientConnectionsLive)),
  Layer.mock(DesktopHost, { current: () => ({ kind: "local" }) }),
  Layer.mock(DesktopSharing, { keepsProcessAlive: () => false, handoff: () => undefined }),
  Layer.mock(Dictation, {}),
  Layer.mock(RecordedDictation, {}),
  Layer.mock(VoiceMode, {}),
  ChatVoicePresence.layer,
  Layer.mock(AgentAvailability, {}),
  Layer.mock(ActivityHistory, { record: () => {} }),
  Layer.mock(AbandonedHelpers, {}),
  Layer.mock(DiskWrites, {}),
  Layer.mock(Freezes, {}),
  Layer.mock(NetworkUse, {}),
  Layer.mock(ProcessUse, {}),
  Layer.mock(ResourceIncidents, {}),
  WidgetErrorsLive,
  fakeRendererRequestCoordinator(),
  Layer.mock(ArtifactStorage, {}),
  Layer.mock(IntegrationPlugins, {}),
  Layer.mock(PlanUsages, {}),
  Layer.mock(TokenUsages, {}),
  Layer.mock(IntegrationRegistry, {}),
  Layer.mock(SessionBindingStorage, { list: () => Effect.succeed([]) }),
  Layer.mock(RuntimeRecoveryStorage, {}),
  Layer.mock(WidgetPackages, { directory: "/backend/widget-packages" }),
  Layer.mock(MessageBoardStorage, {}),
  fakeSessionFamilyStorage(),
  Layer.mock(ArtifactProjection, {}),
  Layer.mock(Browser, {}),
  Layer.mock(SessionCatalogChanges, {}),
  fakeCakeSessionRuntimes(),
  fakeSessionArchiveStorage(),
  SubagentCoordinatorLive.pipe(Layer.provideMerge(makeSubagentStorageTestLayer())),
  Layer.mock(SubagentEnvironment, {}),
  Layer.succeed(ProjectSessionConfiguration, {
    agentDirectory: "/agent",
    sessionDirectory: "/sessions",
    resolvedSessionDirectory: "/resolved",
  }),
  fakeManagedWorktrees(),
  Layer.mock(Git, {}),
  Layer.mock(Electron, {
    requireRendererConnection: unexpectedCapability,
    windowsForWorkspace: unexpectedCapability,
    centerTrafficLights: unexpectedCapability,
  }),
  Layer.mock(ProjectSessionRuntimeHost, {}),
  Layer.mock(VsCodeServer, {
    leaseFor: unexpectedCapability,
    releaseConnection: () => Effect.void,
  }),
  Layer.mock(VsCodeViews, { backToAgentForWindow: unexpectedCapability }),
  fakePiModels(),
  Layer.mock(Terminal, {}),
  Layer.mock(ReviewStorage, {
    agentSessionDirectory: unexpectedCapability,
    reviewContextPath: unexpectedCapability,
    discussionParentContextPath: unexpectedCapability,
  }),
  Layer.mock(DiscussionSessionEnvironment, {}),
  Layer.mock(WindowStateStorage, {}),
  Layer.mock(InlineWidgets, {}),
  WorktreeLandingCoordinatorLive,
  emptyMergeQueueStorage(),
  Layer.mock(WorktreeLandingCompletion, {}),
  Layer.mock(WorktreeLandingAgent, {}),
  Layer.mock(PiSettings, {}),
  Layer.mock(McpSettings, {}),
  fakeAppearanceStorage(),
  Layer.mock(LocalMcpServer, {}),
  Layer.mock(LocalMcpSettings, {}),
  Layer.mock(ScheduledMessages, { snapshot: unexpectedCapability }),
  Layer.mock(WorkspaceFiles, {}),
  Layer.mock(NativeAttachments, {}),
  Layer.mock(AttachmentUploads, {}),
  fakeTaskInputStorage(),
  Layer.succeed(ProjectConfiguration, { agentDirectory: "/agent" }),
  Layer.mock(PiAgentResources, {}),
  Layer.mock(ArtifactGarbageCollector, {}),
);
