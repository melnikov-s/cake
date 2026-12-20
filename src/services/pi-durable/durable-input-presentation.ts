import { Option, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { artifactTargetFromReminder } from "../../contracts/artifacts/artifact-presentation-context";
import { InternalInput, withoutPassiveNotices } from "../../contracts/conversations/internal-input";
import {
  isAutomaticInput,
  isTopicHumanInput,
  admittedIncomingParts,
  queuedAutomaticInputPart,
} from "../pi/runtime/internal-input-projection";
import type { Message } from "@earendil-works/pi-durable-ai";
import {
  attachmentSchema,
  type Attachment,
  type UiPart,
} from "../../contracts/conversations/session-contract";
import type { InboxItem } from "@earendil-works/pi-durable";
import { parseContextAttachmentBlocks, promptText } from "../pi/runtime/user-message-transport";
import { queuedUserMessageDisplay } from "../pi/runtime/queued-message-projection";
import { splitContextReminders } from "../pi/runtime/session-context-reminders";
import { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import { addPresentationModeReminder } from "../../contracts/conversations/presentation-mode-reminders";

import { SubagentReportOrigin } from "../../contracts/subagents/subagent-data";
import {
  addResponseModeReminder,
  ResponseStyle,
  type VoicePlayback,
  addPlaybackObservation,
} from "../../contracts/conversations/response-mode-reminders";

/** Captured at admission: explicit selection wins over per-turn inference. */
export const DurableTaskContext = Schema.Struct({
  todoId: Schema.String.check(Schema.isUUID(4)),
  first: Schema.Boolean,
  /** Only a clicked task handoff carries the SDK submission's request ID. */
  openedTurnId: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
});
export interface DurableTaskContext extends Schema.Schema.Type<typeof DurableTaskContext> {}

/** The application supplies the exact ID for these explicit task switches. */
export function openedTodo(origin?: InternalInput) {
  return origin?._tag === "AttentionItem" || origin?._tag === "RecommendedTodo"
    ? origin
    : undefined;
}

export function admittedTaskDiscussion(input: ReturnType<typeof durableInputPresentation>) {
  const opened = openedTodo(input.internal);
  // Older triggers did not record an explicit attribution; leave their discussion unchanged.
  return opened && input.taskContext?.first && input.taskContext.todoId === opened.todoId
    ? opened
    : undefined;
}

const Presentation = Schema.Struct({
  textLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** Start of the original user text, after any injected presentation reminder. */
  textOffset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  markdown: Schema.Boolean,
  internal: Schema.optionalKey(InternalInput),
  steering: Schema.optionalKey(Schema.Boolean),
  files: Schema.Array(attachmentSchema),
  imageNames: Schema.Array(Schema.String),
  subagentReport: Schema.optionalKey(SubagentReportOrigin),
  /** Effective response mode of this input; absent on inputs admitted before voice support. */
  responseMode: Schema.optionalKey(ResponseStyle),
  presentationMode: Schema.optionalKey(ProjectSessionPresentationMode),
  artifactTarget: Schema.optionalKey(Schema.Boolean),
  taskContext: Schema.optionalKey(DurableTaskContext),
  attribution: Schema.optionalKey(
    Schema.Struct({
      conversationId: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      turnId: Schema.String.check(Schema.isUUID(4)),
    }),
  ),
});
const prefix = /^<cake-input-presentation>([^\n]*)<\/cake-input-presentation>\n/;

/** Response mode recorded with an input, and whether its model text carries the transition reminder. */
export interface DurableInputResponse {
  readonly mode: ResponseStyle;
  readonly playback?: VoicePlayback;
  readonly remind: boolean;
}

/** Tiny admission metadata travels with the SDK's durable queued content, not a
 * second history or a lifetime map. Selected source text remains in promptText's
 * existing attachment envelope; image bytes remain only in their image blocks.
 * Recorded presentation/response modes let the next admission find the previous
 * modes from the newest Cake input, so restart recovery needs no second store. */
export function durableInputText(
  text: string,
  attachments: readonly Attachment[],
  markdown: boolean,
  steering = false,
  subagentReport?: SubagentReportOrigin,
  response: DurableInputResponse = { mode: "text", remind: false },
  internal?: InternalInput,
  presentation?: {
    readonly mode: ProjectSessionPresentationMode;
    readonly previousMode: ProjectSessionPresentationMode;
  },
  previousArtifactTarget = false,
  attributionConversationId?: number,
  taskContext?: DurableTaskContext,
) {
  const body = `${promptText(text, [...attachments])}${subagentReport ? `\n\nWorker provenance: ${JSON.stringify(subagentReport)}` : ""}`;
  const presented = presentation
    ? addPresentationModeReminder(body, presentation.previousMode, presentation.mode)
    : body;
  const metadata = {
    internal,
    subagentReport,
    taskContext,
    ...(attributionConversationId === undefined
      ? null
      : {
          attribution: { conversationId: attributionConversationId, turnId: randomUUID() },
        }),
    textLength: text.length,
    textOffset: presented.length - body.length,
    markdown,
    steering,
    files: attachments.filter((item) => item.kind === "file"),
    imageNames: attachments.flatMap((item) => (item.kind === "image" ? [item.name] : [])),
    responseMode: response.mode,
    presentationMode: presentation?.mode ?? "normal",
    artifactTarget: artifactTargetFromReminder(text, internal) ?? previousArtifactTarget,
  };
  // Presentation guidance starts the body; response guidance ends it. These are
  // the existing injection boundaries the shared projection reads as context pills.
  return `<cake-input-presentation>${JSON.stringify(metadata).replaceAll("<", "\\u003c")}</cake-input-presentation>\n${addPlaybackObservation(response.remind ? addResponseModeReminder(presented, response.mode) : presented, response.playback)}`;
}

export function durableInputPresentation(value: string) {
  const match = prefix.exec(value);
  if (match) {
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(Presentation))(match[1]);
    if (Option.isSome(decoded)) {
      const body = value.slice(match[0].length);
      const textOffset = decoded.value.textOffset ?? 0;
      return {
        body,
        attribution: decoded.value.attribution,
        taskContext: decoded.value.taskContext,
        subagentReport: decoded.value.subagentReport,
        internal: decoded.value.internal,
        text: body.slice(textOffset, textOffset + decoded.value.textLength),
        textOffset,
        markdown: decoded.value.markdown,
        steering: decoded.value.steering ?? false,
        files: decoded.value.files,
        imageNames: decoded.value.imageNames,
        responseMode: decoded.value.responseMode ?? ("text" as const),
        presentationMode: decoded.value.presentationMode ?? ("normal" as const),
        artifactTarget:
          decoded.value.artifactTarget ??
          artifactTargetFromReminder(
            body.slice(textOffset, textOffset + decoded.value.textLength),
            decoded.value.internal,
          ),
      };
    }
  }
  // Synthetic memory/clock user blocks are ordinary SDK messages, not inputs.
  return {
    body: value,
    attribution: undefined,
    taskContext: undefined,
    text: value,
    textOffset: 0,
    markdown: false,
    steering: false,
    files: [],
    imageNames: [],
    subagentReport: undefined,
    internal: undefined,
    // Not a Cake input, so it carries no modes of its own.
    responseMode: undefined,
    presentationMode: undefined,
    artifactTarget: undefined,
  };
}

export function updateDurableInputText(value: string, text: string): string {
  const match = prefix.exec(value);
  if (!match) throw new Error("That queued message cannot be edited");
  const metadata = Schema.decodeUnknownOption(Schema.fromJsonString(Presentation))(match[1]);
  if (Option.isNone(metadata)) throw new Error("That queued message cannot be edited");
  const input = durableInputPresentation(value);
  if (isAutomaticInput(input.internal) || input.subagentReport)
    throw new Error("That queued message cannot be edited");
  if (
    !text.trim() &&
    !input.files.length &&
    !input.imageNames.length &&
    !parseContextAttachmentBlocks(input.body).attachments.length
  )
    throw new Error("Enter a message or keep an attachment");
  const internal = input.internal;
  const oldText =
    internal?._tag === "UserWithReminders" ? (internal.userText ?? internal.text) : input.text;
  const updatedText = text + input.text.slice(oldText.length);
  const body =
    input.body.slice(0, input.textOffset) +
    updatedText +
    (!input.text && text && input.body.slice(input.textOffset) ? "\n\n" : "") +
    input.body.slice(input.textOffset + input.text.length);
  const updatedInternal =
    internal?._tag === "UserWithReminders"
      ? { ...internal, text: text + internal.text.slice(oldText.length), userText: text }
      : internal;
  return `<cake-input-presentation>${JSON.stringify({ ...metadata.value, textLength: updatedText.length, internal: updatedInternal }).replaceAll("<", "\\u003c")}</cake-input-presentation>\n${body}`;
}

export function markDurableInputSteering(value: string, steering = true): string {
  const input = durableInputPresentation(value);
  const metadata = {
    internal: input.internal,
    attribution: input.attribution,
    taskContext: input.taskContext,
    subagentReport: input.subagentReport,
    textLength: input.text.length,
    textOffset: input.textOffset,
    markdown: input.markdown,
    steering,
    files: input.files,
    imageNames: input.imageNames,
    responseMode: input.responseMode,
    presentationMode: input.presentationMode,
    artifactTarget: input.artifactTarget,
  };
  return `<cake-input-presentation>${JSON.stringify(metadata).replaceAll("<", "\\u003c")}</cake-input-presentation>\n${input.body}`;
}

export function withoutDurableInputPresentation(
  message: Message,
  options?: { display: true },
): Message {
  const body = (text: string) => {
    const input = durableInputPresentation(text);
    if (options?.display) return input.subagentReport ? input.text : input.body;
    // Fork routing still uses the original envelope for automatic deliveries.
    const turn =
      !input.subagentReport && isTopicHumanInput(input.text, input.internal)
        ? input.attribution
        : undefined;
    return (
      input.body +
      (turn ? `\n<cake-turn id="${turn.turnId}"/>` : "") +
      (input.taskContext && turn
        ? `\n<cake-task-context todoId="${input.taskContext.todoId}" mode="${input.taskContext.first ? "selected" : "continue"}"/>`
        : "")
    );
  };
  if (message.role !== "user") return message;
  return {
    ...message,
    content:
      typeof message.content === "string"
        ? body(message.content)
        : message.content.map((block) =>
            block.type === "text" ? { ...block, text: body(block.text) } : block,
          ),
  };
}

const SIDE_CHAT_NOTE_TAG = "<cake-side-chat>";

/**
 * Model-only orientation for a side chat forked from Cake Chat. It travels as its own
 * text block after the user's first side-chat input, so the forked prefix stays the
 * exact Cake Chat context and the side chat transcript never displays it.
 */
export const DURABLE_SIDE_CHAT_NOTE = `${SIDE_CHAT_NOTE_TAG}This is a side chat branched from the permanent chat at the message above. The parent continues separately; it sees dialogue only when explicitly messaged or merged. You inherit the originating conversation's applicable tools, permissions and explicit user restrictions, not extra authority. Cake controls retain their project boundaries. To-do edits share the parent's list immediately. Parent selection and reminders are not consumed here. Send receipts prove acceptance, not recipient visibility or execution.</cake-side-chat>`;

type Blocks = string | ReadonlyArray<{ type: string; text?: string }>;

const isSideChatNote = (block: { type: string; text?: string }) =>
  block.type === "text" && block.text?.startsWith(SIDE_CHAT_NOTE_TAG) === true;

/** Removes the model-only side-chat note from a user message for display. */
export function withoutDurableSideChatNote(message: Message): Message {
  if (message.role !== "user" || typeof message.content === "string") return message;
  return { ...message, content: message.content.filter((block) => !isSideChatNote(block)) };
}

const durableQueuedPresentation = (content: Blocks) =>
  durableInputPresentation(
    typeof content === "string"
      ? content
      : content
          .filter((part) => !isSideChatNote(part))
          .flatMap((part) => (part.text === undefined ? [] : [part.text]))
          .join("\n"),
  );

export const durableQueuedText = (content: Blocks) => durableQueuedPresentation(content).body;

/** Queued rows show the user's words, not Cake-owned model guidance such as a voice reminder. */
export const durableQueuedDisplayText = (content: Blocks) => {
  const input = durableQueuedPresentation(content);
  if (input.internal?._tag === "UserWithReminders" && input.internal.userText !== undefined)
    return input.internal.userText;
  if (input.internal?._tag === "AgentUpdate") return input.internal.update.text;
  return splitContextReminders(
    withoutPassiveNotices(
      durableQueuedPresentation(content).text,
      durableQueuedPresentation(content).internal,
    ),
  ).text;
};

/** One editable user queue card plus attributed FYIs; synthetic batch transport stays model-only. */
export function durableQueuedParts(
  item: Extract<InboxItem, { content: unknown }>,
  id: string,
): UiPart[] {
  const input = durableQueuedPresentation(item.content);
  const { internal, subagentReport } = input;
  const opened = admittedTaskDiscussion(input);
  const notices = admittedIncomingParts(internal, input.text);
  const display = queuedUserMessageDisplay(
    durableQueuedDisplayText(item.content),
    internal?._tag === "UserWithReminders" && internal.userText !== undefined,
  );
  const row: Extract<UiPart, { kind: "text" }> = {
    id: `queued-${id}`,
    kind: "text",
    role: "user",
    ...display,
    status: "complete",
    deliveryState: item.mode === "steer" ? "steering" : "queued",
    ...(subagentReport ? { subagentReport } : null),
    ...(opened ? { taskTodoId: opened.todoId } : null),
    ...(internal?._tag === "UserWithReminders" && internal.selectedTodoId !== undefined
      ? { taskTodoId: internal.selectedTodoId }
      : null),
    queuedInput: {
      ...durableQueuedInput(item, id),
      ...(subagentReport ? { internal: "SubagentCompletion" as const } : null),
    },
  };
  return [...notices, isAutomaticInput(internal) ? queuedAutomaticInputPart(internal, row) : row];
}

/** The editable queued-input projection of one durable inbox item. */
const durableQueuedInput = (item: Extract<InboxItem, { content: unknown }>, id: string) => {
  const input = durableQueuedPresentation(item.content);
  const images =
    typeof item.content === "string"
      ? []
      : item.content
          .filter((block) => block.type === "image")
          .map((block, index) => ({
            kind: "image" as const,
            name: input.imageNames[index] ?? `Image ${index + 1}`,
            data: block.data,
            mimeType: block.mimeType,
          }));
  return {
    itemId: id,
    turnId: id,
    // Workflow reminders are model context, not editable user text.
    text: durableQueuedDisplayText(item.content),
    renderUserMessageAsMarkdown: input.markdown,
    attachments: [
      ...input.files,
      ...parseContextAttachmentBlocks(input.body).attachments,
      ...images,
    ],
  };
};
