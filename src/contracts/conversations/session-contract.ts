import { integrationCatalogFields } from "../models/integration-model-data";
import { PresetContext } from "../model-presets/preset-context";
import { EditorDiffDocument } from "../editor/editor-selection";
import { Effect, Option, Schema } from "effect";
import { AgentUpdateSource } from "./agent-update";
import { BackgroundOutputTimes } from "./background-work";
import { TurnNoticeSource } from "./turn-stop";
import type { SessionContextMetadata } from "./session-context-metadata";
import { ChatContextStatus } from "../cake-chats/chat-context-status";
import { MessageTopic } from "../cake-chats/project-chat-topic";
import { MessageReference } from "./message-reference";
import { MessageSender } from "./message-sender";
import { OriginalInput } from "./original-input";
import { InterviewRecord, InterviewResult } from "../interviews/interview";
import { ArtifactStableRef } from "../artifacts/artifact-lineage";
import {
  RendererApplicationState,
  UtilityModel as UtilityModelSchema,
  type ProjectRecord as ProjectRecordType,
} from "../application/application-data";
import { CrossSessionMessageMetadata } from "./cross-session-message";
import { ScheduledMessageOrigin } from "./scheduled-message-envelope";
import { ipcProjectionArray, ipcProjectionString } from "../serialization/projection";
import { sourceLocationSchema } from "../editor/source-location";
import { TaskInputReference } from "./task-input";
import { SubagentReportOrigin } from "../subagents/subagent-data";
import { WidgetItemAttachment } from "../widgets/widget-composer-item";
import { WidgetMessage } from "../widgets/widget-message";

export const SESSION_TITLE_MAX_LENGTH = 144;

const boundedText = ipcProjectionString(262_144);
const stringMax = (maximum: number) => Schema.String.check(Schema.isMaxLength(maximum));
const stringRange = (minimum: number, maximum: number) =>
  Schema.String.check(Schema.isMinLength(minimum), Schema.isMaxLength(maximum));
const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const positiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const defaultKey = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const thinkingLevelSchema = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const utilityModelSchema = UtilityModelSchema;

const piResourcePathSchema = stringRange(1, 4_096);
const piResourcePathsSchema = Schema.Array(piResourcePathSchema).check(Schema.isMaxLength(1_000));
const piPackageSourceSchema = Schema.Union([
  piResourcePathSchema,
  Schema.Struct({
    source: piResourcePathSchema,
    autoload: Schema.optional(Schema.Boolean),
    extensions: Schema.optional(piResourcePathsSchema),
    skills: Schema.optional(piResourcePathsSchema),
    prompts: Schema.optional(piResourcePathsSchema),
    themes: Schema.optional(piResourcePathsSchema),
  }),
]);

export const piSettingsSchema = Schema.Struct({
  defaultProvider: Schema.optional(stringMax(256)),
  defaultModel: Schema.optional(stringMax(512)),
  defaultThinkingLevel: Schema.optional(thinkingLevelSchema),
  autoCompact: Schema.Boolean,
  /** Pi's `compaction.reserveTokens`: free context tokens below which auto-compaction starts. */
  compactionReserveTokens: nonNegativeInt,
  /** Pi's `compaction.keepRecentTokens`: recent tokens a compaction leaves unsummarized. */
  compactionKeepRecentTokens: nonNegativeInt,
  autoResizeImages: Schema.Boolean,
  blockImages: Schema.Boolean,
  enableSkillCommands: Schema.Boolean,
  steeringMode: Schema.Literals(["one-at-a-time", "all"]),
  followUpMode: Schema.Literals(["one-at-a-time", "all"]),
  transport: Schema.Literals(["sse", "websocket", "websocket-cached", "auto"]),
  httpIdleTimeoutMs: nonNegativeInt,
  hideThinkingBlock: Schema.Boolean,
  mermaidRenderingMode: Schema.Literals(["off", "final", "streaming"]),
  showCacheMissNotices: Schema.Boolean,
  collapseChangelog: Schema.Boolean,
  quietStartup: Schema.Boolean,
  doubleEscapeAction: Schema.Literals(["fork", "tree", "none"]),
  treeFilterMode: Schema.Literals(["default", "no-tools", "user-only", "labeled-only", "all"]),
  anthropicExtraUsageWarning: Schema.Boolean,
  retryEnabled: Schema.Boolean,
  defaultTools: Schema.NullOr(Schema.Array(stringRange(1, 256)).check(Schema.isMaxLength(256))),
  codemodeInlineBudget: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
  shellPath: stringMax(4_096),
  shellCommandPrefix: stringMax(16_384),
  npmCommand: Schema.Array(stringMax(4_096)).check(Schema.isMaxLength(100)),
  packages: Schema.Array(piPackageSourceSchema).check(Schema.isMaxLength(1_000)),
  extensions: piResourcePathsSchema,
  skills: piResourcePathsSchema,
  prompts: piResourcePathsSchema,
  reloadPending: Schema.Boolean,
});

export const piSettingUpdateSchema = Schema.Union([
  Schema.Struct({
    key: Schema.Literal("defaultModel"),
    provider: stringRange(1, 256),
    modelId: stringRange(1, 512),
  }),
  Schema.Struct({ key: Schema.Literal("defaultThinkingLevel"), value: thinkingLevelSchema }),
  Schema.Struct({ key: Schema.Literal("autoCompact"), value: Schema.Boolean }),
  Schema.Struct({ key: Schema.Literal("compactionReserveTokens"), value: nonNegativeInt }),
  Schema.Struct({ key: Schema.Literal("compactionKeepRecentTokens"), value: nonNegativeInt }),
  Schema.Struct({ key: Schema.Literal("autoResizeImages"), value: Schema.Boolean }),
  Schema.Struct({ key: Schema.Literal("blockImages"), value: Schema.Boolean }),
  Schema.Struct({ key: Schema.Literal("enableSkillCommands"), value: Schema.Boolean }),
  Schema.Struct({
    key: Schema.Literal("steeringMode"),
    value: Schema.Literals(["one-at-a-time", "all"]),
  }),
  Schema.Struct({
    key: Schema.Literal("followUpMode"),
    value: Schema.Literals(["one-at-a-time", "all"]),
  }),
  Schema.Struct({
    key: Schema.Literal("transport"),
    value: Schema.Literals(["sse", "websocket", "websocket-cached", "auto"]),
  }),
  Schema.Struct({ key: Schema.Literal("httpIdleTimeoutMs"), value: nonNegativeInt }),
  Schema.Struct({ key: Schema.Literal("hideThinkingBlock"), value: Schema.Boolean }),
  Schema.Struct({
    key: Schema.Literal("mermaidRenderingMode"),
    value: Schema.Literals(["off", "final", "streaming"]),
  }),
  Schema.Struct({ key: Schema.Literal("showCacheMissNotices"), value: Schema.Boolean }),
  Schema.Struct({ key: Schema.Literal("collapseChangelog"), value: Schema.Boolean }),
  Schema.Struct({ key: Schema.Literal("quietStartup"), value: Schema.Boolean }),
  Schema.Struct({
    key: Schema.Literal("doubleEscapeAction"),
    value: Schema.Literals(["fork", "tree", "none"]),
  }),
  Schema.Struct({
    key: Schema.Literal("treeFilterMode"),
    value: Schema.Literals(["default", "no-tools", "user-only", "labeled-only", "all"]),
  }),
  Schema.Struct({ key: Schema.Literal("anthropicExtraUsageWarning"), value: Schema.Boolean }),
  Schema.Struct({ key: Schema.Literal("retryEnabled"), value: Schema.Boolean }),
  Schema.Struct({
    key: Schema.Literal("defaultTools"),
    value: Schema.NullOr(Schema.Array(stringRange(1, 256)).check(Schema.isMaxLength(256))),
  }),
  Schema.Struct({
    key: Schema.Literal("codemodeInlineBudget"),
    value: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
  }),
  Schema.Struct({ key: Schema.Literal("shellPath"), value: stringMax(4_096) }),
  Schema.Struct({ key: Schema.Literal("shellCommandPrefix"), value: stringMax(16_384) }),
  Schema.Struct({
    key: Schema.Literal("npmCommand"),
    value: Schema.Array(stringMax(4_096)).check(Schema.isMaxLength(100)),
  }),
  Schema.Struct({
    key: Schema.Literal("packages"),
    value: Schema.Array(piPackageSourceSchema).check(Schema.isMaxLength(1_000)),
  }),
  Schema.Struct({ key: Schema.Literal("extensions"), value: piResourcePathsSchema }),
  Schema.Struct({ key: Schema.Literal("skills"), value: piResourcePathsSchema }),
  Schema.Struct({ key: Schema.Literal("prompts"), value: piResourcePathsSchema }),
]);

export const fileSuggestionSchema = Schema.Struct({
  value: stringRange(1, 4_096),
  label: ipcProjectionString(512).check(Schema.isMinLength(1)),
  description: Schema.optional(ipcProjectionString(4_096)),
});

const annotationSchema = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  messageId: stringRange(1, 256),
  artifactId: Schema.optionalKey(stringRange(1, 256)),
  entryId: Schema.optionalKey(stringRange(1, 256)),
  selectedText: ipcProjectionString(48_000).check(Schema.isMinLength(1)),
  startOffset: nonNegativeInt,
  endOffset: nonNegativeInt,
  contextBefore: ipcProjectionString(8_000),
  contextAfter: ipcProjectionString(8_000),
  comment: Schema.optionalKey(ipcProjectionString(16_000)),
}).check(
  Schema.makeFilter((annotation) =>
    annotation.endOffset > annotation.startOffset
      ? undefined
      : "Annotation end offset must follow its start offset",
  ),
);

const sourceLineSchema = Schema.Struct({
  line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(10_000_000)),
});
const sourceAttachmentLocationSchema = Schema.Struct({
  path: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(8_192))),
  range: Schema.Struct({ start: sourceLineSchema, end: sourceLineSchema }),
});

/**
 * With a reference and no path it stands in for that reference: the agent gets both, or only the
 * reference where pictures are not possible.
 */
export const ImageAttachment = Schema.Struct({
  kind: Schema.Literal("image"),
  inputReference: Schema.optionalKey(TaskInputReference),
  name: stringMax(512),
  mimeType: stringMax(128),
  data: stringMax(20_000_000),
  originalPath: Schema.optionalKey(stringMax(4_096)),
});

export const attachmentSchema = Schema.Union([
  TaskInputReference,
  Schema.Struct({
    kind: Schema.Literal("text"),
    inputReference: Schema.optionalKey(TaskInputReference),
    name: stringMax(512),
    text: stringMax(8 * 1024 * 1024),
  }),
  // Forwarding capabilities are issued by main, never by the coordinator model.
  Schema.Struct({
    kind: Schema.Literal("forwarded-input"),
    name: stringMax(512),
    reference: stringRange(1, 100),
  }),
  Schema.Struct({
    kind: Schema.Literal("file"),
    name: stringMax(512),
    path: stringMax(4_096),
    inputReference: Schema.optionalKey(TaskInputReference),
  }),
  ImageAttachment,
  Schema.Struct({
    kind: Schema.Literal("source"),
    inputReference: Schema.optionalKey(TaskInputReference),
    name: stringMax(512),
    location: sourceAttachmentLocationSchema,
    /** Diff selections retain their exact revision/side, independent of the working tree. */
    document: Schema.optionalKey(EditorDiffDocument),
    /** Explicit annotations and native diff context quote the selected TextDocument. */
    selectedText: Schema.optionalKey(ipcProjectionString(48_000).check(Schema.isMinLength(1))),
    comment: Schema.optionalKey(ipcProjectionString(16_000).check(Schema.isMinLength(1))),
  }),
  Schema.Struct({
    kind: Schema.Literal("browser"),
    inputReference: Schema.optionalKey(TaskInputReference),
    name: stringMax(512),
    url: stringMax(16_384),
    tagName: stringRange(1, 256),
    selector: ipcProjectionString(4_096),
    outerHTML: ipcProjectionString(48_000),
    text: ipcProjectionString(8_000),
  }),
  Schema.Struct({
    kind: Schema.Literal("annotation"),
    inputReference: Schema.optionalKey(TaskInputReference),
    annotations: Schema.Array(annotationSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
  }),
  // Added by a widget through cake.composer.attach; the host fills its origin.
  WidgetItemAttachment,
]);

const partBase = {
  /** Display-only inbox preview. Never an admission or a report-handling receipt. */
  pendingIncoming: Schema.optionalKey(Schema.Boolean),
  id: stringRange(1, 256),
  /** Inherited Pi originals, grouped separately from this fork's own dialogue. */
  originalHistory: Schema.optionalKey(Schema.Boolean),
};
const workLogOrigin = { origin: Schema.optional(Schema.Literal("compacted")) };
const promptCacheResponseSchema = Schema.Struct({
  provider: stringMax(256),
  modelId: stringMax(512),
  retention: Schema.Literals(["short", "long"]),
  requestedAt: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  inputTokens: nonNegativeInt,
  cacheReadTokens: nonNegativeInt,
  cacheWriteTokens: nonNegativeInt,
});
const toolOutputContentSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: boundedText }),
  Schema.Struct({
    type: Schema.Literal("image"),
    data: stringMax(20_000_000),
    mimeType: stringMax(128),
  }),
]);
export const toolOutputContentArraySchema = ipcProjectionArray(toolOutputContentSchema, 100);
export type ToolOutputContent = typeof toolOutputContentSchema.Type;

const toolActivityFields = {
  name: ipcProjectionString(256),
  command: Schema.optional(ipcProjectionString(256)),
  input: boundedText,
  output: Schema.optional(boundedText),
  outputContent: Schema.optional(toolOutputContentArraySchema),
  filePath: Schema.optional(stringMax(8_192)),
  diff: Schema.optional(boundedText),
  state: Schema.Literals(["approval", "running", "success", "error", "denied", "interrupted"]),
};

/** Display activity only: Pi persists child metadata, not child results or usage. */
const nestedToolCallSchema = Schema.Struct({
  ...partBase,
  ...toolActivityFields,
  outputAvailability: Schema.Literals(["live", "unavailable"]),
  inputUnavailable: Schema.optionalKey(Schema.Boolean),
  argumentsBytes: Schema.optionalKey(nonNegativeInt),
  durationMs: Schema.optionalKey(nonNegativeInt),
  errorSummary: Schema.optionalKey(ipcProjectionString(500)),
});
const nestedToolCallsSchema = Schema.Struct({
  calls: ipcProjectionArray(nestedToolCallSchema, 256),
  /** Absent while executing; false means Pi's durable record is incomplete. */
  complete: Schema.optionalKey(Schema.Boolean),
});
export interface NestedToolCall extends Schema.Schema.Type<typeof nestedToolCallSchema> {}
export interface NestedToolCalls extends Schema.Schema.Type<typeof nestedToolCallsSchema> {}

export const uiPartSchema = Schema.Union([
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("context"),
    title: ipcProjectionString(512),
    text: boundedText,
    /** An explicit application-admitted task discussion, not a human message. */
    taskTodoId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
    topic: Schema.optionalKey(MessageTopic),
    /** Where the user opened that subject, and why it was there. Unknown for some older ones. */
    openedFrom: Schema.optionalKey(Schema.Literals(["attention", "recommended", "discussion"])),
    openedReason: Schema.optionalKey(boundedText),
    /** A worker's report to this session. A permanent chat shows it as a message. */
    subagentReport: Schema.optionalKey(SubagentReportOrigin),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("text"),
    role: Schema.Literals(["user", "assistant"]),
    /** Who wrote a user message in a session several people use. Absent means the user. */
    sender: Schema.optionalKey(MessageSender),
    entryId: Schema.optional(stringRange(1, 256)),
    /** Presentation identity shared by a live streamed part and its settled durable projection. */
    renderKey: Schema.optional(stringRange(1, 256)),
    /** What the user said before Cake cleaned up this message and its comments. */
    original: Schema.optionalKey(OriginalInput),
    /** The user sent it from a widget, which wrote the text in Markdown. */
    widgetMessage: Schema.optionalKey(WidgetMessage),
    /** First line of this assistant part only. Unmarked prose uses ordinary speech filtering. */
    voiceLine: Schema.optionalKey(Schema.Literals(["answer", "ack", "result", "display"])),
    /** End of ordinary speakable prose before an inline display-only suffix. */
    speechEnd: Schema.optionalKey(nonNegativeInt),
    /** Original automatic input owning this response, across tools, snapshots and pages. */
    backgroundInputId: Schema.optionalKey(stringRange(1, 256)),
    incompleteResponse: Schema.optionalKey(Schema.Boolean),
    /** Assistant message request time, shared by its live and settled projections. */
    requestedAt: Schema.optional(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
    /** The input this user message came from. A queued one has it in `queuedInput` instead. */
    turnId: Schema.optionalKey(stringRange(1, 256)),
    /** Exact SDK input receipts this assistant response answers; not inferred from chronology. */
    responseToTurnIds: Schema.optionalKey(Schema.Array(stringRange(1, 256))),
    /** A saved reply of a background turn, which the chat does not show. Its report is gone. */
    quietTurn: Schema.optionalKey(Schema.Literal(true)),
    text: boundedText,
    status: Schema.Literals(["streaming", "complete", "error"]),
    renderAs: Schema.optional(Schema.Literal("markdown")),
    deliveryState: Schema.optional(
      Schema.Literals(["processing", "sending", "waiting", "taking-back", "queued", "steering"]),
    ),
    crossSession: Schema.optional(CrossSessionMessageMetadata),
    subagentReport: Schema.optionalKey(SubagentReportOrigin),
    agentSource: Schema.optionalKey(AgentUpdateSource),
    scheduled: Schema.optional(ScheduledMessageOrigin),
    /** Original payload and stable identity while Pi holds this input. */
    /** Presentation-only identity of a human turn and its replies; null is explicitly unmatched. */
    taskTodoId: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isUUID(4)))),
    /** A title marks an original human topic start; null is within tracked history. */
    topicTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
    /** The permanent chat topic this turn is filed in; absent while a to-do owns it. */
    topic: Schema.optionalKey(MessageTopic),
    queuedInput: Schema.optionalKey(
      Schema.Struct({
        itemId: Schema.String.check(Schema.isUUID(4)),
        /** Admission identity returned to the sender; absent for extension-generated inputs. */
        turnId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
        command: Schema.optionalKey(boundedText),
        /** Cake admitted this input on someone else's behalf; the user did not type it. */
        internal: Schema.optionalKey(
          Schema.Literals([
            "SubagentCompletion",
            "UpdateBatch",
            "AttentionItem",
            "RecommendedTodo",
            "ResumeDiscussion",
            "WorkboardDelivery",
            "AgentUpdate",
          ]),
        ),
        text: boundedText,
        attachments: Schema.Array(attachmentSchema).check(Schema.isMaxLength(20)),
        renderUserMessageAsMarkdown: Schema.Boolean,
        original: Schema.optionalKey(OriginalInput),
        widgetMessage: Schema.optionalKey(WidgetMessage),
      }),
    ),
    response: Schema.optional(promptCacheResponseSchema),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("skill"),
    entryId: Schema.optional(stringRange(1, 256)),
    /** Shares the input's presentation identity with its accompanying user text. */
    renderKey: Schema.optional(stringRange(1, 256)),
    name: ipcProjectionString(256),
    content: boundedText,
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("reasoning"),
    ...workLogOrigin,
    text: boundedText,
    status: Schema.Literals(["streaming", "complete"]),
    response: Schema.optional(promptCacheResponseSchema),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("command"),
    ...workLogOrigin,
    command: boundedText,
    output: boundedText,
    excludeFromContext: Schema.Boolean,
    state: Schema.Literals(["running", "success", "error"]),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("tool"),
    ...workLogOrigin,
    ...toolActivityFields,
    interview: Schema.optional(InterviewRecord),
    interviewResult: Schema.optional(InterviewResult),
    messageReference: Schema.optional(MessageReference),
    artifactId: Schema.optional(stringRange(1, 256)),
    artifactReference: Schema.optional(ArtifactStableRef),
    artifactRevision: Schema.optional(
      Schema.Int.check(
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
      ),
    ),
    inputStreaming: Schema.optional(Schema.Boolean),
    nestedCalls: Schema.optional(nestedToolCallsSchema),
    /** Pi task start (or result timestamp minus duration); null means not yet started. */
    startedAt: Schema.optionalKey(Schema.NullOr(nonNegativeInt)),
    /** Pi-recorded execution time, excluding time waiting for sibling calls. */
    durationMs: Schema.optionalKey(nonNegativeInt),
    response: Schema.optional(promptCacheResponseSchema),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("attachment"),
    inputReference: Schema.optionalKey(TaskInputReference),
    name: ipcProjectionString(512),
    mediaType: stringMax(128),
    attachmentKind: Schema.Literals(["file", "image", "source", "browser", "widget-item"]),
    data: Schema.optional(stringMax(20_000_000)),
    location: Schema.optional(sourceLocationSchema),
    selectedText: Schema.optional(ipcProjectionString(48_000)),
    comment: Schema.optional(ipcProjectionString(16_000)),
    url: Schema.optional(stringMax(16_384)),
    tagName: Schema.optional(stringRange(1, 256)),
    selector: Schema.optional(ipcProjectionString(4_096)),
    outerHTML: Schema.optional(ipcProjectionString(48_000)),
    browserText: Schema.optional(ipcProjectionString(8_000)),
    widgetItem: Schema.optional(
      Schema.Struct({
        itemId: WidgetItemAttachment.fields.itemId,
        data: WidgetItemAttachment.fields.data,
        widget: WidgetItemAttachment.fields.widget,
      }),
    ),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("annotation"),
    annotations: Schema.Array(annotationSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("notice"),
    tone: Schema.Literals(["info", "warning", "error"]),
    title: ipcProjectionString(512),
    detail: Schema.optional(boundedText),
    stopSource: Schema.optional(TurnNoticeSource),
    retryAt: Schema.optional(nonNegativeInt),
    /** Set by the renderer: stands in for an item it could not read, not for a failed turn. */
    itemError: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("review-run"),
    operationId: Schema.String.check(Schema.isUUID()),
    threadIds: Schema.Array(stringRange(1, 256)).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
    commentCount: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(1_000_000)),
    status: Schema.Literals(["running", "complete", "error"]),
  }),
  Schema.Struct({
    ...partBase,
    kind: Schema.Literal("compaction"),
    summary: boundedText,
    tokensBefore: nonNegativeInt,
    firstKeptEntryId: Schema.optional(stringRange(1, 256)),
  }),
]);

export const modelOptionSchema = Schema.Struct({
  ...integrationCatalogFields,
  provider: stringMax(256),
  providerName: ipcProjectionString(512),
  id: stringMax(512),
  name: ipcProjectionString(1_024),
  reasoning: Schema.Boolean,
  availableThinkingLevels: ipcProjectionArray(thinkingLevelSchema, 7),
  fastMode: Schema.optional(Schema.Boolean),
  input: ipcProjectionArray(Schema.Literals(["text", "image"]), 2),
  authenticated: Schema.Boolean,
  available: Schema.optional(Schema.Boolean),
  authSource: Schema.optional(
    Schema.Literals([
      "stored",
      "runtime",
      "environment",
      "fallback",
      "models_json_key",
      "models_json_command",
    ]),
  ),
  authLabel: Schema.optional(ipcProjectionString(512)),
  authTypes: ipcProjectionArray(Schema.Literals(["api_key", "oauth"]), 2),
});

export const sessionUsageSchema = Schema.Struct({
  chatContext: Schema.optional(ChatContextStatus),
  tokens: Schema.Struct({
    input: nonNegativeInt,
    output: nonNegativeInt,
    cacheRead: nonNegativeInt,
    cacheWrite: nonNegativeInt,
    total: nonNegativeInt,
  }),
  cost: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  context: Schema.optional(
    Schema.Struct({
      tokens: Schema.NullOr(nonNegativeInt),
      contextWindow: positiveInt,
      percent: Schema.NullOr(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
    }),
  ),
  /** Reported by an integration. Pi's estimate comes from each part's `response` instead. */
  cache: Schema.optional(Schema.Struct({ expiresAt: nonNegativeInt, lifetimeMs: positiveInt })),
});

const sessionTreeEntrySchema = Schema.Struct({
  id: stringRange(1, 256),
  parentId: Schema.optional(stringMax(256)),
  type: stringMax(128),
  messageRole: Schema.optional(stringMax(128)),
  editorText: Schema.optional(boundedText),
  label: Schema.optional(ipcProjectionString(512)),
  preview: ipcProjectionString(2_048),
  active: Schema.Boolean,
});

const resourceScopeSchema = Schema.Literals(["user", "project", "temporary"]);
const compatibilityResourceSchema = Schema.Struct({
  id: stringRange(1, 8_192),
  kind: Schema.Literals(["skill", "prompt", "package", "extension"]),
  name: ipcProjectionString(1_024).check(Schema.isMinLength(1)),
  description: Schema.optional(ipcProjectionString(4_096)),
  path: Schema.optional(stringMax(8_192)),
  source: ipcProjectionString(2_048),
  scope: resourceScopeSchema,
  origin: Schema.Literals(["package", "top-level"]),
  commands: defaultKey(ipcProjectionArray(stringMax(256), 1_000), []),
  tools: defaultKey(ipcProjectionArray(stringMax(256), 1_000), []),
  enabled: defaultKey(Schema.Boolean, true),
});
export const resourceDiagnosticSchema = Schema.Struct({
  id: stringRange(1, 8_192),
  severity: Schema.Literals(["info", "warning", "error"]),
  source: Schema.Literals(["extension", "skill", "prompt", "package", "compatibility", "runtime"]),
  message: ipcProjectionString(4_096),
  path: Schema.optional(stringMax(8_192)),
  method: Schema.optional(ipcProjectionString(256)),
});
const compatibilityCatalogSchema = Schema.Struct({
  resources: defaultKey(ipcProjectionArray(compatibilityResourceSchema, 20_000), []),
  diagnostics: defaultKey(ipcProjectionArray(resourceDiagnosticSchema, 5_000), []),
});
const extensionNotificationSchema = Schema.Struct({
  id: stringRange(1, 256),
  message: ipcProjectionString(4_096),
  tone: Schema.Literals(["info", "warning", "error"]),
});
const extensionEditorTextSchema = Schema.Struct({
  text: ipcProjectionString(262_144),
  mode: Schema.Literals(["replace", "insert"]),
});
export const extensionCompanionSchema = Schema.Struct({
  id: stringRange(1, 256),
  name: stringRange(1, 512),
  slot: Schema.Literal("composer.above"),
  moduleUrl: stringRange(1, 8_192),
  actions: ipcProjectionArray(stringRange(1, 256), 100),
  state: Schema.Json,
});
const extensionUiStateSchema = Schema.Struct({
  title: Schema.optional(ipcProjectionString(512)),
  statuses: defaultKey(
    ipcProjectionArray(
      Schema.Struct({ key: stringMax(256), text: ipcProjectionString(2_048) }),
      100,
    ),
    [],
  ),
  companions: Schema.optionalKey(ipcProjectionArray(extensionCompanionSchema, 100)),
});

export const slashCommandSchema = Schema.Struct({
  name: stringRange(1, 256),
  description: Schema.optional(ipcProjectionString(4_096)),
  argumentHint: Schema.optional(ipcProjectionString(512)),
  source: Schema.Literals(["builtin", "extension", "prompt", "skill"]),
  sourceInfo: Schema.Struct({
    path: stringMax(8_192),
    source: ipcProjectionString(2_048),
    scope: resourceScopeSchema,
    origin: Schema.Literals(["package", "top-level"]),
  }),
});

const integrationCommandPath = "integration:";
type SlashCommand = typeof slashCommandSchema.Type;

/** A suggestion supplied by the session's integration. Choosing it sends ordinary input. */
export function integrationSlashCommand(
  integration: string,
  command: {
    readonly name: string;
    readonly description?: string;
    readonly argumentHint?: string;
    readonly kind?: "command" | "skill";
  },
): SlashCommand | undefined {
  const { name, description, argumentHint, kind } = command;
  const typed = name.replace(/^\//, "");
  if (/\s/.test(typed)) return undefined;
  return Option.getOrUndefined(
    Schema.decodeUnknownOption(slashCommandSchema)({
      name: typed,
      ...(description === undefined ? null : { description }),
      ...(argumentHint === undefined ? null : { argumentHint }),
      source: kind === "skill" ? "skill" : "extension",
      sourceInfo: {
        path: `${integrationCommandPath}${integration}`,
        source: integration,
        scope: "temporary",
        origin: "top-level",
      },
    }),
  );
}
export const isIntegrationSlashCommand = (command: SlashCommand) =>
  command.sourceInfo.path.startsWith(integrationCommandPath);

const builtinSourceInfo = {
  path: "builtin:pi-cli",
  source: "Pi CLI",
  scope: "temporary",
  origin: "top-level",
} as const;
const cakeBuiltinSourceInfo = {
  path: "builtin:cake",
  source: "Cake",
  scope: "temporary",
  origin: "top-level",
} as const;
const piBuiltinSlashCommands = [
  { name: "compact", description: "Summarize session context with a model" },
  { name: "model", description: "Switch model", argumentHint: "<provider/model>" },
  { name: "name", description: "Rename the current session" },
].map((command) =>
  Schema.decodeUnknownSync(slashCommandSchema)({
    ...command,
    source: "builtin",
    sourceInfo: builtinSourceInfo,
  }),
);

const cakeBuiltinSlashCommands = [
  {
    name: "sidechat",
    description: "Start a side chat",
    argumentHint: "[prompt]",
  },
  {
    name: "schedule",
    description: "Send a message later, or when something happens",
    argumentHint: "[10s|5m|2h|1d|ISO time] [message]",
  },
  {
    name: "toolprune",
    description: "Prune tool calls/results, preserve dialogue; no model call",
    argumentHint: "[first instruction]",
  },
].map((command) =>
  Schema.decodeUnknownSync(slashCommandSchema)({
    ...command,
    source: "builtin",
    sourceInfo: cakeBuiltinSourceInfo,
  }),
);

export const builtinSlashCommands = [...piBuiltinSlashCommands, ...cakeBuiltinSlashCommands];

/** Only a permanent chat keeps temporary instructions. */
export const instructSlashCommand = Schema.decodeUnknownSync(slashCommandSchema)({
  name: "instruct",
  description: "Add a temporary instruction to this chat",
  argumentHint: "<instruction>",
  source: "builtin",
  sourceInfo: cakeBuiltinSourceInfo,
});

/** The commands Cake itself carries out in a session of an integration with these capabilities. */
export const integrationBuiltinSlashCommands = (
  capabilities: typeof IntegrationCapabilities.Type = {},
) => {
  const needs = new Map([
    ["model", capabilities.configure],
    ["name", true],
    ["sidechat", true],
    ["schedule", capabilities.receipts],
    ["toolprune", capabilities.toolPrune],
  ]);
  return builtinSlashCommands
    .filter(({ name }) => needs.get(name))
    .map((command) => ({ ...command, sourceInfo: cakeBuiltinSourceInfo }));
};

/** Commands supported by both global Cake Chat and Project Chat. */
export const cakeChatBuiltinSlashCommands = [
  ...builtinSlashCommands.filter((command) =>
    ["model", "sidechat", "schedule"].includes(command.name),
  ),
  instructSlashCommand,
];

/** Pi commands Cake can execute before a Pi Session Runtime exists. */
export const stagedSessionSlashCommands = builtinSlashCommands.filter(
  (command) => command.name === "model" || command.name === "name",
);

export function parseBuiltinCommand(text: string): { name: string; args: string } | undefined {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return undefined;
  const name = match[1]!.toLocaleLowerCase();
  if (![...builtinSlashCommands, instructSlashCommand].some((command) => command.name === name))
    return undefined;
  return { name, args: match[2]?.trim() ?? "" };
}

export const extensionUiEventSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("status"),
    key: stringMax(256),
    text: Schema.optional(ipcProjectionString(2_048)),
  }),
  Schema.Struct({ kind: Schema.Literal("title"), title: ipcProjectionString(512) }),
  Schema.Struct({
    kind: Schema.Literal("companion-state"),
    id: extensionCompanionSchema.fields.id,
    state: extensionCompanionSchema.fields.state,
  }),
  Schema.Struct({ kind: Schema.Literal("diagnostic"), diagnostic: resourceDiagnosticSchema }),
]);

export const extensionUiIntentSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("notify"), ...extensionNotificationSchema.fields }),
  Schema.Struct({ kind: Schema.Literal("editor-text"), ...extensionEditorTextSchema.fields }),
]);

import { IntegrationCapabilities } from "../integrations/plugins";
export const conversationSnapshotSchema = Schema.Struct({
  integration: Schema.optionalKey(Schema.String),
  integrationCapabilities: Schema.optionalKey(IntegrationCapabilities),
  options: Schema.optionalKey(Schema.JsonObject),
  /** What an integration reports as really in force, chosen or not. */
  effectiveOptions: Schema.optionalKey(Schema.JsonObject),
  workspacePath: stringMax(4_096),
  sessionId: stringRange(1, 256),
  sessionFile: stringMax(4_096),
  sessionListed: Schema.optional(Schema.Boolean),
  parts: ipcProjectionArray(uiPartSchema, 50_000),
  /** Opaque cursor for older originals from a paginated history source. */
  historyCursor: Schema.optionalKey(stringMax(8_192)),
  model: Schema.optional(
    Schema.Struct({ provider: Schema.String, id: Schema.String, name: Schema.String }),
  ),
  preset: Schema.optional(PresetContext),
  fastMode: Schema.optional(Schema.Boolean),
  fastModeAvailable: Schema.optional(Schema.Boolean),
  models: ipcProjectionArray(modelOptionSchema, 5_000),
  thinkingLevel: thinkingLevelSchema,
  availableThinkingLevels: ipcProjectionArray(thinkingLevelSchema, 7),
  piSettings: Schema.optional(piSettingsSchema),
  streaming: Schema.Boolean,
  queuePaused: Schema.optionalKey(Schema.Boolean),
  stopsAfterStep: Schema.optionalKey(Schema.Boolean),
  diagnostics: ipcProjectionArray(ipcProjectionString(4_096), 1_000),
  commands: ipcProjectionArray(slashCommandSchema, 20_000),
  usage: Schema.optional(sessionUsageSchema),
  compatibility: defaultKey(compatibilityCatalogSchema, { resources: [], diagnostics: [] }),
  extensionUi: defaultKey(extensionUiStateSchema, { statuses: [] }),
  backgroundOutput: Schema.optionalKey(BackgroundOutputTimes),
  tree: defaultKey(ipcProjectionArray(sessionTreeEntrySchema, 50_000), []),
});

export const applicationStateSchema = RendererApplicationState;

export type WorkLogViewMode = "auto" | "diff" | "log";
export type WorkLogsExpansion = "collapsed" | "expanded" | "fully-expanded";
export type FileSuggestion = typeof fileSuggestionSchema.Type;
export type Annotation = typeof annotationSchema.Type;
export type Attachment = typeof attachmentSchema.Type;
export type UiPart = typeof uiPartSchema.Type;
export type ModelOption = typeof modelOptionSchema.Type;
export type ThinkingLevel = typeof thinkingLevelSchema.Type;
export type UtilityModel = typeof utilityModelSchema.Type;
export type SessionUsage = typeof sessionUsageSchema.Type;
export interface ModelPreset extends ChatConfiguration {
  readonly promptFile?: string;
  readonly id: string;
  readonly name: string;
}
export interface ChatConfiguration {
  readonly integration?: string;
  readonly options?: Schema.JsonObject;
  readonly preset?: PresetContext;
  readonly provider: string;
  readonly modelId: string;
  readonly thinkingLevel: ThinkingLevel;
  readonly fastMode: boolean;
}
export type PiSettings = typeof piSettingsSchema.Type;
export type PiSettingUpdate = typeof piSettingUpdateSchema.Type;
export type ConversationSnapshot = typeof conversationSnapshotSchema.Type;
export interface PiSessionPreview {
  readonly awaitingTranscript?: true;
  readonly historyCursor?: string;
  readonly usage?: SessionUsage;
  readonly extensionUi?: ExtensionUiState;
  readonly diagnostics?: readonly string[];
  readonly integration?: string;
  readonly integrationCapabilities?: typeof IntegrationCapabilities.Type;
  readonly workspacePath: string;
  readonly sessionId: string;
  readonly sessionFile: string;
  readonly parts: ReadonlyArray<UiPart>;
  readonly currentModel?: {
    readonly provider: string;
    readonly modelId: string;
    readonly name?: string;
  };
  readonly contextMetadata?: SessionContextMetadata;
}
export interface PiSessionSummary {
  readonly integration?: string;
  readonly integrationUnavailable?: boolean;
  /** The installed integration declares a cloud/remote workspace. */
  readonly remoteWorkspace?: boolean;
  /** Request-local routing evidence from the catalog; not a public Session reference. */
  readonly sessionFile?: string;
  readonly id: string;
  readonly title: string;
  readonly created: string;
  readonly modified: string;
  readonly messageCount: number;
  readonly parentSessionId?: string;
  readonly resolved: boolean;
  readonly draft?: boolean;
  readonly contextMetadata?: SessionContextMetadata;
}
export type SessionTreeEntry = typeof sessionTreeEntrySchema.Type;
export type CompatibilityResource = typeof compatibilityResourceSchema.Type;
export type ResourceDiagnostic = typeof resourceDiagnosticSchema.Type;
export type CompatibilityCatalog = typeof compatibilityCatalogSchema.Type;
export type ExtensionCompanion = typeof extensionCompanionSchema.Type;
export type ExtensionUiState = typeof extensionUiStateSchema.Type;
export type ExtensionUiEvent = typeof extensionUiEventSchema.Type;
export type ExtensionUiIntent = typeof extensionUiIntentSchema.Type;
export type ProjectRecord = ProjectRecordType;
export type ApplicationState = typeof applicationStateSchema.Type;
