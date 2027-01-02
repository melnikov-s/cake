import {
  SpeechEndAnswer,
  SpeechEndModel,
  SpeechEndQuestion,
  SpeechEndStatus,
} from "../dictation/speech-end";
import { ArtifactWindowTarget } from "../artifacts/artifact-window";
import { WidgetCaptureViewport } from "../widgets/widget-capture-viewport";
import { WidgetTheme } from "../../utils/widget-theme";
import { BrowserMenu, BrowserMenuAction } from "../browser/browser-menu";
import { BrowserPreferencesChange } from "../browser/browser-preferences";
import { ProjectIconArtwork } from "../projects/project-icon-generation";
import { CakeModelChoice, MergeQueueModelChoice } from "../model-presets/cake-model-selection";
import { EditorDiffSelection } from "../editor/editor-selection";
import { SettingsHelperCall } from "./settings-helper";
import { WidgetViewToolCall } from "../widgets/widget-view";
import { WindowControlRequest } from "./window-control";
import { Schema } from "effect";
import { CakeMenuDestination } from "../desktop/cake-menu";
import { browserCdpTimeoutSchema } from "../browser/browser-deadlines";
import { LinkedFileToken } from "../filesystem/linked-file-address";
import { PrepareFileLocation, PreparedFileLocation } from "../filesystem/file-location";
import { piSettingsSchema } from "../conversations/session-contract";
import { CleanedMessage, MessageCleanupInput } from "../conversations/message-cleanup";
import { AgentActionNotice } from "./agent-action-notice";
import { WidgetBrowserOutput } from "../widgets/widget-browser-output";
import {
  CaptureImage,
  CaptureSubmission,
  CaptureAttachmentRequest,
  CapturePreferences,
  CaptureCompletion,
  ScreenCaptureSettings,
  ScreenCaptureSnapshot,
} from "../desktop/screen-capture-data";
import {
  CakeChatOverlaySettings,
  CakeChatOverlayShownContext,
} from "../desktop/cake-chat-overlay-data";
import { artifactRecordSchema } from "../artifacts/artifact-contract";
import { ArtifactLineageId } from "../artifacts/artifact-lineage";
import { InterviewRecord } from "../interviews/interview";
import { ipcProjectionArray, ipcProjectionString } from "../serialization/projection";
import { editorLocationSchema } from "../editor/editor-location";
import { editorAnnotationSnapshotSchema } from "../editor/editor-annotation";
import { vscodeEditorActionSchema } from "../vscode/vscode-editor-action";
import { EditorSelectionHighlights, EditorSelectionReveal } from "../editor/editor-selection";
import {
  compiledInlineWidgetSchema,
  inlineWidgetCapabilitySchema,
  inlineWidgetLanguageSchema,
  inlineWidgetSourceSchema,
} from "../widgets/inline-widget-contract";
import { jsonValueSchema } from "../serialization/json-contract";
import {
  LeftToolbarChange,
  CakeChatPreferences,
  ProjectSettings,
  DictationCleanupMinimumCharacters,
} from "./application-data";
import { CakePromptOverrides } from "./cake-prompt-data";
import { ProjectSessionControlRequest } from "../project-sessions/project-session-data";
import {
  applicationStateSchema,
  attachmentSchema,
  extensionUiIntentSchema,
  fileSuggestionSchema,
  slashCommandSchema,
  utilityModelSchema,
} from "../conversations/session-contract";
import {
  WorktreeLandingOperation,
  WorktreeLandingSnapshot,
} from "../worktrees/worktree-landing-data";
import { WorktreeRecord } from "../worktrees/managed-worktree-data";

const bounded = (minimum: number, maximum: number) =>
  Schema.String.check(Schema.isMinLength(minimum), Schema.isMaxLength(maximum));
const stringMax = (maximum: number) => Schema.String.check(Schema.isMaxLength(maximum));
const uuid = Schema.String.check(Schema.isUUID());
const int = Schema.Int;
const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const coordinate = Schema.Int.check(Schema.isBetween({ minimum: -1_000_000, maximum: 1_000_000 }));
const requestBase = { requestId: uuid };
const accepted = Schema.Struct({ requestId: uuid });
const browserStateFields = {
  sessionId: bounded(1, 256),
  url: stringMax(16_384),
  title: ipcProjectionString(2_048),
  loading: Schema.Boolean,
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
  inspecting: Schema.Boolean,
};
/** An explicit VS Code selection the user handed to a Cake action; positions are zero-based. */
const embeddedEditorExplicitSelectionFields = {
  workspacePath: stringMax(4_096),
  path: ipcProjectionString(8_192),
  startLine: nonNegativeInt,
  startColumn: nonNegativeInt,
  endLine: nonNegativeInt,
  endColumn: nonNegativeInt,
  selectedText: ipcProjectionString(48_000),
  contextBefore: ipcProjectionString(8_000),
  contextAfter: ipcProjectionString(8_000),
};

const cakeEventSchemas = {
  "screen-capture-requested": Schema.Struct({
    type: Schema.Literal("screen-capture-requested"),
    talkAndDraw: CapturePreferences.fields.talkAndDraw,
  }),
  "screen-capture-attachment-requested": Schema.Struct({
    type: Schema.Literal("screen-capture-attachment-requested"),
    ...CaptureAttachmentRequest.fields,
  }),
  "voice-stop-requested": Schema.Struct({
    type: Schema.Literal("voice-stop-requested"),
    cause: Schema.Literals(["screen-locked", "sleep", "window-hidden"]),
  }),
  "cake-chat-overlay-requested": Schema.Struct({
    type: Schema.Literal("cake-chat-overlay-requested"),
  }),
  "cake-chat-overlay-shown": Schema.Struct({
    type: Schema.Literal("cake-chat-overlay-shown"),
    ...CakeChatOverlayShownContext.fields,
  }),
  "cake-link-open-requested": Schema.Struct({
    type: Schema.Literal("cake-link-open-requested"),
    link: bounded(1, 4_096),
  }),
  "cake-menu-requested": Schema.Struct({
    type: Schema.Literal("cake-menu-requested"),
    destination: CakeMenuDestination,
  }),
  "renderer-events-ready": Schema.Struct({
    type: Schema.Literal("renderer-events-ready"),
    channel: Schema.Literals(["application", "artifacts", "terminals", "vscode", "surfaces"]),
  }),
  "window-state-flush-requested": Schema.Struct({
    type: Schema.Literal("window-state-flush-requested"),
    requestId: Schema.String,
    /** The user closes this window; false when Cake quits. */
    closing: Schema.Boolean,
  }),
  "fullscreen-surface-close-requested": Schema.Struct({
    type: Schema.Literal("fullscreen-surface-close-requested"),
    surfaceId: uuid,
  }),
  "changelog-snapshot": Schema.Struct({
    type: Schema.Literal("changelog-snapshot"),
    requestId: uuid,
    workspacePath: stringMax(4_096),
    sessionId: stringMax(256),
    markdown: ipcProjectionString(1_000_000),
  }),
  "artifact-updated": Schema.Struct({
    type: Schema.Literal("artifact-updated"),
    record: artifactRecordSchema,
  }),
  "message-board-invalidated": Schema.Struct({
    type: Schema.Literal("message-board-invalidated"),
    lineageId: ArtifactLineageId,
  }),
  "artifact-state-invalidated": Schema.Struct({
    type: Schema.Literal("artifact-state-invalidated"),
    lineageId: ArtifactLineageId,
  }),
  "widget-templates-invalidated": Schema.Struct({
    type: Schema.Literal("widget-templates-invalidated"),
  }),
  "artifact-execution-invalidated": Schema.Struct({
    type: Schema.Literal("artifact-execution-invalidated"),
    lineageId: ArtifactLineageId,
  }),
  "artifact-catalog-invalidated": Schema.Struct({
    type: Schema.Literal("artifact-catalog-invalidated"),
    lineageId: stringMax(256),
  }),
  "interview-requested": Schema.Struct({
    type: Schema.Literal("interview-requested"),
    requestId: uuid,
    interviewRequestId: uuid,
    record: InterviewRecord,
  }),
  "interview-closed": Schema.Struct({
    type: Schema.Literal("interview-closed"),
    sessionId: stringMax(256),
    interviewId: InterviewRecord.fields.id,
    interviewRequestId: uuid,
  }),
  "ui-request": Schema.Struct({
    type: Schema.Literal("ui-request"),
    requestId: uuid,
    uiRequestId: uuid,
    sessionId: stringMax(256),
    kind: Schema.Literals(["confirm", "text", "secret", "select", "manual_code", "editor"]),
    title: ipcProjectionString(512),
    message: ipcProjectionString(4_096),
    placeholder: Schema.optional(ipcProjectionString(512)),
    initialValue: Schema.optional(ipcProjectionString(262_144)),
    multiline: Schema.optional(Schema.Boolean),
    options: Schema.optional(
      ipcProjectionArray(
        Schema.Struct({ id: ipcProjectionString(256), label: ipcProjectionString(512) }),
        100,
      ),
    ),
  }),
  "ui-request-settled": Schema.Struct({
    type: Schema.Literal("ui-request-settled"),
    uiRequestId: uuid,
    sessionId: stringMax(256),
  }),
  complete: Schema.Struct({ type: Schema.Literal("complete"), requestId: uuid }),
  fatal: Schema.Struct({
    type: Schema.Literal("fatal"),
    requestId: Schema.optional(uuid),
    message: ipcProjectionString(2_048),
    details: Schema.optional(ipcProjectionString(16_384)),
  }),
  notification: Schema.Struct({
    type: Schema.Literal("notification"),
    tone: Schema.Literals(["info", "warning", "error"]),
    title: ipcProjectionString(256),
    message: ipcProjectionString(2_048),
    /** Set for excessive resource use, which can be investigated from the notice. */
    resourceIncidentId: Schema.optionalKey(bounded(1, 64)),
  }),
  "auto-merge-landed": Schema.Struct({
    type: Schema.Literal("auto-merge-landed"),
    operationId: bounded(1, 256),
    sessionId: bounded(1, 256),
    title: ipcProjectionString(500),
  }),
  "provider-auth-notice": Schema.Struct({
    type: Schema.Literal("provider-auth-notice"),
    integration: Schema.optionalKey(Schema.String),
    provider: bounded(1, 256),
    sessionId: Schema.optionalKey(bounded(1, 256)),
    notice: Schema.Union([
      Schema.Struct({
        type: Schema.Literals(["info", "progress"]),
        message: stringMax(8_192),
      }),
      Schema.Struct({
        type: Schema.Literal("auth_url"),
        url: bounded(1, 16_384),
        instructions: Schema.optionalKey(stringMax(8_192)),
      }),
      Schema.Struct({
        type: Schema.Literal("device_code"),
        verificationUri: bounded(1, 16_384),
        userCode: bounded(1, 1_024),
      }),
    ]),
  }),
  "extension-ui-intent": Schema.Struct({
    type: Schema.Literal("extension-ui-intent"),
    sessionId: stringMax(256),
    intent: extensionUiIntentSchema,
  }),
  "integration-plugins-changed": Schema.Struct({
    type: Schema.Literal("integration-plugins-changed"),
    /** Nothing that can run changed, so model directories are still current. */
    iconsOnly: Schema.optionalKey(Schema.Literal(true)),
  }),
  /** The backend's model directory changed; every window re-reads its copy. */
  "models-catalog-changed": Schema.Struct({
    type: Schema.Literal("models-catalog-changed"),
  }),
  "pi-settings-changed": Schema.Struct({
    type: Schema.Literal("pi-settings-changed"),
    settings: piSettingsSchema,
  }),
  "agent-action-notice": AgentActionNotice.pipe(
    Schema.fieldsAssign({ type: Schema.Literal("agent-action-notice") }),
  ),
  "window-control-requested": WindowControlRequest.pipe(
    Schema.fieldsAssign({ type: Schema.Literal("window-control-requested") }),
  ),
  "settings-helper-call-requested": Schema.Struct({
    type: Schema.Literal("settings-helper-call-requested"),
    callId: uuid,
    askId: bounded(1, 64),
    call: SettingsHelperCall,
  }),
  "widget-view-tool-requested": WidgetViewToolCall.pipe(
    Schema.fieldsAssign({ type: Schema.Literal("widget-view-tool-requested") }),
  ),
  "project-session-control-requested": ProjectSessionControlRequest.pipe(
    Schema.fieldsAssign({ type: Schema.Literal("project-session-control-requested") }),
  ),
  "widget-capture-requested": Schema.Struct({
    type: Schema.Literal("widget-capture-requested"),
    requestId: uuid,
    sessionId: stringMax(256),
    widget: Schema.Struct({ token: stringMax(64), url: stringMax(512) }),
    initialState: Schema.optional(jsonValueSchema),
    viewport: Schema.optionalKey(WidgetCaptureViewport),
  }),
  "terminal-data": Schema.Struct({
    type: Schema.Literal("terminal-data"),
    terminalId: uuid,
    data: ipcProjectionString(262_144),
  }),
  "terminal-exited": Schema.Struct({
    type: Schema.Literal("terminal-exited"),
    terminalId: uuid,
    exitCode: int,
  }),
  "terminal-toggle-requested": Schema.Struct({ type: Schema.Literal("terminal-toggle-requested") }),
  "application-hotkey-input": Schema.Struct({
    type: Schema.Literal("application-hotkey-input"),
    key: stringMax(64),
    code: stringMax(64),
    metaKey: Schema.Boolean,
    ctrlKey: Schema.Boolean,
    altKey: Schema.Boolean,
    shiftKey: Schema.Boolean,
    repeat: Schema.Boolean,
    isComposing: Schema.Boolean,
    modifierTap: Schema.optionalKey(Schema.Literals(["AltLeft", "AltRight"])),
  }),
  "embedded-editor-toggle-mode-requested": Schema.Struct({
    type: Schema.Literal("embedded-editor-toggle-mode-requested"),
  }),
  "embedded-editor-selection": Schema.Struct({
    type: Schema.Literal("embedded-editor-selection"),
    workspacePath: stringMax(4_096),
    path: ipcProjectionString(8_192),
    startLine: nonNegativeInt,
    endLine: nonNegativeInt,
    diff: Schema.optionalKey(EditorDiffSelection),
  }),
  "embedded-editor-back-to-agent": Schema.Struct({
    type: Schema.Literal("embedded-editor-back-to-agent"),
    workspacePath: stringMax(4_096),
  }),
  "embedded-editor-annotation-opened": Schema.Struct({
    type: Schema.Literal("embedded-editor-annotation-opened"),
    workspacePath: stringMax(4_096),
    sessionId: bounded(1, 256),
    threadId: bounded(1, 256),
  }),
  "embedded-editor-toggle-chat": Schema.Struct({
    type: Schema.Literal("embedded-editor-toggle-chat"),
    workspacePath: stringMax(4_096),
  }),
  "embedded-editor-navigation-reveal": Schema.Struct({
    type: Schema.Literal("embedded-editor-navigation-reveal"),
    workspacePath: stringMax(4_096),
    revealed: Schema.Boolean,
  }),
  "embedded-editor-toggle-sidebar": Schema.Struct({
    type: Schema.Literal("embedded-editor-toggle-sidebar"),
    workspacePath: stringMax(4_096),
  }),
  "embedded-editor-selection-cleared": Schema.Struct({
    type: Schema.Literal("embedded-editor-selection-cleared"),
    workspacePath: stringMax(4_096),
  }),
  "embedded-editor-annotation-requested": Schema.Struct({
    type: Schema.Literal("embedded-editor-annotation-requested"),
    ...embeddedEditorExplicitSelectionFields,
    comment: Schema.optionalKey(ipcProjectionString(16_000)),
  }),
  "embedded-editor-side-chat-requested": Schema.Struct({
    type: Schema.Literal("embedded-editor-side-chat-requested"),
    ...embeddedEditorExplicitSelectionFields,
  }),
  "browser-native-requested": Schema.Struct({
    timeoutMs: Schema.optionalKey(browserCdpTimeoutSchema),
    type: Schema.Literal("browser-native-requested"),
    requestId: uuid,
    sessionId: bounded(1, 256),
    operation: Schema.Literals(["enter", "cdp", "events"]),
    workspacePath: stringMax(4_096),
    startupUrl: Schema.optionalKey(stringMax(16_384)),
    method: Schema.optionalKey(bounded(1, 256)),
    params: Schema.optionalKey(jsonValueSchema),
    methods: Schema.optionalKey(Schema.Array(bounded(1, 256)).check(Schema.isMaxLength(100))),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
    clear: Schema.optionalKey(Schema.Boolean),
  }),
  "browser-entered": Schema.Struct({
    type: Schema.Literal("browser-entered"),
    sessionId: bounded(1, 256),
    workspacePath: stringMax(4_096),
  }),
  "browser-state-changed": Schema.Struct({
    type: Schema.Literal("browser-state-changed"),
    ...browserStateFields,
  }),
  "browser-element-selected": Schema.Struct({
    type: Schema.Literal("browser-element-selected"),
    sessionId: bounded(1, 256),
    url: stringMax(16_384),
    tagName: bounded(1, 256),
    selector: ipcProjectionString(4_096),
    outerHTML: ipcProjectionString(48_000),
    text: ipcProjectionString(8_000),
  }),
} as const;

export const applicationEventSchema = Schema.Union([
  cakeEventSchemas["auto-merge-landed"],
  cakeEventSchemas["window-control-requested"],
  cakeEventSchemas["settings-helper-call-requested"],
  cakeEventSchemas["agent-action-notice"],
  cakeEventSchemas["pi-settings-changed"],
  cakeEventSchemas["integration-plugins-changed"],
  cakeEventSchemas["models-catalog-changed"],
  cakeEventSchemas["interview-requested"],
  cakeEventSchemas["interview-closed"],
  cakeEventSchemas["screen-capture-requested"],
  cakeEventSchemas["voice-stop-requested"],
  cakeEventSchemas["cake-link-open-requested"],
  cakeEventSchemas["cake-menu-requested"],
  cakeEventSchemas["cake-chat-overlay-requested"],
  cakeEventSchemas["cake-chat-overlay-shown"],
  cakeEventSchemas["renderer-events-ready"],
  cakeEventSchemas["changelog-snapshot"],
  cakeEventSchemas.complete,
  cakeEventSchemas.fatal,
  cakeEventSchemas.notification,
  cakeEventSchemas["provider-auth-notice"],
  cakeEventSchemas["extension-ui-intent"],
  cakeEventSchemas["project-session-control-requested"],
  cakeEventSchemas["widget-capture-requested"],
  cakeEventSchemas["application-hotkey-input"],
  cakeEventSchemas["browser-native-requested"],
  cakeEventSchemas["browser-entered"],
  cakeEventSchemas["browser-state-changed"],
  cakeEventSchemas["browser-element-selected"],
]);

export const artifactEventSchema = Schema.Union([
  cakeEventSchemas["artifact-state-invalidated"],
  cakeEventSchemas["artifact-execution-invalidated"],
  cakeEventSchemas["widget-templates-invalidated"],
  cakeEventSchemas["renderer-events-ready"],
  cakeEventSchemas["message-board-invalidated"],
  cakeEventSchemas["widget-view-tool-requested"],
  cakeEventSchemas["artifact-updated"],
  cakeEventSchemas["artifact-catalog-invalidated"],
  cakeEventSchemas["ui-request"],
  cakeEventSchemas["ui-request-settled"],
]);

export const terminalEventSchema = Schema.Union([
  cakeEventSchemas["renderer-events-ready"],
  cakeEventSchemas["terminal-data"],
  cakeEventSchemas["terminal-exited"],
  cakeEventSchemas["terminal-toggle-requested"],
]);

export const embeddedEditorEventSchema = Schema.Union([
  cakeEventSchemas["embedded-editor-navigation-reveal"],
  cakeEventSchemas["renderer-events-ready"],
  cakeEventSchemas["embedded-editor-toggle-mode-requested"],
  cakeEventSchemas["embedded-editor-selection"],
  cakeEventSchemas["embedded-editor-back-to-agent"],
  cakeEventSchemas["embedded-editor-annotation-opened"],
  cakeEventSchemas["embedded-editor-toggle-chat"],
  cakeEventSchemas["embedded-editor-toggle-sidebar"],
  cakeEventSchemas["embedded-editor-selection-cleared"],
  cakeEventSchemas["embedded-editor-annotation-requested"],
  cakeEventSchemas["embedded-editor-side-chat-requested"],
]);

export const surfaceEventSchema = Schema.Union([
  cakeEventSchemas["renderer-events-ready"],
  cakeEventSchemas["screen-capture-attachment-requested"],
  cakeEventSchemas["window-state-flush-requested"],
  cakeEventSchemas["fullscreen-surface-close-requested"],
]);

export const cakeEventSchema = Schema.Union([
  cakeEventSchemas["screen-capture-attachment-requested"],
  cakeEventSchemas["embedded-editor-navigation-reveal"],
  cakeEventSchemas["window-control-requested"],
  cakeEventSchemas["settings-helper-call-requested"],
  cakeEventSchemas["widget-view-tool-requested"],
  cakeEventSchemas["window-state-flush-requested"],
  cakeEventSchemas["agent-action-notice"],
  cakeEventSchemas["pi-settings-changed"],
  cakeEventSchemas["integration-plugins-changed"],
  cakeEventSchemas["models-catalog-changed"],
  cakeEventSchemas["artifact-state-invalidated"],
  cakeEventSchemas["artifact-execution-invalidated"],
  cakeEventSchemas["screen-capture-requested"],
  cakeEventSchemas["voice-stop-requested"],
  cakeEventSchemas["cake-link-open-requested"],
  cakeEventSchemas["cake-menu-requested"],
  cakeEventSchemas["cake-chat-overlay-requested"],
  cakeEventSchemas["cake-chat-overlay-shown"],
  cakeEventSchemas["renderer-events-ready"],
  cakeEventSchemas["fullscreen-surface-close-requested"],
  cakeEventSchemas["changelog-snapshot"],
  cakeEventSchemas["widget-templates-invalidated"],
  cakeEventSchemas["message-board-invalidated"],
  cakeEventSchemas["artifact-updated"],
  cakeEventSchemas["artifact-catalog-invalidated"],
  cakeEventSchemas["interview-requested"],
  cakeEventSchemas["interview-closed"],
  cakeEventSchemas["ui-request"],
  cakeEventSchemas["ui-request-settled"],
  cakeEventSchemas["complete"],
  cakeEventSchemas["fatal"],
  cakeEventSchemas["notification"],
  cakeEventSchemas["auto-merge-landed"],
  cakeEventSchemas["provider-auth-notice"],
  cakeEventSchemas["extension-ui-intent"],
  cakeEventSchemas["project-session-control-requested"],
  cakeEventSchemas["widget-capture-requested"],
  cakeEventSchemas["terminal-data"],
  cakeEventSchemas["terminal-exited"],
  cakeEventSchemas["terminal-toggle-requested"],
  cakeEventSchemas["application-hotkey-input"],
  cakeEventSchemas["embedded-editor-toggle-mode-requested"],
  cakeEventSchemas["embedded-editor-selection"],
  cakeEventSchemas["embedded-editor-back-to-agent"],
  cakeEventSchemas["embedded-editor-annotation-opened"],
  cakeEventSchemas["embedded-editor-toggle-chat"],
  cakeEventSchemas["embedded-editor-toggle-sidebar"],
  cakeEventSchemas["embedded-editor-selection-cleared"],
  cakeEventSchemas["embedded-editor-annotation-requested"],
  cakeEventSchemas["embedded-editor-side-chat-requested"],
  cakeEventSchemas["browser-native-requested"],
  cakeEventSchemas["browser-entered"],
  cakeEventSchemas["browser-state-changed"],
  cakeEventSchemas["browser-element-selected"],
]);

const terminalTarget = Schema.Struct({
  workingDirectory: bounded(1, 4_096),
});

export const cakeRpcPayloadSchemas = {
  "configure-screen-capture": ScreenCaptureSettings,
  "configure-cake-chat-overlay": CakeChatOverlaySettings,
  "show-cake-chat-overlay": Schema.Struct({ sessionId: Schema.String }),
  "hide-cake-chat-overlay": Schema.Struct({}),
  "resize-cake-chat-overlay": Schema.Struct({ height: int }),
  "show-main-window": Schema.Struct({ link: Schema.optionalKey(bounded(1, 4_096)) }),
  "open-artifact-window": ArtifactWindowTarget,
  "start-screen-capture": CapturePreferences,
  "screen-capture-state": Schema.Struct({}),
  "copy-screen-capture": Schema.Struct({ image: CaptureImage, annotationText: Schema.String }),
  "copy-image": Schema.Struct({ dataUrl: bounded(1, 48_000_000) }),
  "finish-screen-capture": Schema.Struct({
    ...CaptureCompletion.fields,
    capture: Schema.optionalKey(CaptureSubmission),
  }),
  "respond-screen-capture-attachment": Schema.Struct({
    ...requestBase,
    error: Schema.optionalKey(Schema.String),
  }),
  "choose-project": Schema.Struct({}),
  "open-external-url": Schema.Struct({
    url: stringMax(8_192),
  }),
  "open-linked-file": Schema.Struct({
    token: LinkedFileToken,
    /** `download` is for a desktop that shows another computer's Cake, the others are not. */
    action: Schema.Literals(["open", "show-in-finder", "download"]),
  }),
  "show-notification": Schema.Struct({
    title: bounded(1, 256),
    body: bounded(1, 2_000),
    level: Schema.Literals(["info", "success", "warning", "error"]),
    id: Schema.optionalKey(bounded(1, 512)),
    groupId: Schema.optionalKey(bounded(1, 512)),
  }),
  "show-transcript-selection-context-menu": Schema.Struct({
    canChat: Schema.Boolean,
    canAnnotate: Schema.Boolean,
  }),
  "set-fullscreen-surface-open": Schema.Struct({
    ...requestBase,
    surfaceId: uuid,
    open: Schema.Boolean,
  }),
  "show-composer-context-menu": Schema.Struct({
    selection: bounded(0, 32_000),
    canInsertModel: Schema.Boolean,
    canInsertSession: Schema.Boolean,
    canMoveDraft: Schema.Boolean,
    x: coordinate,
    y: coordinate,
  }),
  "post-process-dictation": Schema.Struct({
    text: bounded(0, 32_000),
  }),
  "post-process-prompt": MessageCleanupInput,
  "set-post-process-prompts-on-send": Schema.Struct({ enabled: Schema.Boolean }),
  "set-keep-awake-while-agents-work": Schema.Struct({ enabled: Schema.Boolean }),
  "set-resource-alerts": Schema.Struct({ enabled: Schema.Boolean }),
  "generate-session-title": Schema.Struct({
    firstUserMessage: bounded(1, 262_144),
  }),
  "show-session-context-menu": Schema.Struct({
    sessionId: bounded(1, 256),
    x: coordinate,
    y: coordinate,
    resolved: Schema.Boolean,
    unread: Schema.optional(Schema.Boolean),
    familyChild: Schema.optional(Schema.Boolean),
    delegated: Schema.optionalKey(Schema.Boolean),
    permanent: Schema.optional(Schema.Boolean),
    canReview: Schema.optionalKey(Schema.Boolean),
    /** Whether it skips the merge queue. Absent if the user cannot choose that now. */
    fastTrack: Schema.optionalKey(Schema.Boolean),
    historical: Schema.optionalKey(Schema.Boolean),
    recent: Schema.optionalKey(Schema.Boolean),
  }),
  "show-project-context-menu": Schema.Struct({
    path: bounded(1, 4_096),
    x: coordinate,
    y: coordinate,
    resolvedWorktreeCount: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 500 })),
    sessionSort: Schema.Literals(["date", "label"]),
    canAttachSession: Schema.optionalKey(Schema.Boolean),
    recent: Schema.optionalKey(Schema.Boolean),
  }),
  "show-browser-menu": Schema.Struct({
    menu: BrowserMenu,
    projectName: Schema.optionalKey(bounded(1, 512)),
    x: coordinate,
    y: coordinate,
  }),
  "open-terminal": Schema.Struct({
    ...requestBase,
    target: terminalTarget,
    cols: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 1_000 })),
    rows: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 })),
  }),
  "write-terminal": Schema.Struct({
    ...requestBase,
    terminalId: uuid,
    data: stringMax(262_144),
  }),
  "resize-terminal": Schema.Struct({
    ...requestBase,
    terminalId: uuid,
    cols: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 1_000 })),
    rows: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 })),
  }),
  "get-terminal-status": Schema.Struct({
    ...requestBase,
    workingDirectory: bounded(1, 4_096),
  }),
  "close-terminal": Schema.Struct({
    ...requestBase,
    terminalId: uuid,
  }),
  "close-working-directory-terminals": Schema.Struct({
    ...requestBase,
    workingDirectory: bounded(1, 4_096),
  }),
  "set-vscode-server-path": Schema.Struct({
    path: Schema.optional(stringMax(4_096)),
  }),
  "get-embedded-editor-state": Schema.Struct({}),
  "install-embedded-editor": Schema.Struct({
    ...requestBase,
  }),
  "reveal-in-embedded-editor": Schema.Struct({
    ...requestBase,
    workspacePath: stringMax(4_096),
    location: editorLocationSchema,
  }),
  "open-embedded-editor-source-control": Schema.Struct({
    ...requestBase,
    workspacePath: stringMax(4_096),
  }),
  "perform-embedded-editor-action": Schema.Struct({
    ...requestBase,
    workspacePath: stringMax(4_096),
    action: vscodeEditorActionSchema,
  }),
  "update-embedded-editor-selection-highlights": Schema.Struct({
    ...requestBase,
    workspacePath: stringMax(4_096),
    highlights: EditorSelectionHighlights,
  }),
  "update-embedded-editor-annotations": Schema.Struct({
    ...requestBase,
    workspacePath: stringMax(4_096),
    snapshot: editorAnnotationSnapshotSchema,
  }),
  "open-browser": Schema.Struct({
    ...requestBase,
    sessionId: bounded(1, 256),
    url: Schema.optionalKey(stringMax(16_384)),
    startupUrl: Schema.optionalKey(stringMax(16_384)),
  }),
  "close-browser-page": Schema.Struct({ sessionId: bounded(1, 256) }),
  "get-browser-state": Schema.Struct({ sessionId: bounded(1, 256) }),
  "update-browser-bounds": Schema.Struct({
    ...requestBase,
    sessionId: bounded(1, 256),
    visible: Schema.Boolean,
    x: Schema.Number,
    y: Schema.Number,
    width: Schema.Number.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(100_000),
    ),
    height: Schema.Number.check(
      Schema.isGreaterThanOrEqualTo(0),
      Schema.isLessThanOrEqualTo(100_000),
    ),
  }),
  "navigate-browser": Schema.Struct({
    ...requestBase,
    sessionId: bounded(1, 256),
    url: bounded(1, 16_384),
  }),
  "browser-action": Schema.Struct({
    ...requestBase,
    sessionId: bounded(1, 256),
    action: Schema.Literals(["back", "forward", "reload", "stop"]),
  }),
  "inspect-browser-element": Schema.Struct({
    ...requestBase,
    sessionId: bounded(1, 256),
  }),
  "native-browser-enter": Schema.Struct({
    sessionId: bounded(1, 256),
    workspacePath: stringMax(4_096),
    startupUrl: Schema.optionalKey(stringMax(16_384)),
  }),
  "native-browser-cdp": Schema.Struct({
    timeoutMs: Schema.optionalKey(browserCdpTimeoutSchema),
    sessionId: bounded(1, 256),
    method: bounded(1, 256),
    params: jsonValueSchema,
  }),
  "native-browser-events": Schema.Struct({
    sessionId: bounded(1, 256),
    methods: Schema.Array(bounded(1, 256)).check(Schema.isMaxLength(100)),
    limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
    clear: Schema.Boolean,
  }),
  "acquire-browser-preview": Schema.Struct({
    sessionId: bounded(1, 256),
    port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 9999 })),
  }),
  "respond-browser-native": Schema.Struct({
    requestId: uuid,
    sessionId: bounded(1, 256),
    result: Schema.Union([
      Schema.Struct({ status: Schema.Literal("completed"), value: jsonValueSchema }),
      Schema.Struct({ status: Schema.Literal("mode-required") }),
      Schema.Struct({ status: Schema.Literal("failed"), message: stringMax(2_000) }),
    ]),
  }),
  "choose-attachments": Schema.Struct({}),
  "read-selected-file": Schema.Struct({ path: bounded(1, 4_096), offset: nonNegativeInt }),
  "upload-open": Schema.Struct({
    kind: Schema.Literals(["file", "image"]),
    name: bounded(1, 512),
    mimeType: Schema.optionalKey(stringMax(128)),
    size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 15_000_000 })),
  }),
  "upload-chunk": Schema.Struct({ id: uuid, offset: nonNegativeInt, data: bounded(1, 262_144) }),
  "upload-finish": Schema.Struct({ id: uuid }),
  "upload-discard": Schema.Struct({ id: uuid }),
  "suggest-files": Schema.Struct({
    workspacePath: stringMax(4_096),
    prefix: stringMax(4_096),
  }),
  "prepare-file-location": PrepareFileLocation,
  "read-workspace-file": Schema.Struct({
    workspacePath: stringMax(4_096),
    path: bounded(1, 8_192),
  }),
  "read-workspace-image": Schema.Struct({
    /** The author's working directory: a Project Session's checkout or worktree. */
    workspacePath: Schema.optionalKey(stringMax(4_096)),
    /** Fallback base, such as the project root behind a worktree. */
    projectPath: Schema.optionalKey(stringMax(4_096)),
    /** The authoring conversation; a Cake Chat's scratch directory is tried first. */
    sessionId: Schema.optionalKey(stringMax(256)),
    path: bounded(1, 8_192),
  }),
  "open-widget-browser": Schema.Struct({ browser: WidgetBrowserOutput }),
  "compile-inline-widget": Schema.Struct({
    language: inlineWidgetLanguageSchema,
    capability: inlineWidgetCapabilitySchema,
    source: inlineWidgetSourceSchema,
  }),
  "capture-native-widget": Schema.Struct({
    sessionId: stringMax(256),
    widget: Schema.Struct({ token: stringMax(64), url: stringMax(512) }),
    initialState: Schema.optional(jsonValueSchema),
    viewport: Schema.optionalKey(WidgetCaptureViewport),
    theme: WidgetTheme,
  }),
  "respond-widget-capture": Schema.Struct({
    requestId: uuid,
    sessionId: stringMax(256),
    result: Schema.Union([
      Schema.Struct({
        ok: Schema.Literal(true),
        pngBase64: stringMax(11_000_000),
        diagnostics: Schema.Array(stringMax(2_000)).check(Schema.isMaxLength(100)),
      }),
      Schema.Struct({
        ok: Schema.Literal(false),
        kind: Schema.Literals(["widget", "cancelled", "infrastructure"]),
        message: stringMax(2_000),
      }),
    ]),
  }),
  "set-utility-model": Schema.Struct({
    model: Schema.optional(utilityModelSchema),
  }),
  "set-memory-recall-model": Schema.Struct({
    model: Schema.optional(utilityModelSchema),
  }),
  "set-merge-queue-model": Schema.Struct({ choice: MergeQueueModelChoice }),
  "set-speech-end-model": Schema.Struct({ model: Schema.optional(SpeechEndModel) }),
  "judge-speech-end": SpeechEndQuestion,
  "speech-end-status": Schema.Struct({}),
  "set-dictation-cleanup-minimum-characters": Schema.Struct({
    minimumCharacters: DictationCleanupMinimumCharacters,
  }),
  "set-left-toolbar-preferences": LeftToolbarChange,
  "change-browser-preferences": Schema.Struct({ change: BrowserPreferencesChange }),
  "set-cake-chat-preferences": Schema.Struct({
    preferences: CakeChatPreferences,
  }),
  "set-cake-prompts": Schema.Struct({
    prompts: CakePromptOverrides,
  }),
  "set-session-instructions": Schema.Struct({
    scope: Schema.Literals(["user", "delegated"]),
    instructions: stringMax(16_384),
  }),
  "set-global-custom-instructions": Schema.Struct({
    instructions: stringMax(16_384),
  }),
  "load-staged-slash-commands": Schema.Struct({
    path: stringMax(4_096),
    integration: Schema.optionalKey(bounded(1, 256)),
  }),
  "register-project": Schema.Struct({
    path: stringMax(4_096),
    name: bounded(1, 512),
    settings: Schema.optionalKey(ProjectSettings),
  }),
  "generate-project-icon": Schema.Struct({
    name: bounded(1, 512),
    model: CakeModelChoice,
  }),
  "rename-project": Schema.Struct({
    path: stringMax(4_096),
    name: bounded(1, 512),
  }),
  "set-project-settings": Schema.Struct({
    path: bounded(1, 4_096),
    settings: ProjectSettings,
    name: Schema.optionalKey(bounded(1, 512)),
  }),
  "remove-project": Schema.Struct({
    path: stringMax(4_096),
    deleteSessions: Schema.Boolean,
    requestedBy: Schema.Literals(["user", "agent"]),
  }),
  "delete-session": Schema.Struct({
    sessionId: bounded(1, 256),
  }),
  "set-session-unread": Schema.Struct({
    sessionId: bounded(1, 256),
    unread: Schema.Boolean,
  }),
  "restart-pi": Schema.Struct({ path: stringMax(4_096) }),
  "create-worktree": Schema.Struct({
    ...requestBase,
    path: stringMax(4_096),
    baseWorktreePath: Schema.optional(bounded(1, 4_096)),
    worktreeName: Schema.optional(
      Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/)),
    ),
    firstUserMessage: Schema.optional(bounded(1, 262_144)),
    backgroundSetup: Schema.optional(Schema.Boolean),
  }),
  "get-worktree-landing": Schema.Struct({
    workspacePath: stringMax(4_096),
    sessionId: bounded(1, 256),
  }),
  "start-worktree-landing": Schema.Struct({
    ...requestBase,
    confirmAgentPrompts: Schema.optionalKey(Schema.Boolean),
    workspacePath: stringMax(4_096),
    sessionId: bounded(1, 256),
    strategy: Schema.Literals(["preserve", "squash"]),
    allowDirtyTarget: Schema.Boolean,
    commitBeforeLanding: Schema.Boolean,
    resolveAfterLanding: Schema.Boolean,
  }),
  "retry-worktree-landing": Schema.Struct({
    ...requestBase,
    confirmAgentPrompts: Schema.optionalKey(Schema.Boolean),
    workspacePath: stringMax(4_096),
    sessionId: bounded(1, 256),
  }),
  "cancel-worktree-landing": Schema.Struct({
    ...requestBase,
    operationId: bounded(1, 256),
    workspacePath: stringMax(4_096),
    intent: Schema.Literals(["cancel", "acknowledge"]),
  }),
  "start-worktree-rebase": Schema.Struct({
    ...requestBase,
    confirmAgentPrompts: Schema.optionalKey(Schema.Boolean),
    workspacePath: stringMax(4_096),
    sessionId: bounded(1, 256),
  }),
  "discard-worktree": Schema.Struct({
    ...requestBase,
    workspacePath: stringMax(4_096),
    keepBranch: Schema.Boolean,
  }),
  "inspect-workspace": Schema.Struct({
    ...requestBase,
    path: stringMax(4_096),
  }),
  "export-artifacts": Schema.Struct({
    sessionId: stringMax(256),
  }),
  "respond-ui": Schema.Struct({
    ...requestBase,
    uiRequestId: uuid,
    value: Schema.optional(stringMax(262_144)),
    cancelled: Schema.Boolean,
    sessionId: stringMax(256),
  }),
} as const;

const cakeRpcResultSchemas = {
  "project-chosen": Schema.Struct({
    path: Schema.optional(stringMax(4_096)),
  }),
  "external-url-opened": Schema.Struct({}),
  "notification-shown": Schema.Struct({}),
  "transcript-selection-context-menu-closed": Schema.Struct({
    action: Schema.optional(Schema.Literals(["chat-about-selection", "add-annotation"])),
  }),
  "composer-context-menu-closed": Schema.Struct({
    action: Schema.optional(Schema.Literals(["insert-model", "insert-session", "move-draft"])),
  }),
  "session-title-generated": Schema.Struct({
    title: Schema.optional(bounded(1, 80)),
  }),
  "session-context-menu-closed": Schema.Struct({
    action: Schema.optional(
      Schema.Literals([
        "rename",
        "mark-read",
        "mark-unread",
        "resolve",
        "unresolve",
        "delete",
        "move-to-user",
        "move-to-delegated",
        "review-branch",
        "fast-track",
        "remove-from-recents",
      ]),
    ),
  }),
  "project-context-menu-closed": Schema.Struct({
    action: Schema.optional(
      Schema.Literals([
        "new-automation",
        "attach-session",
        "settings",
        "sort-by-date",
        "sort-by-label",
        "remove-project",
        "delete-resolved-worktrees",
        "remove-from-recents",
      ]),
    ),
  }),
  "embedded-editor-state-loaded": Schema.Struct({
    status: Schema.Literals(["missing", "downloading", "starting", "ready", "failed"]),
    message: Schema.optional(ipcProjectionString(4_096)),
    customPath: Schema.optional(stringMax(4_096)),
  }),
  "browser-state-loaded": Schema.Struct(browserStateFields),
  "browser-native-accepted": Schema.Struct({}),
  "browser-preview-acquired": Schema.Struct({
    port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    endpoint: bounded(1, 128),
    secret: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  }),
  "browser-native-result": Schema.Union([
    Schema.Struct({ status: Schema.Literal("completed"), value: jsonValueSchema }),
    Schema.Struct({ status: Schema.Literal("mode-required") }),
  ]),
  "terminal-opened": Schema.Struct({
    ...requestBase,
    terminalId: uuid,
    shell: bounded(1, 256),
  }),
  "terminal-status": Schema.Struct({
    ...requestBase,
    runningProgramCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  "selected-file": Schema.Struct({
    data: stringMax(262_144),
    size: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 8 * 1024 * 1024 })),
  }),
  "upload-opened": Schema.Struct({ id: uuid }),
  "upload-finished": Schema.Struct({ reference: stringMax(64) }),
  "attachments-chosen": Schema.Struct({
    attachments: Schema.Array(attachmentSchema).check(Schema.isMaxLength(20)),
  }),
  "file-suggestions": Schema.Struct({
    suggestions: Schema.Array(fileSuggestionSchema).check(Schema.isMaxLength(20)),
  }),
  "workspace-file": Schema.Struct({
    content: stringMax(2_000_000),
  }),
  "workspace-image": Schema.Struct({
    data: stringMax(11_184_812),
    mimeType: bounded(1, 128),
  }),
  "widget-capture-accepted": Schema.Struct({}),
  "native-widget-captured": Schema.Struct({
    pngBase64: stringMax(11_000_000),
    diagnostics: Schema.Array(stringMax(2_000)),
  }),
  "inline-widget-compiled": Schema.Struct({
    widget: compiledInlineWidgetSchema,
  }),
  "application-state-updated": Schema.Struct({
    state: applicationStateSchema,
  }),
  "slash-commands-loaded": Schema.Struct({
    commands: ipcProjectionArray(slashCommandSchema, 20_000),
  }),
  "workspace-inspection": Schema.Struct({
    ...requestBase,
    path: stringMax(4_096),
  }),
  "worktree-created": Schema.Struct({
    ...requestBase,
    record: WorktreeRecord,
  }),
  "worktree-landing-loaded": WorktreeLandingSnapshot,
  "worktree-landing-started": Schema.Struct({
    ...requestBase,
    operation: WorktreeLandingOperation,
  }),
  accepted: accepted,
  "ui-response-accepted": Schema.Struct({
    uiRequestId: uuid,
  }),
  "artifacts-exported": Schema.Struct({
    markdown: stringMax(20_000_000),
  }),
} as const;

export const cakeRpcSuccessSchemas = {
  "configure-screen-capture": Schema.Struct({}),
  "configure-cake-chat-overlay": Schema.Struct({}),
  "show-cake-chat-overlay": Schema.Struct({}),
  "hide-cake-chat-overlay": Schema.Struct({}),
  "resize-cake-chat-overlay": Schema.Struct({}),
  "show-main-window": Schema.Struct({}),
  "open-artifact-window": Schema.Struct({ alreadyOpen: Schema.Boolean }),
  "start-screen-capture": CaptureCompletion,
  "screen-capture-state": ScreenCaptureSnapshot,
  "copy-screen-capture": Schema.Struct({}),
  "copy-image": Schema.Struct({}),
  "finish-screen-capture": Schema.Struct({}),
  "respond-screen-capture-attachment": Schema.Struct({}),
  "choose-project": cakeRpcResultSchemas["project-chosen"],
  "open-external-url": cakeRpcResultSchemas["external-url-opened"],
  "open-linked-file": Schema.Struct({ shownIn: Schema.Literals(["app", "finder", "download"]) }),
  "show-notification": cakeRpcResultSchemas["notification-shown"],
  "show-transcript-selection-context-menu":
    cakeRpcResultSchemas["transcript-selection-context-menu-closed"],
  "show-composer-context-menu": cakeRpcResultSchemas["composer-context-menu-closed"],
  "show-session-context-menu": cakeRpcResultSchemas["session-context-menu-closed"],
  "show-project-context-menu": cakeRpcResultSchemas["project-context-menu-closed"],
  "show-browser-menu": Schema.Struct({ action: Schema.optionalKey(BrowserMenuAction) }),
  "set-fullscreen-surface-open": cakeRpcResultSchemas.accepted,
  "choose-attachments": cakeRpcResultSchemas["attachments-chosen"],
  "read-selected-file": cakeRpcResultSchemas["selected-file"],
  "upload-open": cakeRpcResultSchemas["upload-opened"],
  "upload-chunk": Schema.Void,
  "upload-finish": cakeRpcResultSchemas["upload-finished"],
  "upload-discard": Schema.Void,
  "suggest-files": cakeRpcResultSchemas["file-suggestions"],
  "prepare-file-location": PreparedFileLocation,
  "read-workspace-file": cakeRpcResultSchemas["workspace-file"],
  "read-workspace-image": cakeRpcResultSchemas["workspace-image"],
  "post-process-dictation": Schema.Struct({ text: bounded(0, 32_000) }),
  "post-process-prompt": CleanedMessage,
  "set-post-process-prompts-on-send": cakeRpcResultSchemas["application-state-updated"],
  "set-keep-awake-while-agents-work": cakeRpcResultSchemas["application-state-updated"],
  "set-resource-alerts": cakeRpcResultSchemas["application-state-updated"],
  "generate-session-title": cakeRpcResultSchemas["session-title-generated"],
  "set-utility-model": cakeRpcResultSchemas["application-state-updated"],
  "set-memory-recall-model": cakeRpcResultSchemas["application-state-updated"],
  "set-merge-queue-model": cakeRpcResultSchemas["application-state-updated"],
  "set-speech-end-model": cakeRpcResultSchemas["application-state-updated"],
  "judge-speech-end": SpeechEndAnswer,
  "speech-end-status": SpeechEndStatus,
  "set-dictation-cleanup-minimum-characters": cakeRpcResultSchemas["application-state-updated"],
  "set-left-toolbar-preferences": cakeRpcResultSchemas["application-state-updated"],
  "change-browser-preferences": cakeRpcResultSchemas["application-state-updated"],
  "set-cake-chat-preferences": cakeRpcResultSchemas["application-state-updated"],
  "set-cake-prompts": cakeRpcResultSchemas["application-state-updated"],
  "set-global-custom-instructions": cakeRpcResultSchemas["application-state-updated"],
  "set-session-instructions": cakeRpcResultSchemas["application-state-updated"],
  "load-staged-slash-commands": cakeRpcResultSchemas["slash-commands-loaded"],
  "generate-project-icon": ProjectIconArtwork,
  "register-project": cakeRpcResultSchemas["application-state-updated"],
  "rename-project": cakeRpcResultSchemas["application-state-updated"],
  "set-project-settings": cakeRpcResultSchemas["application-state-updated"],
  "remove-project": cakeRpcResultSchemas["application-state-updated"],
  "delete-session": cakeRpcResultSchemas["application-state-updated"],
  "set-session-unread": cakeRpcResultSchemas["application-state-updated"],
  "restart-pi": cakeRpcResultSchemas.accepted,
  "inspect-workspace": cakeRpcResultSchemas["workspace-inspection"],
  "create-worktree": cakeRpcResultSchemas["worktree-created"],
  "get-worktree-landing": cakeRpcResultSchemas["worktree-landing-loaded"],
  "start-worktree-landing": cakeRpcResultSchemas["worktree-landing-started"],
  "retry-worktree-landing": cakeRpcResultSchemas["worktree-landing-started"],
  "cancel-worktree-landing": cakeRpcResultSchemas.accepted,
  "start-worktree-rebase": cakeRpcResultSchemas["worktree-landing-started"],
  "discard-worktree": cakeRpcResultSchemas.accepted,
  "open-terminal": cakeRpcResultSchemas["terminal-opened"],
  "write-terminal": cakeRpcResultSchemas.accepted,
  "resize-terminal": cakeRpcResultSchemas.accepted,
  "get-terminal-status": cakeRpcResultSchemas["terminal-status"],
  "close-terminal": cakeRpcResultSchemas.accepted,
  "close-working-directory-terminals": cakeRpcResultSchemas.accepted,
  "get-embedded-editor-state": cakeRpcResultSchemas["embedded-editor-state-loaded"],
  "install-embedded-editor": cakeRpcResultSchemas.accepted,
  "set-vscode-server-path": cakeRpcResultSchemas["application-state-updated"],
  "reveal-in-embedded-editor": Schema.Struct({ ...requestBase, reveal: EditorSelectionReveal }),
  "update-embedded-editor-selection-highlights": cakeRpcResultSchemas.accepted,
  "open-embedded-editor-source-control": cakeRpcResultSchemas.accepted,
  "perform-embedded-editor-action": Schema.Struct({
    ...requestBase,
    result: jsonValueSchema,
  }),
  "update-embedded-editor-annotations": cakeRpcResultSchemas.accepted,
  "open-browser": cakeRpcResultSchemas["browser-state-loaded"],
  "close-browser-page": Schema.Struct({}),
  "get-browser-state": cakeRpcResultSchemas["browser-state-loaded"],
  "update-browser-bounds": cakeRpcResultSchemas["browser-state-loaded"],
  "navigate-browser": cakeRpcResultSchemas["browser-state-loaded"],
  "browser-action": cakeRpcResultSchemas["browser-state-loaded"],
  "inspect-browser-element": cakeRpcResultSchemas["browser-state-loaded"],
  "native-browser-enter": cakeRpcResultSchemas["browser-native-accepted"],
  "native-browser-cdp": cakeRpcResultSchemas["browser-native-result"],
  "native-browser-events": cakeRpcResultSchemas["browser-native-result"],
  "respond-browser-native": cakeRpcResultSchemas["browser-native-accepted"],
  "acquire-browser-preview": cakeRpcResultSchemas["browser-preview-acquired"],
  "respond-ui": cakeRpcResultSchemas["ui-response-accepted"],
  "export-artifacts": cakeRpcResultSchemas["artifacts-exported"],
  "open-widget-browser": cakeRpcResultSchemas["inline-widget-compiled"],
  "compile-inline-widget": cakeRpcResultSchemas["inline-widget-compiled"],
  "capture-native-widget": cakeRpcResultSchemas["native-widget-captured"],
  "respond-widget-capture": cakeRpcResultSchemas["widget-capture-accepted"],
} as const;

export type CakeEvent = typeof cakeEventSchema.Type;
