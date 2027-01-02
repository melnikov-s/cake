import type {
  SpeechEndAnswer,
  SpeechEndModel,
  SpeechEndQuestion,
  SpeechEndStatus,
} from "../../contracts/dictation/speech-end";
import type { FastTrackResult, SetFastTrackInput } from "../../contracts/worktrees/fast-track";
import type {
  AddToMergeBatchInput,
  AddToMergeBatchResult,
  HoldMergeWorkInput,
  MergeNowInput,
  MergeNowResult,
  ReturnMergeWorkInput,
  ReviewedSession,
} from "../../contracts/worktrees/merge-manager";
import type {
  MergeCheckLogTarget,
  MergeCheckOutput,
} from "../../contracts/worktrees/merge-queue-history";
import type { MessageOutboxStore } from "../stores/MessageOutboxStore";
import type {
  WidgetEvent,
  WidgetEventSubscription,
  WidgetPollRequest,
  WidgetUpdate,
} from "../../contracts/widgets/widget-updates";
import type { BrowserMenu, BrowserMenuAction } from "../../contracts/browser/browser-menu";
import type { BrowserPreferencesChange } from "../../contracts/browser/browser-preferences";
import type { LeftToolbarChange } from "../../utils/left-toolbar-preferences";
import type { ProjectIconArtwork } from "../../contracts/projects/project-icon-generation";
import type {
  CakeModelChoice,
  MergeQueueModelChoice,
} from "../../contracts/model-presets/cake-model-selection";
import type { ArtifactExecutionStatus } from "../../contracts/artifacts/global-artifact-control";
import type {
  WidgetTemplateCheck,
  WidgetTemplateUpdate,
} from "../../contracts/widgets/widget-template";
import type { WidgetViewToolResult } from "../../contracts/widgets/widget-view";
import type {
  WidgetErrorReport,
  WidgetRepairInput,
  WidgetRepairReceipt,
} from "../../contracts/widgets/widget-errors";
import type { ArtifactViewingReport } from "../../contracts/artifacts/artifact-viewing";
import type { DictationError } from "../../contracts/dictation/dictation-data";
import type { SharedRun } from "../../contracts/conversations/shared-run";
import type {
  CleanedMessage,
  MessageCleanupInput,
} from "../../contracts/conversations/message-cleanup";
import type { EditorColorTheme } from "../../contracts/themes/color-theme";
import type {
  PrepareFileLocation,
  PreparedFileLocation,
} from "../../contracts/filesystem/file-location";
import type { CommandGroup } from "./command-group";
import type { ComposerInputElement } from "../lib/composer-input-element";
import type { WidgetDownloads } from "./widget-downloads";
import type { WidgetPreview } from "../../contracts/widgets/widget-preview";
import type { WidgetBrowserOutput } from "../../contracts/widgets/widget-browser-output";
import type {
  BoardDescriptionPage,
  BoardEntry,
  BoardEntryReceipts,
} from "../../contracts/artifacts/message-board";
import type { ProjectSessionResolutionDomainFailure } from "../../contracts/project-sessions/project-session-resolution";
import type {
  CapturePreferences,
  CaptureCompletion,
  CaptureAnnotationColor,
  CaptureSubmission,
  ScreenCaptureSettings,
  ScreenCaptureSnapshot,
} from "../../contracts/desktop/screen-capture-data";
import type { ArtifactWindowTarget } from "../../contracts/artifacts/artifact-window";
import type { CakeChatOverlaySettings } from "../../contracts/desktop/cake-chat-overlay-data";
import type {
  ArtifactLineageDetail,
  ArtifactLineageId,
  ArtifactLineagePage,
  ProjectWidget,
  ArtifactLineageSummary,
  ArtifactLink,
  ArtifactLinkTarget,
  ArtifactRevision,
  ArtifactRevisionNumber,
  ArtifactRevisionPage,
  ArtifactReferenceMetadata,
  ArtifactStableRef,
  ArtifactTextComparison,
  EffectiveArtifactProjection,
} from "../../contracts/artifacts/artifact-lineage";
import type { ArtifactProjectionMetadata } from "../../contracts/artifacts/artifact-projection-data";
import type {
  CakeChatPreferences,
  ProjectSettings,
} from "../../contracts/application/application-data";
import type { CakePromptOverrides } from "../../contracts/application/cake-prompt-data";
import type {
  ResolvedManagedWorktreeCleanupPlan,
  ResolvedManagedWorktreeCleanupResult,
} from "../../contracts/worktrees/managed-worktree-cleanup-data";
import type {
  WorktreeLandingOperation,
  WorktreeLandingSnapshot,
} from "../../contracts/worktrees/worktree-landing-data";
import type { CakeIpcClientService } from "../../ipc/client/CakeIpcClient";
import type { EditorAnnotationSnapshot } from "../../contracts/editor/editor-annotation";
import type { EditorLocation } from "../../contracts/editor/editor-location";
import type {
  CompiledInlineWidget,
  InlineWidgetCapability,
  InlineWidgetLanguage,
} from "../../contracts/widgets/inline-widget-contract";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type {
  BranchReviewComparison,
  BranchReviewRange,
  SemanticReviewSnapshot,
} from "../../contracts/reviews/semantic-review";
import type { WorktreeChanges } from "../../contracts/worktrees/worktree-changes";
import type { VscodeEditorAction } from "../../contracts/vscode/vscode-editor-action";
import type {
  EditorSelectionHighlights,
  EditorSelectionReveal,
} from "../../contracts/editor/editor-selection";
import type {
  Attachment,
  ApplicationState,
  FileSuggestion,
  ModelOption,
  ConversationSnapshot,
  UtilityModel,
} from "../../contracts/conversations/session-contract";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import type {
  SpeechOutputAudio,
  SpeechOutputRequest,
} from "../../contracts/speech/speech-output-data";

import type { VoiceModeHold, VoiceModeOver } from "../../contracts/speech/voice-mode-data";
import type { IntegrationCatalogInfo } from "../../contracts/models/catalog";

export interface ClientCommandOptions {
  readonly signal?: AbortSignal;
}

/** Synthesis is a one-shot Stream consumer, never a retried observation. */
export type SpeechOutputCommands = CommandGroup<CakeIpcClientService["speechOutput"]> & {
  synthesize(
    request: SpeechOutputRequest,
    consume: (audio: SpeechOutputAudio) => Promise<void>,
    options?: ClientCommandOptions,
  ): Promise<void>;
};

/** Voice mode of a device that has only the microphone and the speaker. */
type VoiceModeCommands = CommandGroup<CakeIpcClientService["voiceMode"]> & {
  /** Speaks one phrase. After a lost connection it goes on where it was. */
  speak(
    text: string,
    consume: (audio: SpeechOutputAudio) => Promise<void>,
    options?: ClientCommandOptions,
  ): Promise<void>;
  /** Ends voice mode on every other device, and calls back when this one is over as well. */
  hold(hold: VoiceModeHold, over: (over: VoiceModeOver) => void): () => void;
};

export type EmbeddedEditorStatus = "missing" | "downloading" | "starting" | "ready" | "failed";

export interface EmbeddedEditorStateSnapshot {
  readonly status: EmbeddedEditorStatus;
  readonly message?: string;
  readonly customPath?: string;
}

export interface BrowserStateSnapshot {
  readonly sessionId: string;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly inspecting: boolean;
}

type TerminalTarget = { readonly workingDirectory: string };

type SessionContextMenuAction = {
  action:
    | "rename"
    | "mark-read"
    | "mark-unread"
    | "resolve"
    | "unresolve"
    | "delete"
    | "move-to-user"
    | "move-to-delegated"
    | "review-branch"
    | "fast-track"
    | "remove-from-recents";
};

interface ElectronCommands {
  configureCakeChatOverlay(
    settings: CakeChatOverlaySettings,
    options?: ClientCommandOptions,
  ): Promise<void>;
  showCakeChatOverlay(sessionId: string, options?: ClientCommandOptions): Promise<void>;
  hideCakeChatOverlay(options?: ClientCommandOptions): Promise<void>;
  resizeCakeChatOverlay(height: number, options?: ClientCommandOptions): Promise<void>;
  showMainWindow(link?: string, options?: ClientCommandOptions): Promise<void>;
  openArtifactWindow(
    target: ArtifactWindowTarget,
    options?: ClientCommandOptions,
  ): Promise<{ readonly alreadyOpen: boolean }>;
  configureScreenCapture(
    settings: ScreenCaptureSettings,
    options?: ClientCommandOptions,
  ): Promise<void>;
  startScreenCapture(
    routing: CapturePreferences,
    options?: ClientCommandOptions,
  ): Promise<CaptureCompletion>;
  screenCaptureState(options?: ClientCommandOptions): Promise<ScreenCaptureSnapshot>;
  copyScreenCapture(
    capture: { image: string; annotationText: string },
    options?: ClientCommandOptions,
  ): Promise<void>;
  copyImage(dataUrl: string, options?: ClientCommandOptions): Promise<void>;
  finishScreenCapture(
    capture: CaptureSubmission | undefined,
    annotationColor: CaptureAnnotationColor,
    options?: ClientCommandOptions & Pick<CaptureCompletion, "autoOpenNote" | "endBatch">,
  ): Promise<void>;
  respondScreenCaptureAttachment(
    request: { requestId: string; error?: string },
    options?: ClientCommandOptions,
  ): Promise<void>;
  chooseProject(options?: ClientCommandOptions): Promise<string | undefined>;
  openExternalUrl(url: string, options?: ClientCommandOptions): Promise<void>;
  showNotification(
    input: {
      title: string;
      body: string;
      level: "info" | "success" | "warning" | "error";
      id?: string;
      groupId?: string;
    },
    options?: ClientCommandOptions,
  ): Promise<void>;
  showTranscriptSelectionContextMenu(
    input: { canChat: boolean; canAnnotate: boolean },
    options?: ClientCommandOptions,
  ): Promise<"chat-about-selection" | "add-annotation" | undefined>;
  showComposerContextMenu(
    input: {
      selection: string;
      x: number;
      y: number;
      canInsertModel: boolean;
      canInsertSession: boolean;
      canMoveDraft: boolean;
    },
    /** The browser menu edits `field` itself; the desktop's native menu edits what has focus. */
    options?: ClientCommandOptions & { readonly field?: ComposerInputElement },
  ): Promise<"insert-model" | "insert-session" | "move-draft" | undefined>;
  showSessionContextMenu(
    input: {
      sessionId: string;
      x: number;
      y: number;
      resolved: boolean;
      unread?: boolean;
      /** Whether it is on the fast track. Undefined if there is no choice. */
      fastTrack?: boolean;
      familyChild?: boolean;
      delegated?: boolean;
      permanent?: boolean;
      canReview?: boolean;
      /** A previous handoff peer: only Copy Session ID is available. */
      historical?: boolean;
      /** A Recents tile: offers only its removal, not the session's own actions. */
      recent?: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<SessionContextMenuAction | undefined>;
  showProjectContextMenu(
    input: {
      path: string;
      x: number;
      y: number;
      resolvedWorktreeCount: number;
      sessionSort: "date" | "label";
      canAttachSession?: boolean;
      recent?: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<
    | "new-automation"
    | "attach-session"
    | "settings"
    | "sort-by-date"
    | "sort-by-label"
    | "remove-project"
    | "delete-resolved-worktrees"
    | "remove-from-recents"
    | undefined
  >;
  showBrowserMenu(
    input: { menu: BrowserMenu; projectName?: string; x: number; y: number },
    options?: ClientCommandOptions,
  ): Promise<BrowserMenuAction | undefined>;
  setFullscreenSurfaceOpen(
    surfaceId: string,
    open: boolean,
    options?: ClientCommandOptions,
  ): Promise<void>;
}

interface BrowserCommands {
  open(
    sessionId: string,
    url?: string,
    options?: ClientCommandOptions & { startupUrl?: string },
  ): Promise<BrowserStateSnapshot>;
  closePage(sessionId: string, options?: ClientCommandOptions): Promise<void>;
  state(sessionId: string, options?: ClientCommandOptions): Promise<BrowserStateSnapshot>;
  updateBounds(
    input: {
      sessionId: string;
      visible: boolean;
      x: number;
      y: number;
      width: number;
      height: number;
    },
    options?: ClientCommandOptions,
  ): Promise<BrowserStateSnapshot>;
  navigate(
    sessionId: string,
    url: string,
    options?: ClientCommandOptions,
  ): Promise<BrowserStateSnapshot>;
  action(
    sessionId: string,
    action: "back" | "forward" | "reload" | "stop",
    options?: ClientCommandOptions,
  ): Promise<BrowserStateSnapshot>;
  inspect(sessionId: string, options?: ClientCommandOptions): Promise<BrowserStateSnapshot>;
  preview(sessionId: string, port: number, options?: ClientCommandOptions): Promise<string>;
}

interface FilesystemCommands {
  prepareFileLocation(
    request: PrepareFileLocation,
    options?: ClientCommandOptions,
  ): Promise<PreparedFileLocation>;
  chooseAttachments(options?: ClientCommandOptions): Promise<ReadonlyArray<Attachment>>;
  suggestFiles(
    workingDirectory: string,
    prefix: string,
    options?: ClientCommandOptions,
  ): Promise<ReadonlyArray<FileSuggestion>>;
  readFile(workingDirectory: string, path: string, options?: ClientCommandOptions): Promise<string>;
  /** Reads any local image; relative paths resolve against the source's directories. */
  readImage(
    source: ImageSource,
    path: string,
    options?: ClientCommandOptions,
  ): Promise<{ readonly data: string; readonly mimeType: string }>;
}

/** Who referenced an image. Relative paths try a Cake Chat's scratch directory, the
 * author's working directory, then the project root; home only when none is known. */
interface ImageSource {
  readonly sessionId?: string;
  readonly workspacePath?: string;
  readonly projectPath?: string;
}

interface WorkspaceCommands {
  postProcessDictation(text: string, options?: ClientCommandOptions): Promise<string>;
  postProcessPrompt(
    input: MessageCleanupInput,
    options?: ClientCommandOptions,
  ): Promise<CleanedMessage>;
  setPostProcessPromptsOnSend(
    enabled: boolean,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setResourceAlerts(enabled: boolean, options?: ClientCommandOptions): Promise<ApplicationState>;
  setKeepAwakeWhileAgentsWork(
    enabled: boolean,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  generateSessionTitle(
    firstUserMessage: string,
    options?: ClientCommandOptions,
  ): Promise<string | undefined>;
  setUtilityModel(
    model: UtilityModel | undefined,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setMemoryRecallModel(
    model: UtilityModel | undefined,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setMergeQueueModel(
    choice: MergeQueueModelChoice,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setSpeechEndModel(
    model: SpeechEndModel | undefined,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  /** Cancel it once the user goes on talking. */
  judgeSpeechEnd(
    question: SpeechEndQuestion,
    options?: ClientCommandOptions,
  ): Promise<SpeechEndAnswer>;
  speechEndStatus(options?: ClientCommandOptions): Promise<SpeechEndStatus>;
  setDictationCleanupMinimumCharacters(
    minimumCharacters: number,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  changeBrowserPreferences(
    change: BrowserPreferencesChange,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setLeftToolbarPreferences(
    change: LeftToolbarChange,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setCakeChatPreferences(
    preferences: CakeChatPreferences,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setCakePrompts(
    prompts: CakePromptOverrides,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setSessionInstructions(
    scope: "user" | "delegated",
    instructions: string,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setGlobalCustomInstructions(
    instructions: string,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  loadStagedSlashCommands(
    path: string,
    integration: string,
    options?: ClientCommandOptions,
  ): Promise<ConversationSnapshot["commands"]>;
  generateProjectIcon(
    input: { name: string; model: CakeModelChoice },
    options?: ClientCommandOptions,
  ): Promise<ProjectIconArtwork>;
  registerProject(
    path: string,
    name: string,
    options?: ClientCommandOptions,
    settings?: ProjectSettings,
  ): Promise<ApplicationState>;
  renameProject(
    path: string,
    name: string,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  setProjectSettings(
    path: string,
    settings: ProjectSettings,
    options?: ClientCommandOptions,
    name?: string,
  ): Promise<ApplicationState>;
  removeProject(
    path: string,
    deleteSessions: boolean,
    requestedBy: "user" | "agent",
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  deleteSession(sessionId: string, options?: ClientCommandOptions): Promise<ApplicationState>;
  setSessionUnread(
    sessionId: string,
    unread: boolean,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  restartPi(path: string, options?: ClientCommandOptions): Promise<void>;
  inspect(
    input: { operationId: string; path: string },
    options?: ClientCommandOptions,
  ): Promise<{ operationId: string; path: string }>;
}

interface ManagedWorktreeCommands {
  confirmAgentPrompt(
    input: {
      workspacePath: string;
      operationId: string;
      confirmationId: string;
      decision: "run" | "cancel" | "tool-prune";
    },
    options?: ClientCommandOptions,
  ): Promise<void>;
  setAutoMerge(
    projectPath: string,
    enabled: boolean,
    options?: ClientCommandOptions,
  ): Promise<void>;
  /** Without sessions it takes everything that waits. */
  startMergeBatch(
    projectPath: string,
    sessions?: ReadonlyArray<ReviewedSession>,
    options?: ClientCommandOptions,
  ): Promise<void>;
  /** What comes right before the byte `before` of a step's output. */
  readMergeCheckOutput(
    input: MergeCheckLogTarget & { readonly before: number },
    options?: ClientCommandOptions,
  ): Promise<MergeCheckOutput>;
  /** Waiting work for the batch that runs, which then checks again. */
  addToMergeBatch(
    projectPath: string,
    input: AddToMergeBatchInput,
    options?: ClientCommandOptions,
  ): Promise<AddToMergeBatchResult>;
  /** Puts the committed work of a session into the merge queue, also of one of My sessions. */
  addToMergeQueue(
    input: { workspacePath: string; sessionId: string },
    options?: ClientCommandOptions,
  ): Promise<void>;
  takeOutOfMergeQueue(
    input: { workspacePath: string; sessionId: string },
    options?: ClientCommandOptions,
  ): Promise<void>;
  stopMergeBatch(projectPath: string, options?: ClientCommandOptions): Promise<void>;
  /** Answers `confirm` and changes nothing if finished work would merge at once. */
  setFastTrack(input: SetFastTrackInput, options?: ClientCommandOptions): Promise<FastTrackResult>;
  /** Merges the running batch or waiting work without the complete check. */
  mergeNow(
    projectPath: string,
    input: MergeNowInput,
    options?: ClientCommandOptions,
  ): Promise<MergeNowResult>;
  holdMergeWork(
    projectPath: string,
    input: HoldMergeWorkInput,
    options?: ClientCommandOptions,
  ): Promise<void>;
  returnMergeWork(
    projectPath: string,
    input: ReturnMergeWorkInput,
    options?: ClientCommandOptions,
  ): Promise<void>;
  /** Null gives the decisions back to the queue's timer. */
  setMergeManager(
    projectPath: string,
    sessionId: string | null,
    options?: ClientCommandOptions,
  ): Promise<void>;
  /** `base` is the user's comparison choice; otherwise the backend infers it. */
  resolveBranchReview(
    input: { workspacePath: string; base: string | undefined },
    options?: ClientCommandOptions,
  ): Promise<BranchReviewComparison>;
  semanticReview(
    input: BranchReviewRange,
    options?: ClientCommandOptions,
  ): Promise<SemanticReviewSnapshot>;
  inspectChanges(
    input: { workspacePath: string; base: string | undefined },
    options?: ClientCommandOptions,
  ): Promise<WorktreeChanges>;
  create(
    input: {
      operationId: string;
      path: string;
      baseWorktreePath?: string;
      worktreeName?: string;
      firstUserMessage?: string;
      backgroundSetup?: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<WorktreeRecord>;
  landing(
    input: { workspacePath: string; sessionId: string },
    options?: ClientCommandOptions,
  ): Promise<WorktreeLandingSnapshot>;
  startLanding(
    input: {
      operationId: string;
      workspacePath: string;
      sessionId: string;
      strategy: "preserve" | "squash";
      allowDirtyTarget: boolean;
      commitBeforeLanding: boolean;
      confirmAgentPrompts?: boolean;
      resolveAfterLanding: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<WorktreeLandingOperation>;
  retryLanding(
    input: {
      operationId: string;
      workspacePath: string;
      sessionId: string;
      confirmAgentPrompts?: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<WorktreeLandingOperation>;
  cancelLanding(
    input: {
      operationId: string;
      workspacePath: string;
      intent: "cancel" | "acknowledge";
    },
    options?: ClientCommandOptions,
  ): Promise<void>;
  startRebase(
    input: {
      operationId: string;
      workspacePath: string;
      sessionId: string;
      confirmAgentPrompts?: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<WorktreeLandingOperation>;
  discard(
    input: { operationId: string; workspacePath: string; keepBranch: boolean },
    options?: ClientCommandOptions,
  ): Promise<void>;
  inspectResolvedForProject(
    projectPath: string,
    options?: ClientCommandOptions,
  ): Promise<ResolvedManagedWorktreeCleanupPlan>;
  discardResolvedForProject(
    projectPath: string,
    options?: ClientCommandOptions,
  ): Promise<ResolvedManagedWorktreeCleanupResult>;
}

interface TerminalCommands {
  open(
    input: { target: TerminalTarget; cols: number; rows: number },
    options?: ClientCommandOptions,
  ): Promise<{ terminalId: string; shell: string }>;
  write(terminalId: string, data: string, options?: ClientCommandOptions): Promise<void>;
  resize(
    terminalId: string,
    cols: number,
    rows: number,
    options?: ClientCommandOptions,
  ): Promise<void>;
  workingDirectoryStatus(
    workingDirectory: string,
    options?: ClientCommandOptions,
  ): Promise<{ runningProgramCount: number }>;
  close(terminalId: string, options?: ClientCommandOptions): Promise<void>;
  closeWorkingDirectory(workingDirectory: string, options?: ClientCommandOptions): Promise<void>;
}

interface VsCodeCommands {
  getState(options?: ClientCommandOptions): Promise<EmbeddedEditorStateSnapshot>;
  install(options?: ClientCommandOptions): Promise<void>;
  setServerPath(
    path: string | undefined,
    options?: ClientCommandOptions,
  ): Promise<ApplicationState>;
  open(
    workingDirectory: string,
    options?: ClientCommandOptions,
  ): Promise<{ id: string; endpoint: string } | undefined>;
  release(leaseId: string, options?: ClientCommandOptions): Promise<void>;
  setTheme(theme: EditorColorTheme, options?: ClientCommandOptions): Promise<void>;
  updateBounds(
    input: {
      visible: boolean;
      x: number;
      y: number;
      width: number;
      height: number;
      projectSidebarWidth: number;
    },
    options?: ClientCommandOptions,
  ): Promise<void>;
  reveal(
    workingDirectory: string,
    location: EditorLocation,
    options?: ClientCommandOptions,
  ): Promise<EditorSelectionReveal>;
  updateSelectionHighlights(
    workingDirectory: string,
    highlights: EditorSelectionHighlights,
    options?: ClientCommandOptions,
  ): Promise<void>;
  openSourceControl(workingDirectory: string, options?: ClientCommandOptions): Promise<void>;
  performEditorAction(
    workingDirectory: string,
    action: VscodeEditorAction,
    options?: ClientCommandOptions,
  ): Promise<JsonValue>;
  updateAnnotations(
    workingDirectory: string,
    snapshot: EditorAnnotationSnapshot,
    options?: ClientCommandOptions,
  ): Promise<void>;
}

interface InterviewCommands {
  respond(
    input: {
      operationId: string;
      sessionId: string;
      interviewRequestId: string;
      value?: JsonValue;
      cancelled: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<void>;
}

import type {
  ArtifactState,
  ArtifactStateReplacement,
  ArtifactStateSince,
  ArtifactStateViewUpdate,
} from "../../contracts/artifacts/artifact-state";

interface ArtifactCommands {
  runtimeStatus(
    input: { lineageId: ArtifactLineageId },
    options?: ClientCommandOptions,
  ): Promise<ArtifactExecutionStatus>;
  runtimeStart(
    input: { lineageId: ArtifactLineageId },
    options?: ClientCommandOptions,
  ): Promise<ArtifactExecutionStatus>;
  runtimePause(
    input: { lineageId: ArtifactLineageId },
    options?: ClientCommandOptions,
  ): Promise<ArtifactExecutionStatus>;
  runtimeResume(
    input: { lineageId: ArtifactLineageId },
    options?: ClientCommandOptions,
  ): Promise<ArtifactExecutionStatus>;
  runtimeRestart(
    input: { lineageId: ArtifactLineageId },
    options?: ClientCommandOptions,
  ): Promise<ArtifactExecutionStatus>;
  setGlobal(
    input: { lineageId: ArtifactLineageId; global: boolean },
    options?: ClientCommandOptions,
  ): Promise<ArtifactLineageSummary>;
  delete(input: { lineageId: ArtifactLineageId }, options?: ClientCommandOptions): Promise<void>;
  callTool(
    input: { lineageId: ArtifactLineageId; name: string; input: JsonValue; sessionId?: string },
    options?: ClientCommandOptions,
  ): Promise<JsonValue>;
  cakeCall(
    input: { lineageId: ArtifactLineageId; command: string; input: JsonValue; sessionId?: string },
    options?: ClientCommandOptions,
  ): Promise<JsonValue>;
  /** Whether the widget's template has a newer program. Fails when that chat is not open. */
  checkTemplate(
    input: { lineageId: ArtifactLineageId; sessionId: string },
    options?: ClientCommandOptions,
  ): Promise<WidgetTemplateCheck>;
  updateFromTemplate(
    input: { lineageId: ArtifactLineageId; sessionId: string },
    options?: ClientCommandOptions,
  ): Promise<WidgetTemplateUpdate>;
  reportViewing(input: ArtifactViewingReport, options?: ClientCommandOptions): Promise<void>;
  /** For the user's next message in that chat. */
  reportWidgetError(input: WidgetErrorReport, options?: ClientCommandOptions): Promise<void>;
  /** Sends the request to the chat that it returns. */
  repairWidget(
    input: WidgetRepairInput,
    options?: ClientCommandOptions,
  ): Promise<WidgetRepairReceipt>;
  /** Answers a call to a tool of an open view in this window. */
  respondViewTool(
    input: { callId: string; result: WidgetViewToolResult },
    options?: ClientCommandOptions,
  ): Promise<void>;
  stateRead(
    input: {
      sessionId?: string;
      attachmentId?: string;
      lineageId: ArtifactLineageId;
      /** The version that the caller already has: the answer can then be the edits since. */
      knownVersion?: number;
    },
    options?: ClientCommandOptions,
  ): Promise<ArtifactStateSince>;
  stateReplace(
    input: ArtifactStateReplacement & { sessionId?: string; attachmentId?: string },
    options?: ClientCommandOptions,
  ): Promise<ArtifactState>;
  stateUpdate(
    input: ArtifactStateViewUpdate & {
      sessionId?: string;
      attachmentId?: string;
      knownVersion?: number;
    },
    options?: ClientCommandOptions,
  ): Promise<ArtifactStateSince>;
  boardEntries(
    input: { lineageId: ArtifactLineageId; after?: number; limit?: number; recent?: boolean },
    options?: ClientCommandOptions,
  ): Promise<BoardDescriptionPage>;
  boardBody(
    input: { lineageId: ArtifactLineageId; sequence: number },
    options?: ClientCommandOptions,
  ): Promise<BoardEntry>;
  boardReceipts(
    input: { lineageId: ArtifactLineageId; sequence: number },
    options?: ClientCommandOptions,
  ): Promise<BoardEntryReceipts>;
  respondToUi(
    input: {
      operationId: string;
      sessionId: string;
      uiRequestId: string;
      value?: string;
      cancelled: boolean;
    },
    options?: ClientCommandOptions,
  ): Promise<void>;
  export(sessionId: string, options?: ClientCommandOptions): Promise<string>;
  widgetPreview(
    input: { lineageId: ArtifactLineageId; revision: ArtifactRevisionNumber },
    options?: ClientCommandOptions,
  ): Promise<WidgetPreview | null>;
  projectWidgets(
    input: { projectPath?: string; sessionId?: string },
    options?: ClientCommandOptions,
  ): Promise<readonly ProjectWidget[]>;
  catalog(
    input: { search?: string; offset?: number; limit?: number; global?: boolean },
    options?: ClientCommandOptions,
  ): Promise<ArtifactLineagePage>;
  effective(
    sessionId: string,
    options?: ClientCommandOptions,
  ): Promise<ReadonlyArray<EffectiveArtifactProjection>>;
  detail(
    lineageId: ArtifactLineageId,
    options?: ClientCommandOptions,
  ): Promise<ArtifactLineageDetail>;
  history(
    input: { lineageId: ArtifactLineageId; offset?: number; limit?: number },
    options?: ClientCommandOptions,
  ): Promise<ArtifactRevisionPage>;
  readExact(
    lineageId: ArtifactLineageId,
    revision: ArtifactRevisionNumber,
    options?: ClientCommandOptions,
  ): Promise<ArtifactRevision>;
  referenceMetadata(
    reference: ArtifactStableRef,
    options?: ClientCommandOptions,
  ): Promise<ArtifactReferenceMetadata>;
  compareText(
    lineageId: ArtifactLineageId,
    fromRevision: ArtifactRevisionNumber,
    toRevision: ArtifactRevisionNumber,
    options?: ClientCommandOptions,
  ): Promise<ArtifactTextComparison>;
  restore(
    input: {
      sessionId: string;
      lineageId: ArtifactLineageId;
      sourceRevision: ArtifactRevisionNumber;
      expectedLatestRevision: number;
    },
    options?: ClientCommandOptions,
  ): Promise<ArtifactRevision>;
  link(
    input: {
      sessionId: string;
      lineageId: ArtifactLineageId;
      target: ArtifactLinkTarget;
      selection: ArtifactLink["selection"];
    },
    options?: ClientCommandOptions,
  ): Promise<ArtifactLink>;
  unlink(
    input: { sessionId: string; lineageId: ArtifactLineageId; target: ArtifactLinkTarget },
    options?: ClientCommandOptions,
  ): Promise<void>;
  setSelection(
    input: {
      sessionId: string;
      lineageId: ArtifactLineageId;
      target: ArtifactLinkTarget;
      selection: ArtifactLink["selection"];
    },
    options?: ClientCommandOptions,
  ): Promise<ArtifactLink>;
  materialize(
    sessionId: string,
    lineageId: ArtifactLineageId,
    revision: ArtifactRevisionNumber,
    options?: ClientCommandOptions,
  ): Promise<ArtifactProjectionMetadata>;
}

interface InlineWidgetCommands {
  release(token: string, options?: ClientCommandOptions): Promise<void>;
  open(browser: WidgetBrowserOutput, options?: ClientCommandOptions): Promise<CompiledInlineWidget>;
  compile(
    language: InlineWidgetLanguage,
    source: string,
    capability: InlineWidgetCapability,
    options?: ClientCommandOptions,
  ): Promise<CompiledInlineWidget>;
}

/** Files that `prepareFileLocation` found but did not send, by their token. */
interface LinkedFileCommands {
  /** Whether this window is on the computer that has the files. Only there can their apps open. */
  readonly local: boolean;
  /** Streams sound or video. */
  address(token: string): string;
  /** Opens a document in its default app. Anything that could run is shown in Finder instead. */
  open(token: string, options?: ClientCommandOptions): Promise<"app" | "finder">;
  showInFinder(token: string, options?: ClientCommandOptions): Promise<void>;
  /** Saves a copy on a device that does not have the files. */
  download(token: string, options?: ClientCommandOptions): Promise<void>;
}

/** Permanent renderer-facing Promise API grouped by semantic Cake capability. */
export interface Client {
  /** On phones a relaunch can lose the entire tab, including its presentation snapshot. */
  readonly phoneDrafts?:
    | {
        read(sessionId: string): string | null;
        write(sessionId: string, text: string): void;
      }
    | undefined;
  /** Holds messages until Cake confirms them. Absent in a window on Cake's own computer. */
  readonly outbox?: MessageOutboxStore | undefined;
  readonly linkedFiles: LinkedFileCommands;
  readonly dictation: CommandGroup<CakeIpcClientService["dictation"]>;
  readonly recordedDictation: CommandGroup<CakeIpcClientService["recordedDictation"]>;
  readonly speechOutput: SpeechOutputCommands;
  readonly voiceMode: VoiceModeCommands;
  readonly desktopHost: CommandGroup<CakeIpcClientService["desktopHost"]>;
  readonly backendConnection: CommandGroup<CakeIpcClientService["backendConnection"]>;
  readonly application: CommandGroup<CakeIpcClientService["application"]>;
  readonly windowState: CommandGroup<CakeIpcClientService["windowState"]>;
  readonly integrationPlugins: CommandGroup<CakeIpcClientService["integrationPlugins"]>;
  readonly nonChatModels: CommandGroup<CakeIpcClientService["nonChatModels"]>;
  readonly planUsage: CommandGroup<CakeIpcClientService["planUsage"]>;
  readonly tokenUsage: CommandGroup<CakeIpcClientService["tokenUsage"]>;
  readonly models: {
    readonly coordinatorList: (
      options?: ClientCommandOptions,
    ) => Promise<ReadonlyArray<ModelOption>>;
    readonly list: (
      options?: ClientCommandOptions & {
        onIntegrations?(entries: readonly IntegrationCatalogInfo[]): void;
      },
    ) => Promise<ReadonlyArray<ModelOption>>;
    readonly refresh: (options?: ClientCommandOptions) => Promise<void>;
    readonly login: (
      input: {
        readonly integration?: string;
        readonly provider: string;
        readonly authType: "api_key" | "oauth";
      },
      options?: ClientCommandOptions,
    ) => Promise<void>;
    readonly logout: (
      input: { readonly integration?: string; readonly provider: string },
      options?: ClientCommandOptions,
    ) => Promise<void>;
  };
  readonly piSettings: CommandGroup<CakeIpcClientService["piSettings"]>;
  readonly mcpSettings: CommandGroup<CakeIpcClientService["mcpSettings"]>;
  readonly widgetPackages: CommandGroup<CakeIpcClientService["widgetPackages"]>;
  readonly modelPresets: CommandGroup<CakeIpcClientService["modelPresets"]>;
  readonly sessionChats: CommandGroup<CakeIpcClientService["sessionChats"]>;
  readonly projectSessions: CommandGroup<CakeIpcClientService["projectSessions"]>;
  readonly projectWorkflow: CommandGroup<CakeIpcClientService["projectWorkflow"]>;
  readonly projectTodos: CommandGroup<CakeIpcClientService["projectTodos"]>;
  readonly scheduledMessages: CommandGroup<CakeIpcClientService["scheduledMessages"]>;
  readonly automations: CommandGroup<CakeIpcClientService["automations"]>;
  readonly cakeChats: CommandGroup<CakeIpcClientService["cakeChats"]>;
  readonly discussionSessions: CommandGroup<CakeIpcClientService["discussionSessions"]>;
  readonly subagents: CommandGroup<CakeIpcClientService["subagents"]>;
  readonly electron: ElectronCommands;
  readonly desktopSharing: CommandGroup<CakeIpcClientService["desktopSharing"]>;
  readonly settingsHelper: CommandGroup<CakeIpcClientService["settingsHelper"]>;
  readonly signedInBrowsers: CommandGroup<CakeIpcClientService["signedInBrowsers"]>;
  readonly filesystem: FilesystemCommands;
  readonly workspaces: WorkspaceCommands;
  readonly managedWorktrees: ManagedWorktreeCommands;
  readonly terminals: TerminalCommands;
  readonly browser: BrowserCommands;
  readonly vscode: VsCodeCommands;
  readonly artifacts: ArtifactCommands;
  readonly widgetUpdates: {
    events(
      input: WidgetEventSubscription,
      consume: (value: WidgetEvent) => void,
      failure: (error: unknown) => void,
    ): () => void;
    poll(
      input: WidgetPollRequest,
      consume: (value: WidgetUpdate) => void,
      failure: (error: unknown) => void,
    ): () => void;
  };
  readonly interviews: InterviewCommands;
  readonly inlineWidgets: InlineWidgetCommands;
  /** Only in a browser. The desktop app's frames read saved widget output from the app itself. */
  readonly widgetDownloads?: WidgetDownloads | undefined;
  readonly foundation: CommandGroup<CakeIpcClientService["foundation"]>;
}

export type ClientErrorKind =
  | "interrupted"
  | "transport"
  | "rejected"
  | "unexpected"
  | "unsupported";

/** Only explicitly supported, validated domain failures cross the Promise boundary. */
export type ClientDomainFailure = ProjectSessionResolutionDomainFailure;

export class ClientError extends Error {
  readonly _tag = "ClientError";
  readonly domainFailure: ClientDomainFailure | undefined;
  readonly dictationFailure: DictationError | undefined;
  /** Whose work a refused stop would have ended. */
  readonly sharedRun: SharedRun | undefined;

  constructor(
    readonly kind: ClientErrorKind,
    readonly operation: string,
    message: string,
    readonly details: string,
    options?: ErrorOptions & {
      readonly domainFailure?: ClientDomainFailure;
      readonly dictationFailure?: DictationError;
      readonly sharedRun?: SharedRun;
    },
  ) {
    super(message, options);
    this.name = "ClientError";
    this.domainFailure = options?.domainFailure;
    this.dictationFailure = options?.dictationFailure;
    this.sharedRun = options?.sharedRun;
  }
}
