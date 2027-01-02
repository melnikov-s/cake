import { ArtifactPresentationContext } from "../artifacts/artifact-presentation-context";
import { integrationSelectionFields } from "../models/integration-model-data";
import { PresetContext } from "../model-presets/preset-context";
import { Schema } from "effect";
import { ChatSubjectId } from "../cake-chats/project-chat-topic";
import { ReviewChatContext } from "../reviews/review-chat-context";
import { attachmentSchema, ImageAttachment, uiPartSchema } from "./session-contract";
import { WidgetItemOrigin } from "../widgets/widget-composer-item";
import { MAX_USER_IMAGES } from "../widgets/widget-message";
import { ThinkingLevel } from "../pi/model-data";
import { CrossSessionMessageMetadata } from "./cross-session-message";
import { ProjectSessionPresentationMode } from "../project-sessions/project-session-presentation";
import { ConversationResponseMode } from "./response-mode-reminders";
import { sharedRunField } from "./shared-run";
import { OriginalInput } from "./original-input";
import { BackgroundOutputTimes } from "./background-work";

const boundedId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const boundedText = Schema.String.check(Schema.isMaxLength(262_144));

export const SessionChatTarget = Schema.Struct({ sessionId: boundedId });
export interface SessionChatTarget extends Schema.Schema.Type<typeof SessionChatTarget> {}

export const ConversationHistoryPage = Schema.Struct({
  parts: Schema.Array(uiPartSchema).check(Schema.isMaxLength(50_000)),
  cursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_192))),
  newerCursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_192))),
});
export interface ConversationHistoryPage extends Schema.Schema.Type<
  typeof ConversationHistoryPage
> {}

/** Files that Cake shows in full screen. From one, the arrows go to the next of its type. */
export const ConversationFileType = Schema.Literals(["image", "pdf", "document", "audio", "video"]);
export type ConversationFileType = typeof ConversationFileType.Type;

export const ConversationFileSearch = Schema.Struct({
  ...SessionChatTarget.fields,
  cursor: Schema.String.check(Schema.isMaxLength(8_192)),
  direction: Schema.Literals(["previous", "next"]),
  type: ConversationFileType,
});
export interface ConversationFileSearch extends Schema.Schema.Type<typeof ConversationFileSearch> {}

/** The messages with files on the nearest page that has any, and where to go on. */
export const ConversationFilePage = Schema.Struct({
  parts: ConversationHistoryPage.fields.parts,
  cursor: ConversationHistoryPage.fields.cursor,
});

export const SessionChatConfiguration = Schema.Struct({
  ...integrationSelectionFields,
  preset: Schema.optionalKey(PresetContext),
  provider: Schema.String,
  modelId: Schema.String,
  thinkingLevel: ThinkingLevel,
  fastMode: Schema.Boolean,
});
export interface SessionChatConfiguration extends Schema.Schema.Type<
  typeof SessionChatConfiguration
> {}

export class SessionChatError extends Schema.TaggedError<SessionChatError>()("SessionChatError", {
  operation: Schema.String,
  message: Schema.String,
  ...sharedRunField,
}) {}

export const SessionChatPromptInput = Schema.Struct({
  sessionId: boundedId,
  text: boundedText,
  attachments: Schema.Array(attachmentSchema).check(Schema.isMaxLength(20)),
  renderUserMessageAsMarkdown: Schema.Boolean,
  /** Set when Cake cleaned up what the person said. */
  original: Schema.optionalKey(OriginalInput),
  /** Set when the user sent it from a widget that wrote the text in Markdown. */
  widgetMessage: Schema.optionalKey(
    Schema.Struct({
      widget: WidgetItemOrigin,
      /** Pictures that the text shows and the agent does not get. */
      userImages: Schema.Array(ImageAttachment).check(Schema.isMaxLength(MAX_USER_IMAGES)),
    }),
  ),
  /** A human choice for this input only. Null keeps multi-task replies unassigned. */
  selectedTodoId: Schema.optionalKey(Schema.NullOr(Schema.String.check(Schema.isUUID(4)))),
  /** The to-do or topic that was open in the chat, which then showed only its conversation. The
   * message is filed there, and its agent is told. */
  openSubjectId: Schema.optionalKey(ChatSubjectId),
  presentationMode: Schema.optionalKey(ProjectSessionPresentationMode),
  /** Submission-time response style; omitted inputs use text, never inherited voice mode. */
  responseMode: Schema.optionalKey(ConversationResponseMode),
  artifactPresentation: Schema.optionalKey(Schema.NullOr(ArtifactPresentationContext)),
  reviewContext: Schema.optionalKey(ReviewChatContext),
  crossSession: Schema.optionalKey(CrossSessionMessageMetadata),
  /** An application-generated continuation, not a message composed by the user. */
  applicationGenerated: Schema.optionalKey(Schema.Boolean),
  /** Sender-chosen identity for a person's message: it becomes the turn id, so the
   * composer's optimistic row matches its queue item and transcript row by id. */
  clientId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
  /** The user sent it from the composer. A paused queue doesn’t hold it, and stays paused. */
  skipPausedQueue: Schema.optionalKey(Schema.Boolean),
});
export interface SessionChatPromptInput extends Schema.Schema.Type<typeof SessionChatPromptInput> {}

/** What Cake knows about a message under its sender's ID. */
export const MessageDelivery = Schema.Literals(["delivered", "withdrawn", "unknown"]);
export type MessageDelivery = Schema.Schema.Type<typeof MessageDelivery>;

/** Cake projection of the transient messages waiting in a conversation runtime. */
export const QueuedConversationMessages = Schema.Struct({
  steering: Schema.Array(boundedText),
  followUp: Schema.Array(boundedText),
});
export interface QueuedConversationMessages extends Schema.Schema.Type<
  typeof QueuedConversationMessages
> {}

export const TurnId = Schema.String.check(Schema.isUUID(4)).pipe(Schema.brand("TurnId"));
export type TurnId = Schema.Schema.Type<typeof TurnId>;

export const CakeSessionIdentity = Schema.TaggedUnion({
  ProjectSession: {
    sessionId: boundedId,
    projectPath: Schema.String,
    workingDirectory: Schema.String,
  },
  CakeChatSession: { sessionId: boundedId },
  DiscussionSession: { sessionId: boundedId, parentSessionId: boundedId },
  SubagentSession: { handleId: boundedId, parentSessionId: boundedId },
});
export type CakeSessionIdentity = Schema.Schema.Type<typeof CakeSessionIdentity>;

/** Complete validated renderer projection for one Conversation observation boundary. */
import { IntegrationCapabilities } from "../integrations/plugins";
export const ConversationSnapshot = Schema.Struct({
  integration: Schema.optionalKey(Schema.String),
  integrationCapabilities: Schema.optionalKey(IntegrationCapabilities),
  options: Schema.optionalKey(Schema.JsonObject),
  effectiveOptions: Schema.optionalKey(Schema.JsonObject),
  sessionId: boundedId,
  sessionFile: Schema.String,
  sessionListed: Schema.optionalKey(Schema.Boolean),
  parts: Schema.Array(Schema.Json),
  historyCursor: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_192))),
  model: Schema.optionalKey(Schema.Json),
  preset: Schema.optionalKey(PresetContext),
  fastMode: Schema.optionalKey(Schema.Boolean),
  fastModeAvailable: Schema.optionalKey(Schema.Boolean),
  models: Schema.Array(Schema.Json),
  thinkingLevel: Schema.String,
  availableThinkingLevels: Schema.Array(Schema.String),
  piSettings: Schema.optionalKey(Schema.Json),
  streaming: Schema.Boolean,
  queuePaused: Schema.optionalKey(Schema.Boolean),
  /** Whether the user asked to stop after this step. Absent if the runtime can’t do that. */
  stopsAfterStep: Schema.optionalKey(Schema.Boolean),
  diagnostics: Schema.Array(Schema.String),
  commands: Schema.Array(Schema.Json),
  usage: Schema.optionalKey(Schema.Json),
  compatibility: Schema.Json,
  extensionUi: Schema.Json,
  backgroundOutput: Schema.optionalKey(BackgroundOutputTimes),
  tree: Schema.Array(Schema.Json),
});
export interface ConversationSnapshot extends Schema.Schema.Type<typeof ConversationSnapshot> {}

export const ConversationLifecycle = Schema.TaggedUnion({
  Runtime: {
    sessionId: boundedId,
    ready: Schema.Boolean,
    streaming: Schema.Boolean,
    activeTurnIds: Schema.Array(TurnId),
  },
  StreamingChanged: { sessionId: boundedId, streaming: Schema.Boolean },
  TurnAccepted: { sessionId: boundedId, turnId: TurnId, delivery: Schema.String },
  TurnSettled: {
    sessionId: boundedId,
    turnId: TurnId,
    outcome: Schema.Literals(["complete", "failed", "aborted"]),
    stopped: Schema.optionalKey(Schema.Boolean),
    message: Schema.optionalKey(Schema.String),
  },
});
export type ConversationLifecycle = typeof ConversationLifecycle.Type;

/** What a window receives: also why there is no running session to follow. */
export const ConversationLifecycleUpdate = Schema.Union([
  ConversationLifecycle,
  /** The session cannot start until its model is back or another one is chosen. */
  Schema.TaggedStruct("ModelUnavailable", { sessionId: boundedId, message: Schema.String }),
]);
export type ConversationLifecycleUpdate = typeof ConversationLifecycleUpdate.Type;

export const ConversationEvent = Schema.TaggedUnion({
  SnapshotUpdated: { snapshot: ConversationSnapshot },
  PartUpdated: { sessionId: boundedId, part: Schema.Json },
  /** Transient display projection, never a Pi input or handling receipt. */
  IncomingUpdated: { sessionId: boundedId, parts: Schema.Array(Schema.Json) },
  PartRemoved: { sessionId: boundedId, partId: boundedId },
  StreamingChanged: { sessionId: boundedId, streaming: Schema.Boolean },
  UsageUpdated: {
    sessionId: boundedId,
    usage: Schema.Json,
    diagnostics: Schema.optionalKey(Schema.Array(Schema.String)),
  },
  ExtensionUi: { sessionId: boundedId, event: Schema.Json },
  /** A background job wrote something. The output itself is read only when someone opens it. */
  BackgroundOutput: { sessionId: boundedId, jobId: Schema.String, at: Schema.Number },
  TurnAccepted: { sessionId: boundedId, turnId: TurnId, delivery: Schema.String },
  TurnSettled: {
    sessionId: boundedId,
    turnId: TurnId,
    outcome: Schema.Literals(["complete", "failed", "aborted"]),
    message: Schema.optionalKey(Schema.String),
  },
});
export type ConversationEvent = Schema.Schema.Type<typeof ConversationEvent>;

export const ConversationUpdate = Schema.TaggedUnion({
  /** Persisted history only; does not imply execution readiness. */
  Preview: { revision: Schema.Int, snapshot: ConversationSnapshot },
  Snapshot: { revision: Schema.Int, snapshot: ConversationSnapshot },
  Event: { revision: Schema.Int, event: ConversationEvent },
  /** The session cannot start until its model is back or another one is chosen. */
  ModelUnavailable: { revision: Schema.Int, message: Schema.String },
});
export type ConversationUpdate = Schema.Schema.Type<typeof ConversationUpdate>;
