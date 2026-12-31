import { vscodeHandlers } from "./VsCodeHandlers";
import { automationHandlers } from "./AutomationHandlers";
import { inlineWidgetHandlers } from "./InlineWidgetHandlers";
import { widgetCaptureResponseHandlers } from "./WidgetCaptureHandlers";
import { browserResponseHandlers } from "./BrowserResponseHandlers";
import { recordedDictationHandlers } from "./RecordedDictationHandlers";
import { voiceModeHandlers } from "./VoiceModeHandlers";
import { subagentHandlers } from "./SubagentHandlers";
import { discussionHandlers } from "./DiscussionHandlers";
import { managedWorktreeHandlers } from "./ManagedWorktreeHandlers";
import { terminalHandlers } from "./TerminalHandlers";
import { backendConnectionHandlers } from "./BackendConnectionHandlers";
import { Layer } from "effect";
import { RpcServer } from "effect/rpc";
import type { CakeChatRuntimeConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { BackendRpc } from "../protocol/BackendRpc";
import {
  RendererConnectionMiddleware,
  RendererConnectionMiddlewareLive,
} from "../protocol/RendererConnectionMiddleware";
import { SubagentRpc } from "../protocol/SubagentRpc";
import { VoiceModeRpc } from "../protocol/VoiceModeRpc";
import { DiscussionRpc } from "../protocol/DiscussionRpc";
import { CakeChatRpc } from "../protocol/CakeChatRpc";
import { IntegrationPluginsRpc } from "../protocol/IntegrationPluginsRpc";
import { ManagedWorktreeRpc } from "../protocol/ManagedWorktreeRpc";
import { ProjectSessionRpc } from "../protocol/ProjectSessionRpc";
import { ProjectTodoRpc } from "../protocol/ProjectTodoRpc";
import { applicationStateHandlers } from "./ApplicationStateHandlers";
import { artifactHandlers } from "./ArtifactHandlers";
import { WidgetPolls } from "../../services/widgets/WidgetPolls";
import { interviewHandlers } from "./InterviewHandlers";
import { makeCakeChatHandlers } from "./CakeChatHandlers";
import { makeConversationHandlers } from "./ConversationHandlers";
import { makeFoundationHandlers } from "./FoundationHandlers";
import { modelHandlers } from "./ModelHandlers";
import { integrationPluginsHandlers } from "./IntegrationPluginsHandlers";
import { mcpSettingsHandlers } from "./McpSettingsHandlers";
import { widgetPackageHandlers } from "./WidgetPackageHandlers";
import { piSettingsHandlers } from "./PiSettingsHandlers";
import { providerAuthHandlers } from "./ProviderAuthHandlers";
import { projectSessionHandlers } from "./ProjectSessionHandlers";
import { projectTodoHandlers } from "./ProjectTodoHandlers";
import { projectWorkflowHandlers } from "./ProjectWorkflowHandlers";
import { scheduledMessageHandlers } from "./ScheduledMessageHandlers";
import { settingsHelperHandlers } from "./SettingsHelperHandlers";
import { signedInBrowsersHandlers } from "./SignedInBrowsersHandlers";
import { sessionChatHandlers } from "./SessionChatHandlers";
import { workspaceHandlers } from "./WorkspaceHandlers";
import { filesystemHandlers } from "./FilesystemHandlers";
import { attachmentUploadHandlers } from "./AttachmentUploadHandlers";

/** Shared backend handler coverage, independent of the host transport and backend acquisition. */
export const makeBackendRpcHandlersLive = (
  homeDirectory: string,
  cakeChatConfiguration: CakeChatRuntimeConfiguration,
) => {
  // Existing feature groups bound handler inference while preserving BackendRpc's middleware contract.
  const separateGroups = SubagentRpc.merge(
    DiscussionRpc,
    CakeChatRpc,
    ProjectTodoRpc,
    IntegrationPluginsRpc,
    ManagedWorktreeRpc,
    ProjectSessionRpc,
    VoiceModeRpc,
  );
  const separateTags = [...separateGroups.requests.values()].map((rpc) => rpc._tag);
  const handlers = BackendRpc.omit(...separateTags).toLayer({
    ...automationHandlers,
    ...backendConnectionHandlers,
    ...vscodeHandlers,
    ...inlineWidgetHandlers,
    ...widgetCaptureResponseHandlers,
    ...browserResponseHandlers,
    ...filesystemHandlers,
    ...attachmentUploadHandlers,
    ...terminalHandlers,
    ...applicationStateHandlers,
    ...artifactHandlers,
    ...interviewHandlers,
    ...makeConversationHandlers(cakeChatConfiguration),
    ...makeFoundationHandlers(homeDirectory),
    ...modelHandlers,
    ...piSettingsHandlers,
    ...mcpSettingsHandlers,
    ...widgetPackageHandlers,
    ...providerAuthHandlers,
    ...projectWorkflowHandlers,
    ...scheduledMessageHandlers,
    ...sessionChatHandlers,
    ...settingsHelperHandlers,
    ...signedInBrowsersHandlers,
    ...workspaceHandlers,
    ...recordedDictationHandlers,
  });
  return Layer.mergeAll(
    handlers.pipe(Layer.provide(WidgetPolls.layer)),
    VoiceModeRpc.middleware(RendererConnectionMiddleware).toLayer(voiceModeHandlers),
    SubagentRpc.middleware(RendererConnectionMiddleware).toLayer(subagentHandlers),
    IntegrationPluginsRpc.middleware(RendererConnectionMiddleware).toLayer(
      integrationPluginsHandlers,
    ),
    ManagedWorktreeRpc.middleware(RendererConnectionMiddleware).toLayer(managedWorktreeHandlers),
    ProjectSessionRpc.middleware(RendererConnectionMiddleware).toLayer(projectSessionHandlers),
    ProjectTodoRpc.middleware(RendererConnectionMiddleware).toLayer(projectTodoHandlers),
    DiscussionRpc.middleware(RendererConnectionMiddleware).toLayer(discussionHandlers),
    CakeChatRpc.middleware(RendererConnectionMiddleware).toLayer(
      makeCakeChatHandlers(cakeChatConfiguration),
    ),
  );
};

/** Acquires only the endpoint: the host supplies an already acquired backend and Protocol. */
export const makeBackendRpcServerLive = (
  homeDirectory: string,
  cakeChatConfiguration: CakeChatRuntimeConfiguration,
) => {
  const handlers = makeBackendRpcHandlersLive(homeDirectory, cakeChatConfiguration);
  return RpcServer.layer(BackendRpc, {
    spanPrefix: "BackendRpcServer",
    disableFatalDefects: true,
  }).pipe(Layer.provide(Layer.merge(handlers, RendererConnectionMiddlewareLive)));
};
