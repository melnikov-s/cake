import type { ProjectSessionCreateInput } from "../project-sessions/agent-session-create";
import type { ResultDelivery } from "../conversations/result-delivery";
import type { ChildSessionAssignment } from "../project-sessions/child-session-assignment";
import type { ParentContinuation } from "../conversations/parent-continuation";
import type { CakeArtifactOperationOptions } from "../artifacts/artifact-agent-control";
import type { MessageBoardControl } from "../artifacts/message-board-control";
import type { BrowserControl } from "../browser/browser-agent-control";
import type { MessageOperationControl } from "../conversations/message-reference";
import type { SessionReadControl } from "../conversations/session-read";
import type { AttachmentReferenceControl } from "../conversations/attachment-reference-control";
import type { ChatConfiguration, UtilityModel } from "../conversations/session-contract";
import type { CrossSessionContextSnapshot } from "../conversations/cross-session-message";
import type {
  PiPendingMessages,
  PiPendingMessageReorder,
} from "../conversations/pending-message-data";
import type { VscodeControl } from "../editor/vscode-agent-control";
import type { InterviewRecord } from "../interviews/interview";
import type { CakeModelPresetCatalog } from "../model-presets/cake-model-selection";
import type { IntegrationModelControl } from "../models/integration-model-control";
import type { AgentPlanUsage } from "../models/plan-usage";
import type { TokenUsageReport, TokenUsageRequest } from "../models/token-usage";
import type { GeneratedImageFile, ImageGenerationRequest } from "../models/image-generation";
import type { NonChatModelPreferences } from "../models/non-chat-model-data";
import type { ParallelSubagentInput, SubagentTaskInput } from "../subagents/subagent-data";
import type { ProjectSessionAgentPolicy } from "../project-sessions/project-session-agent-policy";
import type { JsonObject, JsonValue } from "../serialization/json-contract";
import type { MergeNowInput, MergeQueueControl } from "../worktrees/merge-manager";
import type { WorktreeLandingControl } from "../worktrees/worktree-agent-control";
import type { GlobalControlTool } from "./cake-operation-control";
import type { ProjectTodoControl } from "../projects/project-todos";
import type { TodoRecommendationOrder, TodoRecommendInput } from "../projects/todo-recommendations";
import type { ProjectChatInstructionsControl } from "../projects/project-chat-instructions";
import type { EphemeralInstructionControl } from "../cake-chats/ephemeral-instruction-operations";
import type {
  ChatMemoryControl,
  SessionMemoryControl,
  MemoryLookup,
  MemoryRecallStarted,
} from "../cake-chats/chat-memory-operations";
import type { CakeChatInstructionsControl } from "../cake-chats/cake-chat-instructions";
import type { WidgetBuildRequest, WidgetBuildResult } from "../widgets/widget-builder";
import type { CakeChatProjectControl } from "../projects/agent-projects";
import type { SubagentProjectReads } from "../subagents/subagent-project-reads";

/** Live policy queries do not authorize a later mutation. */
export interface ProjectSessionLivePolicyControl {
  readPolicy(): Promise<ProjectSessionAgentPolicy>;
  resolveDeferredStandalone(): Promise<void>;
}

/** Agent boundary only; internal operations continue to receive canonical identities. */
export interface SessionReferenceControl {
  resolve(reference: string, signal: AbortSignal): Promise<string>;
  /** Replaces short IDs in a command's input with full ones, or fails before the command runs. */
  expandIds(command: string, input: JsonObject, signal: AbortSignal): Promise<JsonObject>;
}

export interface CurrentSessionControl extends ProjectSessionLivePolicyControl {
  resolved(): boolean;
  canResolve?(): boolean;
  setResolved(resolved: boolean): Promise<void>;
  snapshotPromptFiles?(
    text: string,
    promptFiles: readonly string[],
    signal: AbortSignal,
  ): Promise<string>;
  createSession?(
    input: Omit<ProjectSessionCreateInput, "model"> & { model: ChatConfiguration },
    signal: AbortSignal,
  ): Promise<JsonValue>;
  createChildSession?(
    input: {
      requestId: string;
      title: string;
      assignment: ChildSessionAssignment;
      model: ChatConfiguration;
      resultDelivery?: ResultDelivery;
      open: boolean;
      worktreeName?: string;
      senderContext: CrossSessionContextSnapshot;
    },
    signal: AbortSignal,
  ): Promise<JsonValue>;
  forkSession?(input: {
    entryId: string;
    prompt?: string;
    title?: string;
    resolveSource: boolean;
    open: boolean;
    destinationWorkingDirectory?: string;
  }): Promise<JsonValue>;
  routeFamilyMessage?(
    command: "sessions.send" | "sessions.reply",
    input: JsonObject,
    signal: AbortSignal,
    senderContext?: CrossSessionContextSnapshot,
    sourceEntryId?: string,
  ): Promise<JsonValue | undefined>;
  mergeSession?(targetSessionId: string | undefined, signal: AbortSignal): Promise<JsonValue>;
  /** Only the calling session's own worktree; no input selects another. */
  rebaseSession?(signal: AbortSignal): Promise<JsonValue>;
  discardSession?(
    targetSessionId: string | undefined,
    keepBranch: boolean,
    signal: AbortSignal,
  ): Promise<JsonValue>;
  invokeAppControl?(
    command: string,
    input: JsonObject,
    signal: AbortSignal,
    sourceEntryId?: string,
    toolCallId?: string,
  ): Promise<JsonValue>;
  pendingMessages?(sessionId: string, signal: AbortSignal): Promise<PiPendingMessages>;
  reorderPendingMessage?(
    sessionId: string,
    input: PiPendingMessageReorder,
    signal: AbortSignal,
  ): Promise<PiPendingMessages>;
}

export interface GlobalOperationControl {
  tools: readonly GlobalControlTool[];
  invoke(
    input: {
      name: string;
      arguments: JsonValue;
      sourceEntryId?: string;
      anchorPartId?: string;
      toolCallId?: string;
    },
    signal: AbortSignal,
  ): Promise<JsonValue>;
}

export interface AgentOperationControl {
  run(
    input: SubagentTaskInput,
    parentSessionId: string,
    signal: AbortSignal,
    onUpdate?: (value: JsonValue) => void,
    anchorPartId?: string,
  ): Promise<JsonValue>;
  start(
    input: SubagentTaskInput,
    parentSessionId: string,
    signal: AbortSignal,
    anchorPartId?: string,
  ): Promise<JsonValue>;
  /** Has the parent chat's memory answer a question, and delivers the answer like a subagent's. */
  lookUp(
    lookup: MemoryLookup,
    model: UtilityModel,
    parentSessionId: string,
    signal: AbortSignal,
    anchorPartId?: string,
  ): Promise<MemoryRecallStarted>;
  /** Builds with a model that the caller chose. A long build ends the call and goes on, and its
   * result is delivered like a subagent's. */
  buildWidget?<A>(
    request: WidgetBuildRequest<A>,
    parentSessionId: string,
    signal: AbortSignal,
    anchorPartId?: string,
  ): Promise<WidgetBuildResult<A>>;
  parallel(
    input: ParallelSubagentInput,
    parentSessionId: string,
    signal: AbortSignal,
    onUpdate?: (value: JsonValue) => void,
    anchorPartId?: string,
  ): Promise<JsonValue>;
  prompt(
    input: {
      handleId: string;
      text: string;
      delivery: "prompt" | "follow-up";
      continuation?: ParentContinuation;
      inputRefs?: readonly string[];
      messageRefs?: readonly string[];
    },
    parentSessionId: string,
    signal: AbortSignal,
  ): Promise<JsonValue>;
  wait(
    handleId: string,
    parentSessionId: string,
    signal: AbortSignal,
    onUpdate?: (value: JsonValue) => void,
  ): Promise<JsonValue>;
  abort(handleId: string, parentSessionId: string, confirmSharedRun?: string): Promise<JsonValue>;
  close(handleId: string, parentSessionId: string): Promise<JsonValue>;
}

/** Product operation inputs and capabilities, independent of engine acquisition and SDK tools. */
/** Cake Chat's native Managed Worktree landing authority over any Project Session. */
export interface CakeChatWorktreeControl {
  merge(sessionId: string, signal: AbortSignal): Promise<JsonValue>;
  mergeAndResolve(sessionId: string, signal: AbortSignal): Promise<JsonValue>;
  /** Only for a permanent Project Chat, and only for its own project. */
  restartMergeQueue?: ((signal: AbortSignal) => Promise<JsonValue>) | undefined;
  /** The same, for a user who asks to merge without the complete check. */
  mergeNow?: ((input: MergeNowInput, signal: AbortSignal) => Promise<JsonValue>) | undefined;
}

export interface CakeOperationOptions extends Partial<CakeArtifactOperationOptions> {
  cwd: string;
  allowedCakeOperations?: readonly string[];
  tools?: string[];
  auxiliary?: boolean;
  /** Discussion sidecars only; private workers never receive blocking input authority. */
  allowBlockingUserInput?: boolean;
  messageBoardControl?: MessageBoardControl;
  requestInterview?(record: InterviewRecord, signal: AbortSignal): Promise<JsonValue | undefined>;
  modelPresets?(): CakeModelPresetCatalog;
  integrationModels?: IntegrationModelControl;
  planUsage?(signal: AbortSignal): Promise<readonly AgentPlanUsage[]>;
  tokenUsage?(request: TokenUsageRequest, signal: AbortSignal): Promise<TokenUsageReport>;
  nonChatModelPreferences?(): NonChatModelPreferences;
  generateImage?(request: ImageGenerationRequest, signal: AbortSignal): Promise<GeneratedImageFile>;
  currentSessionControl?: CurrentSessionControl;
  vscodeControl?: VscodeControl;
  browserControl?: BrowserControl;
  worktreeLandingControl?: WorktreeLandingControl;
  mergeQueueControl?: MergeQueueControl;
  globalControl?: GlobalOperationControl;
  cakeChatInstructions?: CakeChatInstructionsControl;
  projectChatInstructions?: ProjectChatInstructionsControl;
  projectTodos?: ProjectTodoControl;
  recommendProjectTodo?(
    input: TodoRecommendInput,
    signal: AbortSignal,
  ): Promise<TodoRecommendationOrder>;
  /** Permanent chats on ordinary sessions only. */
  chatMemory?: ChatMemoryControl;
  /** Permanent chats only. */
  ephemeralInstructions?: EphemeralInstructionControl;
  sessionMemory?: SessionMemoryControl;
  /** Read-only subagents only: to-dos and saved dialogue of the project they were started for. */
  projectReads?: SubagentProjectReads;
  /** Permanent chats read prompt files before the call, because memory keeps what they said. */
  snapshotPromptFiles?: CurrentSessionControl["snapshotPromptFiles"];
  /** Why the agent of a permanent chat may only read at the moment, or undefined. */
  chatSource?: { readonly refusal: () => Promise<string | undefined> };
  cakeChatWorktrees?: CakeChatWorktreeControl;
  cakeChatProjects?: CakeChatProjectControl;
  /** Parent Project Session gateway granted to an auxiliary runtime, not coordinator authority. */
  sessionControl?: GlobalOperationControl;
  agentControl?: AgentOperationControl;
  /** Automation runtime's own application/memory gateway; no Project Session identity is implied. */
  automationControl?: (
    command: string,
    input: JsonObject,
    signal: AbortSignal,
  ) => Promise<JsonValue>;
  attachmentReferenceControl?: AttachmentReferenceControl;
  messageReferenceControl?: MessageOperationControl;
  /** Never granted to private workers, which read only the messages forwarded to them. */
  sessionReadControl?: SessionReadControl;
  /** Only the owning permanent Project Chat, never a general application control. */
  handoffSession?(
    input: { sessionId: string; configuration: ChatConfiguration },
    signal: AbortSignal,
  ): Promise<{ sessionId: string }>;
}
