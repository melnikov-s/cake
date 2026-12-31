import { VsCodeRpc } from "./VsCodeRpc";
import { AutomationRpc } from "./AutomationRpc";
import { InlineWidgetRpc } from "./InlineWidgetRpc";
import { WidgetCaptureResponseRpc } from "./WidgetCaptureRpc";
import { BrowserResponseRpc } from "./BrowserRpc";
import { FilesystemRpc } from "./FilesystemRpc";
import { AttachmentUploadRpc } from "./AttachmentUploadRpc";
import { BackendConnectionRpc } from "./BackendConnectionRpc";
import { TerminalRpc } from "./TerminalRpc";
import { ManagedWorktreeRpc } from "./ManagedWorktreeRpc";
import { DiscussionRpc } from "./DiscussionRpc";
import { RecordedDictationRpc } from "./RecordedDictationRpc";
import { VoiceModeRpc } from "./VoiceModeRpc";
import { SubagentRpc } from "./SubagentRpc";
import { ApplicationRpc } from "./ApplicationRpc";
import { ArtifactRpc } from "./ArtifactRpc";
import { InterviewRpc } from "./InterviewRpc";
import { CakeChatRpc } from "./CakeChatRpc";
import { ConversationRpc } from "./ConversationRpc";
import { FoundationRpc } from "./FoundationRpc";
import { ModelRpc } from "./ModelRpc";
import { IntegrationPluginsRpc } from "./IntegrationPluginsRpc";
import { McpSettingsRpc } from "./McpSettingsRpc";
import { WidgetPackageRpc } from "./WidgetPackageRpc";
import { PiSettingsRpc } from "./PiSettingsRpc";
import { ProviderAuthRpc } from "./ProviderAuthRpc";
import { ProjectSessionRpc } from "./ProjectSessionRpc";
import { ProjectTodoRpc } from "./ProjectTodoRpc";
import { ProjectWorkflowRpc } from "./ProjectWorkflowRpc";
import { RendererConnectionMiddleware } from "./RendererConnectionMiddleware";
import { ScheduledMessageRpc } from "./ScheduledMessageRpc";
import { SettingsHelperRpc } from "./SettingsHelperRpc";
import { SignedInBrowsersRpc } from "./SignedInBrowsersRpc";
import { SessionChatRpc } from "./SessionChatRpc";
import { WorkspaceRpc } from "./WorkspaceRpc";

/** Shared backend membership for local and network endpoints, excluding desktop-only actions. */
export const BackendRpc = ApplicationRpc.merge(
  AutomationRpc,
  BackendConnectionRpc,
  VsCodeRpc,
  InlineWidgetRpc,
  WidgetCaptureResponseRpc,
  BrowserResponseRpc,
  FilesystemRpc,
  AttachmentUploadRpc,
  TerminalRpc,
  ManagedWorktreeRpc,
  DiscussionRpc,
  SubagentRpc,
  ArtifactRpc,
  InterviewRpc,
  CakeChatRpc,
  ConversationRpc,
  FoundationRpc,
  ModelRpc,
  PiSettingsRpc,
  IntegrationPluginsRpc,
  McpSettingsRpc,
  WidgetPackageRpc,
  ProviderAuthRpc,
  ProjectSessionRpc,
  ProjectWorkflowRpc,
  ProjectTodoRpc,
  ScheduledMessageRpc,
  SessionChatRpc,
  SettingsHelperRpc,
  SignedInBrowsersRpc,
  WorkspaceRpc,
  RecordedDictationRpc,
  VoiceModeRpc,
).middleware(RendererConnectionMiddleware);
