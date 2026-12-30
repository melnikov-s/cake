import { NodeChildProcessSpawner, NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { FetchHttpClient } from "effect/http";
import { ClientConnectionsLive } from "../../src/services/clients/ClientConnections";
import { coordinationStorageHarness } from "../app/helpers/coordinationStorageHarness";
import { ClientEventsLive } from "../../src/services/clients/ClientEventsLive";
import { SubagentCoordinatorLive } from "../../src/services/subagents/SubagentCoordinator";
import { makeSubagentStorageTestLayer } from "../app/helpers/subagentStorageFixture";
import { planLimitsTestLayer } from "../app/helpers/triggerTestLayer";
import { fakeApplicationState } from "./fakes/applicationState";
import { Layer } from "effect";
import { AbandonedHelpers } from "../../src/services/diagnostics/AbandonedHelpers";
import { ArtifactRuntime } from "../../src/services/artifact-runtime/ArtifactRuntime";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { ArtifactViewsLive } from "../../src/services/artifacts/ArtifactViews";
import { AutomationConfiguration } from "../../src/services/automations/AutomationConfiguration";
import { AutomationNotes } from "../../src/services/storage/AutomationNotes";
import { AutomationStorage } from "../../src/services/storage/AutomationStorage";
import { AutomationRecords } from "../../src/services/automations/AutomationRecords";
import { CakeSessionRuntimes } from "../../src/services/integrations/CakeSessionRuntimes";
import { DiscussionTitleRequests } from "../../src/services/discussion-sessions/DiscussionTitleRequests";
import { DiskWrites } from "../../src/services/diagnostics/DiskWrites";
import { Freezes } from "../../src/services/diagnostics/Freezes";
import { GeneratedImages } from "../../src/services/filesystem/GeneratedImages";
import { IntegrationRegistry } from "../../src/services/integrations/IntegrationRegistry";
import { ManagedWorktrees } from "../../src/services/worktrees/ManagedWorktrees";
import { McpSettings } from "../../src/services/pi/McpSettings";
import { MessageBoardStorage } from "../../src/services/storage/MessageBoardStorage";
import { ModelPresetPrompts } from "../../src/services/storage/ModelPresetPrompts";
import { NetworkUse } from "../../src/services/diagnostics/NetworkUse";
import { PiModels } from "../../src/services/pi/PiModels";
import { PiSettings } from "../../src/services/pi/PiSettings";
import { PlanUsages } from "../../src/services/integrations/PlanUsages";
import { ProcessUse } from "../../src/services/diagnostics/ProcessUse";
import { ProjectAccess } from "../../src/services/projects/ProjectAccess";
import { ProjectSessionConfiguration } from "../../src/services/project-sessions/ProjectSessionConfiguration";
import { ProjectSessionRuntimeHost } from "../../src/services/pi/ProjectSessionRuntimeHost";
import { RendererRequestCoordinatorLive } from "../../src/services/renderer-requests/RendererRequestCoordinator";
import { ResourceIncidents } from "../../src/services/diagnostics/ResourceIncidents";
import { ReviewStorage } from "../../src/services/storage/ReviewStorage";
import { SavedImages } from "../../src/services/filesystem/SavedImages";
import { SessionArchiveStorage } from "../../src/services/storage/SessionArchiveStorage";
import { SessionCatalogChanges } from "../../src/services/session-catalogs/SessionCatalogChanges";
import { SessionCoordination } from "../../src/services/session-catalogs/SessionCoordination";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { SubagentEnvironment } from "../../src/services/subagents/SubagentEnvironment";
import { TaskInputStorage } from "../../src/services/storage/TaskInputStorage";
import { Terminal } from "../../src/services/terminal/Terminal";
import { TokenUsages } from "../../src/services/integrations/TokenUsages";
import { WidgetPackages } from "../../src/services/widgets/WidgetPackages";

const unexpected = (): never => {
  throw new Error("Unexpected call to an unused agent service");
};
const files = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const coordinator = SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer([])));
// These commands share their declared context with branches the fixtures do not exercise.
// Layer.mock dies on an unexpected method call. Provide these *outside* the actual fixture
// so that its real services always win.
const emptyRecords = AutomationRecords.layer.pipe(Layer.provide(Layer.mock(AutomationStorage, {})));
const rendererRequests = RendererRequestCoordinatorLive.pipe(
  Layer.provide(Layer.merge(ClientEventsLive, ClientConnectionsLive)),
);
const unusedAgentServices = Layer.mergeAll(
  Layer.mock(AbandonedHelpers, {}),
  Layer.mock(ArtifactRuntime, {}),
  ArtifactViewsLive.pipe(Layer.provide(ClientConnectionsLive)),
  Layer.mock(AutomationConfiguration, { homeDirectory: "/unused" }),
  Layer.mock(AutomationNotes, {}),
  NodeChildProcessSpawner.layer.pipe(Layer.provide(files)),
  ClientEventsLive,
  DiscussionTitleRequests.layer,
  Layer.mock(DiskWrites, {}),
  files,
  Layer.mock(Freezes, {}),
  Layer.mock(GeneratedImages, {}),
  FetchHttpClient.layer,
  Layer.mock(McpSettings, {}),
  Layer.mock(ModelPresetPrompts, {}),
  Layer.mock(NetworkUse, {}),
  Layer.mock(PiSettings, {}),
  Layer.mock(ProcessUse, {}),
  Layer.mock(ProjectAccess, {}),
  Layer.mock(ProjectSessionRuntimeHost, {}),
  rendererRequests,
  Layer.mock(ResourceIncidents, {}),
  Layer.mock(ReviewStorage, {
    agentSessionDirectory: unexpected,
    reviewContextPath: unexpected,
    discussionParentContextPath: unexpected,
  }),
  Layer.mock(SavedImages, { copyOf: unexpected }),
  SessionCatalogChanges.layer,
  SessionCoordination.layer.pipe(
    Layer.provide(Layer.suspend(() => coordinationStorageHarness().layer)),
  ),
  coordinator,
  Layer.mock(SubagentEnvironment, {}),
  Layer.mock(Terminal, {}),
  Layer.mock(TokenUsages, {}),
  Layer.mock(WidgetPackages, { directory: "/unused" }),
);
export const unusedListServices = Layer.mergeAll(
  unusedAgentServices,
  emptyRecords,
  Layer.mock(IntegrationRegistry, {}),
  Layer.mock(PiModels, {}),
  planLimitsTestLayer(),
  Layer.mock(PlanUsages, {}),
  Layer.mock(TaskInputStorage, {}),
);
export const unusedScheduleServices = Layer.mergeAll(
  unusedAgentServices,
  Layer.mock(ArtifactStorage, {}),
  emptyRecords,
  Layer.mock(ManagedWorktrees, {}),
  Layer.mock(MessageBoardStorage, {}),
  Layer.mock(PiModels, {}),
  Layer.mock(ProjectSessionConfiguration, {
    agentDirectory: "/unused",
    sessionDirectory: "/unused",
    resolvedSessionDirectory: "/unused",
  }),
  Layer.mock(SessionArchiveStorage, {}),
  Layer.mock(SessionFamilyStorage, {}),
);
export const unusedTriggerServices = Layer.mergeAll(
  unusedAgentServices,
  Layer.mock(ArtifactStorage, {}),
  Layer.mock(MessageBoardStorage, {}),
  Layer.mock(ProjectSessionConfiguration, {
    agentDirectory: "/unused",
    sessionDirectory: "/unused",
    resolvedSessionDirectory: "/unused",
  }),
  Layer.mock(SessionArchiveStorage, {}),
);
export const unusedUpdateServices = Layer.mergeAll(
  fakeApplicationState(),
  Layer.mock(CakeSessionRuntimes, {}),
  rendererRequests,
  coordinator,
);
