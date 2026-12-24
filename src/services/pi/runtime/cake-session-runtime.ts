import type { ChatSourceRuntime } from "../../integrations/chat-source";
import {
  isRetiredModel,
  retiredModelMessage,
} from "../../../contracts/model-presets/retired-model";
import type { ProjectChatSectionIndex } from "../../../contracts/cake-chats/project-chat-sections";
import type { ForkContinuation } from "../../storage/SessionBindingStorage";
import type { IntegrationHost } from "../../../integration-sdk";
import type { ProjectTopicSources } from "../../pi-durable/project-topic-index";
import type { SharedTodoRecall } from "../../pi-durable/durable-shared-todo-recall";
import { createSubagentParentTool } from "../subagent-parent-tool";
import { retiredSessionModel } from "./retired-session-model";
import type { InternalInput } from "../../../contracts/conversations/internal-input";
import {
  SessionManager,
  SettingsManager,
  createAgentSession,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  cakeDefaultModelConfiguration,
  isPiSelection,
  missingCakeDefaultModel,
  piModelRequired,
} from "../../../contracts/model-presets/cake-model-selection";
import { createPiModelRuntime } from "./create-pi-model-runtime";
import { savedSessionModel } from "./saved-session-model";
import { createCakeSessionRuntimeSubscription } from "./cake-session-runtime-subscription";
import { installPiTranscriptTopics } from "./pi-transcript-topics";
import { shutdownDiagnostics, shutdownResource } from "../../diagnostics/shutdown-diagnostics";
import type { ProjectChatTopic } from "../../../contracts/cake-chats/project-chat-topic";
import type {
  TopicLabelAnswer,
  TopicLabelRequest,
  TopicStateChange,
} from "../../../contracts/cake-chats/topic-label";
import type { ModelSelection } from "../../../contracts/models/catalog";
import type { ProjectTodo } from "../../../contracts/projects/project-todos";
import type { IdleCompactionResult } from "../../../contracts/project-sessions/session-compaction";

import { resolve } from "node:path";
import { recordedTools } from "./fork-continuation";
import { observeMessageBoardRequests } from "./message-board-extension";

import { keepAutoCompactionDisabled, keepAutoCompactionEnabled } from "./settings-translation";

import type { PiTurnResult } from "../../../contracts/pi/turn-result-data";
import type {
  CurrentSessionControl,
  SessionReferenceControl,
} from "../../../contracts/agent/cake-operation-options";
import type { CakeArtifactOperationOptions } from "../../../contracts/artifacts/artifact-agent-control";
import type { ArtifactExtensionOptions } from "./artifact-extension";
import type { MessageBoardControl } from "../../../contracts/artifacts/message-board-control";
import type { CakeModelPresetCatalog } from "../../../contracts/model-presets/cake-model-selection";
import type { ProjectChatRecoveryRequest } from "../../../contracts/cake-chats/project-chat-recovery";
import type { CakeChatPreferences } from "../../../contracts/application/application-data";
import { Schema } from "effect";
import { createCakeSessionRuntimeOperationApi } from "./cake-session-runtime-operation-api";
import {
  requireRegisteredModel,
  registerAgentDirectoryExtensionProviders,
  registerPendingExtensionProviders,
} from "./extension-providers";
import {
  type Attachment,
  type ChatConfiguration,
  type PiSettingUpdate,
  type ExtensionUiEvent,
  type ExtensionUiIntent,
  type ConversationSnapshot,
  type SessionUsage,
  type ThinkingLevel,
  type UiPart,
  type UtilityModel,
} from "../../../contracts/conversations/session-contract";
import type {
  CakeModelSelection,
  ExplicitCakeModelSelection,
  CakeModelLaunch,
} from "../../../contracts/model-presets/cake-model-selection";

import type {
  PiPendingMessageReorder,
  PiPendingMessages,
} from "../../../contracts/conversations/pending-message-data";
import type {
  SessionInspectionQuery,
  QueuedSessionCommandReceipt,
} from "../../../contracts/conversations/session-query-data";
import { inspectSessionHistory } from "./session-inspection";
import { projectContextInspection, projectMemoryDetail } from "./project-context-inspection";
import { runtimeSystemTools } from "./system-context-projection";
import { listMessageReferences, readMessageReference } from "./message-references";
import { builtinSlashCommands } from "../../../contracts/conversations/session-contract";
import {
  jsonValueSchema,
  type JsonObject,
  type JsonValue,
} from "../../../contracts/serialization/json-contract";
import type { TurnStop } from "../../../contracts/conversations/turn-stop";
import type { ArtifactPointer } from "../../../contracts/artifacts/artifact-contract";
import type { ProjectSessionPresentationMode } from "../../../contracts/project-sessions/project-session-presentation";
import { assertSessionPath } from "./session-path";
import type { SessionHistoryHandoff } from "./session-history";
import { cakeWorkspaceSessionDirectory, findSessionFile } from "./session-discovery";
import {
  reviewRunEntrySchema,
  reviewRunEntryType,
  reviewRunPart,
  userMessagePresentationEntrySchema,
  userMessagePresentationEntryType,
  type ReviewRunEntry,
} from "./session-projection";
import { type AbortPresentation } from "./message-projection";
import {
  activeCompactionNotice,
  createCakeSessionRuntimeEventProjection,
} from "./cake-session-runtime-event-projection";
import { projectCakeSessionRuntimeSnapshot } from "./cake-session-runtime-snapshot";
import { createCakeSessionRuntimeTurnController } from "./cake-session-runtime-turn-controller";
import { createCakeSessionRuntimeRecovery } from "./cake-session-runtime-recovery";
import type { RuntimeRecoveryInput } from "../../storage/RuntimeRecoveryStorage";
import {
  consumedInputAt,
  restartDecision,
  restartResumePrompt,
  unfinishedTools,
} from "./restart-recovery";
import type { ScheduledInputReceipt } from "../../../contracts/scheduled-messages/scheduled-input-receipt";
import {
  createCakeSessionRuntimeResourceLifecycle,
  shutdownCakeSessionExtensions,
} from "./cake-session-runtime-resources";
import { createCakeMcpExtensions } from "./mcp-integration";

import { type ConversationResponseMode } from "../../../contracts/conversations/response-mode-reminders";
import { createCakeSessionRuntimeCapabilities } from "./cake-session-runtime-capabilities";
import type {
  ProjectCakeOperations,
  CoordinatorCakeOperations,
} from "../../../contracts/agent/cake-operation-api";
import type { CakeOperationHost } from "../../../contracts/agent/cake-operation-context";
import type {
  CakeOperationDefinition,
  CakeOperationInvocation,
} from "../../../contracts/agent/cake-operation";
import { createCodexFastRouting } from "../codex-fast-routing";
import { createPromptCacheLineage } from "./prompt-cache-lineage";
import { emptyToolErrorExtension } from "./tool-error-text";
import { projectCakeOperationRuntime } from "./cake-operation-context";
import {
  createCakeSessionRuntimeConfiguration,
  createCakeSessionRuntimeConfigurationState,
} from "./cake-session-runtime-configuration";
import { createCakeSessionRuntimeContinuations } from "./cake-session-runtime-continuations";
import type { RuntimeUiRequest } from "./runtime-ui-request";
import { hasAntigravityAdmission } from "./antigravity-transcript";
import type { ReviewParentContext } from "./sidecar-runtime";

/** Internal capture watermarks used by Durable observations, not RPC revisions. */
export type RuntimeConversationSnapshot = ConversationSnapshot & {
  projectionRevision?: number;
  /** Advisory usage is read before the transcript transaction. */
  usageProjectionRevision?: number;
};

export type CakeSessionRuntimeEvent =
  | { type: "snapshot"; requestId?: string; snapshot: RuntimeConversationSnapshot }
  | { type: "part-updated"; sessionId: string; part: UiPart; projectionRevision?: number }
  | { type: "part-removed"; sessionId: string; partId: string }
  | { type: "streaming"; sessionId: string; streaming: boolean }
  | {
      type: "usage-updated";
      sessionId: string;
      usage: SessionUsage;
      diagnostics?: readonly string[];
      projectionRevision?: number;
    }
  | { type: "extension-ui"; sessionId: string; event: ExtensionUiEvent };

export interface CakeSessionRuntimeOptions {
  /** Explicit launch choice, resolved by the caller before runtime acquisition. */
  initialConfiguration?: ChatConfiguration;
  /** Called only after Pi has written the first conversation message to its JSONL. */
  onInitialTranscriptPersisted?(): void;
  cwd: string;
  tools?: string[];
  /** External automation: no tools, extensions, MCP, project context or executable providers. */
  reportOnly?: boolean;
  auxiliary?: boolean;
  /** Human-facing Pi Project/Global Sessions and Discussion transcripts. */
  transcriptTopics?: boolean;
  operations?: ProjectCakeOperations;
  modelPresets?(): CakeModelPresetCatalog;
  coordinator?: {
    operations: CoordinatorCakeOperations;
    modelPresets?(): CakeModelPresetCatalog;
  };
  chatSource?: ChatSourceRuntime;
  /** Live hooks used by Pi-backed continuation and metadata operations. */
  currentSessionControl?: CurrentSessionControl;
  sessionReferences?: SessionReferenceControl;
  persistArtifact?: CakeArtifactOperationOptions["persistArtifact"];
  /** Provider-free compilation and retention for built-in artifact diagnostics. */
  compileArtifactBrowser?: ArtifactExtensionOptions["compileArtifactBrowser"];
  messageBoardControl?: MessageBoardControl;
  /** Child runtimes report their own costs separately. */
  partialPricingCoverage?: boolean;
  agentDir: string;
  sessionDir: string;
  /** Dedicated session directories (such as Discussion threads) have no workspace subdirectory. */
  directSessionDir?: boolean;
  newSession?: boolean;
  sessionId?: string;
  sessionFile?: string;
  historyHandoff?: SessionHistoryHandoff;
  additionalSystemPrompt?: string;
  /** Current personal guidance, refreshed at turn admission in every runtime kind. */
  personalInstructions?(): Promise<string>;
  /** Live relationship guidance; refreshed on each new turn without restarting Pi. */
  sessionRelationshipPrompt?(): Promise<string>;
  /** How this Project lands Managed Worktree work; `pull-request` never merges through Cake. */
  worktreeLanding?: "merge" | "pull-request";
  /** Permanent chats reread project-owned guidance at each message; never used by coding runtimes. */
  /** `fixed` leaves out what changes during a session: the to-do list and the current pick. */
  cakeChatSystemPrompt?(scope?: "side-chat", options?: { readonly fixed: true }): string;
  /** Live open list for background turn attribution and selected reply admission. */
  cakeChatTodos?(): readonly ProjectTodo[];
  createTopicTodo?(title: string, turnId?: string): Promise<string>;
  /** One small request, only when a reply gave no usable topic label or title. */
  labelTopic?(
    request: TopicLabelRequest,
    chatModel: ModelSelection | undefined,
    signal: AbortSignal,
  ): Promise<TopicLabelAnswer>;
  /** Explicit historical references only; includes completed items in this chat's scope. */
  lookupCakeChatTodos?(
    ids: readonly string[],
    signal: AbortSignal,
  ): Promise<readonly ProjectTodo[]>;
  /** Resolve one explicit assignment for a permanent Focus send, creation or correction. */
  lookupFocusedTodo?(id: string, signal: AbortSignal): Promise<ProjectTodo | undefined>;
  /** Attach a proven original to this chat's own list, independently of agent edits. */
  onCakeChatTodoResponse?(todoId: string, ref: string, score: number): Promise<void>;
  /** Durable calls this only for committed, consumed input, never send preparation or queued rows. */
  onCakeChatInputConsumed?(text: string, signal: AbortSignal): Promise<void>;
  cakeChatPreferences?: () => Pick<CakeChatPreferences, "instructions" | "contextLimitTokens">;
  /** Owning Project Chat only: permission-checked originals in its linked Project Sessions. */
  projectTopicSources?: ProjectTopicSources;
  sharedTodoEvidence?: SharedTodoRecall;
  /** Replaces Pi's normal prompt and disables context-file loading for an isolated runtime. */
  isolatedSystemPrompt?: string;
  /** Explicit SDK tools available only to this runtime. */
  customTools?: ToolDefinition[];
  messageParent?: (text: string) => Promise<void>;
  integrationHost?: IntegrationHost;
  /** Forked from another session. Keeps its prompt and tools, and refuses edits when read-only. */
  fork?: ForkContinuation;
  /** Where the session it was forked from is kept, if not beside it. */
  forkSourceDirectory?: string;
  /** In-memory Pi history; never creates or resumes a persisted session. */
  ephemeral?: boolean;
  /** Fresh project resources/MCP with investigation-only instructions and no edit/write tools. */
  projectInvestigation?: boolean;
  /** Project investigators only: replace the investigation-only policy with scoped mutation mode. */
  allowMutations?: boolean;
  /**
   * Unattended runtimes compact near their context window even when the user's Pi
   * auto-compact setting is off: nobody can compact them by hand mid-run.
   */
  alwaysAutoCompact?: boolean;
  /** Subset of builtin slash command names to advertise; defaults to all of them. */
  slashCommands?: readonly string[];
  /** Composition supplies only Discussion-authorized interview operations to Durable. */
  interviewOperations?(bridge: {
    host: CakeOperationHost;
    publishSnapshot(): Promise<void>;
  }): CakeOperationDefinition[];
  requestUi(request: RuntimeUiRequest): Promise<string | undefined>;
  emitExtensionUiIntent?(intent: ExtensionUiIntent): void;
  reviewContextPath?(sessionId: string): string;
  utilityModel?(): UtilityModel | undefined;
  /**
   * Cake policy is supplied by composition; Pi only applies concrete configurations. `caller`
   * is the calling session's current configuration; `launch` says whether a session or a
   * subagent is being launched, which decides what an omitted selection resolves to.
   */
  resolveModelSelection?(
    selection: CakeModelSelection | undefined,
    caller: ExplicitCakeModelSelection | undefined,
    launch?: CakeModelLaunch,
  ): ExplicitCakeModelSelection;
  fastMode?: {
    get(): boolean;
    set(enabled: boolean): Promise<void>;
  };
  generateSessionTitle?(input: {
    utilityModel: UtilityModel;
    firstUserMessage: string;
    signal?: AbortSignal;
  }): Promise<string>;
  autoLabelSession?(input: {
    utilityModel: UtilityModel;
    firstUserMessage: string;
    signal?: AbortSignal;
  }): Promise<void>;
  sessionTitleChanged?(sessionId: string, title: string): Promise<void>;
  onEvent(event: CakeSessionRuntimeEvent): void;
  onTurnResult?(turnId: string, result: PiTurnResult): void;
}

import type { SideChatHistory, SideChatHistoryImport } from "../side-chat-history";
import { exportRegularSideChatHistory } from "./side-chat-history";

/** Transport and admission identity are only requested by the integration queue.
 * The public pending-message view omits hidden reminders and unscheduled IDs. */
export interface NativePendingMessages {
  readonly items: readonly (PiPendingMessages["items"][number] & {
    readonly inputId?: string;
    readonly queueText?: string;
  })[];
}

export interface CakeSessionRuntime {
  exportSideChatHistory?(): Promise<SideChatHistory>;
  importSideChatHistory?(input: SideChatHistoryImport): Promise<{ importedMessages: number }>;
  readonly sessionId: string;
  readonly sessionFile: string;
  /** Returns Pi's live turn state without assembling a ConversationSnapshot. */
  readonly streaming: boolean;
  /** Unlike the presentation flag, includes cleanup and maintenance after Stop. */
  writing?(): boolean;
  executingTurnIds?(): ReadonlyArray<string>;
  reserveResolutionQueue?(): {
    readonly inputs: readonly RuntimeRecoveryInput[];
    readonly release: () => void;
  };
  recoverInput?(input: RuntimeRecoveryInput): Promise<void>;
  restoreInput?(input: RuntimeRecoveryInput): Promise<void>;
  hasConsumedInput?(turnId: string): boolean;
  savedResult?(turnId: string): PiTurnResult | undefined;
  inputReceipt?(turnId: string): Promise<"consumed" | "canceled" | "pending" | undefined>;
  hasAdmittedInput?(turnId: string): Promise<boolean>;
  assertModelAvailable?(): void;
  scheduledInputReceipt?(turnId: string): Promise<ScheduledInputReceipt | undefined>;
  cancelScheduledInput?(turnId: string): Promise<void>;
  pendingRecoveryInputs?(): ReadonlyArray<{
    turnId: string;
    delivery: "steer" | "follow-up";
    text: string;
    internal?: InternalInput;
  }>;
  getReviewParentContext?(): ReviewParentContext;
  recordReviewRun(run: ReviewRunEntry): void;
  snapshot(): Promise<RuntimeConversationSnapshot>;
  projectChatSections?(): Promise<ProjectChatSectionIndex>;
  history?(cursor: string): Promise<{ parts: UiPart[]; cursor?: string; newerCursor?: string }>;
  /** Runtimes with their own durable inbox; others admit worker reports as ordinary input. */
  notifySubagentCompletion?(result: JsonValue, completionId?: string): Promise<void>;
  prompt(
    text: string,
    delivery: "prompt" | "steer" | "follow-up",
    attachments: Attachment[],
    renderUserMessageAsMarkdown?: boolean,
    turnId?: string,
    presentationMode?: ProjectSessionPresentationMode,
    automaticTitle?: boolean,
    responseMode?: ConversationResponseMode,
    internal?: RuntimeRecoveryInput["internal"],
    resumeQueue?: boolean,
  ): Promise<void>;
  listQueuedMessages(): Promise<{ steering: string[]; followUp: string[] }>;
  pendingMessages(includeTransport?: boolean): Promise<NativePendingMessages>;
  reorderPendingMessage(input: PiPendingMessageReorder): Promise<PiPendingMessages>;
  clearQueue(): Promise<{ steering: string[]; followUp: string[] }>;
  cancelSteering(): Promise<{ steering: string[]; followUp: string[] }>;
  updateQueuedMessage(
    partId: string,
    text: string,
  ): Promise<{ steering: string[]; followUp: string[] }>;
  setQueuePaused(paused: boolean): Promise<void>;
  removeQueuedMessage(partId: string): Promise<{ steering: string[]; followUp: string[] }>;
  steerQueuedMessage(partId: string): Promise<{ steering: string[]; followUp: string[] }>;
  sendQueuedMessageNow(partId?: string): Promise<{
    queued: { steering: string[]; followUp: string[] };
    abortedTurnIds: string[];
  }>;
  editMessage?(
    entryId: string,
    text: string,
    attachments: Attachment[],
    renderUserMessageAsMarkdown: boolean,
    presentationMode?: ProjectSessionPresentationMode,
    responseMode?: ConversationResponseMode,
  ): Promise<void>;
  convertTopic?(topic: ProjectChatTopic): Promise<string>;
  /** Permanent chats only. The same open/closed state topic_set_state changes. */
  setTopicState?(change: TopicStateChange): Promise<void>;
  resolveProjectChatRecovery?(request: ProjectChatRecoveryRequest): Promise<void>;
  setUserMessageMarkdown(entryId: string, renderAsMarkdown: boolean): Promise<void>;
  compact(instructions?: string): Promise<void>;
  compactMemory?(): Promise<void>;
  /** "Fix all" for Cake-caused summary failures: preview, start or cancel. */
  /** Limit-time recovery without a model call: prune tools, optionally drop the oldest dialogue. */
  compactIfIdle?(instructions?: string): Promise<IdleCompactionResult>;
  toolPruneIfIdle?(): Promise<IdleCompactionResult>;
  queueCommand(command: string, onSettled?: () => void): Promise<QueuedSessionCommandReceipt>;
  inspectSession(query: SessionInspectionQuery, signal?: AbortSignal): Promise<JsonValue>;
  /** `stop` attributes a deliberate stop; omitted, the abort reads as an interruption. */
  abort(stop?: TurnStop): Promise<void>;
  /** Join the cleanup initiated by abort; rejection fences runtime reuse. */
  waitForStop?(): Promise<void>;
  waitForToolReceipt?(toolCallId: string, signal: AbortSignal): Promise<void>;
  setModel(provider: string, modelId: string): Promise<void>;
  setThinkingLevel(level: ThinkingLevel): Promise<void>;
  /** Applies a full chat configuration atomically, emitting a single snapshot. */
  applyConfiguration(configuration: ChatConfiguration): Promise<void>;
  setFastMode?(enabled: boolean): Promise<void>;
  syncFastMode?(): Promise<void>;
  setPiSetting(update: PiSettingUpdate): Promise<void>;
  reload?(): Promise<void>;
  callCakeOperation?(command: string, input: JsonObject, signal: AbortSignal): Promise<JsonValue>;
  callCakeTool?(
    command: string,
    input: JsonObject,
    signal: AbortSignal,
  ): Promise<CakeOperationInvocation>;
  dispatchExtensionCompanionAction?(id: string, action: string, value: JsonValue): Promise<void>;
  refreshModels?(): Promise<void>;
  rename(name: string, onlyIfUnnamed?: boolean): Promise<void>;
  fork(
    entryId: string,
    title: string,
  ): Promise<{
    sessionId: string;
    sessionFile: string;
    artifactPointers: ReadonlyArray<ArtifactPointer>;
  }>;
  toolPrune(entryId: string): Promise<{ sessionId: string; sessionFile: string }>;
  navigate(
    entryId: string,
    options: { summarize: boolean; customInstructions?: string },
  ): Promise<void>;
  dispose(): void | Promise<void>;
}

export async function createCakeSessionRuntime(
  options: CakeSessionRuntimeOptions,
): Promise<CakeSessionRuntime> {
  const { chatSource } = options;
  if (options.coordinator && !chatSource)
    throw new Error("Cake Chat is owned by the Durable coordinator service");
  const agentDir = options.agentDir;
  // Check the backend root before acquiring any Pi resources.
  const mcpExtensions = options.reportOnly ? [] : createCakeMcpExtensions({ runtime: options });
  const settingsManager = options.reportOnly
    ? SettingsManager.inMemory()
    : SettingsManager.create(options.cwd, agentDir, { projectTrusted: true });
  if (options.alwaysAutoCompact) keepAutoCompactionEnabled(settingsManager);
  if (chatSource) keepAutoCompactionDisabled(settingsManager);
  const modelRuntime = await createPiModelRuntime(agentDir);
  const configurationState = createCakeSessionRuntimeConfigurationState(
    options.fastMode,
    options.modelPresets,
  );
  // Keep the SDK's stream function and auth flow intact, including extension header hooks.
  const routeCodex = createCodexFastRouting();
  const streamSimple = modelRuntime.streamSimple.bind(modelRuntime);
  modelRuntime.streamSimple = (model, context, request) =>
    streamSimple(
      model,
      context,
      request && routeCodex(model, configurationState.enabledFastMode(), request),
    );
  const promptCacheLineage = createPromptCacheLineage();
  const capabilities = await createCakeSessionRuntimeCapabilities({
    options,
    publishSnapshot: () => emitSnapshot(),
    agentDir,
    settingsManager,
    modelRuntime,
    requestExtensions: [
      configurationState.fastModeExtension,
      promptCacheLineage.extension,
      emptyToolErrorExtension,
      ...mcpExtensions,
    ],
  });
  if (options.projectInvestigation && !options.auxiliary)
    throw new Error("Project investigators require an auxiliary runtime");
  if (options.allowMutations && !options.projectInvestigation)
    throw new Error("Mutation mode applies only to project investigator runtimes");
  if (options.ephemeral && (!options.newSession || options.sessionFile))
    throw new Error("An ephemeral runtime must create a new in-memory session");
  const sessionDir = options.directSessionDir
    ? resolve(options.sessionDir)
    : cakeWorkspaceSessionDirectory(options.cwd, options.sessionDir);
  const allowedSessionRoot = sessionDir;
  let directSession: SessionManager | undefined;
  if (options.sessionFile) {
    assertSessionPath(options.sessionFile, allowedSessionRoot, "Session file");
    directSession = SessionManager.open(options.sessionFile, sessionDir, options.cwd);
  }
  const requestedSessionFile =
    options.sessionId && !options.newSession
      ? await findSessionFile(
          options.cwd,
          options.sessionId,
          options.sessionDir,
          options.directSessionDir,
        )
      : undefined;
  if (options.sessionId && !options.newSession && !requestedSessionFile && !directSession)
    throw new Error("That session is no longer available");
  const sessionManager = options.ephemeral
    ? SessionManager.inMemory(
        options.cwd,
        options.sessionId ? { id: options.sessionId } : undefined,
      )
    : options.newSession
      ? SessionManager.create(
          options.cwd,
          sessionDir,
          options.sessionId ? { id: options.sessionId } : undefined,
        )
      : (directSession ??
        (requestedSessionFile
          ? options.historyHandoff && options.sessionId
            ? options.historyHandoff.take(requestedSessionFile, options.cwd, options.sessionId)
            : SessionManager.open(requestedSessionFile, sessionDir, options.cwd)
          : SessionManager.continueRecent(options.cwd, sessionDir)));
  // Extension providers must exist before resolving the Cake-selected model.
  // Auxiliary sessions take the agent directory's providers directly because
  // their isolated resource loaders run with `noExtensions`.
  const providerErrors = options.reportOnly
    ? []
    : options.auxiliary && !options.projectInvestigation
      ? await registerAgentDirectoryExtensionProviders(agentDir, modelRuntime)
      : await registerPendingExtensionProviders(capabilities.resourceLoader, modelRuntime);
  const saved = savedSessionModel(sessionManager.getBranch());
  const launch =
    options.initialConfiguration ??
    (saved ? undefined : cakeDefaultModelConfiguration(options.modelPresets?.()));
  const selection = launch ?? saved;
  if (!selection) throw new Error(missingCakeDefaultModel);
  if (launch && !isPiSelection(launch))
    throw new Error(piModelRequired("This session runs", launch));
  // The SDK falls back to Pi defaults (including auth-dependent restoration)
  // if either option is omitted. Cake supplies both, even for imported sessions.
  const model = isRetiredModel(selection)
    ? retiredSessionModel(selection.modelId)
    : requireRegisteredModel(modelRuntime, selection);
  const agentSessionOptions = {
    model,
    thinkingLevel: selection.thinkingLevel,
    cwd: options.cwd,
    agentDir,
    modelRuntime,
    resourceLoader: capabilities.resourceLoader,
    settingsManager,
    sessionManager,
    ...(!options.reportOnly && (options.customTools || options.messageParent)
      ? {
          customTools: [
            ...(options.customTools ?? []),
            ...(options.messageParent
              ? [createSubagentParentTool({ send: options.messageParent })]
              : []),
          ],
        }
      : null),
    ...((options.projectInvestigation && !options.fork) || (chatSource && !chatSource.editsFiles)
      ? { excludeTools: ["edit", "write"] }
      : null),
  };
  const tools = options.fork ? recordedTools(sessionManager) : options.tools;
  const { session, extensionsResult } = await createAgentSession(
    options.reportOnly
      ? { ...agentSessionOptions, noTools: "all" }
      : tools
        ? { ...agentSessionOptions, tools }
        : agentSessionOptions,
  );
  if (chatSource) {
    const { agent } = session;
    const finishTurn = agent.finishTurn;
    agent.finishTurn = async (turn, signal) => {
      const decision = (await finishTurn?.(turn, signal)) ?? undefined;
      // A waiting message would start the next step anyway, so it goes first.
      if (decision || !turn.toolResults.length || agent.hasQueuedMessages())
        return decision ?? undefined;
      const used = session.getContextUsage()?.tokens;
      return used != null && chatSource.continueElsewhere(used) ? { action: "end" } : undefined;
    };
  }
  if (options.messageBoardControl)
    observeMessageBoardRequests(session, options.messageBoardControl);
  const cakeSessionId = session.sessionManager.getSessionId();
  configurationState.attachModel(session.model);
  configurationState.attachSession(session.sessionManager);
  if (launch) {
    // The SDK adds launch metadata only for empty sessions. A seeded/imported
    // transcript can have messages but no explicit selection, or record another model.
    const branch = sessionManager.getBranch();
    const recorded = branch.findLast((entry) => entry.type === "model_change");
    if (recorded?.provider !== model.provider || recorded.modelId !== model.id)
      sessionManager.appendModelChange(model.provider, model.id);
    const thinking = branch.findLast((entry) => entry.type === "thinking_level_change");
    if (thinking?.thinkingLevel !== session.thinkingLevel)
      sessionManager.appendThinkingLevelChange(session.thinkingLevel);
    if (launch.preset || configurationState.preset()) configurationState.setPreset(launch.preset);
    if (launch.fastMode !== (options.fastMode?.get() ?? false))
      await configurationState.setFastMode(launch.fastMode);
  }
  capabilities.setSessionId(chatSource?.address ?? cakeSessionId);
  // Ancestors of a Working Directory fork live under sibling workspace session
  // directories, so lineage resolution is bounded by the shared session root.
  await promptCacheLineage.attach({
    sessionManager: session.sessionManager,
    sessionRoots: [options.sessionDir, options.forkSourceDirectory].flatMap((root) =>
      root ? [resolve(root)] : [],
    ),
  });
  let disposed = false;
  let disposePromise: Promise<void> | undefined;
  const emitPart = (part: UiPart) =>
    options.onEvent({ type: "part-updated", sessionId: cakeSessionId, part });
  const removePart = (partId: string) =>
    options.onEvent({ type: "part-removed", sessionId: cakeSessionId, partId });
  const recovery = createCakeSessionRuntimeRecovery({
    session,
    retryEnabled: () => settingsManager.getRetryEnabled(),
    isDisposed: () => disposed,
    emitPart,
    removePart,
  });
  const resources = await createCakeSessionRuntimeResourceLifecycle({
    resourceLoader: capabilities.resourceLoader,
    settingsManager,
    eventBus: capabilities.eventBus,
    loadCompanions: !options.auxiliary && !options.reportOnly,
    workingDirectory: options.cwd,
    agentDirectory: agentDir,
    session,
    requestUi: (request) => options.requestUi(request),
    emitExtensionUiIntent: options.emitExtensionUiIntent,
    emitEvent: (event) =>
      options.onEvent({ type: "extension-ui", sessionId: cakeSessionId, event }),
    emitPart,
    removePart,
    emitSnapshot: () => emitSnapshot(),
  });

  let compactionQueuedMessages: () => readonly string[] = () => [];
  const queueProjection = { parts: (): UiPart[] => [], handoffActive: () => false };
  // Attribution for the deliberate stop in progress; the aborted message is marked with it.
  let pendingStop: TurnStop | undefined;
  const abortPresentation = (): AbortPresentation =>
    queueProjection.handoffActive()
      ? { kind: "handoff" }
      : pendingStop
        ? { kind: "stopped", stop: pendingStop }
        : { kind: "interrupted" };
  const projection = createCakeSessionRuntimeEventProjection({
    session,
    sessionId: cakeSessionId,
    emit: options.onEvent,
    compactionQueuedMessages: () => compactionQueuedMessages(),
    queuedParts: () => queueProjection.parts(),
    internalInput: (content) => turnController.internalInput(content),
    abortPresentation,
    isDisposed: () => disposed,
  });
  const configuration = createCakeSessionRuntimeConfiguration({
    options,
    modelRuntime,
    settingsManager,
    session,
    state: configurationState,
    emitSnapshot: () => emitSnapshot(),
    cancelResponseRetries: recovery.cancelResponseRetries,
    reportAgentAction: capabilities.reportAgentAction,
  });

  let stoppedParts: UiPart[] | undefined;
  let abortFailure: unknown;
  const cancellationNotice = (): UiPart => ({
    id: "abort-cleanup",
    kind: "notice",
    tone: abortFailure ? "error" : "info",
    title: abortFailure ? "Cancellation cleanup failed" : "Cancellation requested",
    detail: abortFailure
      ? "Cleanup did not finish. New input cannot run in this session."
      : "Provider or tool cleanup is still pending. New input will wait.",
  });

  function assertModelAvailable() {
    if (isRetiredModel(session.model)) throw new Error(retiredModelMessage);
  }

  function native<Args extends unknown[], A>(fn: (...args: Args) => A) {
    return (...args: Args) => {
      assertModelAvailable();
      return fn(...args);
    };
  }

  function captureSnapshot(
    models: ConversationSnapshot["models"],
    sessionListed: boolean,
  ): ConversationSnapshot {
    const snapshot = projectCakeSessionRuntimeSnapshot({
      workspacePath: options.cwd,
      sessionId: cakeSessionId,
      sessionListed,
      auxiliary: Boolean(options.auxiliary),
      reportOnly: options.reportOnly === true,
      session,
      settingsManager,
      models: [...models],
      // SessionManager contains finalized entries; Pi owns the in-flight response.
      // Use its current message with the same part IDs as the streamed deltas.
      streamingParts: projection.streamingParts(),
      queuedParts: projection.queuedParts(),
      transientParts: [
        ...turnController.bashParts(),
        ...(session.isCompacting ? [activeCompactionNotice()] : []),
        ...recovery.transientParts(),
      ],
      fastMode: configurationState.enabledFastMode(),
      preset: configurationState.preset(),
      commands: options.auxiliary ? [] : resources.commandCatalog(),
      slashCommands: options.reportOnly ? [] : options.slashCommands,
      usage: projection.currentUsage(),
      compatibility: resources.compatibility,
      extensionUi: resources.extensionUi,
      diagnostics: [
        ...extensionsResult.errors.map((error) => `${error.path}: ${error.error}`),
        ...providerErrors,
      ],
      reloadPending: resources.reloadPending(),
    });
    if (turnController.queuePaused()) Object.assign(snapshot, { queuePaused: true });
    if (stoppedParts) {
      return {
        ...snapshot,
        streaming: false,
        parts: [
          ...stoppedParts,
          ...projection.queuedParts(),
          ...(turnController.cancellationPending() ? [cancellationNotice()] : []),
        ],
      };
    }
    return snapshot;
  }

  async function makeSnapshot(
    onCaptured?: (snapshot: ConversationSnapshot) => void,
  ): Promise<ConversationSnapshot> {
    const [sessionFile, models] = await Promise.all([
      options.auxiliary
        ? Promise.resolve(undefined)
        : findSessionFile(options.cwd, cakeSessionId, options.sessionDir, options.directSessionDir),
      options.auxiliary ? Promise.resolve([]) : configuration.modelOptions(),
    ]);
    const snapshot = captureSnapshot(models, sessionFile !== undefined);
    onCaptured?.(snapshot);
    return snapshot;
  }

  async function emitSnapshot(requestId?: string) {
    if (disposed) return;
    await makeSnapshot((snapshot) => {
      if (!disposed) options.onEvent({ type: "snapshot", requestId, snapshot });
    });
  }

  function emitSnapshotInBackground() {
    void emitSnapshot().catch(() => undefined);
  }

  const turnController = createCakeSessionRuntimeTurnController({
    session,
    isDisposed: () => disposed,
    allowInputCommands: !options.reportOnly,
    onTurnStarted: () => {
      stoppedParts = undefined;
      projection.resume();
    },
    onAbortRequested: projection.stop,
    onAbortSignaled: () => {
      abortFailure = undefined;
      // Freeze the display after signaling Pi, without awaiting its cleanup.
      const queuedIds = new Set(projection.queuedParts().map((part) => part.id));
      stoppedParts = captureSnapshot([], false)
        .parts.filter(
          (part) =>
            !queuedIds.has(part.id) &&
            part.id !== "active-retry" &&
            part.id !== "active-compaction",
        )
        .map((part) =>
          part.kind === "text" && part.status === "streaming"
            ? { ...part, status: "complete" }
            : part.kind === "tool" && part.state === "running"
              ? { ...part, state: "interrupted" }
              : part,
        );
      emitPart(cancellationNotice());
    },
    onAbortSettled: (error) => {
      if (!error)
        stoppedParts = stoppedParts?.map((part) =>
          part.kind === "command" && part.state === "running" ? { ...part, state: "error" } : part,
        );
      abortFailure = error;
      pendingStop = undefined;
      if (error) emitPart(cancellationNotice());
      else removePart("abort-cleanup");
    },
    beforeIdleTurn: async () => {
      await resources.drainReloads();
    },
    withResponseRetries: recovery.withResponseRetries,
    cancelResponseRetries: recovery.cancelResponseRetries,
    recovery,
    deliverTrackedUserMessage: projection.deliverTrackedUserMessage,
    syncQueuedParts: projection.syncQueuedParts,
    emitPart,
    emitSnapshot: () => emitSnapshot(),
    emitSnapshotInBackground,
    reportQueuedCommandError: (command, error) => {
      session.sessionManager.appendCustomMessageEntry(
        "cake.queued-command-error",
        `Queued command failed (${command}): ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    },
    executeQueuedCommand: async (command, signal) => {
      await resources.drainReloads();
      signal.throwIfAborted();
      const name = command.slice(1).split(/\s/, 1)[0];
      if (name === "compact") {
        await turnController.compact(command.slice("/compact".length).trim() || undefined);
      } else if (name === "toolprune") {
        await toolPruneLatest();
      } else {
        if (!resources.commandCatalog().some((item) => item.name === name))
          throw new Error(`Command /${name} is no longer available`);
        await recovery.withResponseRetries(() => {
          signal.throwIfAborted();
          return session.prompt(command, { source: "interactive" });
        });
      }
    },
  });
  compactionQueuedMessages = turnController.compactionQueuedMessages;
  queueProjection.parts = turnController.queuedParts;
  queueProjection.handoffActive = turnController.handoffActive;

  const continuations = createCakeSessionRuntimeContinuations({
    options,
    session,
    sessionId: cakeSessionId,
    isDisposed: () => disposed,
    emitSnapshot: () => emitSnapshot(),
    emitNotice: emitPart,
    drainReloads: resources.drainReloads,
    handleSettledTurn: recovery.handleSettledTurn,
    reportAgentAction: capabilities.reportAgentAction,
  });

  const toolPruneLatest = async () => {
    const entry = session.sessionManager
      .getBranch()
      .findLast(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "assistant" &&
          entry.message.stopReason === "stop" &&
          entry.message.content.some((block) => block.type === "text" && block.text.trim()),
      );
    if (!entry) throw new Error("Tool pruning requires a completed assistant response");
    await continuations.toolPrune(entry.id);
  };

  const topics = options.transcriptTopics
    ? installPiTranscriptTopics(modelRuntime, session.sessionManager, () => session.agent.signal)
    : undefined;
  const subscription = createCakeSessionRuntimeSubscription({
    options,
    topics,
    session,
    turnController,
    projection,
    continuations,
    isDisposed: () => disposed,
    abortPresentation,
    emitSnapshotInBackground,
  });

  capabilities.operationApi.current = createCakeSessionRuntimeOperationApi({
    options,
    session,
    configuration,
    continuations,
    capabilities,
    turnController,
  });

  const callCakeTool = async (
    command: string,
    input: JsonObject,
    signal: AbortSignal,
  ): Promise<CakeOperationInvocation> => {
    if (disposed) throw new Error("The Cake runtime has been disposed");
    const registry = capabilities.operationRegistry.current;
    if (!registry) throw new Error("Cake operations are unavailable");
    return registry.invoke(
      { command, input },
      {
        signal,
        toolCallId: `cake-tool:${crypto.randomUUID()}`,
        runtime: projectCakeOperationRuntime(
          session,
          `cake-operation-${command}`,
          chatSource?.address,
        ),
      },
    );
  };

  return {
    callCakeTool,
    sessionId: cakeSessionId,
    get sessionFile() {
      return session.sessionFile ?? "";
    },
    get streaming() {
      return (
        !stoppedParts &&
        (session.isStreaming ||
          session.isCompacting ||
          turnController.idleCompactionActive() ||
          turnController.toolPruningActive())
      );
    },
    getReviewParentContext() {
      if (!session.sessionFile) throw new Error("The parent session is not persisted");
      const leafId = session.sessionManager.getLeafId() ?? undefined;
      return {
        sessionId: cakeSessionId,
        sessionFile: session.sessionFile,
        leafId,
        systemPrompt: session.systemPrompt,
        activeTools: session.getActiveToolNames(),
        model: session.model
          ? { provider: session.model.provider, id: session.model.id }
          : undefined,
      };
    },
    recordReviewRun(run) {
      if (disposed) throw new Error("The Cake runtime has been disposed");
      const parsed = Schema.decodeUnknownSync(reviewRunEntrySchema)(run);
      session.sessionManager.appendCustomEntry(reviewRunEntryType, parsed);
      emitPart(reviewRunPart(parsed));
    },
    async exportSideChatHistory() {
      if (disposed) throw new Error("The Cake runtime has been disposed");
      if (
        session.isStreaming ||
        session.isCompacting ||
        turnController.idleCompactionActive() ||
        turnController.toolPruningActive() ||
        session.getSteeringMessages().length ||
        session.getFollowUpMessages().length ||
        turnController.pendingRecoveryInputs().length
      )
        throw new Error("Wait for both chats to be idle before merging side-chat history");
      return exportRegularSideChatHistory(cakeSessionId, session.sessionManager.getBranch());
    },
    snapshot: () => makeSnapshot(),
    restoreInput: (input) =>
      turnController.restorePending({ ...input, attachments: [...input.attachments] }),
    pendingRecoveryInputs: turnController.pendingRecoveryInputs,
    reserveResolutionQueue: turnController.reserveResolutionQueue,
    cancelScheduledInput: (turnId) => turnController.cancelScheduledInput(turnId),
    async scheduledInputReceipt(turnId) {
      const consumedAt = consumedInputAt(session.sessionManager.getEntries(), turnId);
      return consumedAt === undefined ? undefined : { status: "consumed", consumedAt };
    },
    savedResult(turnId) {
      const decision = restartDecision(session.sessionManager.getBranch(), turnId);
      return decision.kind === "settled" ? decision.result : undefined;
    },
    hasConsumedInput(turnId) {
      return restartDecision(session.sessionManager.getEntries(), turnId).kind !== "pending";
    },
    hasAdmittedInput: async (turnId) =>
      hasAntigravityAdmission(session.sessionManager.getEntries(), turnId),
    async recoverInput(input) {
      assertModelAvailable();
      const decision = restartDecision(session.sessionManager.getBranch(), input.turnId);
      if (decision.kind === "settled") {
        options.onTurnResult?.(input.turnId, decision.result);
        return;
      }
      if (decision.kind === "pending" && !/^[!/]/.test(input.text)) {
        await turnController.prompt(
          input.text,
          input.delivery,
          [...input.attachments],
          input.markdown,
          input.turnId,
          input.presentationMode,
          input.responseMode,
          input.internal,
        );
        return;
      }
      await turnController.resume(
        input.turnId,
        restartResumePrompt(
          decision.kind === "resume" ? decision.interruptedTools : [],
          decision.kind === "pending" ? input.text : undefined,
        ),
      );
      const settled = restartDecision(session.sessionManager.getBranch(), input.turnId);
      if (settled.kind === "settled") options.onTurnResult?.(input.turnId, settled.result);
    },
    compact: native(turnController.compact),
    compactIfIdle: (instructions) =>
      isRetiredModel(session.model)
        ? Promise.resolve({ status: "busy" })
        : turnController.compactIfIdle(instructions),
    toolPruneIfIdle: () =>
      isRetiredModel(session.model)
        ? Promise.resolve({ status: "busy" })
        : turnController.toolPruneIfIdle(toolPruneLatest),
    async queueCommand(command, onSettled) {
      assertModelAvailable();
      const name = command.slice(1).split(/\s/, 1)[0];
      if (
        name !== "compact" &&
        name !== "toolprune" &&
        !resources.commandCatalog().some((item) => item.name === name)
      )
        throw new Error(
          `Command /${name} cannot be queued. Inspect sessions.commands for available commands.`,
        );
      if (name === "toolprune" && command.trim() !== "/toolprune")
        throw new Error("Queued /toolprune takes no arguments");
      return turnController.queueCommand(command, onSettled);
    },
    async inspectSession(query) {
      if (disposed) throw new Error("The Cake runtime has been disposed");
      if (query.kind === "context-outline")
        return Schema.decodeUnknownSync(jsonValueSchema)(
          projectContextInspection(session, options.cwd, runtimeSystemTools(session)),
        );
      if (query.kind === "memory-detail")
        return Schema.decodeUnknownSync(jsonValueSchema)(
          projectMemoryDetail(session.sessionManager, query.entryId ?? "", query.offset),
        );
      if (query.kind === "messages-list")
        return Schema.decodeUnknownSync(jsonValueSchema)(
          listMessageReferences(session.sessionManager, {
            ...query,
            roles: query.roles?.filter(
              (role): role is "user" | "assistant" | "toolResult" | "bashExecution" =>
                role === "user" ||
                role === "assistant" ||
                role === "toolResult" ||
                role === "bashExecution",
            ),
          }),
        );
      if (query.kind === "messages-read")
        return Schema.decodeUnknownSync(jsonValueSchema)(
          readMessageReference(session.sessionManager, query),
        );
      const api = capabilities.operationApi.current;
      if (!api) throw new Error("The Cake session is not ready");
      if (query.kind === "context") return api.contextStatus();
      if (query.kind === "usage") return api.usage();
      if (query.kind === "pending")
        return Schema.decodeUnknownSync(jsonValueSchema)(await turnController.pendingMessages());
      if (query.kind === "commands")
        return Schema.decodeUnknownSync(jsonValueSchema)({
          commands: (options.reportOnly
            ? []
            : [...builtinSlashCommands, ...resources.commandCatalog()]
          ).map((command) => ({
            name: command.name,
            description: command.description,
            source: command.source,
            queueable:
              command.name === "compact" ||
              command.name === "toolprune" ||
              command.source !== "builtin",
          })),
        });
      return inspectSessionHistory(
        session.sessionManager,
        query.kind === "compactions"
          ? {
              ...query,
              branch: query.branch ?? (query.leafId ? "active" : "all"),
              types: ["compaction", "tool-prune"],
            }
          : query.kind === "tree"
            ? {
                ...query,
                branch: query.branch ?? (query.leafId ? "active" : "all"),
                maxChars: query.maxChars ?? 200,
              }
            : query,
      );
    },
    assertModelAvailable,
    executingTurnIds: turnController.executingTurnIds,
    async prompt(
      text,
      delivery,
      attachments,
      markdown,
      turnId,
      presentationMode,
      automaticTitle = true,
      responseMode,
      internal,
      resumeQueue,
    ) {
      assertModelAvailable();
      subscription.setAutomaticTitle(automaticTitle);
      // Manual Continue (including after an explicit stop) must inspect uncertain
      // effects too, without automatically resuming deliberately stopped work.
      const interruptedTools = !session.isStreaming
        ? unfinishedTools(session.sessionManager.getBranch())
        : [];
      if (interruptedTools.length)
        await session.sendCustomMessage(
          {
            customType: "cake.restart-recovery",
            content: restartResumePrompt(interruptedTools),
            display: false,
          },
          { triggerTurn: false },
        );
      return turnController.prompt(
        text,
        delivery,
        attachments,
        markdown,
        turnId,
        presentationMode,
        responseMode,
        internal,
        resumeQueue,
      );
    },
    setQueuePaused: native(turnController.setQueuePaused),
    listQueuedMessages: turnController.listQueuedMessages,
    pendingMessages: turnController.pendingMessages,
    reorderPendingMessage: turnController.reorderPendingMessage,
    clearQueue: turnController.clearQueue,
    cancelSteering: turnController.cancelSteering,
    updateQueuedMessage: turnController.updateQueuedMessage,
    removeQueuedMessage: turnController.removeQueuedMessage,
    steerQueuedMessage: turnController.steerQueuedMessage,
    sendQueuedMessageNow: native(turnController.sendQueuedMessageNow),
    async setUserMessageMarkdown(entryId, renderAsMarkdown) {
      if (disposed) throw new Error("The Cake runtime has been disposed");
      const target = session.sessionManager
        .getBranch()
        .find(
          (entry) =>
            entry.type === "message" && entry.id === entryId && entry.message.role === "user",
        );
      if (!target) throw new Error("The user message is not in the active conversation");
      const presentation = Schema.decodeUnknownSync(userMessagePresentationEntrySchema)({
        targetId: entryId,
        renderAs: renderAsMarkdown ? "markdown" : "plain",
      });
      session.sessionManager.appendCustomEntry(userMessagePresentationEntryType, presentation);
      await emitSnapshot();
    },
    editMessage: native(turnController.editMessage),
    async abort(stop) {
      pendingStop = stop;
      await shutdownDiagnostics.promise("pi.turn.abort", shutdownResource(cakeSessionId), () =>
        turnController.abort(),
      );
    },
    waitForStop: turnController.waitForStop,
    writing: turnController.writing,
    waitForToolReceipt(toolCallId, signal) {
      return new Promise<void>((resolve, reject) => {
        let unsubscribe: () => void = () => undefined;
        const finish = (error?: Error) => {
          unsubscribe();
          signal.removeEventListener("abort", cancel);
          if (error) reject(error);
          else resolve();
        };
        const cancel = () => finish(new Error("Waiting for the calling tool was canceled"));
        const check = () => {
          const entry = session.sessionManager
            .getBranch()
            .find(
              (item) =>
                item.type === "message" &&
                item.message.role === "toolResult" &&
                item.message.toolCallId === toolCallId,
            );
          if (entry?.type === "message" && entry.message.role === "toolResult")
            finish(
              entry.message.isError
                ? new Error("The calling tool failed; nothing was stopped")
                : undefined,
            );
          else if (!session.isStreaming)
            finish(
              new Error("The calling turn ended before its tool receipt; nothing was stopped"),
            );
        };
        unsubscribe = session.subscribe((event) => {
          if (
            (event.type === "message_end" &&
              event.message.role === "toolResult" &&
              event.message.toolCallId === toolCallId) ||
            event.type === "agent_settled"
          )
            // Pi listeners run before the synchronous transcript append.
            queueMicrotask(check);
        });
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) cancel();
        else check();
      });
    },
    setModel: configuration.setModel,
    setThinkingLevel: configuration.setThinkingLevel,
    applyConfiguration: configuration.applyConfiguration,
    setFastMode: configuration.setFastMode,
    syncFastMode: configuration.syncFastMode,
    setPiSetting: configuration.setPiSetting,
    reload: resources.requestReload,
    async callCakeOperation(command, input, signal) {
      const result = await callCakeTool(command, input, signal);
      return result.json;
    },
    dispatchExtensionCompanionAction: resources.dispatchCompanionAction,
    refreshModels: configuration.refreshModels,
    async rename(name, onlyIfUnnamed = false) {
      await continuations.rename(name, false, onlyIfUnnamed);
    },
    fork: continuations.fork,
    toolPrune: (entryId) => turnController.withToolPruning(() => continuations.toolPrune(entryId)),
    async navigate(entryId, options) {
      if (options.summarize) assertModelAvailable();
      const result = await session.navigateTree(entryId, options);
      if (result.cancelled) throw new Error("Session tree navigation was cancelled");
      await emitSnapshot();
    },
    dispose() {
      if (disposed) return disposePromise;
      disposed = true;
      const resource = shutdownResource(cakeSessionId);
      shutdownDiagnostics.sync("pi.localCleanup", resource, () => {
        turnController.dispose();
        continuations.dispose();
        projection.dispose();
        recovery.dispose();
        resources.dispose();
        subscription.dispose();
      });
      disposePromise = shutdownDiagnostics.promise("pi.dispose", resource, async () => {
        try {
          await shutdownDiagnostics.promise("pi.abort", resource, () => session.abort());
          // An already-running reload owns its own shutdown. Let it retire
          // before shutting down the final extension runtime.
          await shutdownDiagnostics.promise("pi.drainReloads", resource, () =>
            resources.drainReloads(),
          );
        } finally {
          try {
            await shutdownDiagnostics.promise("pi.extensions.shutdown", resource, () =>
              shutdownCakeSessionExtensions(session),
            );
          } finally {
            shutdownDiagnostics.sync("pi.session.dispose", resource, () => session.dispose());
            await shutdownDiagnostics.promise("pi.settings.flush", resource, () =>
              settingsManager.flush(),
            );
          }
        }
      });
      return disposePromise;
    },
  };
}
